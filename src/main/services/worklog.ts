import { ToolLoopAgent, stepCountIs } from "ai";

import type { WorkspaceInfo } from "@shared/types";

import type { MemoryStore } from "../stores/memory";
import type { ModelsStore } from "../stores/models";

import { worklogTools } from "../agent/tools/shared";
import { createLanguageModel, requireActiveModel } from "../agent/model-provider";
import { log, withLogWorkspace } from "../logging/service";

/**
 * 每日工作日志（AGENTS.md 的 Memory/ 约定）。
 *
 * 每天到点（默认 23:30 本地时间）派一个子 Agent：读当天的运行日志
 * （根目录 logs/<date>/runs.jsonl，已脱敏截断），整理成 Memory/worklog/<date>.md。
 * 会话里的主 Agent / 子 Agent 只读这份日志（worklog_list / worklog_read），不写。
 *
 * 三条纪律：
 * - **不伪造**：没有可用模型就跳过并记日志，不写一份空壳日志；
 * - **不重复**：这一步的产出就是文件本身——已有内容的日期不再自动生成；
 * - **不打断**：调度只跑在 main，失败只记日志，等下一天（或用户手动重跑）。
 */

/** tick 周期：分钟级足够，触发点是固定的 HH:mm。 */
const TICK_MS = 5 * 60_000;
/** 当天日志的生成时刻（本地时间）：晚上收工后，运行日志已经攒够。 */
const DUE_HOUR = 23;
const DUE_MINUTE = 30;

export interface WorklogDeps {
  models: ModelsStore;
  /** 索引里的全部工作空间：到点逐个判断，不只看当前活动空间。 */
  workspaces: () => WorkspaceInfo[];
  /** 按工作空间取记忆存储；没有会话时临时建一个（只读 Memory/，不加载业务数据）。 */
  memoryFor: (workspaceId: string) => MemoryStore;
  /** 「这一天有没有改动」：没有就不调模型、不写文件。 */
  activity: { has: (workspaceId: string, date: string) => boolean };
}

export class WorklogService {
  private readonly pending = new Map<string, Promise<string>>();
  /** 本次进程里已经尝试过的 (空间, 日期)：失败不无限重试。 */
  private readonly attempted = new Set<string>();
  private ticker: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(private readonly deps: WorklogDeps) {}

  start(): void {
    if (this.ticker !== null) return;
    // 首启先跑一次：补上「应用关着的那天」漏掉的日志（只在没有文件且当天有日志时）。
    void this.tick();
    this.ticker = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.ticker.unref?.();
  }

  /** 应用退出：停调度。正在跑的那一次会自然结束（写回各自工作空间的文件）。 */
  stopAll(): void {
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    this.attempted.clear();
  }

  /**
   * 生成某个工作空间某一天（默认今天）的工作日志。同一个 (空间, 日期) 不会并行跑两次。
   * 手动触发（右栏「记忆」页签）与每日调度走这同一条路径。
   */
  generate(workspaceId: string, date = localDate(Date.now())): Promise<string> {
    const key = `${workspaceId}:${date}`;
    const existing = this.pending.get(key);
    if (existing !== undefined) return existing;
    if (!this.deps.activity.has(workspaceId, date)) {
      return Promise.reject(new Error("这一天没有改动，未生成日志。"));
    }
    const task = this.run(workspaceId, date).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, task);
    return task;
  }

  /** 每日调度：到点生成今天的；顺手补上昨天没生成的（应用关着的那天）。 */
  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = new Date();
      for (const workspace of this.deps.workspaces()) {
        const memory = this.deps.memoryFor(workspace.id);
        for (const date of [localDate(now.getTime()), localDate(now.getTime() - 24 * 60 * 60_000)]) {
          if (date === localDate(now.getTime()) && !isDue(now)) continue;
          if (!this.deps.activity.has(workspace.id, date)) continue;
          if (memory.hasWorklog(date)) continue;
          const key = `${workspace.id}:${date}`;
          if (this.attempted.has(key)) continue;
          this.attempted.add(key);
          await this.generate(workspace.id, date).catch((cause: unknown) => {
            log("task", "worklog:failed", {
              level: "warn",
              workspace: workspace.id,
              date,
              error: errorMessage(cause),
            });
          });
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /** 真正的那一次：拿模型 → 带工具的 Agent 读日志 → 写文件（模型没写就兜底落正文）。 */
  private async run(workspaceId: string, date: string): Promise<string> {
    // 先绑住这个工作空间：生成要跑几十秒，期间别的空间继续工作不能把日记写串。
    const memory = this.deps.memoryFor(workspaceId).capture();
    const resolved = await requireActiveModel(this.deps.models);
    const model = createLanguageModel(resolved, {
      source: "task",
      trace: `worklog:${date}`,
      fields: { kind: "worklog", date },
    });
    log("task", "worklog:start", {
      trace: `worklog:${date}`,
      workspace: workspaceId,
      date,
      model: resolved.modelName,
    });

    const agent = new ToolLoopAgent({
      model,
      instructions: WORKLOG_INSTRUCTIONS.replaceAll("{{date}}", date),
      tools: worklogTools(memory, date),
      // 读几批日志 + 写一次文件，十来步足够；长了就是在空转。
      stopWhen: stepCountIs(12),
      maxOutputTokens: 8_000,
    });

    const startedAt = Date.now();
    const result = await withLogWorkspace(workspaceId, () =>
      agent.generate({ prompt: `为 ${date} 生成工作日志。` }),
    );
    const text = result.text.trim();
    // 模型没调 worklog_write 时把正文兜底落盘：日志是给用户看的，不能因为少一次工具调用就丢。
    if (!memory.hasWorklog(date)) {
      if (text === "") throw new Error("模型没有产出日志内容。");
      memory.writeWorklog(date, `${text}\n`);
    }
    log("task", "worklog:finish", {
      trace: `worklog:${date}`,
      workspace: workspaceId,
      date,
      ms: Date.now() - startedAt,
      steps: result.steps.length,
    });
    return memory.readWorklog(date);
  }
}

/** 当天到点了没有（本地时间）。 */
export function isDue(now: Date): boolean {
  const due = new Date(now);
  due.setHours(DUE_HOUR, DUE_MINUTE, 0, 0);
  return now.getTime() >= due.getTime();
}

/** 本地日期 YYYY-MM-DD（日志文件名与系统日志目录名同一口径）。 */
export function localDate(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 日志整理助手的指令：只按运行日志说事实，格式固定成四节。 */
const WORKLOG_INSTRUCTIONS = [
  "你是 GoodJob 的工作日志整理助手。任务：把 {{date}} 这一天真实发生的工作整理成一份给用户看的日志。",
  "",
  "工作方式：",
  "1. 先用 system_log_read 读这一天的运行日志（最新在前）。按来源分批读：先 source=agent，再 workflow / subagent，再 task / browser；必要时用 keyword 搜岗位名、公司名、简历、投递。",
  "2. 日志是脱敏截断的诊断记录：只根据它们陈述事实，不推测用户没做过的事，不要在正文里罗列内部字段名或 trace id。",
  "3. 写之前用 worklog_read_current 看这一天是否已经写过；已有内容要保留原有小节、把新事实补进去，不要整篇重写丢掉旧内容。",
  "4. 用 worklog_write 写入完整 Markdown（整体覆写这一天）。",
  "",
  "格式（简体中文；某节确实没有内容就写「今天没有相关记录」）：",
  "# 工作日志 {{date}}",
  "## 今天做了什么",
  "- 一条一件事：对象（岗位 / 公司 / 简历名）+ 做了什么 + 结果。",
  "## 产出",
  "- 新建或改动了什么（岗位建档、定制稿、话术、评分报告、投递、偏好），用户在哪个页签能看到。",
  "## 未完成与待办",
  "- 半途中断 / 失败重试 / 等用户确认的动作。",
  "## 值得记住",
  "- 只有当日志里出现明确的用户偏好或约定时列 1-3 条；没有就整节省略。注意：你**不写** Memory.md，用户要求记住时才由主 Agent 写。",
  "",
  "要求：真实、简短、可扫读，每条不超过两行；不编造数字与结论；一天的事写一页以内。",
].join("\n");
