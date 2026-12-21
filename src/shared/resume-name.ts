/**
 * 简历显示名 / PDF 文件名的共用解析（main 与渲染层用同一套规则）。
 *
 * 简历名字默认取正文顶部信息表第一格里的姓名；取不到（仍是新建骨架的「姓名」占位）
 * 时回退「我的简历」。PDF 默认文件名 = 简历名 + 导出日期（本机时区 YYYY-MM-DD）。
 */

const PLACEHOLDER_NAMES = new Set([
  "姓名",
  "你的姓名",
  "名字",
  "待补充",
  "（待补充）",
  "简历",
  "个人简历",
  "主简历",
  "我的简历",
]);

/** 从简历正文顶部信息表第一格抽姓名；没有表时退回首行一级标题。取不到返回 null。 */
export function extractResumeName(markdown: string): string | null {
  const table = markdown.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  const tableBody = table?.[1] ?? null;
  if (tableBody !== null) {
    const firstCell = tableBody.match(/<tr[^>]*>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? "";
    if (firstCell !== "") {
      const strong = firstCell.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
      const raw = (strong?.[1] ?? firstCell)
        .replace(/<[^>]*>/g, " ")
        .replace(/[*_`#]/g, "")
        .replace(/\s+/g, " ")
        .replace(/^姓名\s*[:：]\s*/, "")
        .trim();
      if (raw !== "" && !PLACEHOLDER_NAMES.has(raw) && raw.length <= 32) return raw;
    }
  }
  const heading = markdown.match(/^\s*#\s+(.+?)\s*$/m)?.[1] ?? "";
  const rawHeading = heading
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^姓名\s*[:：]\s*/, "")
    .trim();
  if (rawHeading === "" || PLACEHOLDER_NAMES.has(rawHeading) || rawHeading.length > 32) {
    return null;
  }
  return rawHeading;
}

export function resumeDisplayName(markdown: string, fallback = "我的简历"): string {
  return extractResumeName(markdown) ?? fallback;
}

/** 本机时区日期戳 YYYY-MM-DD。 */
export function localDateStamp(date: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 默认 PDF 基名（不含 .pdf）：姓名 + 导出日期；版本视图额外带 -vN。 */
export function resumePdfBaseName(
  markdown: string,
  fallbackName: string,
  version: number | null = null,
  date: Date = new Date(),
): string {
  const name = extractResumeName(markdown) ?? fallbackName;
  const versionSuffix = version === null ? "" : `-v${version}`;
  return `${name}${versionSuffix}-${localDateStamp(date)}`;
}
