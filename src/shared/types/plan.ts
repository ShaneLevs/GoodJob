import type { ConversationKey } from "./chat";

/** 任务清单里一项的状态。 */
export type PlanItemStatus = "pending" | "in_progress" | "done";

/** 任务清单（To Do 清单）里的一项。 */
export interface PlanItem {
  /** 稳定 id（界面 key 与模型更新时引用，由 main 生成 / 归一化）。 */
  id: string;
  content: string;
  status: PlanItemStatus;
}

/**
 * 当前对话的 To Do 清单：主 Agent 执行长任务时自己维护的工作计划。
 *
 * 和左栏「待办」（`todos.json`）是两回事：这里只描述本轮对话要做到哪几步，
 * 不落提醒、不发通知；跟对话走（存在 conversations/<key>.json 的 plan 字段），
 * 对话删除 / 归档时一起走。
 */
export interface TaskPlan {
  title: string | null;
  items: PlanItem[];
  /** 最后一次写入时间（UTC ISO）。 */
  updatedAt: string;
}

/** `chat:plan-get` 的返回：某条对话当前的清单（没有或已清空时为 null）。 */
export interface TaskPlanState {
  key: ConversationKey;
  plan: TaskPlan | null;
}

/** `chat:plan` 推送：清单写入 / 清空（只推给活动工作空间）。 */
export interface TaskPlanEvent {
  key: ConversationKey;
  workspaceId: string;
  plan: TaskPlan | null;
}

export const PLAN_STATUS_LABELS: Record<PlanItemStatus, string> = {
  pending: "待办",
  in_progress: "进行中",
  done: "已完成",
};

/** 一份清单最多几项（防止模型把整个会话塞进清单）。 */
export const MAX_PLAN_ITEMS = 30;

/** 单条内容的最大长度。 */
export const MAX_PLAN_ITEM_CHARS = 160;
