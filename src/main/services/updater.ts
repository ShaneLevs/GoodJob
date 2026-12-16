import { app } from "electron";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// electron-updater 是 CommonJS 包，ESM 产物里拿不到具名导出，走 default。
import electronUpdater, { type ProgressInfo, type UpdateInfo } from "electron-updater";

import {
  APP_RELEASES_URL,
  type UpdatePhase,
  type UpdateState,
} from "@shared/types";

import { log } from "../logging/service";
import type { PreferencesStore } from "../stores/preferences";
import {
  cleanupInstalledUpdaterCache,
  parseUpdaterCacheDirName,
  recordDownloadedUpdate,
  sanitizeUpdaterCacheDirName,
} from "./updater-cache";

const { autoUpdater } = electronUpdater;

/** 与 electron-updater 的 getAppCacheDir 一致：系统缓存根目录。 */
function updaterCacheBaseDir(): string {
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches");
  }
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
}

async function updaterCacheDir(): Promise<string | null> {
  let dirName: string | null = null;
  try {
    const config = await fs.readFile(path.join(process.resourcesPath, "app-update.yml"), "utf8");
    dirName = parseUpdaterCacheDirName(config);
  } catch {
    // 缺少 app-update.yml 时退回 electron-builder 的默认命名。
  }
  dirName ??= sanitizeUpdaterCacheDirName(`${app.getName().toLowerCase()}-updater`);
  if (dirName === null) return null;
  return path.join(updaterCacheBaseDir(), dirName);
}

async function markUpdateDownloaded(version: string): Promise<void> {
  const cacheDir = await updaterCacheDir();
  if (cacheDir === null) return;
  await recordDownloadedUpdate(cacheDir, version);
}

async function cleanupInstalledUpdateCache(): Promise<void> {
  const cacheDir = await updaterCacheDir();
  if (cacheDir === null) return;
  const cleaned = await cleanupInstalledUpdaterCache({
    cacheDir,
    appVersion: app.getVersion(),
  });
  if (cleaned) log("app", "update:cache-cleaned", { version: app.getVersion() });
}

/** 启动后先缓一会儿再查，别和首屏加载、模型探测抢带宽。 */
const AUTO_CHECK_DELAY_MS = 15_000;
/** 应用长时间开着时，每 6 小时再查一次。 */
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** 单次检查的上限：GitHub 偶尔会挂住连接，不能让「检查中」永远转下去。 */
const CHECK_TIMEOUT_MS = 30_000;
/**
 * 发起安装后多久强制退出。用户已经确认过「会中断所有任务」，这里只需要给 ShipIt
 * 一点时间把安装进程拉起来，之后就不必等优雅退出——它被拦或卡住时 ShipIt 会一直空等。
 */
const INSTALL_FORCE_EXIT_MS = 1_500;

interface UpdateServiceOptions {
  preferences: PreferencesStore;
  /** 状态变化推给渲染层；窗口未就绪时由调用方的 getState 补齐。 */
  send: (state: UpdateState) => void;
  /**
   * 重启安装前调用：托盘模式下关窗只是隐藏，窗口的 close 拦截会让
   * `autoUpdater.quitAndInstall()` 的退出流程卡住，必须先把「正在真正退出」标记上。
   */
  onBeforeInstall?: () => void;
}

/**
 * 自动更新（GitHub Releases）。
 *
 * - 检查 / 下载 / 安装全交给 electron-updater；发布元数据由 electron-builder
 *   打进产物的 `app-update.yml`（仓库见 electron-builder.yml 的 publish）。
 * - 检查到新版本后默认自动下载，退出应用时自动安装（autoInstallOnAppQuit）；
 *   「关于」页也提供立即重启安装的入口。
 * - 开发模式（`app.isPackaged === false`）没有 app-update.yml，状态固定 unsupported。
 */
export class UpdateService {
  private readonly preferences: PreferencesStore;
  private readonly send: (state: UpdateState) => void;
  private readonly onBeforeInstall: (() => void) | undefined;

  private state: UpdateState;
  private started = false;
  /** 已经在走退出安装：挡掉重复点击（QuitAndInstall 第二次调用不会再执行）。 */
  private installing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor({ preferences, send, onBeforeInstall }: UpdateServiceOptions) {
    this.preferences = preferences;
    this.send = send;
    this.onBeforeInstall = onBeforeInstall;

    this.state = {
      phase: app.isPackaged ? "idle" : "unsupported",
      currentVersion: app.getVersion(),
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: null,
      progress: null,
      error: null,
      checkedAt: null,
      autoCheck: preferences.updates.autoCheck,
      prerelease: preferences.updates.prerelease,
      supported: app.isPackaged,
    };

    if (!app.isPackaged) return;

    // 下载随检查自动开始；装有更新时退出即安装，用户也可以在「关于」页手动重启。
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.autoRunAppAfterInstall = true;
    // 显式按偏好赋值：覆盖 electron-updater 在 Beta 版本号上的自动推断，
    // 关闭开关后即使当前装的是 Beta 也只会等正式版。
    autoUpdater.allowPrerelease = preferences.updates.prerelease;

    autoUpdater.on("checking-for-update", () => {
      this.patch({ phase: "checking", error: null, progress: null });
    });
    autoUpdater.on("update-available", (info: UpdateInfo) => {
      this.applyUpdateInfo(info, autoUpdater.autoDownload ? "downloading" : "available");
    });
    autoUpdater.on("update-not-available", (info: UpdateInfo) => {
      this.patch({
        phase: "up-to-date",
        latestVersion: info.version,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        progress: null,
        error: null,
        checkedAt: new Date().toISOString(),
      });
    });
    autoUpdater.on("download-progress", (progress: ProgressInfo) => {
      this.patch({
        phase: "downloading",
        progress: Math.max(0, Math.min(100, Math.round(progress.percent))),
        error: null,
      });
    });
    autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      this.applyUpdateInfo(info, "downloaded");
      this.patch({ progress: 100, error: null });
      // 记下已下载版本：下次启动若是这个版本，说明更新装好了，启动时清理安装包缓存。
      void markUpdateDownloaded(info.version).catch((cause: unknown) => {
        log("app", "update:cache-marker-failed", {
          level: "warn",
          error: cause instanceof Error ? cause.message : String(cause),
        });
      });
    });
    autoUpdater.on("error", (cause: Error) => {
      this.fail(cause);
    });
  }

  /** 应用启动后调用一次：按偏好安排自动检查（只生效一次）。 */
  start(): void {
    if (!this.state.supported || this.started) return;
    this.started = true;
    // 上一次更新若已安装，清掉 electron-updater 留在系统缓存里的安装包。
    void cleanupInstalledUpdateCache().catch((cause: unknown) => {
      log("app", "update:cache-cleanup-failed", {
        level: "warn",
        error: cause instanceof Error ? cause.message : String(cause),
      });
    });
    this.scheduleIfEnabled(AUTO_CHECK_DELAY_MS);
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  async check(): Promise<UpdateState> {
    if (!this.state.supported) return this.getState();
    // 正在跑 / 已经拿到更新时不再叠加请求。
    if (
      this.state.phase === "checking" ||
      this.state.phase === "downloading" ||
      this.state.phase === "downloaded"
    ) {
      return this.getState();
    }

    this.patch({ phase: "checking", error: null, progress: null });
    try {
      await withTimeout(
        autoUpdater.checkForUpdates(),
        CHECK_TIMEOUT_MS,
        "检查更新超时，请稍后重试。",
      );
    } catch (cause) {
      this.fail(cause);
    }
    return this.getState();
  }

  /** 自动下载关掉时（或事件没触发）的显式下载入口。 */
  async download(): Promise<UpdateState> {
    if (!this.state.supported || this.state.phase !== "available") return this.getState();
    this.patch({ phase: "downloading", progress: 0, error: null });
    try {
      await autoUpdater.downloadUpdate();
    } catch (cause) {
      this.fail(cause);
    }
    return this.getState();
  }

  /**
   * 退出并安装已下载的更新（只在 update-downloaded 之后有效）。
   *
   * 这里唯一的硬要求是「让进程真的退出」：ShipIt 启动后会一直等旧进程消失，等不到就
   * 既不替换也不重启——用户看到的就是「窗口没了、程序还在、也没重新打开」。托盘模式下
   * 窗口的 close 会被拦成 hide，退出链路上任何一环卡住都会把这个等待无限拉长，所以除了
   * 先解掉拦截，还要挂一个强退兜底。
   */
  install(): void {
    if (!this.state.supported || this.state.phase !== "downloaded") {
      log("app", "update:install-skipped", { level: "warn", phase: this.state.phase });
      return;
    }
    if (this.installing) return;
    this.installing = true;
    log("app", "update:install-requested", { version: this.state.latestVersion });

    // 先解除关闭窗口的拦截，否则托盘模式下窗口只会被 hide，安装器等不到应用退出。
    this.onBeforeInstall?.();
    setImmediate(() => {
      log("app", "update:quit-sent");
      autoUpdater.quitAndInstall(false, true);
    });
    // 兜底：优雅退出没走通时自己收尾，不等用户去活动监视器里杀进程。
    setTimeout(() => {
      log("app", "update:force-exit", { level: "warn" });
      app.exit(0);
    }, INSTALL_FORCE_EXIT_MS).unref?.();
  }

  setAutoCheck(enabled: boolean): UpdateState {
    this.preferences.saveUpdates({ autoCheck: enabled });
    this.patch({ autoCheck: enabled });
    this.clearTimer();
    if (enabled) this.scheduleIfEnabled(AUTO_CHECK_DELAY_MS);
    return this.getState();
  }

  setPrerelease(enabled: boolean): UpdateState {
    const saved = this.preferences.saveUpdates({ prerelease: enabled });
    this.patch({ prerelease: saved.prerelease });
    if (this.state.supported) {
      autoUpdater.allowPrerelease = saved.prerelease;
      if (shouldCheckAfterPrereleaseChange(saved.prerelease, this.state)) {
        // 用户主动打开开关要立刻看到结果，即使 autoCheck 关着也查这一次；
        // 不碰 autoCheck 本身。check() 自带 checking/downloading/downloaded 并发保护。
        void this.check();
      }
    }
    return this.getState();
  }

  private scheduleIfEnabled(delay: number): void {
    this.clearTimer();
    if (!this.state.supported || !this.state.autoCheck) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check().finally(() => {
        this.scheduleIfEnabled(AUTO_CHECK_INTERVAL_MS);
      });
    }, delay);
    // 定时器不该单独撑住应用退出。
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private applyUpdateInfo(info: UpdateInfo, phase: UpdatePhase): void {
    this.patch({
      phase,
      latestVersion: info.version,
      releaseName: info.releaseName?.trim() || `v${info.version}`,
      releaseNotes: releaseNotesText(info),
      releaseUrl: releaseUrlFor(info.version),
      checkedAt: new Date().toISOString(),
      error: null,
      progress: phase === "downloaded" ? 100 : phase === "downloading" ? 0 : null,
    });
  }

  private fail(cause: unknown): void {
    const message = cause instanceof Error ? cause.message : String(cause);
    this.patch({
      phase: "error",
      error: friendlyError(message),
      progress: null,
      checkedAt: new Date().toISOString(),
    });
  }

  private patch(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.send(this.getState());
  }
}

/** 版本号带预发布分量（semver 里第一个 `-` 之后是预发布标识）。 */
export function isPrereleaseVersion(version: string | null): boolean {
  return version !== null && version.includes("-");
}

/**
 * 切换预览版开关后是否需要主动检查一次：
 * - 正在检查 / 下载 / 已下载时不动状态机（与 check() 的并发保护一致）；
 * - 打开时总是查一次（用户主动要）；
 * - 关闭时只有当前展示的版本号是预览版才重查，避免界面停留在 Beta 上。
 */
export function shouldCheckAfterPrereleaseChange(
  enabled: boolean,
  state: Pick<UpdateState, "supported" | "phase" | "latestVersion">,
): boolean {
  if (!state.supported) return false;
  if (
    state.phase === "checking" ||
    state.phase === "downloading" ||
    state.phase === "downloaded"
  ) {
    return false;
  }
  if (enabled) return true;
  return isPrereleaseVersion(state.latestVersion);
}

/** 给上游 Promise 套一个超时；上游请求可能仍会继续，但 UI 不会卡在 checking。 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function releaseUrlFor(version: string): string {
  const tag = version.startsWith("v") ? version : `v${version}`;
  return `${APP_RELEASES_URL}/tag/${tag}`;
}

/** electron-updater 的 releaseNotes 可能是字符串或按版本的数组；统一成纯文本。 */
function releaseNotesText(info: UpdateInfo): string | null {
  const notes = info.releaseNotes;
  if (typeof notes === "string") return cleanNotes(notes);
  if (Array.isArray(notes)) {
    const joined = notes
      .map((item) => (item.note === null || item.note === undefined ? "" : item.note))
      .filter((note) => note.trim() !== "")
      .join("\n\n");
    return cleanNotes(joined);
  }
  return null;
}

function cleanNotes(value: string): string | null {
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h[1-6]|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text === "" ? null : text;
}

/** 把 electron-updater / HTTP 的错误翻成人能看懂的一句话。 */
function friendlyError(message: string): string {
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(message)) {
    return "连接 GitHub 失败，请检查网络后重试。";
  }
  if (/超时/.test(message)) {
    return message;
  }
  if (/\b(502|503|504)\b/.test(message)) {
    return "GitHub 暂时不可用，请稍后重试。";
  }
  if (/\b404\b/.test(message)) {
    return "读取不到发布信息：仓库需要保持公开，Release 里也要有 latest-mac.yml。";
  }
  if (/code signature|code signing|code failed to satisfy/i.test(message)) {
    return "更新包的签名与当前安装的版本对不上，macOS 拒绝了自动安装。请到 GitHub Releases 下载最新安装包覆盖安装一次，之后的版本就能自动更新了。";
  }
  if (/app-update\.yml|APPIMAGE env/i.test(message)) {
    return "当前运行方式不支持自动更新（开发模式或未打包产物）。";
  }
  return message;
}
