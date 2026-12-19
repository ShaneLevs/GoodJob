import { ipcMain } from "electron";

import { IPC } from "@shared/types";

import type { IpcDeps } from "./deps";

/**
 * 工作空间活动标记（数据统计页的活动热力图 / 连续天数）。
 *
 * 只读当前活动工作空间的 `activity.json`（最近 35 天有改动的日期），
 * 与工作日志调度用的是同一份标记；打开应用、切页签、改界面布局不会产生标记。
 */
export function registerActivityIpc(deps: IpcDeps): void {
  ipcMain.handle(IPC.activityDays, () => deps.activity.list(deps.manager.activeId));
}
