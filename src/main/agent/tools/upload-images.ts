import type { AgentDeps } from "../deps";

/**
 * 正文里 `upload/<文件名>` 的图片 → data URL，供导出排版用（PDF 的导出路由与
 * Word 的 ImageRun 都从这里取）。读不到的图片直接跳过（导出照常，只是缺那张图），
 * 与界面导出的行为一致。
 */
export function uploadImageUrls(
  deps: AgentDeps,
  markdown: string,
): Record<string, string> | undefined {
  const names = new Set<string>();
  for (const match of markdown.matchAll(/upload\/([^\s)"'<>]+)/g)) {
    const name = match[1];
    if (name !== undefined && name !== "") names.add(name);
  }
  if (names.size === 0) return undefined;
  const urls: Record<string, string> = {};
  for (const name of names) {
    const url = deps.resumes.readPhotoDataUrl(`upload/${name}`);
    if (url !== null) urls[`upload/${name}`] = url;
  }
  return Object.keys(urls).length > 0 ? urls : undefined;
}
