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
    minWidth: 1180,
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
