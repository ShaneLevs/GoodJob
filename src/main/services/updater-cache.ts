/**
 * 在线更新缓存清理。
 *
 * electron-updater 把安装包留在系统缓存目录（macOS `~/Library/Caches/<app>-updater`），
 * 安装完成后不会自己删。下载完成时这里在缓存根目录写一条版本标记；下次启动时若当前
 * 版本与标记一致，说明更新已经装上，就把整个缓存目录清掉。标记版本与当前版本不一致
 * 说明更新还没安装（比如异常退出），此时必须保留 pending 里的安装包。
 */
import fs from "node:fs/promises";
import path from "node:path";

export const UPDATE_MARKER_FILE = "downloaded-update.json";

export function sanitizeUpdaterCacheDirName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "" || value === "." || value === "..") return null;
  if (value.includes("/") || value.includes("\\") || path.basename(value) !== value) return null;
  return value;
}

/** 从 electron-builder 写进 app-update.yml 的配置里取 updaterCacheDirName。 */
export function parseUpdaterCacheDirName(configText: string): string | null {
  const match = /^updaterCacheDirName:[ \t]*(.*?)[ \t]*\r?$/m.exec(configText);
  if (match === null) return null;
  let value = match[1] ?? "";
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1);
  }
  return sanitizeUpdaterCacheDirName(value);
}

/** 下载完成时记录标记，供下次启动判断这次更新是否已经安装。 */
export async function recordDownloadedUpdate(cacheDir: string, version: string): Promise<void> {
  if (version === "") return;
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(
    path.join(cacheDir, UPDATE_MARKER_FILE),
    JSON.stringify({ version }),
    { encoding: "utf8", mode: 0o600 },
  );
}

/**
 * 当前版本等于已下载标记的版本时清理整个更新缓存目录。
 * 返回是否真的删除了目录（没有标记 / 标记版本不符 / 文件损坏都返回 false）。
 */
export async function cleanupInstalledUpdaterCache({
  cacheDir,
  appVersion,
}: {
  cacheDir: string;
  appVersion: string;
}): Promise<boolean> {
  if (appVersion === "") return false;
  let marker: unknown;
  try {
    marker = JSON.parse(await fs.readFile(path.join(cacheDir, UPDATE_MARKER_FILE), "utf8"));
  } catch {
    return false;
  }
  const version = (marker as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || version !== appVersion) return false;
  await fs.rm(cacheDir, { recursive: true, force: true });
  return true;
}
