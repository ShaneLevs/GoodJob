import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

import { app, BrowserWindow, Menu, nativeImage } from "electron";

import { createAppContext, type AppContext } from "./app/context";
import { hardenRendererSession } from "./app/security";
import { TrayController } from "./app/tray";
import { createMainWindow } from "./app/window";
import { LiveAssistOverlay } from "./app/overlay";
import { registerIpc } from "./ipc";
import { log } from "./logging/service";
import { installFaviconProtocol, registerFaviconScheme } from "./services/favicon";
import { flushUsageStats } from "./services/usage-stats";

// 托盘图标：resources/ 走 asarUnpack，dev 下从仓库根找。
import trayTemplateIcon from "../../resources/tray/trayTemplate.png?asset";
import trayIcon from "../../resources/tray/tray.png?asset";

const here = path.dirname(fileURLToPath(import.meta.url));

const isDev = !app.isPackaged;
const rendererDevUrl = process.env.ELECTRON_RENDERER_URL;
const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";

// Windows 系统通知（任务完成 / 需要审批）需要 AppUserModelID 才能挂到应用上。
// 与 electron-builder.yml 的 appId 保持一致。
if (isWindows) app.setAppUserModelId("com.goodjob.desktop");

// 链接前的站点图标伪协议：必须在 app ready 之前登记（standard + secure）。
registerFaviconScheme();

// Test/dev isolation. Relocating userData gives the instance its own single-instance
// lock and Chromium profile, so a test run never fights with the real app.
const instanceHome = process.env.GOODJOB_HOME;
if (instanceHome !== undefined && instanceHome.trim() !== "") {
  app.setPath("userData", path.join(instanceHome, "electron-profile"));
}

// Data files are only ever readable by the current user.
process.umask(0o077);

// 崩溃兜底：主进程未捕获异常 / 未处理 Promise 拒绝、渲染进程崩溃都写进统一日志。
// 这些是排查「应用突然没反应」的唯一线索，日志服务未初始化前会静默丢弃。
process.on("uncaughtException", (error) => {
  log("crash", "uncaught-exception", { level: "error", error: stackOf(error) });
});
process.on("unhandledRejection", (reason) => {
  log("crash", "unhandled-rejection", { level: "error", error: stackOf(reason) });
});

function stackOf(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack ?? ""}`;
  return String(value);
}

/**
 * 退出流程里的单步清理：任何一步抛错都不能让退出卡在半路。
 *
 * 卡住的后果不只是关不掉窗口：窗口已经没了、进程还在，ShipIt 就会一直等旧进程消失，
 * 更新既不替换也不重启（update:install-requested 之后要等好几分钟才继续）。
 */
function safelyQuitStep(step: string, action: () => void): void {
  try {
    action();
  } catch (error) {
    log("crash", "quit-step-failed", { level: "error", step, error: stackOf(error) });
  }
}

let mainWindow: BrowserWindow | null = null;
let context: AppContext | null = null;
let tray: TrayController | null = null;
let liveAssistOverlay: LiveAssistOverlay | null = null;
/** 用户从托盘 / 单实例明确要退出：关窗拦截不再生效。 */
let quitting = false;
let trayHinted = false;

/** 「关闭窗口时留在后台」：由机器级偏好决定，默认开。 */
function closeToTrayEnabled(): boolean {
  return context?.preferences.appearance.closeToTray === true;
}

function showMainWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** 托盘与偏好同步：开着就有一枚图标，关掉就收走。 */
function syncTray(): void {
  const wanted = closeToTrayEnabled();
  if (!wanted) {
    tray?.destroy();
    tray = null;
    // 关掉偏好时窗口可能正藏在托盘里：把它叫回来，否则没有入口。
    if (mainWindow !== null && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      showMainWindow();
    }
    return;
  }
  if (tray !== null) return;
  tray = new TrayController({
    iconPath: isMac ? trayTemplateIcon : trayIcon,
    onShow: showMainWindow,
    onQuit: () => {
      quitting = true;
      app.quit();
    },
  });
}

/** 第一次被叉掉进托盘时提示一次，别让用户以为程序退了。 */
function notifyHidden(): void {
  tray?.notify(
    "GoodJob 还在后台运行",
    "对话与后台任务没有中断。单击托盘图标（macOS 是菜单栏图标）可以回到窗口，菜单里可以退出。",
  );
}

function createWindow(): void {
  const { win } = createMainWindow({
    isMac,
    isWindows,
    rendererDevUrl,
    preloadPath: path.join(here, "../preload/index.cjs"),
    rendererFile: path.join(here, "../renderer/index.html"),
    shouldHideOnClose: () => !quitting && closeToTrayEnabled(),
    onClosed: () => {
      mainWindow = null;
      // 窗口关掉后（macOS 应用还活着）也必须停麦克风 / 断开语音连接。
      // 提词器是独立的运行态：隐藏 / 关闭主窗口不停止系统音频采集，只有手动「停止运行提词器」
      // 或关闭总开关才结束。
      context?.voice.dispose();
    },
    onHidden: () => {
      // 窗口藏进托盘后同样要停麦克风 / 断开语音：藏起来的窗口不该还在录音。
      context?.voice.dispose();
      // 提词器运行态继续（悬浮窗与全局快捷键不受主窗口显隐影响）。
      // 第一次被叉掉进托盘时提示一次，别让用户以为程序退了。
      if (trayHinted) return;
      trayHinted = true;
      notifyHidden();
    },
    onSessionEnd: () => {
      quitting = true;
    },
  });
  mainWindow = win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    hardenRendererSession(isDev);

    /*
     * Windows 用无边框窗口 + 渲染层自绘顶栏：系统自带的菜单栏（File / Edit / View / Window）
     * 整条去掉。开发期留一份隐藏的 View 菜单——无边框窗口不画菜单栏，但菜单的加速键
     * （Ctrl+R / Ctrl+Shift+I）仍然生效，省得排查界面时没工具；打包产物直接清空。
     */
    if (isWindows) {
      Menu.setApplicationMenu(
        isDev
          ? Menu.buildFromTemplate([
              {
                label: "View",
                submenu: [
                  { role: "reload" },
                  { role: "forceReload" },
                  { role: "toggleDevTools" },
                  { type: "separator" },
                  { role: "resetZoom" },
                  { role: "zoomIn" },
                  { role: "zoomOut" },
                  { type: "separator" },
                  { role: "togglefullscreen" },
                ],
              },
            ])
          : null,
      );
    }

    // 打包后的图标来自 bundle 里的 icns；dev 下 Dock 还是 Electron 默认图标，手动换上。
    if (isMac && isDev) {
      const iconPath = path.join(here, "../../build/icon.png");
      if (existsSync(iconPath)) app.dock?.setIcon(nativeImage.createFromPath(iconPath));
    }

    liveAssistOverlay = new LiveAssistOverlay({
      rendererDevUrl,
      preloadPath: path.join(here, "../preload/index.cjs"),
      rendererFile: path.join(here, "../renderer/index.html"),
      // 悬浮窗被系统路径（⌘W 等）隐藏时同步服务状态，否则 overlayVisible 会失步。
      onHide: () => context?.liveAssist.hideOverlay(),
    });
    const overlay = liveAssistOverlay;
    const appContext = createAppContext({
      getWindow: () => mainWindow,
      overlay: {
        show: () => overlay.show(),
        hide: () => overlay.hide(),
        resize: (width, height) => overlay.resize(width, height),
        send: (channel, payload) => overlay.send(channel, payload),
      },
      onActivateWindow: showMainWindow,
      // 「重启并安装」：托盘模式下窗口的 close 会被拦成 hide，这里先放行真正的退出。
      onBeforeInstallUpdate: () => {
        // 真的退出：关窗不再被拦成 hide，托盘也一并收走——安装器在等这个进程消失。
        quitting = true;
        tray?.destroy();
        tray = null;
      },
    });
    context = appContext;
    // 站点图标：渲染层用 `<img src="goodjob-favicon://host/">` 取，main 抓取并缓存。
    installFaviconProtocol(appContext.root.favicons);
    // 设置页改「关闭窗口时留在后台」后立刻生效：建 / 拆托盘。
    appContext.preferences.onAppearanceChange = () => syncTray();
    syncTray();

    appContext.liveAssist.init();
    registerIpc({
      getWindow: () => mainWindow,
      ...appContext,
      appInfo: () => ({
        platform: process.platform,
        version: app.getVersion(),
        dataDir: appContext.workspaces.root.root,
        workspaceDir: appContext.workspaces.currentPaths.dir,
      }),
    });

    // 分钟级调度（确认门窗口推进）：应用活着就跑。
    appContext.notify.start();
    // 每日工作日志：到点（默认 23:30）派子 Agent 读当天运行日志写 Memory/worklog。
    appContext.worklog.start();
    // 待办定时提醒：每 30 秒扫描全部工作空间，到点发系统通知 + 邮件。
    appContext.todoReminders.start();

    createWindow();

    // 自动检查更新：按偏好延迟启动（打包产物才生效），不阻塞首屏。
    appContext.updates.start();

    // 渲染进程崩溃 / 被 OOM 杀掉：记下原因（reason / exitCode）。
    app.on("render-process-gone", (_event, _contents, details) => {
      log("crash", "render-process-gone", {
        level: "error",
        reason: details.reason,
        exitCode: details.exitCode,
      });
    });
    app.on("child-process-gone", (_event, details) => {
      log("crash", "child-process-gone", {
        level: "warn",
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode,
      });
    });

    /*
     * macOS 点 Dock 图标 / 托盘「显示主窗口」：窗口还在（只是 hidden）就叫回来。
     * 托盘模式下关窗不销毁窗口，所以这里 `getAllWindows()` 不为空，不能只看长度。
     */
    app.on("activate", () => {
      showMainWindow();
    });
  });

  /*
   * 关掉最后一个窗口：
   * - 托盘模式开着 → 关窗只是 hide，这里不会触发；万一窗口被别的原因销毁，
   *   托盘还在就继续活着，点图标能重建窗口；
   * - 托盘模式关着 → Windows / Linux 退出；macOS 保持「关窗留 Dock」的原生习惯。
   */
  app.on("window-all-closed", () => {
    if (isMac) return;
    if (closeToTrayEnabled() && tray !== null) return;
    app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    // 所有工作空间会话一起停：一个空间都不能留下后台 run。
    safelyQuitStep("runtime", () => context?.manager.abortAll());
    safelyQuitStep("activity", () => context?.manager.flushActivity());
    safelyQuitStep("usage", () => flushUsageStats());
    // 浏览器任务：结束 EGO LITE 任务空间（停放中的一并回收）。
    safelyQuitStep("browser", () => context?.browser.cleanup());
    // 后台任务不做断点续跑：manager.abortAll 已按会话 stopAll（结果都已落库）。
    // 通知调度与 IMAP 长连接同样退出即停；等待中的确认门按取消处理。
    safelyQuitStep("notify", () => context?.notify.stopAll());
    // 工作日志调度同样退出即停；正在跑的那一次自然结束（日志已写进工作空间磁盘）。
    safelyQuitStep("worklog", () => context?.worklog.stopAll());
    safelyQuitStep("todoReminders", () => context?.todoReminders.stopAll());
    // 语音：停麦克风 / 断连 / 销毁 AOQ 引擎（不等 Promise，退出流程不能挂住）。
    safelyQuitStep("voice", () => context?.voice.dispose());
    // 提词器：强杀系统音频 helper、注销快捷键、收回悬浮窗。
    safelyQuitStep("live-assist", () => {
      context?.liveAssist.dispose();
      liveAssistOverlay?.destroy();
    });
    safelyQuitStep("tray", () => {
      tray?.destroy();
      tray = null;
    });
  });
}
