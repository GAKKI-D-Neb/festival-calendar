import { readFile } from "node:fs/promises";
import { createSign } from "node:crypto";
import path from "node:path";

const API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const DEFAULT_CREDENTIALS_PATH = path.join(process.cwd(), "credentials.json");
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";

type ServiceAccountCredentials = {
  type?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
};

type TokenCache = { accessToken: string; expiresAt: number };

let cachedToken: TokenCache | undefined;

export type SpreadsheetSheet = {
  properties: { sheetId: number; title: string };
};

async function loadServiceAccountCredentials(): Promise<ServiceAccountCredentials> {
  const configuredPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const credentialsPath = configuredPath
    ? path.resolve(configuredPath.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"))
    : DEFAULT_CREDENTIALS_PATH;
  let credentials: ServiceAccountCredentials;
  try {
    credentials = JSON.parse(await readFile(credentialsPath, "utf8")) as ServiceAccountCredentials;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`サービスアカウント認証情報が見つかりません: ${credentialsPath}`);
    }
    throw new Error(`サービスアカウント認証情報を読み込めません: ${credentialsPath}`);
  }
  if (!credentials.client_email || !credentials.private_key) {
    throw new Error("認証JSONに client_email または private_key がありません。サービスアカウント鍵JSONを指定してください。");
  }
  return credentials;
}

function encodeBase64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

async function createAccessToken(credentials: ServiceAccountCredentials): Promise<TokenCache> {
  const tokenUri = credentials.token_uri || "https://oauth2.googleapis.com/token";
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = encodeBase64Url(JSON.stringify({
    iss: credentials.client_email,
    scope: SHEETS_SCOPE,
    aud: tokenUri,
    iat: issuedAt,
    exp: issuedAt + 3600
  }));
  const unsignedAssertion = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsignedAssertion);
  signer.end();
  const assertion = `${unsignedAssertion}.${signer.sign(credentials.private_key!).toString("base64url")}`;

  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: JWT_BEARER_GRANT,
      assertion
    })
  });
  const body = await response.json() as { access_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !body.access_token) {
    throw new Error(`サービスアカウントのアクセストークンを取得できませんでした (${response.status}: ${body.error ?? "unknown_error"})`);
  }

  return {
    accessToken: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000
  };
}

export async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.accessToken;
  cachedToken = await createAccessToken(await loadServiceAccountCredentials());
  return cachedToken.accessToken;
}

async function request<T>(spreadsheetId: string, endpoint: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessToken();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body) headers.set("content-type", "application/json");
  const response = await fetch(`${API_BASE}/${encodeURIComponent(spreadsheetId)}${endpoint}`, {
    ...init,
    headers
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Google Sheets APIエラー (${response.status}): ${body.slice(0, 500)}`);
  }
  return (body ? JSON.parse(body) : {}) as T;
}

export async function getSheets(spreadsheetId: string): Promise<SpreadsheetSheet[]> {
  const data = await request<{ sheets?: SpreadsheetSheet[] }>(spreadsheetId, "?includeGridData=false&fields=sheets(properties(sheetId,title))");
  return data.sheets ?? [];
}

export async function getValues(spreadsheetId: string, range: string): Promise<string[][]> {
  const query = new URLSearchParams({ valueRenderOption: "FORMATTED_VALUE", majorDimension: "ROWS" });
  const data = await request<{ values?: string[][] }>(spreadsheetId, `/values/${encodeURIComponent(range)}?${query}`);
  return data.values ?? [];
}

export async function getUnformattedValues(spreadsheetId: string, range: string): Promise<unknown[][]> {
  const query = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE", majorDimension: "ROWS" });
  const data = await request<{ values?: unknown[][] }>(spreadsheetId, `/values/${encodeURIComponent(range)}?${query}`);
  return data.values ?? [];
}

export async function addSheet(spreadsheetId: string, title: string, columnCount: number): Promise<number> {
  const data = await request<{ replies?: Array<{ addSheet?: { properties?: { sheetId?: number } } }> }>(
    spreadsheetId,
    ":batchUpdate",
    {
      method: "POST",
      body: JSON.stringify({
        requests: [{ addSheet: { properties: { title, gridProperties: { rowCount: 1000, columnCount } } } }],
        includeSpreadsheetInResponse: false
      })
    }
  );
  const sheetId = data.replies?.[0]?.addSheet?.properties?.sheetId;
  if (sheetId === undefined) throw new Error(`シート「${title}」の作成結果を確認できませんでした。`);
  return sheetId;
}

export async function setCheckboxValidation(spreadsheetId: string, sheetId: number): Promise<void> {
  await request(spreadsheetId, ":batchUpdate", {
    method: "POST",
    body: JSON.stringify({
      requests: [{
        setDataValidation: {
          range: { sheetId, startRowIndex: 1, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: 1 },
          rule: { condition: { type: "BOOLEAN" }, strict: true, showCustomUi: true }
        }
      }],
      includeSpreadsheetInResponse: false
    })
  });
}

export async function setListValidation(spreadsheetId: string, sheetId: number, values: string[], columnIndex = 0): Promise<void> {
  await request(spreadsheetId, ":batchUpdate", {
    method: "POST",
    body: JSON.stringify({
      requests: [{
        setDataValidation: {
          range: { sheetId, startRowIndex: 1, endRowIndex: 1000, startColumnIndex: columnIndex, endColumnIndex: columnIndex + 1 },
          rule: { condition: { type: "ONE_OF_LIST", values: values.map((userEnteredValue) => ({ userEnteredValue })) }, strict: true, showCustomUi: true }
        }
      }],
      includeSpreadsheetInResponse: false
    })
  });
}

export async function setDateTimeNumberFormat(spreadsheetId: string, sheetId: number, rowNumber: number, startColumnIndex = 4): Promise<void> {
  await request(spreadsheetId, ":batchUpdate", {
    method: "POST",
    body: JSON.stringify({
      requests: [{
        repeatCell: {
          range: {
            sheetId,
            startRowIndex: rowNumber - 1,
            endRowIndex: rowNumber,
            startColumnIndex,
            endColumnIndex: startColumnIndex + 4
          },
          cell: { userEnteredFormat: { numberFormat: { type: "DATE_TIME", pattern: "yyyy/mm/dd h:mm:ss" } } },
          fields: "userEnteredFormat.numberFormat"
        }
      }],
      includeSpreadsheetInResponse: false
    })
  });
}

export async function updateValues(spreadsheetId: string, range: string, values: unknown[][]): Promise<void> {
  const query = new URLSearchParams({ valueInputOption: "RAW" });
  await request(spreadsheetId, `/values/${encodeURIComponent(range)}?${query}`, {
    method: "PUT",
    body: JSON.stringify({ majorDimension: "ROWS", values })
  });
}

export async function appendValues(spreadsheetId: string, range: string, values: unknown[][]): Promise<void> {
  const query = new URLSearchParams({ valueInputOption: "RAW", insertDataOption: "INSERT_ROWS", includeValuesInResponse: "false" });
  await request(spreadsheetId, `/values/${encodeURIComponent(range)}:append?${query}`, {
    method: "POST",
    body: JSON.stringify({ majorDimension: "ROWS", values })
  });
}

export async function clearValues(spreadsheetId: string, range: string): Promise<void> {
  await request(spreadsheetId, `/values/${encodeURIComponent(range)}:clear`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export async function deleteRows(spreadsheetId: string, sheetId: number, rowNumbers: number[]): Promise<void> {
  if (!rowNumbers.length) return;
  const requests = [...rowNumbers].sort((a, b) => b - a).map((rowNumber) => ({
    deleteDimension: {
      range: { sheetId, dimension: "ROWS", startIndex: rowNumber - 1, endIndex: rowNumber }
    }
  }));
  await request(spreadsheetId, ":batchUpdate", {
    method: "POST",
    body: JSON.stringify({ requests, includeSpreadsheetInResponse: false })
  });
}
