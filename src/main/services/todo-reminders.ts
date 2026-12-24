import type { Todo, WorkspaceInfo } from "@shared/types";
import { todoPriorityLabel, todoReminderLabel } from "@shared/types";

import type { SystemNotifyInput } from "../app/system-notify";
import { log } from "../logging/service";
import type { NotifyService } from "./notify";
import type { TodosStore } from "../stores/todos";

/** 调度周期：30 秒足够覆盖分钟级的待办提醒。 */
const TICK_MS = 30_000;
/** 应用关着错过提醒时最多补发 24 小时内的；更早的只记账不打扰。 */
const CATCHUP_MS = 24 * 60 * 60_000;

export interface TodoReminderDeps {
  /** 索引里的全部工作空间：后台空间里的待办到点同样要提醒。 */
  workspaces: () => WorkspaceInfo[];
  /** 按工作空间取待办存储；有活跃会话时返回同一份，没有时临时读盘。 */
  todosFor: (workspaceId: string) => TodosStore;
  notify: NotifyService;
  systemNotify: (input: SystemNotifyInput) => void;
  workspaceName?: (workspaceId: string) => string;
  /** 可注入时钟（冒烟测试推进到点时刻）。 */
  now?: () => number;
}

/**
 * 待办定时提醒：遍历全部工作空间的待办，在「开始时间 - 提前提醒」与「开始时间」
 * 两个时刻发送系统通知并尝试发邮件。
 *
 * - 每个触发点只发一次（已发送时间戳记在待办上，跨重启同样不重发）；
 * - 状态已完成的不提醒；
 * - 邮件未配置 / 发送失败只记日志，不阻止系统通知，也不反复重试；
 * - 改了开始时间或提前提醒后旧的时间戳清空，会按新的时间重新提醒。
 */
export class TodoReminderService {
  private ticker: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly now: () => number;

  constructor(private readonly deps: TodoReminderDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.ticker !== null) return;
    void this.tick();
    this.ticker = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.ticker.unref?.();
  }

  stopAll(): void {
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  /** 跑一轮提醒检查；返回本次真正发出的提醒条数（冒烟测试直接调用）。 */
  async tick(nowMs = this.now()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let sent = 0;
    try {
      for (const workspace of this.deps.workspaces()) {
        sent += await this.processWorkspace(workspace, nowMs);
      }
    } catch (cause) {
      log("task", "todo-reminder:failed", {
        level: "warn",
        error: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      this.ticking = false;
    }
    return sent;
  }

  private async processWorkspace(workspace: WorkspaceInfo, nowMs: number): Promise<number> {
    const store = this.deps.todosFor(workspace.id);
    let sent = 0;
    for (const todo of store.list()) {
      if (todo.status === "done") continue;
      const startMs = Date.parse(todo.startAt);
      if (!Number.isFinite(startMs)) continue;
      const advanceMs = startMs - todo.remindBeforeMinutes * 60_000;
      const atIso = new Date(nowMs).toISOString();

      if (nowMs >= startMs) {
        if (todo.remindedStartAt !== null) continue;
        if (nowMs - startMs <= CATCHUP_MS) {
          await this.notify(todo, "start", workspace, nowMs);
          sent += 1;
        }
        // 开始时间已到：提前提醒不必再补发；补发窗口外的旧待办只静默记账。
        store.markReminderFired(todo.id, "start", atIso, true);
        continue;
      }

      if (nowMs >= advanceMs && todo.remindedAdvanceAt === null) {
        if (nowMs - advanceMs <= CATCHUP_MS) {
          await this.notify(todo, "advance", workspace, nowMs);
          sent += 1;
        }
        store.markReminderFired(todo.id, "advance", atIso, false);
      }
    }
    return sent;
  }

  private async notify(
    todo: Todo,
    trigger: "advance" | "start",
    workspace: WorkspaceInfo,
    nowMs: number,
  ): Promise<void> {
    const heading = trigger === "advance" ? "待办即将开始" : "待办开始时间到了";
    const range = formatRange(todo.startAt, todo.endAt);
    const body =
      trigger === "advance"
        ? `${todo.title} · ${range}（${todoReminderLabel(todo.remindBeforeMinutes)}）`
        : `${todo.title} · ${range}`;

    this.deps.systemNotify({
      title: `GoodJob · ${heading}`,
      body: clipNotification(body),
      force: true,
    });

    const lines = [
      `## ${heading}`,
      "",
      `- 事项：${todo.title}`,
      `- 时间：${range}`,
      `- 优先级：${todoPriorityLabel(todo.priority)}`,
    ];
    if (trigger === "advance") {
      lines.push(`- 提前提醒：${todoReminderLabel(todo.remindBeforeMinutes)}`);
    }
    if (todo.note.trim() !== "") {
      lines.push("", "### 备注", "", todo.note.trim());
    }
    if (todo.actions.length > 0) {
      lines.push("", `- 备注按钮：${todo.actions.map((action) => action.label).join("、")}`);
    }
    const summary = lines.join("\n");

    try {
      await this.deps.notify.sendNotification(summary);
    } catch (cause) {
      log("task", "todo-reminder:mail-failed", {
        level: "warn",
        workspace: workspace.id,
        todoId: todo.id,
        trigger,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
    void nowMs;
  }
}

function clipNotification(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > 160 ? `${single.slice(0, 160)}…` : single;
}

function formatRange(startAt: string, endAt: string): string {
  const start = new Date(startAt);
  const end = new Date(endAt);
  const pad = (value: number): string => String(value).padStart(2, "0");
  const day = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const startClock = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
  const sameDay =
    end.getFullYear() === start.getFullYear() &&
    end.getMonth() === start.getMonth() &&
    end.getDate() === start.getDate();
  if (sameDay) {
    return `${day} ${startClock}–${pad(end.getHours())}:${pad(end.getMinutes())}`;
  }
  const endDay = `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`;
  const endClock = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
  return `${day} ${startClock} – ${endDay} ${endClock}`;
}
