import fs from "node:fs";
import path from "node:path";

import {
  INBOX_HISTORY_LIMIT,
  type ConversationKey,
  type InboxDelivery,
  type InboxItem,
  type InboxState,
  type InboxTaskResult,
} from "@shared/types";

import { ensureDir, writeJsonFile, type WorkspacePaths } from "../workspace/paths";

/**
 * 子任务收件箱（每个 GoodJob 对话一个文件）。
 *
 * 派发子 agent 不再阻塞主会话：子任务跑完后 hooks 把结果写成一条回执放在这里，
 * 然后尝试投递——
 * - `steer`：主 agent 那一轮还在跑，经 steering 注入，模型下一步自己处理；
 * - `continue`：那一轮已结束，等渲染层把回执拼成一条消息续跑一轮。
 *
 * 落盘的意义：应用退出时后台任务被中止，回执已经写下来的话，下次打开这条对话
 * 还能看到「上一轮子任务失败 / 完成」。投递状态也在盘上，避免重启后重复续跑。
 */
export class InboxStore {
  private workspace: WorkspacePaths;
  private cache = new Map<ConversationKey, InboxItem[]>();

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.cache.clear();
  }

  /** 追加一条回执（同一个 workflowId 重复写会被合并，重入不会刷屏）。 */
  add(item: InboxItem): InboxState {
    const items = this.items(item.key);
    // 同一条工作流结束后可能被多个 hook 各触发一次：按 id 去重。
    const existing = items.findIndex((candidate) => candidate.id === item.id);
    if (existing >= 0) items[existing] = item;
    else items.push(item);
    this.trim(items);
    this.persist(item.key, items);
    this.emit(item.key);
    return this.state(item.key);
  }

  state(key: ConversationKey): InboxState {
    const items = this.items(key);
    return {
      key,
      items: items.map((item) => ({ ...item })),
      pending: items.filter((item) => item.deliveredAt === null).length,
    };
  }

  /** 所有还没投递的回执（按写入顺序）。 */
  pending(key: ConversationKey): InboxItem[] {
    return this.items(key).filter((item) => item.deliveredAt === null);
  }

  /**
   * 标记一条回执已投递。返回是否真的改到了（并发时可能已经被另一方投递）。
   * 投递时机在 `delivery` 里区分：steering 注入与界面续跑的责任人不同。
   */
  markDelivered(key: ConversationKey, id: string, delivery: InboxDelivery): boolean {
    const items = this.items(key);
    const item = items.find((candidate) => candidate.id === id);
    if (item === undefined || item.deliveredAt !== null) return false;
    item.deliveredAt = new Date().toISOString();
    item.delivery = delivery;
    this.persist(key, items);
    this.emit(key);
    return true;
  }

  /** 取走全部待投递回执并标记为界面续跑（steering 已投递的不会出现）。 */
  takePending(key: ConversationKey): InboxItem[] {
    const items = this.items(key);
    const taken = items.filter((item) => item.deliveredAt === null);
    if (taken.length === 0) return [];
    const now = new Date().toISOString();
    for (const item of taken) {
      item.deliveredAt = now;
      item.delivery = "continue";
    }
    this.persist(key, items);
    this.emit(key);
    return taken.map((item) => ({ ...item }));
  }

  /** 清空一条对话的收件箱（删除对话时）。 */
  remove(key: ConversationKey): void {
    this.cache.delete(key);
    try {
      fs.rmSync(this.fileFor(key), { force: true });
    } catch {
      // 文件不在 / 读不到都当作已清空。
    }
    this.emit(key);
  }

  /** 收件箱有条目变化时通知外部（例如 run 结束时提示界面可以续跑）。 */
  refresh(key: ConversationKey): void {
    this.emit(key);
  }

  private items(key: ConversationKey): InboxItem[] {
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const loaded = this.read(key);
    this.cache.set(key, loaded);
    return loaded;
  }

  private read(key: ConversationKey): InboxItem[] {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.fileFor(key), "utf8"));
    } catch {
      return [];
    }
    if (!Array.isArray(raw)) return [];
    const items: InboxItem[] = [];
    for (const entry of raw) {
      const item = reviveItem(entry, key);
      if (item !== null) items.push(item);
    }
    return items;
  }

  private trim(items: InboxItem[]): void {
    // 未投递的一条都不能丢：它们还欠用户一个交代。
    const delivered = items.filter((item) => item.deliveredAt !== null);
    const excess = delivered.length - INBOX_HISTORY_LIMIT;
    if (excess <= 0) return;
    const drop = new Set(delivered.slice(0, excess).map((item) => item.id));
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (drop.has(items[i]!.id)) items.splice(i, 1);
    }
  }

  private emit(key: ConversationKey): void {
    this.onChange?.(this.state(key));
  }

  /** 状态变化广播（IPC 层接 inbox:event）；存储层不认 Electron。 */
  onChange: ((state: InboxState) => void) | null = null;

  private persist(key: ConversationKey, items: InboxItem[]): void {
    this.cache.set(key, items);
    try {
      ensureDir(this.workspace.conversations);
      writeJsonFile(this.fileFor(key), items);
    } catch {
      // 落盘失败不影响本次会话：界面已经在内存里拿到了这条回执。
    }
  }

  /** `conversations/<key>.inbox.json`：与对话文件同目录，同一条对话的东西放一起。 */
  private fileFor(key: ConversationKey): string {
    return path.join(this.workspace.conversations, `${encodeURIComponent(key)}.inbox.json`);
  }
}

/** 回执条目的构造：单任务派发与工作流共用，只有 workflowId 与 tasks 个数不同。 */
export function buildInboxItem(input: {
  id: string;
  key: ConversationKey;
  workflowId: string | null;
  /** 对应的派发活动 id；老数据没有就是 null。 */
  activityId?: string | null;
  title: string;
  tasks: InboxTaskResult[];
}): InboxItem {
  return {
    id: input.id,
    key: input.key,
    workflowId: input.workflowId,
    // 显式 null 表示「这条回执不代表活动结束」：工作流中途的手动终止回执就是这种情况，
    // 不能让它退场整条活动。只有省略（undefined）时才回落到 workflowId。
    activityId: input.activityId === undefined ? (input.workflowId ?? null) : input.activityId,
    title: input.title,
    tasks: input.tasks,
    createdAt: new Date().toISOString(),
    deliveredAt: null,
    delivery: null,
  };
}

function reviveItem(raw: unknown, key: ConversationKey): InboxItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.title !== "string") return null;
  if (!Array.isArray(record.tasks)) return null;
  const tasks: InboxTaskResult[] = [];
  for (const entry of record.tasks) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const task = entry as Record<string, unknown>;
    if (typeof task.id !== "string" || typeof task.title !== "string") continue;
    const status = task.status;
    if (status !== "done" && status !== "failed" && status !== "blocked") continue;
    tasks.push({
      id: task.id,
      agent: typeof task.agent === "string" ? task.agent : "",
      title: task.title,
      status,
      summary: typeof task.summary === "string" ? task.summary : null,
      error: typeof task.error === "string" ? task.error : null,
    });
  }
  return {
    id: record.id,
    key,
    workflowId: typeof record.workflowId === "string" ? record.workflowId : null,
    activityId:
      typeof record.activityId === "string"
        ? record.activityId
        : typeof record.workflowId === "string"
          ? record.workflowId
          : null,
    title: record.title,
    tasks,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    deliveredAt: typeof record.deliveredAt === "string" ? record.deliveredAt : null,
    delivery: record.delivery === "steer" || record.delivery === "continue" ? record.delivery : null,
  };
}
