import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

import { app, BrowserWindow, nativeImage } from "electron";

import { createAppContext, type AppContext } from "./app/context";
import { hardenRendererSession } from "./app/security";
import { createMainWindow } from "./app/window";
import { registerIpc } from "./ipc";
import { log } from "./logging/service";

const here = path.dirname(fileURLToPath(import.meta.url));

const isDev = !app.isPackaged;
const rendererDevUrl = process.env.ELECTRON_RENDERER_URL;
const isMac = process.platform === "darwin";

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

let mainWindow: BrowserWindow | null = null;
let context: AppContext | null = null;

function createWindow(): void {
  const { win } = createMainWindow({
    isMac,
    rendererDevUrl,
    preloadPath: path.join(here, "../preload/index.cjs"),
    rendererFile: path.join(here, "../renderer/index.html"),
    onClosed: () => {
      mainWindow = null;
      // 窗口关掉后（macOS 应用还活着）也必须停麦克风 / 断开语音连接。
      context?.voice.dispose();
    },
  });
  mainWindow = win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow === null) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    hardenRendererSession(isDev);

    // 打包后的图标来自 bundle 里的 icns；dev 下 Dock 还是 Electron 默认图标，手动换上。
    if (isMac && isDev) {
      const iconPath = path.join(here, "../../build/icon.png");
      if (existsSync(iconPath)) app.dock?.setIcon(nativeImage.createFromPath(iconPath));
    }

    const appContext = createAppContext({
      getWindow: () => mainWindow,
    });
    context = appContext;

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

    // 分钟级调度（确认门窗口推进 + 日报 / 周报到点）：应用活着就跑。
    appContext.notify.start();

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

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });

  app.on("before-quit", () => {
    context?.runtime.abortAll();
    // 浏览器任务：结束 EGO LITE 任务空间（停放中的一并回收）。
    context?.browser.cleanup();
    // 后台任务不做断点续跑：退出即停（结果都已落库，重启后可重跑）。
    context?.tasks.stopAll();
    // 通知调度与 IMAP 长连接同样退出即停；等待中的确认门按取消处理。
    context?.notify.stopAll();
    // 语音：停麦克风 / 断连 / 销毁 AOQ 引擎（不等 Promise，退出流程不能挂住）。
    context?.voice.dispose();
  });
}
