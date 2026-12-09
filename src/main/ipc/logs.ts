import { ipcMain, shell } from "electron";

import { IPC, type LogQuery } from "@shared/types";

import { listLogDays, queryLogs, runLogRoot } from "../logging/service";

/**
 * 运行日志（设置 → 运行日志）。
 *
 * 只读：days 列最近 7 天，query 按日期 / 来源 / 关键词分页读 JSONL，openDir 用系统
 * 文件管理器打开日志根目录。日志文件在 main 写入（logging/service.ts），渲染层只查。
 */
export function registerLogsIpc(): void {
  ipcMain.handle(IPC.logsDays, () => listLogDays());
  ipcMain.handle(IPC.logsQuery, (_event, query: LogQuery) => queryLogs(query));
  ipcMain.handle(IPC.logsOpenDir, async () => {
    const root = runLogRoot();
    if (root === null) return;
    await shell.openPath(root);
  });
}
