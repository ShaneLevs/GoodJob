import { BrowserWindow, screen } from "electron";

import { hardenRendererWindow } from "./security";

export interface LiveAssistOverlayOptions {
  rendererDevUrl: string | undefined;
  preloadPath: string;
  rendererFile: string;
  /** 悬浮窗经系统路径（如 ⌘W / 外部销毁）隐藏时回调，供服务层同步 overlayVisible。 */
  onHide?: () => void;
}

const OVERLAY_WIDTH = 452;
const OVERLAY_HEIGHT = 560;
const SCREEN_MARGIN = 24;

/**
 * 提词器的悬浮答案窗：独立无边框窗口，置顶在所有桌面 / 全屏会议之上，
 * 不抢焦点（showInactive），尽量不被屏幕共享捕捉（setContentProtection，尽力而为）。
 * 渲染层走同一个 bundle 的 `#live-assist` 路由。
 *
 * macOS 上必须是 `panel`（NSPanel + NonactivatingPanel）：点击 / 输入不激活应用，
 * 隐藏自己不会让 AppKit 把主窗口提成 key window；同时它自身就能盖在全屏应用上，
 * 不需要 Electron 的 setVisibleOnAllWorkspaces 默认做的 DockHide（进程类型改成
 * UIElementApplication 会连带隐藏 GoodJob 主窗口和 Dock）。所以下面两个调用都要避免
 * 进程类型转换（skipTransformProcessType）。
 */
export class LiveAssistOverlay {
  private readonly options: LiveAssistOverlayOptions;
  private win: BrowserWindow | null = null;
  private loaded = false;
  private wantVisible = false;
  private destroying = false;

  constructor(options: LiveAssistOverlayOptions) {
    this.options = options;
  }

  show(): void {
    const win = this.ensure();
    this.wantVisible = true;
    this.position(win);
    if (this.loaded) {
      if (!win.isVisible()) win.showInactive();
    }
  }

  hide(): void {
    this.wantVisible = false;
    if (this.win !== null && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide();
    }
  }

  /** 右下角拖拽调整大小：夹在屏幕工作区内，超出时把窗口往左上挪回来。 */
  resize(width: number, height: number): void {
    const win = this.win;
    if (win === null || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const minWidth = 340;
    const minHeight = 260;
    const maxWidth = Math.max(minWidth, Math.min(1200, area.width - SCREEN_MARGIN * 2));
    const maxHeight = Math.max(minHeight, Math.min(1000, area.height - SCREEN_MARGIN * 2));
    const nextWidth = Math.round(Math.max(minWidth, Math.min(maxWidth, width)));
    const nextHeight = Math.round(Math.max(minHeight, Math.min(maxHeight, height)));
    let x = bounds.x;
    let y = bounds.y;
    if (x + nextWidth > area.x + area.width) x = area.x + area.width - nextWidth;
    if (y + nextHeight > area.y + area.height) y = area.y + area.height - nextHeight;
    if (x < area.x) x = area.x;
    if (y < area.y) y = area.y;
    win.setBounds({ x, y, width: nextWidth, height: nextHeight });
  }

  send(channel: string, payload: unknown): void {
    const win = this.win;
    if (win === null || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  destroy(): void {
    this.destroying = true;
    const win = this.win;
    this.win = null;
    if (win !== null && !win.isDestroyed()) win.destroy();
  }

  private ensure(): BrowserWindow {
    if (this.win !== null && !this.win.isDestroyed()) return this.win;
    this.loaded = false;
    const win = new BrowserWindow({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      minWidth: 340,
      minHeight: 260,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: true,
      movable: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      roundedCorners: true,
      acceptFirstMouse: true,
      title: "GoodJob 提词器",
      // macOS 用 NSPanel（非激活面板）：不激活应用、不把主窗口带到前台，原生支持盖在全屏应用上。
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        preload: this.options.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    hardenRendererWindow(win);
    win.setAlwaysOnTop(true, "screen-saver");
    // 显式 skipTransformProcessType：默认值会调 DockHide() / TransformProcessType 把整个应用
    // 切成 UIElementApplication（隐藏 Dock 与主窗口），主窗口就「消失」了。
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    // 尽力避免被屏幕共享 / 录屏抓到（会议软件共享整屏时仍可能看到，取决于平台实现）。
    win.setContentProtection(true);

    win.on("close", (event) => {
      if (this.destroying) return;
      event.preventDefault();
      this.wantVisible = false;
      win.hide();
      this.options.onHide?.();
    });
    win.on("closed", () => {
      if (this.win === win) this.win = null;
      if (!this.destroying) {
        this.wantVisible = false;
        this.options.onHide?.();
      }
    });
    win.webContents.on("did-finish-load", () => {
      this.loaded = true;
      if (this.wantVisible && !win.isDestroyed()) {
        this.position(win);
        if (!win.isVisible()) win.showInactive();
      }
    });

    if (this.options.rendererDevUrl !== undefined) {
      void win.loadURL(`${this.options.rendererDevUrl}#live-assist`);
    } else {
      void win.loadFile(this.options.rendererFile, { hash: "live-assist" });
    }
    this.win = win;
    return win;
  }

  private position(win: BrowserWindow): void {
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const bounds = win.getBounds();
    const x = Math.max(
      area.x,
      area.x + area.width - Math.max(bounds.width, OVERLAY_WIDTH) - SCREEN_MARGIN,
    );
    const y = Math.max(
      area.y,
      area.y + area.height - Math.max(bounds.height, OVERLAY_HEIGHT) - SCREEN_MARGIN,
    );
    win.setPosition(Math.round(x), Math.round(y));
  }
}
