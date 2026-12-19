import { session, shell, type BrowserWindow } from "electron";

const DEV_CSP = [
  "default-src 'self'",
  // Vite dev server injects an inline react-refresh preamble and evals modules.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  // 链接前的站点图标走 main 的伪协议（见 services/favicon.ts），不直连外网。
  // 地图底图（高德瓦片）直接走 <img>，需要放行 autonavi 域名。
  "img-src 'self' data: blob: goodjob-favicon: https://*.autonavi.com",
  "font-src 'self' data:",
  // pdfjs 的 inline worker 是 blob:（PDF 导出弹层的分页预览）。
  "worker-src 'self' blob:",
  "connect-src 'self' http://127.0.0.1:1420 ws://127.0.0.1:1420",
].join("; ");

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Radix 的浮层靠 inline style 定位，Tailwind 产物则是同源样式表。
  "style-src 'self' 'unsafe-inline'",
  // 地图底图（高德瓦片）直接走 <img>，需要放行 autonavi 域名。
  "img-src 'self' data: blob: goodjob-favicon: https://*.autonavi.com",
  "font-src 'self' data:",
  // pdfjs 的 inline worker 是 blob:（PDF 导出弹层的分页预览）。
  "worker-src 'self' blob:",
  "connect-src 'self'",
].join("; ");

/** Locks down the app's own UI session. */
export function hardenRendererSession(isDev: boolean): void {
  const uiSession = session.defaultSession;

  uiSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [isDev ? DEV_CSP : PROD_CSP],
      },
    });
  });

  // The UI needs no device permissions at all；唯一例外是用户点击复制按钮时的
  // 剪贴板写入（消息 / 代码块 / 表格复制都走 navigator.clipboard），
  // 读剪贴板与其它设备权限继续全拒。
  const allowPermission = (permission: string): boolean =>
    permission === "clipboard-sanitized-write";
  uiSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowPermission(permission)),
  );
  uiSession.setPermissionCheckHandler((_contents, permission) =>
    allowPermission(permission),
  );
}

/** Applied to the app window only. */
export function hardenRendererWindow(win: BrowserWindow): void {
  const contents = win.webContents;

  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    console.warn("[security] blocked renderer navigation to", url);
  });

  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function isAppUrl(url: string): boolean {
  return url.startsWith("file://") || url.startsWith("http://127.0.0.1:1420");
}
