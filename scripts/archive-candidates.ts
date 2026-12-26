import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

import {
  addSheet,
  appendValues,
  deleteRows,
  getSheets,
  getValues,
  getUnformattedValues,
  setDateTimeNumberFormat,
  setListValidation,
  updateValues
} from "./lib/google-sheets";

const CONFIRMATION_SHEET = "候補確認";
const HISTORY_SHEET = "候補履歴";
const DECISIONS = ["未確認", "採用", "保留", "却下"];
const PROCESS_TYPES = ["新規追加", "更新", "要確認"];
const HEADERS = [
  "判断", "処理区分", "候補管理ID",
  "ID", "投稿祭名", "対象", "種別", "投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時",
  "詳細URL", "公式サイトURL", "主催", "主催アカウントURL", "削除フラグ", "メモ",
  "情報源URL", "確認事項", "調査日時", "反映日時", "作成時マスタ値・変更差分"
];
const DATE_COLUMNS = [7, 8, 9, 10] as const;
const DATE_FIELDS = ["投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時"] as const;

type NormalizedDate = { display: string; serial: number };

function hasHeaders(row: string[] | undefined): boolean {
  return Boolean(row && HEADERS.every((header, index) => String(row[index] ?? "").trim() === header));
}

function normalizeDate(value: unknown, field: string): NormalizedDate | null {
  const input = String(value ?? "").trim().replace(/^'/, "");
  if (!input) return null;
  const match = input.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) throw new Error(`${field}「${input}」がマスタ日時形式として解釈できません。`);
  const [, yearText, monthText, dayText] = match;
  const hasTime = match[4] !== undefined;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = hasTime ? Number(match[4]) : (field.endsWith("終了日時") ? 23 : 0);
  const minute = hasTime ? Number(match[5]) : (field.endsWith("終了日時") ? 59 : 0);
  const second = hasTime ? Number(match[6] ?? "0") : 0;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day ||
    check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
  ) throw new Error(`${field}「${input}」は有効な日付・時刻ではありません。`);
  const display = `${yearText.padStart(4, "0")}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")} ${hour}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
  return { display, serial: Date.UTC(year, month - 1, day, hour, minute, second) / 86_400_000 + 25_569 };
}

function historyRowValues(row: string[]): unknown[] {
  return row.map((value, index) => {
    const dateIndex = DATE_COLUMNS.indexOf(index as typeof DATE_COLUMNS[number]);
    if (dateIndex < 0) return value;
    return normalizeDate(value, DATE_FIELDS[dateIndex])?.serial ?? "";
  });
}

async function normalizeArchivedDateCells(
  spreadsheetId: string,
  historySheetId: number,
  candidates: Array<{ candidateId: string; values: string[] }>
): Promise<Set<string>> {
  let rows = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
  const ids = new Map<string, number[]>();
  rows.slice(1).forEach((row, index) => {
    const id = String(row[2] ?? "").trim();
    if (id) ids.set(id, [...(ids.get(id) ?? []), index + 2]);
  });

  for (const candidate of candidates) {
    const rowNumbers = ids.get(candidate.candidateId) ?? [];
    if (rowNumbers.length !== 1) throw new Error(`候補履歴で候補管理ID「${candidate.candidateId}」を一意に確認できません。候補確認の行は削除していません。`);
    const rowNumber = rowNumbers[0];
    const dates = DATE_COLUMNS.map((column, index) => normalizeDate(candidate.values[column], DATE_FIELDS[index])?.serial ?? "");
    await updateValues(spreadsheetId, `'${HISTORY_SHEET}'!H${rowNumber}:K${rowNumber}`, [dates]);
    await setDateTimeNumberFormat(spreadsheetId, historySheetId, rowNumber, 7);
  }

  rows = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
  const rawRows = await getUnformattedValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
  const verified = new Set<string>();
  for (const candidate of candidates) {
    const matches = rows.slice(1).flatMap((row, index) => String(row[2] ?? "").trim() === candidate.candidateId
      ? [{ row, raw: rawRows[index + 1] ?? [] }]
      : []);
    if (matches.length !== 1) continue;
    const { row, raw } = matches[0];
    const datesMatch = DATE_COLUMNS.every((column, index) => {
      const expected = normalizeDate(candidate.values[column], DATE_FIELDS[index])?.display ?? "";
      const actual = normalizeDate(row[column], DATE_FIELDS[index])?.display ?? "";
      const numeric = expected ? typeof raw[column] === "number" : raw[column] === undefined || raw[column] === "";
      return actual === expected && numeric;
    });
    if (datesMatch) verified.add(candidate.candidateId);
  }
  return verified;
}

async function ensureHistorySheet(spreadsheetId: string): Promise<number> {
  const sheets = await getSheets(spreadsheetId);
  const existing = sheets.find((sheet) => sheet.properties.title === HISTORY_SHEET);
  if (existing) {
    const values = await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`);
    if (!hasHeaders(values[0])) throw new Error(`「${HISTORY_SHEET}」のヘッダーが新仕様と一致しません。変更せず停止しました。`);
    await setListValidation(spreadsheetId, existing.properties.sheetId, DECISIONS);
    await setListValidation(spreadsheetId, existing.properties.sheetId, PROCESS_TYPES, 1);
    return existing.properties.sheetId;
  }
  const sheetId = await addSheet(spreadsheetId, HISTORY_SHEET, HEADERS.length);
  await updateValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V1`, [HEADERS]);
  await setListValidation(spreadsheetId, sheetId, DECISIONS);
  await setListValidation(spreadsheetId, sheetId, PROCESS_TYPES, 1);
  return sheetId;
}

async function main() {
  const writeEnabled = process.argv.slice(2).includes("--write");
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim();
  if (!spreadsheetId) throw new Error("GOOGLE_SHEETS_SPREADSHEET_ID が設定されていません。");
  const sheets = await getSheets(spreadsheetId);
  const activeSheet = sheets.find((sheet) => sheet.properties.title === CONFIRMATION_SHEET);
  if (!activeSheet) throw new Error(`「${CONFIRMATION_SHEET}」シートが見つかりません。`);
  const activeRows = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
  if (!hasHeaders(activeRows[0])) throw new Error(`「${CONFIRMATION_SHEET}」のヘッダーが新仕様と一致しません。変更せず停止しました。`);

  const eligible = activeRows.slice(1).flatMap((row, index) => {
    const decision = String(row[0] ?? "").trim();
    const candidateId = String(row[2] ?? "").trim();
    const reflectedAt = String(row[20] ?? "").trim();
    const shouldArchive = decision === "却下" || (decision === "採用" && Boolean(reflectedAt));
    return shouldArchive && candidateId ? [{ rowNumber: index + 2, candidateId, values: row }] : [];
  });

  const historyExists = sheets.some((sheet) => sheet.properties.title === HISTORY_SHEET);
  const historyRows = historyExists ? await getValues(spreadsheetId, `'${HISTORY_SHEET}'!A1:V`) : [HEADERS];
  if (historyExists && !hasHeaders(historyRows[0])) throw new Error(`「${HISTORY_SHEET}」のヘッダーが新仕様と一致しません。`);
  const historyIds = new Set(historyRows.slice(1).map((row) => String(row[2] ?? "").trim()).filter(Boolean));
  const uniqueToAppend = new Map<string, string[]>();
  for (const item of eligible) {
    if (!historyIds.has(item.candidateId) && !uniqueToAppend.has(item.candidateId)) uniqueToAppend.set(item.candidateId, item.values);
  }
  const rowsToAppend = [...uniqueToAppend.values()].map(historyRowValues);
  console.log(JSON.stringify({
    mode: writeEnabled ? "write" : "preview",
    rejected: eligible.filter((item) => String(item.values[0] ?? "").trim() === "却下").length,
    adoptedAndReflected: eligible.filter((item) => String(item.values[0] ?? "").trim() === "採用").length,
    historyRowsToAppend: rowsToAppend.length,
    activeRowsToRemove: eligible.length
  }, null, 2));
  if (!writeEnabled || !eligible.length) {
    if (!writeEnabled) console.log("プレビューのみです。Sheetsへの書き込みは行っていません。");
    return;
  }

  const historySheetId = await ensureHistorySheet(spreadsheetId);
  await setListValidation(spreadsheetId, activeSheet.properties.sheetId, DECISIONS);
  await setListValidation(spreadsheetId, activeSheet.properties.sheetId, PROCESS_TYPES, 1);
  if (rowsToAppend.length) await appendValues(spreadsheetId, `'${HISTORY_SHEET}'!A:V`, rowsToAppend);
  const verifiedIds = await normalizeArchivedDateCells(spreadsheetId, historySheetId, eligible);
  const safeToRemove = eligible.filter((item) => verifiedIds.has(item.candidateId)).map((item) => item.rowNumber);
  if (safeToRemove.length !== eligible.length) {
    throw new Error("履歴への保存をすべて確認できませんでした。確認シートの行は削除していません。");
  }
  await deleteRows(spreadsheetId, activeSheet.properties.sheetId, safeToRemove);
  console.log(`候補履歴に保存し、候補確認から${safeToRemove.length}行を移しました。`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
