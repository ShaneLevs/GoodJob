import type { ExportColumn } from "@shared/types";

/**
 * CSV 生成（从岗位表导出提取出来，所有导出共用一份）。
 *
 * **公式注入**：单元格以 `= + - @` 开头时 Excel 会当公式跑。所有字符串先过
 * `csvSafe`（前缀单引号），导出内容经常来自网页 / 用户输入，必须走它。
 *
 * 生成物带 UTF-8 BOM：Excel 在中文 Windows 上才会按 UTF-8 识别。
 */
export function buildCsv(
  columns: ExportColumn[],
  rows: Record<string, unknown>[],
): string {
  const cols = columns.length > 0 ? columns : inferColumns(rows);
  const lines = [cols.map((column) => csvSafe(column.label)).join(",")];
  for (const row of rows) {
    lines.push(cols.map((column) => csvSafe(cellText(row[column.key]))).join(","));
  }
  // 结尾补换行：Excel 与多数工具都接受，追加行时也不用改上一行。
  return `\ufeff${lines.join("\r\n")}\r\n`;
}

/** 没有给列定义时，按出现顺序取所有行字段的并集。 */
export function inferColumns(rows: Record<string, unknown>[]): ExportColumn[] {
  const seen = new Set<string>();
  const columns: ExportColumn[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      columns.push({ key, label: key });
    }
  }
  return columns;
}

/**
 * 单个 CSV 单元格的安全化：
 * - 以 `= + - @` 开头（Excel 公式触发符）或制表符开头 → 前缀单引号，强制当文本；
 * - 含逗号 / 双引号 / 换行 → 双引号包裹，内部双引号翻倍。
 */
export function csvSafe(value: string): string {
  const text = value.replace(/\r\n?/g, "\n");
  const guarded = /^[=+\-@\t]/.test(text) ? `'${text}` : text;
  if (/[",\n]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
  return guarded;
}

/** 任意单元格值 → 文本；对象 / 数组用 JSON，避免 `[object Object]`。 */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
