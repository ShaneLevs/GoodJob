import { BrowserWindow } from "electron";

import { hardenRendererWindow } from "./security";

export interface CreateMainWindowOptions {
  isMac: boolean;
  rendererDevUrl: string | undefined;
  preloadPath: string;
  rendererFile: string;
  onClosed: () => void;
}

/** Creates the single app window. */
export function createMainWindow({
  isMac,
  rendererDevUrl,
  preloadPath,
  rendererFile,
  onClosed,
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
    ...(isMac
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 18 } }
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

  win.once("ready-to-show", () => win.show());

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
