import type { PanelKind } from "./panel";

/**
 * 待办事项（工作空间级 `todos.json`）。
 *
 * 每条待办由标题 / 优先级 / 状态 / 备注 / 时间段 / 提前提醒组成；备注除了文字还
 * 可以带一组可点击的动作按钮（打开岗位 / 公司 / 简历等面板，或前往某个岗位的面试）。
 * 到达开始时间与「开始时间 - 提前提醒」两个时刻时，main 会发送系统通知并尝试发邮件。
 */

/** 优先级：1 最高、3 最低；默认 2。 */
export type TodoPriority = 1 | 2 | 3;

/** 状态：未完成 / 已完成。 */
export type TodoStatus = "open" | "done";

/** 可选的提前提醒档位（分钟）。 */
export type TodoReminderMinutes = 30 | 60 | 120 | 240 | 1440;

export const TODO_REMINDER_OPTIONS: readonly TodoReminderMinutes[] = [
  30, 60, 120, 240, 1440,
];

export const TODO_PRIORITY_OPTIONS: readonly TodoPriority[] = [1, 2, 3];

export const DEFAULT_TODO_PRIORITY: TodoPriority = 2;
export const DEFAULT_TODO_REMINDER: TodoReminderMinutes = 30;

/** 备注里的一个可点击按钮：打开右栏面板，或前往某个岗位的面试。 */
export type TodoAction =
  | {
      id: string;
      type: "panel";
      label: string;
      panel: PanelKind;
      targetId?: string;
    }
  | {
      id: string;
      type: "interview";
      label: string;
      jobId: string;
    };

/** 创建 / 更新时的动作入参：id 可省略（由 store 生成），label 可省略（按类型给默认文案）。 */
export interface TodoActionDraft {
  id?: string;
  type: "panel" | "interview";
  label?: string;
  panel?: PanelKind;
  targetId?: string;
  jobId?: string;
}

export interface Todo {
  id: string;
  title: string;
  priority: TodoPriority;
  status: TodoStatus;
  /** 备注正文（纯文本 / Markdown 都可，界面按纯文本展示）。 */
  note: string;
  /** 开始时间（ISO）。 */
  startAt: string;
  /** 结束时间（ISO），不早于 startAt。 */
  endAt: string;
  remindBeforeMinutes: TodoReminderMinutes;
  actions: TodoAction[];
  /** 关联岗位（从岗位状态推进自动生成、或 Agent / 用户手动关联）。 */
  jobId: string | null;
  source: "manual" | "agent" | "job-stage";
  /** 已发送提前提醒的时间（ISO）；null 表示尚未发送。 */
  remindedAdvanceAt: string | null;
  /** 已发送开始时间提醒的时间（ISO）；null 表示尚未发送。 */
  remindedStartAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TodoCreateInput {
  title: string;
  startAt: string;
  endAt?: string;
  priority?: TodoPriority;
  status?: TodoStatus;
  note?: string;
  remindBeforeMinutes?: TodoReminderMinutes;
  actions?: TodoActionDraft[];
  jobId?: string | null;
  source?: Todo["source"];
}

export interface TodoUpdateInput {
  title?: string;
  startAt?: string;
  endAt?: string;
  priority?: TodoPriority;
  status?: TodoStatus;
  note?: string;
  remindBeforeMinutes?: TodoReminderMinutes;
  actions?: TodoActionDraft[];
  jobId?: string | null;
}

export function isTodoReminderMinutes(value: unknown): value is TodoReminderMinutes {
  return (
    value === 30 ||
    value === 60 ||
    value === 120 ||
    value === 240 ||
    value === 1440
  );
}

export function isTodoPriority(value: unknown): value is TodoPriority {
  return value === 1 || value === 2 || value === 3;
}

export function isTodoStatus(value: unknown): value is TodoStatus {
  return value === "open" || value === "done";
}

/** 提醒档位的中文标签（设置页 / 列表 / 邮件共用）。 */
export function todoReminderLabel(minutes: TodoReminderMinutes): string {
  switch (minutes) {
    case 30:
      return "提前 30 分钟";
    case 60:
      return "提前 1 小时";
    case 120:
      return "提前 2 小时";
    case 240:
      return "提前 4 小时";
    case 1440:
      return "提前 1 天";
  }
}

export function todoPriorityLabel(priority: TodoPriority): string {
  switch (priority) {
    case 1:
      return "一级";
    case 2:
      return "二级";
    case 3:
      return "三级";
  }
}

export function todoStatusLabel(status: TodoStatus): string {
  return status === "done" ? "已完成" : "未完成";
}
