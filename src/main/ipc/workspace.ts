import { ipcMain } from "electron";

import { IPC } from "@shared/types";

import type { IpcDeps, SendToUi } from "./deps";

export function registerWorkspaceIpc(
  { manager }: IpcDeps,
  _sendToUi: SendToUi,
): void {
  ipcMain.handle(IPC.workspaceGet, () => manager.state());
  // 切换只改活动指针：其他空间正在跑的 Agent / 任务不打断。
  ipcMain.handle(IPC.workspaceSwitch, (_event, id: string) => manager.activate(id));
  ipcMain.handle(IPC.workspaceCreate, (_event, name: string) => manager.create(name));
  ipcMain.handle(IPC.workspaceRename, (_event, id: string, name: string) =>
    manager.rename(id, name),
  );
  ipcMain.handle(IPC.workspaceDelete, (_event, id: string, confirmName: string) =>
    manager.remove(id, confirmName),
  );
}
