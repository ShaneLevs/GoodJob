/**
 * 把 Markdown / 文档里的普通网页链接交给系统默认浏览器。
 * 只放行 http(s)：相对路径、锚点、mailto 等其它协议不经过 openExternal
 * （main 也会拒绝），返回 false 让调用方自行决定是否吞掉这次点击。
 */
export function openExternalLink(href: string | null | undefined): boolean {
  if (href == null) return false;
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  // ExportRoute（PDF 排版路由）故意不挂 preload，那里没有 window.goodjob。
  void window.goodjob?.app.openExternal(url.toString()).catch(() => {});
  return true;
}
