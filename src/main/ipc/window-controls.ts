import { ipcMain } from "electron";

import { IPC, type WindowState } from "@shared/types";

import type { IpcDeps } from "./deps";

/**
 * 自绘标题栏（Windows 无边框窗口）：最小化 / 最大化切换 / 关闭。
 *
 * 关窗走 `win.close()` 而不是 `destroy()`：和原生标题栏的叉一样，托盘模式开着时
 * 只隐藏窗口，不能绕过 `close` 拦截。窗口状态只有 main 知道（双击拖动区、Win+↑、
 * 贴边分屏都会改），渲染层用 `windowStateGet` 补齐、`windowState` 跟进。
 */
export function registerWindowControlIpc({ getWindow }: IpcDeps): void {
  const state = (): WindowState => {
    const win = getWindow();
    return { maximized: win !== null && !win.isDestroyed() && win.isMaximized() };
  };

  ipcMain.on(IPC.windowMinimize, () => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.minimize();
  });

  ipcMain.on(IPC.windowToggleMaximize, () => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.on(IPC.windowClose, () => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.close();
  });

  ipcMain.handle(IPC.windowStateGet, () => state());
}
