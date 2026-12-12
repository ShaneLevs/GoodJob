import ExcelJS from "exceljs";

import { EXPORT_MAX_ROWS, type ExportColumn } from "@shared/types";

import { cellText, inferColumns } from "./csv";

/**
 * Excel 生成（`.xlsx`）。
 *
 * 用 `exceljs` 直接写 OOXML：表头加粗、冻结首行、自动筛选、按内容估列宽。
 * 字符串单元格照样过公式注入防护（`= + - @` 前缀单引号），因为导出内容
 * 常常来自网页 / 用户输入，Excel 会把它当公式执行。
 */
export async function buildXlsx(
  title: string,
  columns: ExportColumn[],
  rows: Record<string, unknown>[],
): Promise<Buffer> {
  if (rows.length > EXPORT_MAX_ROWS) {
    throw new Error(`表格有 ${rows.length} 行，超过 ${EXPORT_MAX_ROWS} 行上限，请拆成多份导出。`);
  }
  const cols = columns.length > 0 ? columns : inferColumns(rows);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "GoodJob";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(sheetName(title), {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  sheet.columns = cols.map((column) => ({
    header: column.label,
    key: column.key,
    width: column.width ?? estimateWidth(column.label, rows, column.key),
  }));
  for (const row of rows) {
    const record: Record<string, unknown> = {};
    for (const column of cols) {
      const value = row[column.key];
      record[column.key] = typeof value === "string" ? guardFormula(value) : value ?? null;
    }
    sheet.addRow(record);
  }

  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFEFEFEF" },
  };
  header.alignment = { vertical: "middle" };

  if (cols.length > 1) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: cols.length },
    };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

/** 以 `= + - @` 开头的字符串强制当文本。 */
function guardFormula(value: string): string {
  return /^[=+\-@\t]/.test(value) ? `'${value}` : value;
}

/** 列宽：表头与最长内容的字符数（中文按 2 个字符估），夹在 8–60 之间。 */
function estimateWidth(label: string, rows: Record<string, unknown>[], key: string): number {
  let widest = displayWidth(label);
  for (const row of rows) {
    const width = displayWidth(cellText(row[key]));
    if (width > widest) widest = width;
  }
  return Math.min(60, Math.max(8, widest + 2));
}

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(char)
      ? 2
      : 1;
  }
  return width;
}

/** 工作表名：Excel 限制 31 字符且不允许 `[]:*?/\`。 */
function sheetName(title: string): string {
  const cleaned = title.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim();
  const name = cleaned === "" ? "导出" : cleaned;
  return name.length > 31 ? name.slice(0, 31) : name;
}
