import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  addSheet,
  appendValues,
  clearValues,
  getSheets,
  getValues,
  getUnformattedValues,
  setListValidation,
  setDateTimeNumberFormat,
  updateValues,
} from "./lib/google-sheets";

const CONFIRMATION_SHEET = "候補確認";
const HISTORY_SHEET = "候補履歴";
const REVIEW_DECISIONS = ["未確認", "採用", "保留", "却下"] as const;
const REVIEW_PROCESS_TYPES = ["新規追加", "更新", "要確認"] as const;
const DEFAULT_FORM_RESPONSE_SHEET = "フォームの回答 1";
const FORM_TEST_NAMES = new Set(["テスト", "test", "testing", "サンプル", "sample"]);
const MASTER_HEADERS = [
  "ID", "投稿祭名", "対象", "種別", "投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時",
  "詳細URL", "公式サイトURL", "主催", "主催アカウントURL", "削除フラグ", "メモ"
] as const;
const REVIEW_HEADERS = [
  "判断", "処理区分", "候補管理ID", ...MASTER_HEADERS,
  "情報源URL", "確認事項", "調査日時", "反映日時", "作成時マスタ値・変更差分"
];
const LEGACY_REVIEW_HEADERS = [
  "採用", "処理区分", "更新対象ID", "候補管理ID", ...MASTER_HEADERS,
  "情報源URL", "確認事項", "調査日時", "状態", "反映日時", "作成時マスタ値・変更差分"
];
const REVIEW_DATE_FIELDS = [
  { index: 7, field: "投稿期間開始日時" },
  { index: 8, field: "投稿期間終了日時" },
  { index: 9, field: "開催期間開始日時" },
  { index: 10, field: "開催期間終了日時" }
] as const;

type MasterHeader = typeof MASTER_HEADERS[number];
type CandidateInput = {
  year?: number;
  fields: Partial<Record<MasterHeader, string>>;
  sourceUrls?: string[];
  sourceNotes?: string[];
  uncertainties?: string;
  updateTargetId?: string;
  forceReview?: boolean;
};
type InputFile = { candidates: CandidateInput[] };
type FormResponseResult = {
  candidates: CandidateInput[];
  skippedRows: number;
  skippedDetails: Array<{ rowNumber: number; reason: string; name: string }>;
  skippedTransferredRows: number;
  sourceRowsByCandidateId: Map<string, Array<{ rowNumber: number; name: string; rowSnapshot: string[] }>>;
  transferColumnIndex?: number;
  nameColumnIndex?: number;
  sheetName?: string;
};
type MasterRow = { year: number; values: Record<MasterHeader, string> };
type ReviewRow = { candidateId: string; values: unknown[]; kind: string; skip: boolean };

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("ja-JP").replace(/\s+/g, " ");
}

function normalizeUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

function isDeleted(value: string): boolean {
  return ["1", "true", "yes", "有", "削除"].includes(value.trim().toLowerCase());
}

function cell(row: string[], index: number): string {
  return String(row[index] ?? "").trim();
}

function isTransferred(value: string): boolean {
  return ["1", "true"].includes(value.trim().toLocaleLowerCase("en-US"));
}

function columnName(index: number): string {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function isTruthy(value: string): boolean {
  return ["true", "1", "yes"].includes(value.trim().toLowerCase());
}

type SheetDate = { display: string; serial: number };

function buildSheetDate(year: number, month: number, day: number, hour: number, minute: number, second: number, original: string, field: string): SheetDate {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day ||
    check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
  ) {
    throw new Error(`${field}「${original}」を候補シート日時へ変換できません。`);
  }
  return {
    display: `${String(year).padStart(4, "0")}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")} ${hour}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
    serial: Date.UTC(year, month - 1, day, hour, minute, second) / 86_400_000 + 25_569
  };
}

function normalizeReviewDate(value: unknown, field: string): SheetDate | undefined {
  const input = String(value ?? "").trim().replace(/^'/, "");
  if (!input) return undefined;

  const zoned = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/i);
  if (zoned) {
    const timestamp = Date.parse(input);
    if (!Number.isFinite(timestamp)) throw new Error(`${field}「${input}」を候補シート日時へ変換できません。`);
    const jst = new Date(timestamp + 9 * 60 * 60 * 1000);
    return buildSheetDate(jst.getUTCFullYear(), jst.getUTCMonth() + 1, jst.getUTCDate(), jst.getUTCHours(), jst.getUTCMinutes(), jst.getUTCSeconds(), input, field);
  }

  const local = input.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!local) throw new Error(`${field}「${input}」を候補シート日時へ変換できません。`);
  const [, year, month, day, hour = field.endsWith("終了日時") ? "23" : "0", minute = field.endsWith("終了日時") ? "59" : "0", second = "0"] = local;
  return buildSheetDate(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second), input, field);
}

function reviewRowForSheet(values: unknown[]): unknown[] {
  return values.map((value, index) => {
    const dateField = REVIEW_DATE_FIELDS.find((item) => item.index === index);
    return dateField ? normalizeReviewDate(value, dateField.field)?.serial ?? "" : value;
  });
}

async function appendReviewRowsAndVerify(spreadsheetId: string, sheetId: number, pending: ReviewRow[]): Promise<void> {
  await appendValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A:V`, pending.map((row) => reviewRowForSheet(row.values)));

  let displayRows = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
  const rowNumbers = new Map<string, number>();
  for (const candidate of pending) {
    const matches = displayRows.slice(1).flatMap((row, index) => cell(row, 2) === candidate.candidateId ? [index + 2] : []);
    if (matches.length !== 1) throw new Error(`追記した候補管理ID「${candidate.candidateId}」を候補確認で一意に確認できません。`);
    rowNumbers.set(candidate.candidateId, matches[0]);
    await setDateTimeNumberFormat(spreadsheetId, sheetId, matches[0], 7);
  }

  displayRows = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
  const rawRows = await getUnformattedValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
  for (const candidate of pending) {
    const rowNumber = rowNumbers.get(candidate.candidateId);
    if (rowNumber === undefined) throw new Error(`候補管理ID「${candidate.candidateId}」の追記行を確認できません。`);
    const display = displayRows[rowNumber - 1] ?? [];
    const raw = rawRows[rowNumber - 1] ?? [];
    for (const dateField of REVIEW_DATE_FIELDS) {
      const expected = normalizeReviewDate(candidate.values[dateField.index], dateField.field);
      const actual = normalizeReviewDate(display[dateField.index], dateField.field);
      const rawDate = raw[dateField.index];
      if (expected?.display !== actual?.display || (expected ? typeof rawDate !== "number" : rawDate !== undefined && rawDate !== "")) {
        throw new Error(`候補管理ID「${candidate.candidateId}」の${dateField.field}を日時値として読み戻し確認できません。`);
      }
    }
  }
}

function parseMasterRows(year: number, rows: string[][]): MasterRow[] {
  if (!rows.length) throw new Error(`${year}シートが空です。ヘッダー行を確認してください。`);
  const actual = rows[0].map((item) => String(item ?? "").trim());
  if (MASTER_HEADERS.some((header, index) => actual[index] !== header)) {
    throw new Error(`${year}シートのA:Nヘッダーが想定する14列と一致しません。書き込みを中止します。`);
  }
  return rows.slice(1).filter((row) => row.some((value) => String(value ?? "").trim())).map((row) => {
    const values = Object.fromEntries(MASTER_HEADERS.map((header, index) => [header, cell(row, index)])) as Record<MasterHeader, string>;
    return { year, values };
  });
}

function validateCandidate(candidate: CandidateInput, index: number): void {
  const label = `candidates[${index}]`;
  if (candidate.year !== undefined && (!Number.isInteger(candidate.year) || candidate.year < 2000 || candidate.year > 2200)) {
    throw new Error(`${label}.year は対象年（整数）で指定してください。`);
  }
  if (!candidate.fields || typeof candidate.fields !== "object") throw new Error(`${label}.fields が必要です。`);
  if (!candidate.fields["投稿祭名"]?.trim()) throw new Error(`${label}.fields.投稿祭名 が必要です。`);
  const sourceUrls = candidate.sourceUrls ?? [];
  const sourceNotes = candidate.sourceNotes ?? [];
  if (!Array.isArray(sourceUrls) || !Array.isArray(sourceNotes) || (sourceUrls.length === 0 && sourceNotes.length === 0)) {
    throw new Error(`${label} に sourceUrls または sourceNotes を1件以上指定してください。`);
  }
  for (const source of sourceUrls) {
    try {
      const url = new URL(source);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    } catch {
      throw new Error(`${label}.sourceUrls に有効なHTTP(S) URLを指定してください。`);
    }
  }
  for (const key of Object.keys(candidate.fields)) {
    if (!MASTER_HEADERS.includes(key as MasterHeader)) throw new Error(`${label}.fields に未定義の列「${key}」があります。`);
    if (key === "ID" && candidate.fields.ID?.trim()) {
      throw new Error(`${label}.fields.ID は指定できません。更新対象は updateTargetId で指定してください。`);
    }
    if (key === "削除フラグ" && candidate.fields["削除フラグ"]?.trim()) {
      throw new Error(`${label}.fields.削除フラグ は候補入力で指定できません。`);
    }
  }
  for (const dateField of REVIEW_DATE_FIELDS) {
    const value = candidate.fields[dateField.field]?.trim();
    if (value) normalizeReviewDate(value, dateField.field);
  }
  const postingStart = candidate.fields["投稿期間開始日時"]?.trim() ?? "";
  const dateYear = postingStart.match(/^(\d{4})[/-]/)?.[1];
  if (candidate.year !== undefined && dateYear && Number(dateYear) !== candidate.year) {
    throw new Error(`${label}.year と投稿期間開始日時の年が一致しません。`);
  }
}

function getName(row: MasterRow): string { return row.values["投稿祭名"]; }

function getCandidateYear(candidate: CandidateInput): number | undefined {
  if (candidate.year !== undefined) return candidate.year;
  const postingStart = candidate.fields["投稿期間開始日時"]?.trim() ?? "";
  const year = postingStart.match(/^(\d{4})[/-]/)?.[1];
  return year ? Number(year) : undefined;
}

function matches(candidate: CandidateInput, row: MasterRow): boolean {
  if (!getName(row)) return false;
  if (getCandidateYear(candidate) !== row.year) return false;
  const candidateDetailUrls = [candidate.fields["詳細URL"] ?? "", ...(candidate.sourceUrls ?? [])].map(normalizeUrl).filter(Boolean);
  const masterDetailUrl = normalizeUrl(row.values["詳細URL"]);
  if (masterDetailUrl && candidateDetailUrls.includes(masterDetailUrl)) return true;

  if (normalize(candidate.fields["投稿祭名"] ?? "") !== normalize(getName(row))) return false;
  const candidateOfficialUrl = normalizeUrl(candidate.fields["公式サイトURL"] ?? "");
  const masterOfficialUrl = normalizeUrl(row.values["公式サイトURL"]);
  const candidateOrganizerUrl = normalizeUrl(candidate.fields["主催アカウントURL"] ?? "");
  const candidateOrganizer = normalize(candidate.fields["主催"] ?? "");
  return Boolean(
    (candidateOfficialUrl && candidateOfficialUrl === masterOfficialUrl) ||
    (candidateOrganizerUrl && candidateOrganizerUrl === normalizeUrl(row.values["主催アカウントURL"])) ||
    (candidateOrganizer && candidateOrganizer === normalize(row.values["主催"]))
  );
}

function candidateId(candidate: CandidateInput): string {
  const fingerprint = JSON.stringify({
    year: getCandidateYear(candidate),
    fields: Object.fromEntries(Object.entries(candidate.fields).sort(([a], [b]) => a.localeCompare(b))),
    targetId: candidate.updateTargetId?.trim() ?? "",
    sourceUrls: [...(candidate.sourceUrls ?? [])].sort()
  }) ?? "";
  return `FC-${createHash("sha256").update(fingerprint).digest("hex").slice(0, 16).toUpperCase()}`;
}

function makeReviewRow(candidate: CandidateInput, masters: MasterRow[], isFormResponse = false): ReviewRow {
  const requestedTarget = candidate.updateTargetId?.trim();
  let matchesFound = requestedTarget
    ? masters.filter((row) => row.values.ID === requestedTarget)
    : masters.filter((row) => matches(candidate, row));
  const nameYearMatches = !requestedTarget && getCandidateYear(candidate) !== undefined
    ? masters.filter((row) => Boolean(getName(row)) && row.year === getCandidateYear(candidate) && normalize(getName(row)) === normalize(candidate.fields["投稿祭名"] ?? ""))
    : [];
  if (isFormResponse && matchesFound.length === 0 && nameYearMatches.length > 0) matchesFound = nameYearMatches;
  const nameOnlyMatches = !requestedTarget && matchesFound.length === 0 && getCandidateYear(candidate) !== undefined
    ? nameYearMatches
    : [];

  let kind = candidate.forceReview ? "要確認" : "新規追加";
  if (getCandidateYear(candidate) === undefined && !requestedTarget) {
    kind = "要確認";
  }
  let target: MasterRow | undefined;
  if (matchesFound.length > 1) {
    kind = "要確認";
  } else if (nameOnlyMatches.length > 0) {
    kind = "要確認";
  } else if (matchesFound.length === 1) {
    target = matchesFound[0];
    if (isDeleted(target.values["削除フラグ"])) {
      kind = "要確認";
      target = undefined;
    } else {
      kind = "更新";
    }
  } else if (requestedTarget) {
    kind = "要確認";
  }

  const oldValues = target?.values;
  const proposed = Object.fromEntries(MASTER_HEADERS.map((header) => {
    if (header === "ID") return [header, target?.values.ID ?? ""];
    const incoming = candidate.fields[header]?.trim() ?? "";
    return [header, incoming || oldValues?.[header] || ""];
  })) as Record<MasterHeader, string>;
  if (target) proposed["削除フラグ"] = target.values["削除フラグ"];

  const id = candidateId(candidate);
  const diff = oldValues
    ? Object.fromEntries(MASTER_HEADERS.filter((header) => header !== "ID" && proposed[header] !== oldValues[header])
      .map((header) => [header, { before: oldValues[header], after: proposed[header] }]))
    : {};
  const exactFormMatch = Boolean(isFormResponse && oldValues && Object.keys(diff).length === 0);
  if (exactFormMatch) {
    proposed["メモ"] = [
      proposed["メモ"],
      "フォーム回答の内容は既存マスタと一致（フォーム記載項目ベース）。"
    ].filter(Boolean).join("\n");
    diff["メモ"] = { before: oldValues?.["メモ"] ?? "", after: proposed["メモ"] };
  }
  const values = [
    "未確認",
    kind,
    id,
    ...MASTER_HEADERS.map((header) => proposed[header]),
    (candidate.sourceUrls ?? []).join("\n"),
    [candidate.uncertainties?.trim(), ...(candidate.sourceNotes ?? [])].filter(Boolean).join("\n"),
    new Date().toISOString(),
    "",
    JSON.stringify({ master: oldValues ?? null, diff })
  ];
  return { candidateId: id, values, kind, skip: Boolean(oldValues && Object.keys(diff).length === 0) };
}

function getFormFieldMap(): Partial<Record<MasterHeader, string>> {
  const raw = process.env.GOOGLE_FORM_RESPONSE_FIELD_MAP?.trim();
  if (!raw) return {};
  let mapping: unknown;
  try {
    mapping = JSON.parse(raw);
  } catch {
    throw new Error("GOOGLE_FORM_RESPONSE_FIELD_MAP はJSONオブジェクトで指定してください。");
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new Error("GOOGLE_FORM_RESPONSE_FIELD_MAP はJSONオブジェクトで指定してください。");
  }
  const result: Partial<Record<MasterHeader, string>> = {};
  for (const [field, header] of Object.entries(mapping)) {
    if (!MASTER_HEADERS.includes(field as MasterHeader) || field === "ID" || field === "削除フラグ" || typeof header !== "string" || !header.trim()) {
      throw new Error(`フォーム列マッピング「${field}」が不正です。IDと削除フラグは指定できません。`);
    }
    result[field as MasterHeader] = header.trim();
  }
  return result;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

async function loadFormResponseCandidates(): Promise<FormResponseResult> {
  const spreadsheetId = process.env.GOOGLE_FORM_RESPONSES_SPREADSHEET_ID?.trim();
  if (!spreadsheetId) return { candidates: [], skippedRows: 0, skippedDetails: [], skippedTransferredRows: 0, sourceRowsByCandidateId: new Map() };

  const sheetName = process.env.GOOGLE_FORM_RESPONSES_SHEET_NAME?.trim() || DEFAULT_FORM_RESPONSE_SHEET;
  const sheets = await getSheets(spreadsheetId);
  const responseSheet = sheets.find((sheet) => sheet.properties.title === sheetName);
  if (!responseSheet) {
    throw new Error(`フォーム回答スプレッドシートに「${sheetName}」タブが見つかりません。タブ名を確認してください。`);
  }

  const rows = await getValues(spreadsheetId, `'${sheetName}'!A1:ZZ`);
  if (!rows.length) return { candidates: [], skippedRows: 0, skippedDetails: [], skippedTransferredRows: 0, sourceRowsByCandidateId: new Map(), sheetName };
  const headers = rows[0].map((header) => String(header ?? "").trim());
  const headerIndexes = new Map<string, number>();
  headers.forEach((header, index) => {
    if (!header) return;
    const key = normalize(header);
    if (headerIndexes.has(key)) throw new Error(`フォーム回答シートに同じ見出し「${header}」が複数あります。列マッピングを見直してください。`);
    headerIndexes.set(key, index);
  });
  const transferColumnIndex = headerIndexes.get(normalize("転記済"));
  if (transferColumnIndex === undefined) {
    throw new Error(`フォーム回答シートに「転記済」列がありません。回答シートのヘッダーを確認してください。`);
  }

  const configuredMap = getFormFieldMap();
  const fieldIndexes = new Map<MasterHeader, number>();
  for (const field of MASTER_HEADERS) {
    if (field === "ID" || field === "削除フラグ") continue;
    const sourceHeader = configuredMap[field] ?? field;
    const index = headerIndexes.get(normalize(sourceHeader));
    if (index !== undefined) fieldIndexes.set(field, index);
  }
  if (!fieldIndexes.has("投稿祭名")) {
    throw new Error(`フォーム回答シートで投稿祭名の列を特定できません。GOOGLE_FORM_RESPONSE_FIELD_MAP に「投稿祭名」の列名を指定してください。確認した見出し: ${headers.filter(Boolean).join(" / ")}`);
  }

  const candidates: CandidateInput[] = [];
  const sourceRowsByCandidateId = new Map<string, Array<{ rowNumber: number; name: string; rowSnapshot: string[] }>>();
  let skippedRows = 0;
  const skippedDetails: FormResponseResult["skippedDetails"] = [];
  let skippedTransferredRows = 0;
  for (const [rowIndex, row] of rows.slice(1).entries()) {
    if (!row.some((value) => String(value ?? "").trim())) continue;
    if (isTransferred(cell(row, transferColumnIndex))) {
      skippedTransferredRows += 1;
      continue;
    }
    const fields: Partial<Record<MasterHeader, string>> = {};
    for (const [field, index] of fieldIndexes) {
      const value = cell(row, index);
      if (value) fields[field] = value;
    }
    if (!fields["投稿祭名"]) {
      skippedRows += 1;
      skippedDetails.push({ rowNumber: rowIndex + 2, reason: "投稿祭名が空欄のため候補を作成できません", name: "" });
      continue;
    }
    if (FORM_TEST_NAMES.has(normalize(fields["投稿祭名"]))) {
      skippedRows += 1;
      skippedDetails.push({ rowNumber: rowIndex + 2, reason: "テスト回答として除外", name: fields["投稿祭名"] });
      continue;
    }

    const sourceUrls = [fields["詳細URL"], fields["公式サイトURL"], fields["主催アカウントURL"]]
      .filter((value): value is string => Boolean(value && isHttpUrl(value)));
    const candidate: CandidateInput = {
      fields,
      sourceUrls,
      sourceNotes: [`Googleフォーム回答「${sheetName}」の行${rowIndex + 2}`],
      uncertainties: "Googleフォームからの申告情報。主催者告知・記載内容は未確認。"
    };
    candidates.push(candidate);
    const id = candidateId(candidate);
    const sourceRows = sourceRowsByCandidateId.get(id) ?? [];
    sourceRows.push({ rowNumber: rowIndex + 2, name: fields["投稿祭名"], rowSnapshot: [...row] });
    sourceRowsByCandidateId.set(id, sourceRows);
  }
  return {
    candidates,
    skippedRows,
    skippedDetails,
    skippedTransferredRows,
    sourceRowsByCandidateId,
    transferColumnIndex,
    nameColumnIndex: fieldIndexes.get("投稿祭名"),
    sheetName
  };
}

async function markFormResponsesTransferred(
  spreadsheetId: string,
  result: FormResponseResult,
  candidateIds: Set<string>
): Promise<number> {
  const responseSpreadsheetId = process.env.GOOGLE_FORM_RESPONSES_SPREADSHEET_ID?.trim();
  if (!responseSpreadsheetId || !result.sheetName || result.transferColumnIndex === undefined || result.nameColumnIndex === undefined) return 0;

  const rowsToMark = [...candidateIds].flatMap((id) => result.sourceRowsByCandidateId.get(id) ?? []);
  if (!rowsToMark.length) return 0;
  const freshRows = await getValues(responseSpreadsheetId, `'${result.sheetName}'!A1:ZZ`);
  const header = freshRows[0] ?? [];
  const currentTransferColumn = header.findIndex((value) => normalize(String(value ?? "")) === normalize("転記済"));
  if (currentTransferColumn < 0 || currentTransferColumn !== result.transferColumnIndex) {
    throw new Error("フォーム回答シートの「転記済」列が読み込み後に変わりました。回答シートへの書き込みを中止しました。");
  }
  const column = columnName(currentTransferColumn);
  let updated = 0;
  for (const item of rowsToMark) {
    const current = freshRows[item.rowNumber - 1] ?? [];
    if (JSON.stringify(current) !== JSON.stringify(item.rowSnapshot) || cell(current, result.nameColumnIndex) !== item.name) {
      throw new Error(`フォーム回答シートの${item.rowNumber}行目が読み込み後に変わりました。「転記済」は更新しませんでした。`);
    }
    if (isTransferred(cell(current, currentTransferColumn))) continue;
    await updateValues(responseSpreadsheetId, `'${result.sheetName}'!${column}${item.rowNumber}`, [[1]]);
    updated += 1;
  }

  const verifiedRows = await getValues(responseSpreadsheetId, `'${result.sheetName}'!${column}1:${column}`);
  for (const item of rowsToMark) {
    if (!isTransferred(cell(verifiedRows[item.rowNumber - 1] ?? [], 0))) {
      throw new Error(`フォーム回答シートの${item.rowNumber}行目で「転記済」1を確認できませんでした。`);
    }
  }
  return updated;
}

function isHeader(row: string[] | undefined, expected: readonly string[]): boolean {
  return Boolean(row && expected.every((header, index) => String(row[index] ?? "").trim() === header));
}

function migrateLegacyRow(row: string[]): unknown[] {
  const oldDecision = isTruthy(String(row[0] ?? "")) ? "採用" : String(row[21] ?? "").trim();
  const decision = REVIEW_DECISIONS.includes(oldDecision as typeof REVIEW_DECISIONS[number]) ? oldDecision : "未確認";
  const masterValues = row.slice(4, 18);
  const id = String(masterValues[0] ?? "").trim() || String(row[2] ?? "").trim();
  masterValues[0] = id;
  return [
    decision,
    row[1] ?? "",
    row[3] ?? "",
    ...masterValues,
    row[18] ?? "",
    row[19] ?? "",
    row[20] ?? "",
    row[22] ?? "",
    row[23] ?? ""
  ];
}

function normalizeReviewValues(title: string, values: string[][]): { rows: unknown[][]; legacy: boolean; emptyRows: number } {
  if (!values.length) return { rows: [REVIEW_HEADERS], legacy: false, emptyRows: 0 };
  if (isHeader(values[0], REVIEW_HEADERS)) {
    const dataRows = values.slice(1);
    const emptyRows = dataRows.filter((row) => !row.slice(1).some((value) => String(value ?? "").trim())).length;
    return { rows: values, legacy: false, emptyRows };
  }
  if (isHeader(values[0], LEGACY_REVIEW_HEADERS)) {
    const populated = values.slice(1).filter((row) => String(row[3] ?? "").trim() || String(row[5] ?? "").trim());
    return { rows: [REVIEW_HEADERS, ...populated.map(migrateLegacyRow)], legacy: true, emptyRows: values.length - 1 - populated.length };
  }
  throw new Error(`「${title}」のヘッダーが想定と異なります。既存内容を変更せず停止しました。`);
}

async function readReviewRows(spreadsheetId: string, sheetNames: Set<string>, title: string): Promise<{ rows: unknown[][]; legacy: boolean; emptyRows: number }> {
  if (!sheetNames.has(title)) return { rows: [], legacy: false, emptyRows: 0 };
  const values = await getValues(spreadsheetId, `'${title}'!A1:ZZ`);
  return normalizeReviewValues(title, values);
}

async function createReviewSheet(spreadsheetId: string, title: string): Promise<void> {
  const sheetId = await addSheet(spreadsheetId, title, REVIEW_HEADERS.length);
  await updateValues(spreadsheetId, `'${title}'!A1:V1`, [REVIEW_HEADERS]);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_DECISIONS]);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_PROCESS_TYPES], 1);
  console.log(`シート「${title}」を作成しました。`);
}

async function migrateReviewSheet(spreadsheetId: string, sheetId: number, title: string, oldValues: string[][]): Promise<void> {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const backupBase = `${title}_旧形式_${stamp}`;
  const currentTitles = new Set((await getSheets(spreadsheetId)).map((sheet) => sheet.properties.title));
  let backupTitle = backupBase;
  let suffix = 1;
  while (currentTitles.has(backupTitle)) backupTitle = `${backupBase}_${suffix++}`;
  const backupSheetId = await addSheet(spreadsheetId, backupTitle, Math.max(LEGACY_REVIEW_HEADERS.length, oldValues[0]?.length ?? 1));
  const oldWidth = Math.max(LEGACY_REVIEW_HEADERS.length, ...oldValues.map((row) => row.length));
  await updateValues(spreadsheetId, `'${backupTitle}'!A1:${columnName(oldWidth - 1)}${oldValues.length}`, oldValues);

  const migrated = normalizeReviewValues(title, oldValues).rows;
  await clearValues(spreadsheetId, `'${title}'!A1:ZZ`);
  await updateValues(spreadsheetId, `'${title}'!A1:V${migrated.length}`, migrated);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_DECISIONS]);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_PROCESS_TYPES], 1);
  console.log(`「${title}」を新しい列構成へ移行しました。旧内容は「${backupTitle}」に保存しました。`);
  void backupSheetId;
}

async function compactReviewSheet(spreadsheetId: string, sheetId: number, title: string, values: string[][]): Promise<void> {
  const dataRows = values.slice(1).filter((row) => String(row[2] ?? "").trim() || row.slice(3).some((value) => String(value ?? "").trim()));
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const backupBase = `${title}_空行整理前_${stamp}`;
  const titles = new Set((await getSheets(spreadsheetId)).map((sheet) => sheet.properties.title));
  let backupTitle = backupBase;
  let suffix = 1;
  while (titles.has(backupTitle)) backupTitle = `${backupBase}_${suffix++}`;
  await addSheet(spreadsheetId, backupTitle, REVIEW_HEADERS.length);
  const width = Math.max(REVIEW_HEADERS.length, ...values.map((row) => row.length));
  await updateValues(spreadsheetId, `'${backupTitle}'!A1:${columnName(width - 1)}${values.length}`, values);
  const cleaned = [REVIEW_HEADERS, ...dataRows];
  await clearValues(spreadsheetId, `'${title}'!A1:ZZ`);
  await updateValues(spreadsheetId, `'${title}'!A1:V${cleaned.length}`, cleaned);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_DECISIONS]);
  await setListValidation(spreadsheetId, sheetId, [...REVIEW_PROCESS_TYPES], 1);
  console.log(`「${title}」の空行を整理しました。整理前の内容は「${backupTitle}」に保存しました。`);
}

async function ensureReviewSheets(spreadsheetId: string): Promise<void> {
  const titles = new Set((await getSheets(spreadsheetId)).map((sheet) => sheet.properties.title));
  for (const title of [CONFIRMATION_SHEET, HISTORY_SHEET]) {
    if (!titles.has(title)) {
      await createReviewSheet(spreadsheetId, title);
      titles.add(title);
      continue;
    }
    const sheet = (await getSheets(spreadsheetId)).find((item) => item.properties.title === title);
    if (!sheet) throw new Error(`「${title}」シートを再取得できませんでした。`);
    const existing = await getValues(spreadsheetId, `'${title}'!A1:ZZ`);
    if (isHeader(existing[0], REVIEW_HEADERS)) {
      const normalized = normalizeReviewValues(title, existing);
      if (normalized.emptyRows) {
        await compactReviewSheet(spreadsheetId, sheet.properties.sheetId, title, existing);
        continue;
      }
      await setListValidation(spreadsheetId, sheet.properties.sheetId, [...REVIEW_DECISIONS]);
      await setListValidation(spreadsheetId, sheet.properties.sheetId, [...REVIEW_PROCESS_TYPES], 1);
      continue;
    }
    if (!isHeader(existing[0], LEGACY_REVIEW_HEADERS)) {
      throw new Error(`「${title}」のヘッダーが想定と異なります。既存内容を変更せず停止しました。`);
    }
    await migrateReviewSheet(spreadsheetId, sheet.properties.sheetId, title, existing);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const inputPath = args.find((arg) => !arg.startsWith("--"));
  const writeEnabled = args.includes("--write");
  const formConfigured = Boolean(process.env.GOOGLE_FORM_RESPONSES_SPREADSHEET_ID?.trim());
  if (!inputPath && !formConfigured) {
    throw new Error("候補JSONファイル、または GOOGLE_FORM_RESPONSES_SPREADSHEET_ID のどちらかを指定してください。");
  }
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if (!spreadsheetId) throw new Error("GOOGLE_SHEETS_SPREADSHEET_ID が設定されていません。");

  const input = inputPath ? JSON.parse(await readFile(inputPath, "utf8")) as InputFile : { candidates: [] };
  if (!Array.isArray(input.candidates)) throw new Error("入力JSONに candidates 配列が必要です。");
  input.candidates.forEach(validateCandidate);
  const formResponses = await loadFormResponseCandidates();
  const allCandidates = [...input.candidates, ...formResponses.candidates];
  allCandidates.forEach(validateCandidate);

  const sheets = await getSheets(spreadsheetId);
  const masterSheets = sheets.filter((sheet) => /^20\d{2}$/.test(sheet.properties.title));
  if (!masterSheets.length) throw new Error("年別マスタシートが見つかりません。");
  const masters: MasterRow[] = [];
  for (const sheet of masterSheets) {
    const year = Number(sheet.properties.title);
    const rows = await getValues(spreadsheetId, `'${sheet.properties.title}'!A1:N`);
    masters.push(...parseMasterRows(year, rows));
  }

  const formCandidateIds = new Set(formResponses.sourceRowsByCandidateId.keys());
  const reviewRows = allCandidates.map((candidate) => makeReviewRow(candidate, masters, formCandidateIds.has(candidateId(candidate))));
  const sheetNames = new Set(sheets.map((sheet) => sheet.properties.title));
  const confirmation = await readReviewRows(spreadsheetId, sheetNames, CONFIRMATION_SHEET);
  const history = await readReviewRows(spreadsheetId, sheetNames, HISTORY_SHEET);
  const existingIds = new Set<string>();
  for (const row of [...confirmation.rows.slice(1), ...history.rows.slice(1)]) {
    if (row[2]) existingIds.add(String(row[2]).trim());
  }

  const seenThisRun = new Set<string>();
  const pending = reviewRows.filter((row) => {
    const submittedByForm = formResponses.sourceRowsByCandidateId.has(row.candidateId);
    if ((row.skip && !submittedByForm) || existingIds.has(row.candidateId) || seenThisRun.has(row.candidateId)) return false;
    seenThisRun.add(row.candidateId);
    return true;
  });
  const candidateIdsToMarkTransferred = new Set<string>();
  for (const row of reviewRows) {
    if (existingIds.has(row.candidateId) || pending.some((item) => item.candidateId === row.candidateId)) {
      if (formResponses.sourceRowsByCandidateId.has(row.candidateId)) candidateIdsToMarkTransferred.add(row.candidateId);
    }
  }
  const formResponseRowsToMark = [...candidateIdsToMarkTransferred]
    .reduce((total, id) => total + (formResponses.sourceRowsByCandidateId.get(id)?.length ?? 0), 0);
  const validConfirmationRows = confirmation.rows.slice(1).filter((row) => String(row[2] ?? "").trim() || row.slice(3).some((value) => String(value ?? "").trim()));
  const decisionCounts = validConfirmationRows.reduce<Record<string, number>>((result, row) => {
    const decision = String(row[0] ?? "").trim() || "(blank)";
    result[decision] = (result[decision] ?? 0) + 1;
    return result;
  }, {});
  const counts = pending.reduce<Record<string, number>>((result, row) => {
    result[row.kind] = (result[row.kind] ?? 0) + 1;
    return result;
  }, {});
  const preview = pending.map((row) => {
    const snapshot = JSON.parse(String(row.values[21] ?? "{}")) as { diff?: Record<string, unknown> };
    return {
      name: row.values[4],
      kind: row.kind,
      source: formResponses.sourceRowsByCandidateId.has(row.candidateId) ? "Googleフォーム" : "調査候補",
      formResponseRows: (formResponses.sourceRowsByCandidateId.get(row.candidateId) ?? []).map((item) => item.rowNumber),
      id: row.values[3] || null,
      changedFields: Object.keys(snapshot.diff ?? {}),
      decision: row.values[0]
    };
  });
  console.log(JSON.stringify({
    mode: writeEnabled ? "write" : "preview",
    researchInput: input.candidates.length,
    formResponseCandidates: formResponses.candidates.length,
    formRowsSkipped: formResponses.skippedRows,
    formRowsSkippedDetails: formResponses.skippedDetails,
    formRowsAlreadyTransferred: formResponses.skippedTransferredRows,
    formResponseRowsToMarkTransferred: formResponseRowsToMark,
    schemaMigrationRequired: confirmation.legacy || history.legacy,
    historySheetWillBeCreated: !sheetNames.has(HISTORY_SHEET),
    existingConfirmationRows: validConfirmationRows.length,
    existingHistoryRows: Math.max(0, history.rows.length - 1 - history.emptyRows),
    emptyCandidateRows: confirmation.emptyRows + history.emptyRows,
    decisionCounts,
    skippedExisting: reviewRows.length - pending.length,
    pending: counts,
    preview
  }, null, 2));

  if (!writeEnabled) {
    console.log("Sheetsへの書き込みは行っていません。内容を確認して --write を付けると追記します。");
    return;
  }

  if (pending.length || !sheetNames.has(CONFIRMATION_SHEET) || !sheetNames.has(HISTORY_SHEET) || confirmation.legacy || history.legacy || confirmation.emptyRows || history.emptyRows) {
    await ensureReviewSheets(spreadsheetId);
    if (pending.length) {
      const confirmationSheet = (await getSheets(spreadsheetId)).find((sheet) => sheet.properties.title === CONFIRMATION_SHEET);
      if (!confirmationSheet) throw new Error(`「${CONFIRMATION_SHEET}」シートを追記後に確認できません。`);
      await appendReviewRowsAndVerify(spreadsheetId, confirmationSheet.properties.sheetId, pending);
      console.log(`確認用シートへ${pending.length}件を追記しました。判断欄は「未確認」です。`);
      console.log("候補確認シートの日時4列はGoogle Sheets日時値として保存し、表示形式と読み戻しを検証しました。");
    }
  }
  const marked = await markFormResponsesTransferred(spreadsheetId, formResponses, candidateIdsToMarkTransferred);
  console.log(`フォーム回答の「転記済」を1にした行: ${marked}件（確認用シートに既にある候補を含む）`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
