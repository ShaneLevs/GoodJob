import { ipcMain } from "electron";

import { IPC } from "@shared/types";

import type { IpcDeps } from "./deps";

/** 提词器：状态查询 / 启停 / 备选切换 / 快捷键保存 / 总开关。状态由 service 推给两个窗口。 */
export function registerLiveAssistIpc(deps: IpcDeps): void {
  ipcMain.handle(IPC.liveAssistGetState, () => deps.liveAssist.getState());
  ipcMain.handle(IPC.liveAssistStart, () => deps.liveAssist.start());
  ipcMain.handle(IPC.liveAssistStop, () => deps.liveAssist.stop());
  ipcMain.handle(IPC.liveAssistToggle, () => deps.liveAssist.toggle());
  ipcMain.handle(IPC.liveAssistStartRunning, () => deps.liveAssist.startRunning());
  ipcMain.handle(IPC.liveAssistStopRunning, () => deps.liveAssist.stopRunning());
  ipcMain.handle(IPC.liveAssistToggleOverlay, () => deps.liveAssist.toggleOverlay());
  ipcMain.handle(IPC.liveAssistSelectMatch, (_event, index: unknown) =>
    deps.liveAssist.selectMatch(typeof index === "number" ? index : -1),
  );
  ipcMain.on(IPC.liveAssistShowOverlay, () => deps.liveAssist.showOverlay());
  ipcMain.on(IPC.liveAssistHideOverlay, () => deps.liveAssist.hideOverlay());
  ipcMain.on(
    IPC.liveAssistOverlayResize,
    (_event, width: unknown, height: unknown) => {
      if (typeof width !== "number" || typeof height !== "number") return;
      if (!Number.isFinite(width) || !Number.isFinite(height)) return;
      deps.liveAssist.resizeOverlay(width, height);
    },
  );
  ipcMain.handle(IPC.liveAssistShortcutSave, (_event, accelerator: unknown) =>
    deps.liveAssist.saveShortcut(typeof accelerator === "string" ? accelerator : ""),
  );
  ipcMain.handle(IPC.liveAssistOverlayShortcutSave, (_event, accelerator: unknown) =>
    deps.liveAssist.saveOverlayShortcut(typeof accelerator === "string" ? accelerator : ""),
  );
  ipcMain.handle(IPC.liveAssistSetEnabled, (_event, enabled: unknown) =>
    deps.liveAssist.setEnabled(enabled === true),
  );
}
