/**
 * 工作空间级记忆（`Memory/`）：主 Agent 与所有子 Agent 共用一份。
 *
 * - `Memory/Memory.md`：长期记忆，每次会话自动注入 instructions；
 * - `Memory/worklog/<YYYY-MM-DD>.md`：每日工作日志，后台任务生成、Agent 按需查。
 */

/** 一天的工作日志（只有元信息，正文按需读）。 */
export interface WorklogDay {
  /** `YYYY-MM-DD`，同时是文件名。 */
  date: string;
  bytes: number;
  updatedAt: string;
}

/** 右栏「记忆」页签的一次快照：记忆正文 + 有日志的日期。 */
export interface MemoryState {
  memory: string;
  worklogs: WorklogDay[];
}
