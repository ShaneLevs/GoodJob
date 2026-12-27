import { BrowserWindow } from "electron";

import { IPC } from "@shared/types";

import { hardenRendererWindow } from "./security";

export interface CreateMainWindowOptions {
  isMac: boolean;
  /** Windows 走无边框窗口，标题栏与窗控由渲染层自绘（Linux 保持系统边框）。 */
  isWindows: boolean;
  rendererDevUrl: string | undefined;
  preloadPath: string;
  rendererFile: string;
  /** 关闭时是否留在后台（托盘模式）。false 时关窗走正常销毁。 */
  shouldHideOnClose: () => boolean;
  onClosed: () => void;
  /** 关窗被拦下、窗口刚隐藏：首次使用给出托盘提示。 */
  onHidden: () => void;
  /** Windows 注销 / 关机：系统要关窗，不能再拦（仅 Windows 触发）。 */
  onSessionEnd: () => void;
}

/** Creates the single app window. */
export function createMainWindow({
  isMac,
  isWindows,
  rendererDevUrl,
  preloadPath,
  rendererFile,
  shouldHideOnClose,
  onClosed,
  onHidden,
  onSessionEnd,
}: CreateMainWindowOptions): { win: BrowserWindow } {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    // 三栏最小宽度：左栏 174 + 对话 380 + 右栏 600 + 间距 ≈ 1180，留一点余量。
    // 窄于 1280 时右栏改成浮层抽屉（App.tsx 里的 overlay sheet），不挤压三栏。
    minWidth: 1280,
    minHeight: 760,
    show: false,
    backgroundColor: "#ffffff",
    title: "GoodJob",
    // The sidebar owns the traffic lights, WorkBuddy-style.
    // Windows 没有交通灯：整条原生标题栏与菜单栏都不要，顶栏和三个窗控按钮由渲染层画。
    ...(isMac
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 18 } }
      : isWindows
        ? { frame: false }
        : {}),
    webPreferences: {
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  hardenRendererWindow(win);

  /*
   * 自绘窗控的状态源：最大化 / 还原不只由那颗按钮触发——双击顶栏拖动区、Win+↑、
   * 贴边分屏都会改窗口状态，所以由 main 推给渲染层换图标，渲染层不自己猜。
   */
  const sendWindowState = (): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(IPC.windowState, { maximized: win.isMaximized() });
  };
  win.on("maximize", sendWindowState);
  win.on("unmaximize", sendWindowState);

  /*
   * 遮挡 / 托盘隐藏后的重绘兜底：macOS 会把被盖住或隐藏的窗口判成不可见，
   * Chromium 随即停掉合成；重新回到前台时，聊天区这种独立合成层（滚动容器）
   * 偶尔会留着隐藏前的那一帧——界面上就是「已工作 X 秒」停住、点它也没反应，
   * 切到别的模块再切回来才恢复。窗口一显示 / 获得焦点就主动排一次整窗重绘，
   * 用户不用再靠切页把画面「救」回来。
   */
  const repaint = (): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.invalidate();
  };
  win.on("show", repaint);
  win.on("restore", repaint);
  win.on("focus", repaint);

  win.once("ready-to-show", () => {
    win.show();
    // 启动即最大化（macOS 上是铺满工作区的 zoom，不是原生全屏）；
    // 渲染层通过 IPC.windowStateGet / windowState 同步窗控图标。
    if (!win.isMaximized()) win.maximize();
  });

  /*
   * 托盘模式：叉掉窗口只是隐藏，进程与正在跑的对话继续。
   * 真正退出只有三条路：托盘菜单「退出」、Cmd+Q / 应用菜单，或设置里关掉这个偏好。
   * macOS 的 Dock 图标保留：点 Dock 与点托盘图标都能把窗口叫回来。
   */
  win.on("close", (event) => {
    if (!shouldHideOnClose()) return;
    event.preventDefault();
    win.hide();
    onHidden();
  });

  win.on("query-session-end", () => {
    onSessionEnd();
  });

  win.on("closed", () => {
    onClosed();
  });

  if (rendererDevUrl !== undefined) {
    void win.loadURL(rendererDevUrl);
  } else {
    void win.loadFile(rendererFile);
  }

  return { win };
}
