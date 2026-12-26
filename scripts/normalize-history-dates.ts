import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

import {
  getSheets,
  getValues,
  getUnformattedValues,
  setDateTimeNumberFormat,
  updateValues
} from "./lib/google-sheets";

const HISTORY_SHEET = "候補履歴";
const HEADERS = [
  "判断", "処理区分", "候補管理ID",
  "ID", "投稿祭名", "対象", "種別", "投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時",
  "詳細URL", "公式サイトURL", "主催", "主催アカウントURL", "削除フラグ", "メモ",
  "情報源URL", "確認事項", "調査日時", "反映日時", "作成時マスタ値・変更差分"
];
const DATE_COLUMNS = [7, 8, 9, 10] as const;
const DATE_FIELDS = ["投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時"] as const;

type DateValue = { display: string; serial: number };
type RepairRow = { rowNumber: number; candidateId: string; name: string; original: string[]; serials: Array<number | "">; displays: string[] };

function cell(row: unknown[] | undefined, index: number): string {
  return String(row?.[index] ?? "").trim();
}

function parseDate(value: unknown, field: string): DateValue | null {
  const input = String(value ?? "").trim().replace(/^'/, "");
  if (!input) return null;
  const match = input.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) throw new Error(`${field}「${input}」を解釈できません。`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hasTime = match[4] !== undefined;
  const hour = hasTime ? Number(match[4]) : (field.endsWith("終了日時") ? 23 : 0);
  const minute = hasTime ? Number(match[5]) : (field.endsWith("終了日時") ? 59 : 0);
  const second = hasTime ? Number(match[6] ?? "0") : 0;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day ||
    check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
  ) throw new Error(`${field}「${input}」は有効な日付・時刻ではありません。`);
  const display = `${match[1].padStart(4, "0")}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")} ${hour}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
  return { display, serial: Date.UTC(year, month - 1, day, hour, minute, second) / 86_400_000 + 25_569 };
}

function makePlan(row: string[], rawRow: unknown[], rowNumber: number): RepairRow | null {
  const candidateId = cell(row, 2);
  const name = cell(row, 4);
  const serials: Array<number | ""> = [];
  const displays: string[] = [];
  let hasTextDate = false;
  DATE_COLUMNS.forEach((column, index) => {
    const raw = rawRow[column];
    const source = row[column];
    const date = parseDate(source, DATE_FIELDS[index]);
    if (typeof raw === "string" && raw.trim()) hasTextDate = true;
    if (date) {
      serials.push(typeof raw === "number" ? raw : date.serial);
      displays.push(date.display);
    } else {
      serials.push("");
      displays.push("");
    }
  });
  if (!hasTextDate) return null;
  if (!candidateId) throw new Error(`候補履歴${rowNumber}行目の候補管理IDが空欄です。`);
  return { rowNumber, candidateId, name, original: row, serials, displays };
}

async function main() {
  const writeEnabled = process.argv.slice(2).includes("--write");
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim();
  if (!spreadsheetId) throw new Error("GOOGLE_SHEETS_SPREADSHEET_ID が設定されていません。");
  const sheets = await getSheets(spreadsheetId);
  const historySheet = sheets.find((sheet) => sheet.properties.title === HISTORY_SHEET);
  if (!historySheet) throw new Error(`「${HISTORY_SHEET}」シートが見つかりません。`);

  const displayRows = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
  const rawRows = await getUnformattedValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
  if (!displayRows.length || HEADERS.some((header, index) => cell(displayRows[0], index) !== header)) {
    throw new Error(`「${HISTORY_SHEET}」のA:Vヘッダーが想定する22列と一致しません。書き込みを中止しました。`);
  }

  const rows: RepairRow[] = [];
  const errors: Array<{ rowNumber: number; candidateId: string; name: string; reason: string }> = [];
  const idCounts = new Map<string, number>();
  displayRows.slice(1).forEach((row) => {
    const id = cell(row, 2);
    if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  });
  for (let index = 1; index < displayRows.length; index += 1) {
    try {
      const plan = makePlan(displayRows[index], rawRows[index] ?? [], index + 1);
      if (!plan) continue;
      if (idCounts.get(plan.candidateId) !== 1) throw new Error(`候補管理ID「${plan.candidateId}」が履歴内で一意ではありません。`);
      rows.push(plan);
    } catch (error) {
      errors.push({
        rowNumber: index + 1,
        candidateId: cell(displayRows[index], 2),
        name: cell(displayRows[index], 4),
        reason: error instanceof Error ? error.message : String(error)
      });
    }
  }
  console.log(JSON.stringify({
    mode: writeEnabled ? "write" : "preview",
    rowsToNormalize: rows.length,
    stringDateCells: rows.reduce((total, row) => total + DATE_COLUMNS.filter((column) => typeof rawRows[row.rowNumber - 1]?.[column] === "string").length, 0),
    blocked: errors.length,
    rows: rows.map((row) => ({ rowNumber: row.rowNumber, candidateId: row.candidateId, name: row.name, dates: row.displays })),
    errors
  }, null, 2));
  if (!writeEnabled) {
    console.log("プレビューのみです。Sheetsへの書き込みは行っていません。--write で日付セルを修正します。");
    return;
  }
  if (errors.length) throw new Error("日時を解釈できない行があるため、履歴は変更しませんでした。");

  let fixed = 0;
  for (const row of rows) {
    const latestDisplay = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A${row.rowNumber}:V${row.rowNumber}`);
    if (JSON.stringify(latestDisplay[0] ?? []) !== JSON.stringify(row.original)) {
      throw new Error(`候補履歴${row.rowNumber}行目がプレビュー後に変更されました。再プレビューしてください。`);
    }
    await updateValues(spreadsheetId, `'${HISTORY_SHEET}'!H${row.rowNumber}:K${row.rowNumber}`, [row.serials]);
    await setDateTimeNumberFormat(spreadsheetId, historySheet.properties.sheetId, row.rowNumber, 7);

    const verifiedDisplay = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A${row.rowNumber}:V${row.rowNumber}`);
    const verifiedRaw = await getUnformattedValues(spreadsheetId, `'${HISTORY_SHEET}'!A${row.rowNumber}:V${row.rowNumber}`);
    const datesCorrect = DATE_COLUMNS.every((column, index) => {
      const actual = parseDate(verifiedDisplay[0]?.[column], DATE_FIELDS[index]);
      const raw = verifiedRaw[0]?.[column];
      return (actual?.display ?? "") === row.displays[index] &&
        (row.displays[index] ? typeof raw === "number" : raw === undefined || raw === "");
    });
    if (!datesCorrect || cell(verifiedDisplay[0], 2) !== row.candidateId) {
      throw new Error(`候補管理ID「${row.candidateId}」の日時数値化を読み戻し確認できませんでした。`);
    }
    fixed += 1;
  }
  console.log(`候補履歴の日時を数値へ変換し、表示形式を設定した行: ${fixed}件`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
