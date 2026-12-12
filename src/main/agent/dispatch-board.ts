import type {
  ConversationKey,
  DispatchActivity,
  DispatchActivityTask,
  DispatchKind,
  DispatchTraceEntry,
  WorkflowStatus,
  WorkflowTask,
} from "@shared/types";

/** 一条活动最多保留的实时记录条数：只给弹窗看当前这一段，旧的不必无限长。 */
const MAX_TRACE_ENTRIES = 300;

/**
 * 派发活动面板（只活在内存里）。
 *
 * 派发是后台的：`subagent_dispatch` / `workflow_dispatch` 一返回，主对话就继续往下
 * 说了，结果要等任务跑完才以回执进对话。这段空白期里用户什么都看不到，所以这里
 * 登记一条活动，任务每变一次状态就推一次——对话顶部的活动条读的就是它。
 *
 * 活动不落盘：应用退出时后台任务已经不可能继续，没有可回放的活动。
 */
export class DispatchBoard {
  private readonly boards = new Map<ConversationKey, DispatchActivity[]>();

  constructor(private readonly emit: (key: ConversationKey) => void) {}

  /** 派发即刻登记（此时任务还没开跑，状态是 pending）。 */
  register(input: {
    key: ConversationKey;
    id: string;
    kind: DispatchKind;
    title: string;
    tasks: WorkflowTask[];
  }): void {
    const now = new Date().toISOString();
    const activity: DispatchActivity = {
      id: input.id,
      key: input.key,
      kind: input.kind,
      title: input.title,
      status: deriveStatus(input.tasks.map(toActivityTask)),
      tasks: input.tasks.map(toActivityTask),
      createdAt: now,
      updatedAt: now,
    };
    const list = this.boards.get(input.key) ?? [];
    list.push(activity);
    this.boards.set(input.key, list);
    this.emit(input.key);
  }

  /** 单个任务的状态 / 结果变化。找不到活动（已退场 / 换了工作空间）就静默丢弃。 */
  updateTask(
    key: ConversationKey,
    activityId: string,
    taskId: string,
    patch: Partial<DispatchActivityTask>,
  ): void {
    const activity = this.find(key, activityId);
    if (activity === undefined) return;
    const index = activity.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return;
    const next = { ...activity.tasks[index]!, ...patch };
    // 收尾时清掉进度：跑完之后「正在读取简历」会变成一句假话。
    if (next.status !== "running") next.progress = null;
    activity.tasks[index] = next;
    activity.status = deriveStatus(activity.tasks, activity.status);
    activity.updatedAt = new Date().toISOString();
    this.emit(key);
  }

  /** 整条活动收尾：没走完的任务（中止 / 前置失败）在这里落终态。 */
  closeActivity(key: ConversationKey, activityId: string, reason: string): void {
    const activity = this.find(key, activityId);
    if (activity === undefined) return;
    const now = new Date().toISOString();
    let touched = false;
    for (const task of activity.tasks) {
      if (task.status !== "pending" && task.status !== "running") continue;
      task.status = task.status === "running" ? "failed" : "blocked";
      task.error = reason;
      task.finishedAt = now;
      task.progress = null;
      touched = true;
    }
    if (!touched) return;
    activity.status = deriveStatus(activity.tasks, activity.status);
    activity.updatedAt = now;
    this.emit(key);
  }

  /**
   * 子 Agent 的实时记录：追加一条（正文块 / 工具调用）。找不到活动就静默丢弃。
   * 超过上限时从最旧的非运行中条目开始丢——正在跑的那条（例如工具还在执行）
   * 保留，免得界面停在「运行中」不动。
   */
  pushTrace(
    key: ConversationKey,
    activityId: string,
    taskId: string,
    entry: DispatchTraceEntry,
  ): void {
    const task = this.findTask(key, activityId, taskId);
    if (task === undefined) return;
    task.trace.push(entry);
    while (task.trace.length > MAX_TRACE_ENTRIES) {
      const index = task.trace.findIndex((item) => item.state !== "running");
      task.trace.splice(index >= 0 ? index : 0, 1);
    }
    this.touch(key, activityId);
  }

  /** 更新一条实时记录（流式正文增长、工具执行完 / 失败）。返回是否找到。 */
  patchTrace(
    key: ConversationKey,
    activityId: string,
    taskId: string,
    entryId: string,
    patch: Partial<DispatchTraceEntry>,
  ): boolean {
    const task = this.findTask(key, activityId, taskId);
    if (task === undefined) return false;
    const index = task.trace.findIndex((entry) => entry.id === entryId);
    if (index < 0) return false;
    task.trace[index] = { ...task.trace[index]!, ...patch };
    this.touch(key, activityId);
    return true;
  }

  /** 回执已经带进对话：活动退场（记录改由对话里的回执卡承担）。 */
  drop(key: ConversationKey, activityId: string): void {
    const list = this.boards.get(key);
    if (list === undefined) return;
    const next = list.filter((activity) => activity.id !== activityId);
    if (next.length === list.length) return;
    if (next.length === 0) this.boards.delete(key);
    else this.boards.set(key, next);
    this.emit(key);
  }

  remove(key: ConversationKey): void {
    if (!this.boards.delete(key)) return;
    this.emit(key);
  }

  clear(): void {
    const keys = [...this.boards.keys()];
    this.boards.clear();
    for (const key of keys) this.emit(key);
  }

  list(key: ConversationKey): DispatchActivity[] {
    return (this.boards.get(key) ?? []).map(cloneActivity);
  }

  private find(key: ConversationKey, activityId: string): DispatchActivity | undefined {
    return this.boards.get(key)?.find((activity) => activity.id === activityId);
  }

  private findTask(
    key: ConversationKey,
    activityId: string,
    taskId: string,
  ): DispatchActivityTask | undefined {
    return this.find(key, activityId)?.tasks.find((task) => task.id === taskId);
  }

  /** 实时记录变了：刷新活动时间戳并推一次（正文按节流在调用方合并）。 */
  private touch(key: ConversationKey, activityId: string): void {
    const activity = this.find(key, activityId);
    if (activity === undefined) return;
    activity.updatedAt = new Date().toISOString();
    this.emit(key);
  }
}

function toActivityTask(task: WorkflowTask): DispatchActivityTask {
  return {
    id: task.id,
    agent: task.agent,
    title: task.title,
    status: task.status,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    summary: task.summary,
    error: task.error,
    progress: null,
    trace: [],
  };
}

/**
 * 由任务状态推出整条活动的状态。`previous` 保住「曾经失败」：任务被中止后
 * 剩下的是 failed / blocked，不能因为「没有 pending 了」就报成 done。
 */
function deriveStatus(tasks: DispatchActivityTask[], previous?: WorkflowStatus): WorkflowStatus {
  if (tasks.some((task) => task.status === "pending" || task.status === "running")) {
    return "running";
  }
  if (tasks.length === 0) return previous ?? "running";
  return tasks.every((task) => task.status === "done") ? "done" : "failed";
}

function cloneActivity(activity: DispatchActivity): DispatchActivity {
  return {
    ...activity,
    tasks: activity.tasks.map((task) => ({
      ...task,
      trace: task.trace.map((entry) => ({ ...entry })),
    })),
  };
}
