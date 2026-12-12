import { dialog, ipcMain } from "electron";

import { IPC } from "@shared/types";

import type { IpcDeps } from "./deps";

/**
 * 导出目录授权（设置 → Agent 设置 → 导出位置）。
 *
 * 目录只能由用户通过系统对话框挑：这里没有「按字符串添加」的入口，
 * 模型也无法借 IPC 自己授权一个路径。添加 / 删除只改 `exports.json` 索引，
 * 不动磁盘上的文件——真正的写入校验在 `services/export/target.ts`。
 */
export function registerExportIpc(deps: IpcDeps): void {
  const { exportSettings, getWindow } = deps;

  ipcMain.handle(IPC.exportFoldersGet, () => exportSettings.public());

  ipcMain.handle(IPC.exportFolderAdd, async () => {
    const win = getWindow();
    const options: Electron.OpenDialogOptions = {
      title: "选择导出文件夹",
      buttonLabel: "授权这个文件夹",
      properties: ["openDirectory", "createDirectory"],
    };
    const picked =
      win === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(win, options);
    if (picked.canceled) return null;
    const folder = picked.filePaths[0];
    if (folder === undefined || folder === "") return null;
    return exportSettings.add(folder);
  });

  ipcMain.handle(IPC.exportFolderRemove, (_event, key: string) => exportSettings.remove(key));
  ipcMain.handle(IPC.exportFolderSetDefault, (_event, key: string | null) =>
    exportSettings.setDefault(key),
  );
}
