import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

import {
  appendValues,
  getSheets,
  getValues,
  getUnformattedValues,
  setDateTimeNumberFormat,
  updateValues
} from "./lib/google-sheets";

const CONFIRMATION_SHEET = "候補確認";
const MASTER_HEADERS = [
  "ID", "投稿祭名", "対象", "種別", "投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時",
  "詳細URL", "公式サイトURL", "主催", "主催アカウントURL", "削除フラグ", "メモ"
] as const;
const REVIEW_HEADERS = [
  "判断", "処理区分", "候補管理ID", ...MASTER_HEADERS,
  "情報源URL", "確認事項", "調査日時", "反映日時", "作成時マスタ値・変更差分"
];
const FESTIVAL_TYPES = new Set(["公式企画", "誕生祭・記念日", "ユーザー投稿祭"]);
const DATE_HEADERS = [
  "投稿期間開始日時", "投稿期間終了日時", "開催期間開始日時", "開催期間終了日時"
] as const;
const DATE_HEADER_SET: ReadonlySet<string> = new Set(DATE_HEADERS);

type MasterHeader = typeof MASTER_HEADERS[number];
type Master = { year: number; rowNumber: number; values: Record<MasterHeader, string> };
type Candidate = {
  rowNumber: number;
  raw: string[];
  candidateId: string;
  action: "新規追加" | "更新";
  year: number;
  targetId: string;
  masterValues: Record<MasterHeader, string>;
  writeMaster: boolean;
  alreadyApplied: boolean;
};
type PlanItem = { candidate?: Candidate; rowNumber: number; candidateId: string; name: string; result: string; reason?: string };

function cell(row: string[], index: number): string {
  return String(row[index] ?? "").trim();
}

function failDate(value: string, field: string): never {
  throw new Error(`${field}「${value}」をマスタ日時形式へ変換できません。`);
}

function buildDate(year: number, month: number, day: number, hour: number, minute: number, second: number, original: string, field: string): string {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day ||
    check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
  ) failDate(original, field);
  return `${String(year).padStart(4, "0")}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")} ${hour}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
}

function normalizeDate(value: string, field: string): string {
  const input = value.trim().replace(/^'/, "");
  if (!input) return "";

  const zoned = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/i);
  if (zoned) {
    const timestamp = Date.parse(input);
    if (!Number.isFinite(timestamp)) failDate(input, field);
    const jst = new Date(timestamp + 9 * 60 * 60 * 1000);
    return buildDate(jst.getUTCFullYear(), jst.getUTCMonth() + 1, jst.getUTCDate(), jst.getUTCHours(), jst.getUTCMinutes(), jst.getUTCSeconds(), input, field);
  }

  const local = input.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!local) failDate(input, field);
  const [, year, month, day, hour = field.endsWith("終了日時") ? "23" : "0", minute = field.endsWith("終了日時") ? "59" : "0", second = "0"] = local;
  return buildDate(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second), input, field);
}

function toSheetDateSerial(value: string, field: string): number | "" {
  const normalized = normalizeDate(value, field);
  if (!normalized) return "";
  const match = normalized.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`${field}「${value}」をシートの日付値に変換できません。`);
  const milliseconds = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
  return milliseconds / 86_400_000 + 25_569;
}

function toSheetRow(values: Record<MasterHeader, string>): unknown[] {
  return MASTER_HEADERS.map((header) => DATE_HEADER_SET.has(header)
    ? toSheetDateSerial(values[header], header)
    : values[header]);
}

function dateCellsAreNumbers(row: unknown[] | undefined, values: Record<MasterHeader, string>): boolean {
  return MASTER_HEADERS.every((header, index) => {
    if (!DATE_HEADER_SET.has(header)) return true;
    const value = row?.[index];
    return values[header] ? typeof value === "number" : value === undefined || value === "";
  });
}

function dateTime(value: string, field: string): number {
  const normalized = normalizeDate(value, field);
  if (!normalized) return Number.NaN;
  const match = normalized.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{1,2}):(\d{2}):(\d{2})$/)!;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

function normalizeComparable(header: MasterHeader, value: string): string {
  return DATE_HEADER_SET.has(header) ? normalizeDate(value, header) : value.trim();
}

function isDeleted(value: string): boolean {
  return ["1", "true", "yes", "有", "削除"].includes(value.trim().toLowerCase());
}

function parseMasterRows(year: number, rows: string[][]): Master[] {
  if (!rows.length || MASTER_HEADERS.some((header, index) => cell(rows[0], index) !== header)) {
    throw new Error(`${year}シートのA:Nヘッダーが想定する14列と一致しません。書き込みを中止します。`);
  }
  return rows.slice(1).flatMap((row, index) => {
    if (!row.some((value) => String(value ?? "").trim())) return [];
    const values = Object.fromEntries(MASTER_HEADERS.map((header, column) => [header, cell(row, column)])) as Record<MasterHeader, string>;
    return [{ year, rowNumber: index + 2, values }];
  });
}

function masterValuesFromCandidate(row: string[], year: number, action: "新規追加" | "更新", existing?: Record<MasterHeader, string>): Record<MasterHeader, string> {
  const values = Object.fromEntries(MASTER_HEADERS.map((header, index) => [header, cell(row, 3 + index)])) as Record<MasterHeader, string>;
  if (action === "更新" && existing) {
    for (const header of MASTER_HEADERS) {
      if (header !== "ID" && !values[header]) values[header] = existing[header];
    }
  }
  values["投稿祭名"] = values["投稿祭名"].normalize("NFKC").trim();
  if (!values["投稿祭名"]) throw new Error("投稿祭名が空欄です。");
  if (!FESTIVAL_TYPES.has(values["種別"])) throw new Error(`種別「${values["種別"] || "(空欄)"}」は使用できません。`);

  values["対象"] = values["対象"].split(/[，,]/).map((item) => item.trim()).filter(Boolean).join(", ");
  for (const header of MASTER_HEADERS) {
    if (DATE_HEADER_SET.has(header)) values[header] = normalizeDate(values[header], header);
  }
  if (values["投稿期間開始日時"] && values["投稿期間終了日時"] &&
    dateTime(values["投稿期間開始日時"], "投稿期間開始日時") > dateTime(values["投稿期間終了日時"], "投稿期間終了日時")) {
    throw new Error("投稿期間の終了日時が開始日時より前です。");
  }
  if (values["開催期間開始日時"] && values["開催期間終了日時"] &&
    dateTime(values["開催期間開始日時"], "開催期間開始日時") > dateTime(values["開催期間終了日時"], "開催期間終了日時")) {
    throw new Error("開催期間の終了日時が開始日時より前です。");
  }
  for (const header of ["詳細URL", "公式サイトURL", "主催アカウントURL"] as const) {
    if (!values[header]) continue;
    try {
      const url = new URL(values[header]);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    } catch {
      throw new Error(`${header}「${values[header]}」が有効なHTTP(S) URLではありません。`);
    }
  }
  if (isDeleted(values["削除フラグ"])) throw new Error("候補に削除フラグが指定されています。");

  if (action === "新規追加") {
    const startYear = values["投稿期間開始日時"].match(/^(\d{4})\//)?.[1];
    if (!startYear) throw new Error("新規候補には年を決める投稿期間開始日時が必要です。");
    if (Number(startYear) !== year) throw new Error(`投稿期間開始年 ${startYear} と対象シート ${year} が一致しません。`);
  } else {
    const startYear = values["投稿期間開始日時"].match(/^(\d{4})\//)?.[1];
    if (startYear && Number(startYear) !== year) throw new Error(`投稿期間開始年 ${startYear} が更新対象の年別シート ${year} と異なります。年をまたぐ変更は自動反映しません。`);
  }
  return values;
}

function readSnapshot(row: string[]): Partial<Record<MasterHeader, string>> | null {
  try {
    const value = JSON.parse(cell(row, 21)) as { master?: Record<string, unknown> | null };
    if (!value.master) return null;
    return Object.fromEntries(MASTER_HEADERS.map((header) => [header, String(value.master?.[header] ?? "")])) as Record<MasterHeader, string>;
  } catch {
    return null;
  }
}

function valuesEqual(left: Record<MasterHeader, string>, right: Record<MasterHeader, string>): boolean {
  return MASTER_HEADERS.every((header) => normalizeComparable(header, left[header]) === normalizeComparable(header, right[header]));
}

function getCandidateYear(row: string[], action: "新規追加" | "更新", target: Master | undefined): number {
  if (action === "更新") {
    if (!target) throw new Error("更新対象IDに一致するマスタ行がありません。");
    return target.year;
  }
  const year = cell(row, 7).match(/^(\d{4})[/-]/)?.[1];
  if (!year) throw new Error("投稿期間開始日時から対象年を決められません。");
  return Number(year);
}

function nextMasterId(year: number, masters: Master[], reservedIds: Set<string>): string {
  const pattern = new RegExp(`^${year}-(\\d+)$`);
  let highest = 0;
  for (const master of masters) {
    const sequence = master.values.ID.match(pattern)?.[1];
    if (sequence) highest = Math.max(highest, Number(sequence));
  }
  let sequence = highest + 1;
  let id = `${year}-${String(sequence).padStart(3, "0")}`;
  while (reservedIds.has(id)) {
    sequence += 1;
    id = `${year}-${String(sequence).padStart(3, "0")}`;
  }
  return id;
}

function buildPlan(row: string[], rowNumber: number, masters: Master[], sheets: Set<number>, reservedIds: Set<string>): PlanItem {
  const candidateId = cell(row, 2);
  const name = cell(row, 4);
  try {
    if (cell(row, 0) !== "採用") throw new Error("判断が「採用」ではありません。");
    if (!candidateId) throw new Error("候補管理IDが空欄です。");
    if (cell(row, 20)) throw new Error("反映日時が設定済みです。");
    const actionText = cell(row, 1);
    if (actionText !== "新規追加" && actionText !== "更新") throw new Error(`処理区分「${actionText || "(空欄)"}」は反映対象外です。`);
    const action = actionText as "新規追加" | "更新";
    const targetId = cell(row, 3);
    const targetRows = action === "更新" && targetId ? masters.filter((master) => master.values.ID === targetId) : [];
    if (action === "更新" && !targetId) throw new Error("更新候補のIDが空欄です。");
    if (action === "新規追加" && targetId && !new RegExp(`^${getCandidateYear(row, action, undefined)}-\\d{3,}$`).test(targetId)) {
      throw new Error(`新規候補の確定ID「${targetId}」は年＋連番形式ではありません。`);
    }
    if (targetId && targetRows.length !== 1) throw new Error(`マスタID「${targetId}」の行が${targetRows.length}件あり、一意に特定できません。`);
    const target = targetRows[0];
    if (target && isDeleted(target.values["削除フラグ"])) throw new Error(`マスタID「${targetId}」は削除フラグ付きです。`);
    const year = getCandidateYear(row, action, target);
    if (!sheets.has(year)) throw new Error(`${year}年シートがありません。`);
    const values = masterValuesFromCandidate(row, year, action, target?.values);
    const assignedId = action === "新規追加" ? (targetId || nextMasterId(year, masters, reservedIds)) : target?.values.ID;
    if (!assignedId) throw new Error("マスタIDを決められません。");
    values.ID = assignedId;
    if (action === "更新" && !target) throw new Error("更新対象を確認できません。");

    const sameIdRows = masters.filter((master) => master.values.ID === values.ID);
    if (action === "新規追加") reservedIds.add(values.ID);
    if (action === "新規追加" && sameIdRows.length > 1) throw new Error(`新規ID「${values.ID}」がマスタ内で重複しています。`);
    if (action === "新規追加" && sameIdRows.length === 1) {
      const same = valuesEqual(sameIdRows[0].values, values);
      if (!same) throw new Error(`新規ID「${values.ID}」が既存行にありますが、値が一致しません。上書きしません。`);
      return { candidate: { rowNumber, raw: row, candidateId, action, year, targetId: values.ID, masterValues: values, writeMaster: false, alreadyApplied: true }, rowNumber, candidateId, name, result: "マスタ値一致・反映日時のみ記録" };
    }

    let alreadyApplied = false;
    let writeMaster = true;
    if (action === "更新" && target) {
      if (valuesEqual(target.values, values)) {
        alreadyApplied = true;
        writeMaster = false;
      } else {
        const snapshot = readSnapshot(row);
        if (!snapshot || !valuesEqual(snapshot as Record<MasterHeader, string>, target.values)) {
          throw new Error("候補作成時のマスタ値と現在値が異なるか、更新スナップショットがありません。競合として停止します。");
        }
      }
    }
    return {
      candidate: { rowNumber, raw: row, candidateId, action, year, targetId: values.ID, masterValues: values, writeMaster, alreadyApplied },
      rowNumber, candidateId, name, result: alreadyApplied ? "マスタ値一致・反映日時のみ記録" : action
    };
  } catch (error) {
    return { rowNumber, candidateId, name, result: "要確認", reason: error instanceof Error ? error.message : String(error) };
  }
}

function formatRow(row: string[] | undefined, width: number): string[] {
  return Array.from({ length: width }, (_, index) => String(row?.[index] ?? "").trim());
}

async function main() {
  const writeEnabled = process.argv.slice(2).includes("--write");
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim();
  if (!spreadsheetId) throw new Error("GOOGLE_SHEETS_SPREADSHEET_ID が設定されていません。");

  const sheets = await getSheets(spreadsheetId);
  const confirmationSheet = sheets.find((sheet) => sheet.properties.title === CONFIRMATION_SHEET);
  if (!confirmationSheet) throw new Error(`「${CONFIRMATION_SHEET}」シートが見つかりません。`);
  const yearSheets = sheets.filter((sheet) => /^20\d{2}$/.test(sheet.properties.title));
  if (!yearSheets.length) throw new Error("年別マスタシートがありません。");
  const yearSheetIds = new Map(yearSheets.map((sheet) => [Number(sheet.properties.title), sheet.properties.sheetId]));

  const confirmationRows = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
  if (!confirmationRows.length || REVIEW_HEADERS.some((header, index) => cell(confirmationRows[0], index) !== header)) {
    throw new Error("候補確認シートのA:Vヘッダーが想定する22列と一致しません。書き込みを中止します。");
  }

  const masters: Master[] = [];
  for (const sheet of yearSheets) {
    const values = await getValues(spreadsheetId, `'${sheet.properties.title}'!A1:N`);
    masters.push(...parseMasterRows(Number(sheet.properties.title), values));
  }
  const duplicateMasterIds = new Set<string>();
  const masterIdCounts = new Map<string, number>();
  for (const master of masters) {
    if (master.values.ID) masterIdCounts.set(master.values.ID, (masterIdCounts.get(master.values.ID) ?? 0) + 1);
  }
  for (const [id, count] of masterIdCounts) if (count > 1) duplicateMasterIds.add(id);

  const candidateRows = confirmationRows.slice(1).flatMap((row, index) => {
    if (cell(row, 0) !== "採用" || cell(row, 20)) return [];
    return [{ row: formatRow(row, REVIEW_HEADERS.length), rowNumber: index + 2 }];
  });
  const candidateIdCounts = new Map<string, number>();
  for (const { row } of candidateRows) {
    const id = cell(row, 2);
    if (id) candidateIdCounts.set(id, (candidateIdCounts.get(id) ?? 0) + 1);
  }
  const spreadsheetIds = new Set(yearSheets.map((sheet) => Number(sheet.properties.title)));
  const reservedIds = new Set(masters.map((master) => master.values.ID).filter(Boolean));
  for (const { row } of candidateRows) {
    if (cell(row, 1) === "新規追加" && cell(row, 3)) reservedIds.add(cell(row, 3));
  }
  const plan = candidateRows.map(({ row, rowNumber }) => buildPlan(row, rowNumber, masters, spreadsheetIds, reservedIds));
  for (const item of plan) {
    if (item.candidate && duplicateMasterIds.has(item.candidate.targetId)) {
      const duplicateId = item.candidate.targetId;
      item.candidate = undefined;
      item.result = "要確認";
      item.reason = `マスタID「${duplicateId}」が重複しています。`;
    }
    if (item.candidate && candidateIdCounts.get(item.candidate.candidateId) !== 1) {
      item.candidate = undefined;
      item.result = "要確認";
      item.reason = "候補確認内で候補管理IDが重複しています。";
    }
  }

  console.log(JSON.stringify({
    mode: writeEnabled ? "write" : "preview",
    adoptedUnreflected: candidateRows.length,
    ready: plan.filter((item) => item.candidate).length,
    blocked: plan.filter((item) => !item.candidate).length,
    items: plan.map(({ rowNumber, candidateId, name, result, reason, candidate }) => ({
      rowNumber,
      candidateId,
      name,
      result,
      masterId: candidate?.targetId ?? null,
      dates: candidate ? Object.fromEntries(DATE_HEADERS.map((header) => [header, candidate.masterValues[header]])) : undefined,
      reason
    }))
  }, null, 2));
  if (!writeEnabled) {
    console.log("プレビューのみです。Sheetsへの書き込みは行っていません。--write で反映します。");
    return;
  }

  let reflected = 0;
  let failed = 0;
  for (const item of plan) {
    const candidate = item.candidate;
    if (!candidate) continue;
    try {
      const latestReview = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!A1:V`);
      const matchingReviewRows = latestReview.slice(1).flatMap((row, index) => cell(row, 2) === candidate.candidateId
        ? [{ row: formatRow(row, REVIEW_HEADERS.length), rowNumber: index + 2 }]
        : []);
      if (matchingReviewRows.length !== 1) throw new Error("候補管理IDが候補確認シートで一意に見つかりません。");
      const latest = matchingReviewRows[0];
      if (latest.row.some((value, index) => value !== candidate.raw[index])) throw new Error("プレビュー後に候補行が変更されました。再プレビューしてください。");

      const latestMasterValues = await getValues(spreadsheetId, `'${candidate.year}'!A1:N`);
      const currentMasters = parseMasterRows(candidate.year, latestMasterValues);
      const currentMatches = currentMasters.filter((master) => master.values.ID === candidate.targetId);
      if (candidate.action === "新規追加" && currentMatches.length &&
        (currentMatches.length !== 1 || !valuesEqual(currentMatches[0].values, candidate.masterValues))) {
        throw new Error("新規IDがプレビュー後にマスタで使用されました。ID保存前に停止しました。再プレビューしてください。");
      }
      if (candidate.action === "新規追加" && !cell(latest.row, 3)) {
        await updateValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!D${latest.rowNumber}`, [[candidate.targetId]]);
        const confirmedId = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!D${latest.rowNumber}`);
        if (cell(confirmedId[0] ?? [], 0) !== candidate.targetId) throw new Error("新規マスタIDを候補確認シートへ保存できませんでした。マスタにはまだ書き込んでいません。");
      }

      const unformattedMasterValues = await getUnformattedValues(spreadsheetId, `'${candidate.year}'!A1:N`);
      const currentRaw = currentMatches[0] ? unformattedMasterValues[currentMatches[0].rowNumber - 1] : undefined;
      let shouldWriteMaster = candidate.writeMaster;
      let updateRowNumber: number | undefined;
      if (candidate.action === "更新") {
        if (currentMatches.length !== 1 || isDeleted(currentMatches[0].values["削除フラグ"])) {
          throw new Error("更新対象IDの行がなくなったか、削除フラグが付いています。");
        }
        if (valuesEqual(currentMatches[0].values, candidate.masterValues)) {
          shouldWriteMaster = !dateCellsAreNumbers(currentRaw, candidate.masterValues);
          if (shouldWriteMaster) updateRowNumber = currentMatches[0].rowNumber;
        } else if (shouldWriteMaster) {
          const snapshot = readSnapshot(latest.row);
          if (!snapshot || !valuesEqual(snapshot as Record<MasterHeader, string>, currentMatches[0].values)) {
            throw new Error("マスタが候補作成後に変更されました。競合として停止します。");
          }
          updateRowNumber = currentMatches[0].rowNumber;
        }
      } else if (currentMatches.length) {
        if (!valuesEqual(currentMatches[0].values, candidate.masterValues)) {
          throw new Error("新規IDが既存マスタにあり、候補値と一致しません。重複登録・上書きしません。");
        }
        shouldWriteMaster = !dateCellsAreNumbers(currentRaw, candidate.masterValues);
        if (shouldWriteMaster) updateRowNumber = currentMatches[0].rowNumber;
      }

      if (shouldWriteMaster) {
        const values = toSheetRow(candidate.masterValues);
        if (candidate.action === "新規追加" && !currentMatches.length) {
          await appendValues(spreadsheetId, `'${candidate.year}'!A:N`, [values]);
          const appendedRows = parseMasterRows(candidate.year, await getValues(spreadsheetId, `'${candidate.year}'!A1:N`))
            .filter((master) => master.values.ID === candidate.targetId);
          if (appendedRows.length !== 1) throw new Error("追加したマスタ行をIDで一意に確認できません。反映日時は未記録です。");
          updateRowNumber = appendedRows[0].rowNumber;
        } else {
          if (!updateRowNumber) throw new Error("更新するマスタ行を特定できません。");
          await updateValues(spreadsheetId, `'${candidate.year}'!A${updateRowNumber}:N${updateRowNumber}`, [values]);
        }
        const sheetId = yearSheetIds.get(candidate.year);
        if (sheetId === undefined || !updateRowNumber) throw new Error("マスタシートの書式設定対象を特定できません。");
        await setDateTimeNumberFormat(spreadsheetId, sheetId, updateRowNumber);
      }

      const verifyRows = await getValues(spreadsheetId, `'${candidate.year}'!A1:N`);
      const verified = parseMasterRows(candidate.year, verifyRows).filter((master) => master.values.ID === candidate.targetId);
      const verifyRawRows = await getUnformattedValues(spreadsheetId, `'${candidate.year}'!A1:N`);
      if (verified.length !== 1 || !valuesEqual(verified[0].values, candidate.masterValues) ||
        !dateCellsAreNumbers(verifyRawRows[verified[0]?.rowNumber - 1], candidate.masterValues)) {
        throw new Error("マスタへの書き込み後、ID・14列の値・日時セル型を読み戻し確認できませんでした。「反映日時」は未記録です。");
      }
      const reflectedAt = new Date().toISOString();
      await updateValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!U${latest.rowNumber}`, [[reflectedAt]]);
      const verifiedReview = await getValues(spreadsheetId, `'${CONFIRMATION_SHEET}'!U${latest.rowNumber}`);
      if (cell(verifiedReview[0] ?? [], 0) !== reflectedAt) throw new Error("マスタ反映後の「反映日時」を読み戻し確認できませんでした。");
      reflected += 1;
      console.log(`反映確認: ${candidate.candidateId} → ${candidate.targetId}`);
    } catch (error) {
      failed += 1;
      console.error(`反映失敗: ${candidate.candidateId} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  console.log(JSON.stringify({ reflected, failed }, null, 2));
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
