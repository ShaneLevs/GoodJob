import fs from "node:fs";

import type {
  PanelKind,
  Todo,
  TodoAction,
  TodoCreateInput,
  TodoPriority,
  TodoReminderMinutes,
  TodoStatus,
  TodoUpdateInput,
} from "@shared/types";
import {
  DEFAULT_TODO_PRIORITY,
  DEFAULT_TODO_REMINDER,
  isTodoPriority,
  isTodoReminderMinutes,
  isTodoStatus,
} from "@shared/types";

import type { Job } from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";
import { isRecord, newId, nowIso, str } from "./json-collection";

const VERSION = 1;
const DEFAULT_DURATION_MS = 60 * 60_000;
const MAX_ACTIONS = 12;

const PANEL_KINDS = new Set([
  "resume",
  "jobs",
  "job",
  "companies",
  "company",
  "workflow",
]);

interface TodoDoc {
  version: number;
  items: Todo[];
}

/**
 * 待办事项（`todos.json`，0600）：一个工作空间一份，完整读写。
 *
 * 字段校验全部在 store 里做（界面 / Agent 工具 / IPC 共用同一套），
 * 任何写入都会通知会话广播 `todos` 集合变化并标记当天有改动。
 */
export class TodosStore {
  private doc: TodoDoc;
  private readonly items = new Map<string, Todo>();

  constructor(
    private workspace: WorkspacePaths,
    private readonly onChange?: () => void,
  ) {
    this.doc = this.read();
    for (const item of this.doc.items) this.items.set(item.id, item);
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.doc = this.read();
    this.items.clear();
    for (const item of this.doc.items) this.items.set(item.id, item);
  }

  /** 按开始时间升序；时间相同按创建时间稳定排序。 */
  list(): Todo[] {
    return [...this.items.values()].sort(
      (a, b) =>
        a.startAt.localeCompare(b.startAt) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  }

  get(id: string): Todo | null {
    return this.items.get(id) ?? null;
  }

  create(input: TodoCreateInput): Todo {
    if (!isRecord(input)) throw new Error("待办参数不合法。");
    const title = str(input.title).trim();
    if (title === "") throw new Error("待办标题不能为空。");
    const start = parseTime(input.startAt, "开始时间");
    const endInput = input.endAt === undefined ? null : parseTime(input.endAt, "结束时间");
    const end = endInput ?? start + DEFAULT_DURATION_MS;
    if (end < start) throw new Error("结束时间不能早于开始时间。");

    const priority = input.priority === undefined ? DEFAULT_TODO_PRIORITY : input.priority;
    if (!isTodoPriority(priority)) throw new Error("优先级只能是 1 / 2 / 3。");
    const status = input.status === undefined ? "open" : input.status;
    if (!isTodoStatus(status)) throw new Error("待办状态只能是未完成 / 已完成。");
    const remind = input.remindBeforeMinutes === undefined
      ? DEFAULT_TODO_REMINDER
      : input.remindBeforeMinutes;
    if (!isTodoReminderMinutes(remind)) {
      throw new Error("提前提醒只能是 30 分钟 / 1 小时 / 2 小时 / 4 小时 / 1 天。");
    }

    const now = nowIso();
    const todo: Todo = {
      id: newId("todo_"),
      title,
      priority,
      status,
      note: str(input.note),
      startAt: new Date(start).toISOString(),
      endAt: new Date(end).toISOString(),
      remindBeforeMinutes: remind,
      actions: normalizeActions(input.actions),
      jobId: normalizeJobId(input.jobId),
      source:
        input.source === "agent" || input.source === "job-stage" ? input.source : "manual",
      remindedAdvanceAt: null,
      remindedStartAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.put(todo);
    return todo;
  }

  update(id: string, patch: TodoUpdateInput): Todo {
    const current = this.mustGet(id);
    if (!isRecord(patch)) throw new Error("待办更新参数不合法。");
    const next: Todo = { ...current, updatedAt: nowIso() };

    if (patch.title !== undefined) {
      const title = str(patch.title).trim();
      if (title === "") throw new Error("待办标题不能为空。");
      next.title = title;
    }
    if (patch.priority !== undefined) {
      if (!isTodoPriority(patch.priority)) throw new Error("优先级只能是 1 / 2 / 3。");
      next.priority = patch.priority as TodoPriority;
    }
    if (patch.status !== undefined) {
      if (!isTodoStatus(patch.status)) throw new Error("待办状态只能是未完成 / 已完成。");
      next.status = patch.status as TodoStatus;
    }
    if (patch.note !== undefined) next.note = str(patch.note);
    if (patch.remindBeforeMinutes !== undefined) {
      if (!isTodoReminderMinutes(patch.remindBeforeMinutes)) {
        throw new Error("提前提醒只能是 30 分钟 / 1 小时 / 2 小时 / 4 小时 / 1 天。");
      }
      next.remindBeforeMinutes = patch.remindBeforeMinutes as TodoReminderMinutes;
    }
    if (patch.actions !== undefined) next.actions = normalizeActions(patch.actions);
    if (patch.jobId !== undefined) next.jobId = normalizeJobId(patch.jobId);

    const timeChanged = patch.startAt !== undefined || patch.endAt !== undefined;
    if (patch.startAt !== undefined || patch.endAt !== undefined) {
      const start =
        patch.startAt !== undefined
          ? parseTime(patch.startAt, "开始时间")
          : Date.parse(current.startAt);
      let end =
        patch.endAt !== undefined
          ? parseTime(patch.endAt, "结束时间")
          : Date.parse(current.endAt);
      // 只改了开始时间且旧结束时间已被越过：自动顺延 1 小时，避免存出倒挂的时间段。
      if (patch.endAt === undefined && end < start) end = start + DEFAULT_DURATION_MS;
      if (end < start) throw new Error("结束时间不能早于开始时间。");
      next.startAt = new Date(start).toISOString();
      next.endAt = new Date(end).toISOString();
    }

    const reminderChanged =
      next.remindBeforeMinutes !== current.remindBeforeMinutes || timeChanged;
    if (reminderChanged) {
      next.remindedAdvanceAt = null;
      next.remindedStartAt = null;
    }

    this.put(next);
    return next;
  }

  remove(id: string): void {
    if (!this.items.delete(id)) throw new Error(`待办不存在：${id}`);
    this.persist();
    this.notifyChanged();
  }

  /** 调度器发送提醒后记账：静默落盘（界面不展示这两个时间戳，不额外刷新页面）。 */
  markReminderFired(
    id: string,
    trigger: "advance" | "start",
    at = nowIso(),
    alsoMarkOther = false,
  ): Todo | null {
    const current = this.items.get(id);
    if (current === undefined) return null;
    const next: Todo = {
      ...current,
      remindedAdvanceAt:
        trigger === "advance" || alsoMarkOther ? at : current.remindedAdvanceAt,
      remindedStartAt:
        trigger === "start" || alsoMarkOther ? at : current.remindedStartAt,
    };
    this.items.set(id, next);
    this.persist();
    return next;
  }

  private mustGet(id: string): Todo {
    const current = this.items.get(id);
    if (current === undefined) throw new Error(`待办不存在：${id}`);
    return current;
  }

  private put(todo: Todo): void {
    this.items.set(todo.id, todo);
    this.persist();
    this.notifyChanged();
  }

  private notifyChanged(): void {
    try {
      this.onChange?.();
    } catch {
      // 广播失败不影响写盘本身。
    }
  }

  private file(): string {
    return this.workspace.todos;
  }

  private persist(): void {
    const doc: TodoDoc = {
      version: VERSION,
      items: [...this.items.values()].sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      ),
    };
    this.doc = doc;
    writeJsonFile(this.file(), doc);
  }

  private read(): TodoDoc {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file(), "utf8"));
      if (!isRecord(raw) || !Array.isArray(raw.items)) return emptyDoc();
      const items: Todo[] = [];
      for (const entry of raw.items) {
        const revived = reviveTodo(entry);
        if (revived !== null) items.push(revived);
      }
      return { version: VERSION, items };
    } catch {
      return emptyDoc();
    }
  }
}

function emptyDoc(): TodoDoc {
  return { version: VERSION, items: [] };
}

function parseTime(value: unknown, label: string): number {
  const text = str(value).trim();
  if (text === "") throw new Error(`${label}不能为空。`);
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new Error(`${label}格式不正确：${text}`);
  return ms;
}

function normalizeJobId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = str(value).trim();
  return text === "" || text === "null" ? null : text;
}

function normalizeActions(input: unknown): TodoAction[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("备注按钮必须是数组。");
  if (input.length > MAX_ACTIONS) throw new Error(`备注按钮最多 ${MAX_ACTIONS} 个。`);
  const result: TodoAction[] = [];
  const usedIds = new Set<string>();
  for (const raw of input) {
    if (!isRecord(raw)) throw new Error("备注按钮格式不正确。");
    const type = str(raw.type);
    if (type === "panel") {
      const panel = str(raw.panel);
      if (!PANEL_KINDS.has(panel)) throw new Error("备注按钮的面板类型不正确。");
      const targetId = str(raw.targetId).trim();
      if ((panel === "job" || panel === "company") && targetId === "") {
        throw new Error("打开岗位 / 公司面板需要指定对应 id。");
      }
      let id = str(raw.id).trim();
      if (id === "" || usedIds.has(id)) id = newId("act_");
      usedIds.add(id);
      const label = str(raw.label).trim() || defaultActionLabel(type, panel);
      result.push({
        id,
        type: "panel",
        label,
        panel: panel as PanelKind,
        ...(targetId === "" ? {} : { targetId }),
      });
      continue;
    }
    if (type === "interview") {
      const jobId = str(raw.jobId).trim();
      if (jobId === "") throw new Error("「前往面试」按钮需要关联一个岗位。");
      let id = str(raw.id).trim();
      if (id === "" || usedIds.has(id)) id = newId("act_");
      usedIds.add(id);
      result.push({
        id,
        type: "interview",
        label: str(raw.label).trim() || defaultActionLabel(type, ""),
        jobId,
      });
      continue;
    }
    throw new Error("备注按钮类型只能是 panel / interview。");
  }
  return result;
}

function defaultActionLabel(type: string, panel: string): string {
  if (type === "interview") return "前往面试";
  switch (panel) {
    case "job":
      return "打开岗位";
    case "jobs":
      return "打开岗位列表";
    case "company":
      return "打开公司";
    case "companies":
      return "打开公司列表";
    case "resume":
      return "打开简历";
    case "workflow":
      return "打开任务流";
    default:
      return "打开面板";
  }
}

function reviveTodo(raw: unknown): Todo | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id).trim();
  const title = str(raw.title).trim();
  if (id === "" || title === "") return null;
  const start = Date.parse(str(raw.startAt));
  if (!Number.isFinite(start)) return null;
  let end = Date.parse(str(raw.endAt));
  if (!Number.isFinite(end) || end < start) end = start + DEFAULT_DURATION_MS;
  const priority = isTodoPriority(raw.priority) ? raw.priority : DEFAULT_TODO_PRIORITY;
  const status = isTodoStatus(raw.status) ? raw.status : "open";
  const remind = isTodoReminderMinutes(raw.remindBeforeMinutes)
    ? raw.remindBeforeMinutes
    : DEFAULT_TODO_REMINDER;
  let actions: TodoAction[] = [];
  try {
    actions = normalizeActions(Array.isArray(raw.actions) ? raw.actions : []);
  } catch {
    actions = [];
  }
  const now = nowIso();
  return {
    id,
    title,
    priority,
    status,
    note: str(raw.note),
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    remindBeforeMinutes: remind,
    actions,
    jobId: normalizeJobId(raw.jobId),
    source:
      raw.source === "agent" || raw.source === "job-stage" ? raw.source : "manual",
    remindedAdvanceAt: str(raw.remindedAdvanceAt) || null,
    remindedStartAt: str(raw.remindedStartAt) || null,
    createdAt: str(raw.createdAt) || now,
    updatedAt: str(raw.updatedAt) || now,
  };
}

/** 岗位状态推进到面试类阶段（含「一面 / 二面 / 终面 / 面试…」）且时间在未来时，生成待办入参。 */
export function interviewStageTodoInput(
  job: Pick<Job, "id" | "title">,
  stage: string,
  occurredAt: string,
  note: string,
  nowMs = Date.now(),
): TodoCreateInput | null {
  if (!/面/.test(stage)) return null;
  const at = Date.parse(occurredAt);
  if (!Number.isFinite(at) || at <= nowMs) return null;
  const startIso = new Date(at).toISOString();
  const endIso = new Date(at + DEFAULT_DURATION_MS).toISOString();
  const trimmedNote = note.trim();
  return {
    title: `${stage} · ${job.title}`,
    startAt: startIso,
    endAt: endIso,
    priority: 2,
    status: "open",
    note:
      trimmedNote === ""
        ? `自动添加到待办：${job.title} 推进到「${stage}」`
        : `自动添加到待办：${job.title} 推进到「${stage}」\n${trimmedNote}`,
    remindBeforeMinutes: 60,
    jobId: job.id,
    source: "job-stage",
    actions: [
      { type: "panel", panel: "job", targetId: job.id, label: "打开岗位" },
      { type: "interview", jobId: job.id, label: "前往面试" },
    ],
  };
}
