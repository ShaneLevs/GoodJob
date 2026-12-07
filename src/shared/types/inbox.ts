import type { ConversationKey } from "./chat";

/**
 * —— 子任务回执（收件箱）——
 *
 * 派发子 agent 不再阻塞主会话：`subagent_dispatch` / `workflow_dispatch` 立刻
 * 返回，子任务跑完后由 hooks 往发起它的那条对话投一条回执。投递有两条路：
 *
 * - `steer`：主 agent 那一轮还在跑 → 经 AI SDK 的 steering `queue()` 注入，
 *   模型做完手头的事，下一步自动处理这条回执；
 * - `continue`：那一轮已经结束 → 渲染层带着回执续跑一轮（等于用户发了条消息）。
 *
 * 两条路的正文都带「子任务回执」前缀，模型看得懂这是系统通知而不是用户提问。
 */
export type InboxDelivery = "steer" | "continue";

/** 一个子任务的最终结果。 */
export interface InboxTaskResult {
  id: string;
  agent: string;
  title: string;
  status: "done" | "failed" | "blocked";
  summary: string | null;
  error: string | null;
}

/**
 * 一条待投递的回执：一次 `subagent_dispatch` 一条，一次 `workflow_dispatch`
 * 在整条工作流结束后合成一条（逐个任务各发一条会把对话刷成收据）。
 */
export interface InboxItem {
  id: string;
  /** 发起派发的那条 GoodJob 对话。 */
  key: ConversationKey;
  /** 工作流 id；单任务派发为 null。 */
  workflowId: string | null;
  /**
   * 派发活动面板里的活动 id（界面顶部活动条）。回执投递进对话后按它让活动退场：
   * 结果那一下已经由对话里的回执卡承担，顶部不该再留一条同样的记录。
   */
  activityId: string | null;
  title: string;
  tasks: InboxTaskResult[];
  createdAt: string;
  /** 投递成功的时间；null 表示还挂在收件箱里等下一轮。 */
  deliveredAt: string | null;
  /** 走的是哪条投递路径；未投递时为 null。 */
  delivery: InboxDelivery | null;
}

/** 一条对话的收件箱快照：未投递的在前，最近投递的留在后面做记录。 */
export interface InboxState {
  key: ConversationKey;
  items: InboxItem[];
  /** 尚未投递的条数（界面用它显示角标 / 决定是否自动续跑）。 */
  pending: number;
}

/** 收件箱里最多保留多少条历史回执（未投递的不受这个上限影响）。 */
export const INBOX_HISTORY_LIMIT = 20;

/**
 * 一条回执转成模型可读的正文。冷启动 / 续跑 / steering 三条路都用这一份，
 * 避免界面显示的和模型看到的说法不一致。
 */
export function inboxItemText(item: InboxItem): string {
  const lines: string[] = [
    `[子任务回执] ${item.title}（${item.workflowId === null ? "单任务派发" : "工作流"}）`,
  ];
  for (const task of item.tasks) {
    const head = `- ${task.title}（${task.agent}）`;
    if (task.status === "done") {
      lines.push(`${head}：完成`);
      if (task.summary !== null && task.summary.trim() !== "") {
        lines.push(indent(task.summary.trim()));
      }
    } else {
      const reason = task.error ?? "没有留下原因";
      lines.push(`${head}：${task.status === "blocked" ? "未执行" : "失败"} —— ${reason}`);
    }
  }
  lines.push("这是后台子任务的结果通知，不是用户的新提问。需要时再向用户补充说明；不需要就简短确认，不要重复粘贴全文。");
  return lines.join("\n");
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? line : `  ${line}`))
    .join("\n");
}

/** 收件箱条目的单行摘要（界面上的通知行）。 */
export function inboxItemHeadline(item: InboxItem): string {
  const failed = item.tasks.filter((task) => task.status !== "done").length;
  const total = item.tasks.length;
  // 标题由派发方给：单任务派发写的是任务标题，工作流写的是工作流标题。
  const scope = item.title.trim() !== "" ? item.title.trim() : (item.tasks[0]?.title ?? "子任务回执");
  if (failed === 0) return `${scope} · ${total} 个子任务已完成`;
  return `${scope} · ${total} 个子任务，${failed} 个未完成`;
}
