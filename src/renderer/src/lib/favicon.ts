/** 站点图标伪协议：由 main 注册并抓取（见 src/main/services/favicon.ts）。 */
export const FAVICON_SCHEME = "goodjob-favicon";

/**
 * 链接地址 → 站点图标的 `<img src>`（浏览器标签页上那枚小图标）。
 * 只有 http(s) 链接才有站点；锚点、mailto、相对路径返回 null。
 */
export function faviconUrl(href: string | null | undefined): string | null {
  if (href === null || href === undefined || href.trim() === "") return null;
  try {
    const url = new URL(href.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.host === "") return null;
    return `${FAVICON_SCHEME}://${url.host}/`;
  } catch {
    return null;
  }
}
