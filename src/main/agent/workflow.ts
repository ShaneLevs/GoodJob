import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ToolLoopAgent, isLoopFinished, pruneMessages } from "ai";

import {
  MAX_WORKFLOW_TASKS,
  SUBAGENT_USER_CANCELED_REASON,
  type ConversationKey,
  type DispatchActivity,
  type InboxTaskResult,
  type SubagentRole,
  type SubagentStatus,
  type WorkflowState,
  type WorkflowStatus,
  type WorkflowTask,
} from "@shared/types";

import { ensureDir, writeJsonFile, type WorkspacePaths } from "../workspace/paths";
import { log, withLogWorkspace } from "../logging/service";
import { contextBudget, modelMessagesTokens } from "./context";
import type { AgentDeps } from "./deps";
import type { DispatchBoard } from "./dispatch-board";
import { buildInstructions } from "./instructions";
import { createTaskLiveTrace, type TaskLiveTrace } from "./live-trace";
import { createLanguageModelChain, requireModelChain } from "./model-provider";
import { scenarioOf } from "./skills";
import { subagentSkillIndex, subagentToolsFor } from "./tools";

/**
 * 时间预算集中在这里，公私两个入口共用；测试可通过 `WorkflowService` 构造参数的
 * `timeouts` 注入毫秒级预算，不依赖真等 20 分钟。
 *
 * 子 agent 的步数仍然不设上限（长任务本来就该跑到模型自己收尾），但总时长有硬预算：
 * 到点复用中止路径（abort signal）真的停掉模型请求，不留在后台烧 token。
 *
 * 依据：
 * - resume / job 以本地读写 + 模型写作为主，20 分钟足够；再久基本是卡住而不是慢。
 * - companies / jobs 要联网调研站点 / 逐条抓 JD，放宽到 25 分钟。
 * - 一条工作流最多 20 个任务、分多个波次；90 分钟覆盖正常的两三波长任务，
 *   同时也是单条工作流的总成本上限。
 * - 单次 AI 接口调用的 15 分钟超时（`agent/model-timeout.ts`）仍然独立生效，
 *   它只管一次请求，挡的是网关卡死。
 */
export const SUBAGENT_TASK_TIMEOUT_MS: Readonly<Record<SubagentRole, number>> = {
  resume: 20 * 60_000,
  job: 20 * 60_000,
  companies: 25 * 60_000,
  jobs: 25 * 60_000,
};
export const WORKFLOW_TOTAL_BUDGET_MS = 90 * 60_000;

/** 时间预算的注入入口：只给测试缩短，生产走上面的默认值。 */
export interface WorkflowTimeouts {
  /** 按角色的单任务预算（毫秒）；未给的沿用默认值。 */
  taskTimeoutMs?: Partial<Record<SubagentRole, number>>;
  /** 整条工作流的总预算（毫秒），默认 90 分钟。 */
  workflowBudgetMs?: number;
}

/** 子 agent 输出回灌 GoodJob 时的截断上限。 */
const SUBAGENT_SUMMARY_LIMIT = 20_000;
/** 子 agent 循环中途裁剪旧工具结果时保留的消息条数（见 runtime 的同名参数）。 */
const INLINE_PRUNE_KEEP_MESSAGES = 6;

export interface WorkflowTaskInput {
  id: string;
  agent: SubagentRole;
  title: string;
  instruction: string;
  dependsOn?: string[];
  targetId?: string | null;
  /** 并行隔离键：同键串行、异键并行（见 `WorkflowTask.parallelKey`）。 */
  parallelKey?: string | null;
}

export interface WorkflowRunInput {
  key: ConversationKey;
  title: string;
  tasks: WorkflowTaskInput[];
  signal?: AbortSignal;
}

/** 排队中的工作流：run 真正执行，done 在它结束（或被取消）时 resolve。 */
interface QueuedWorkflow {
  run: () => Promise<void>;
  done: Promise<void>;
  resolve: () => void;
  /** 排队期间被用户停止时调用：负责把状态收成终态并回执。 */
  onCancel?: () => void;
  cancelled: boolean;
}

/**
 * 子任务生命周期的钩子。派发改成非阻塞之后，结果要靠这里回传：
 * 收件箱订阅它写回执，界面订阅它刷新；`runSubagent` / `runWorkflow` 的返回值
 * 只用于「就地问结果」的老路径。
 */
export interface WorkflowHooks {
  onTaskStart?(event: { key: ConversationKey; workflowId: string; task: WorkflowTask }): void;
  onTaskDone?(event: {
    key: ConversationKey;
    workflowId: string;
    task: WorkflowTask;
    summary: string;
  }): void;
  onTaskFailed?(event: {
    key: ConversationKey;
    workflowId: string;
    task: WorkflowTask;
    error: string;
  }): void;
  /** 子 agent 每调一个工具就报一次（原始工具名）：活动条靠它显示「正在读取简历」。 */
  onTaskProgress?(event: {
    key: ConversationKey;
    workflowId: string;
    taskId: string;
    tool: string;
  }): void;
  /** 用户手动终止了某个工作流任务（单任务派发走 onSubagentDone，不重复调）。 */
  onTaskCanceled?(event: {
    key: ConversationKey;
    workflowId: string;
    task: WorkflowTask;
  }): void;
  /** 单任务后台派发结束（成功或失败都调一次）。工作流不走这里。 */
  onSubagentDone?(event: { key: ConversationKey; task: WorkflowTask }): void;
  /** 整条工作流结束（含被中止）。单任务派发不会触发它。 */
  onWorkflowDone?(event: { key: ConversationKey; state: WorkflowState }): void;
}

export interface WorkflowRunResult {  workflowId: string;
  status: WorkflowStatus;
  tasks: Array<{
    id: string;
    agent: SubagentRole;
    title: string;
    status: SubagentStatus;
    summary: string | null;
    error: string | null;
  }>;
}

export interface SubagentRunInput {
  /** 发起这条子任务的对话 key：子 Agent 与主 Agent 共用同一份会话生效模型。 */
  key: ConversationKey;
  agent: SubagentRole;
  title: string;
  instruction: string;
  targetId?: string | null;
  signal?: AbortSignal;
}

/** 后台派发一条子任务：多了调用方给的 taskId。 */
export interface SubagentDispatchInput extends SubagentRunInput {
  taskId: string;
}

const ROLES: readonly SubagentRole[] = ["resume", "companies", "jobs", "job"];
const TASK_STATUSES: readonly SubagentStatus[] = [
  "pending",
  "running",
  "done",
  "failed",
  "blocked",
];
const WORKFLOW_STATUSES: readonly WorkflowStatus[] = ["pending", "running", "done", "failed"];

/**
 * GoodJob 的子任务调度器。
 *
 * 两类入口：
 * - `runSubagent`：单个角色的一次性任务，不产生工作流（右侧栏不出现流程图）。
 * - `runWorkflow`：带依赖的多任务，按波次并行执行，状态实时推渲染层并落盘。
 *
 * 子 agent 默认拿不到浏览器 / 通知 / 上传 / 会话工具：AI SDK 的 subagent 不支持
 * toolApproval，若把有副作用的浏览器 / 邮件工具放进去，现有审批门会被绕过。
 * 子 agent 只做各自模块的本地读写与产出，结果回到 GoodJob 再统一答复。
 */
export class WorkflowService {
  private dir: string;
  private readonly cache = new Map<ConversationKey, WorkflowState>();
  private readonly controllers = new Set<AbortController>();
  /** 按对话归组的在跑控制器：后台派发的任务不随主 run 停，要单独收。 */
  private readonly controllersByKey = new Map<ConversationKey, Set<AbortController>>();
  /**
   * 每个正在跑的子 agent 一把控制器：用户在活动条 / 实时弹窗里可以只终止其中一个，
   * 不影响同一工作流里的其他任务。key 是 `activityId:taskId`。
   */
  private readonly taskControllers = new Map<
    string,
    { key: ConversationKey; activityId: string; taskId: string; controller: AbortController }
  >();
  /** 每条对话同时只跑一条工作流（避免两个子 agent 同时写同一份数据），后来的排队。 */
  private readonly active = new Map<ConversationKey, WorkflowState>();
  /** 排队：同一条对话再派工作流时不报错，前一条跑完自动接上（顺序执行）。 */
  private readonly queues = new Map<ConversationKey, QueuedWorkflow[]>();
  /** 正在排空队列的对话（保证一条对话只有一个 drain 循环）。 */
  private readonly draining = new Set<ConversationKey>();
  /** 所有在跑的预算计时器：任务结束 / 工作流结束 / abortAll / 切工作区时统一收掉。 */
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly taskTimeoutMs: Readonly<Record<SubagentRole, number>>;
  private readonly workflowBudgetMs: number;

  private markActive(state: WorkflowState): void {
    this.active.set(state.key, state);
  }

  private releaseActive(state: WorkflowState): void {
    if (this.active.get(state.key) === state) this.active.delete(state.key);
  }

  /**
   * 登记一只预算计时器：到点执行 `fire`，任务 / 工作流收尾时调返回的函数清掉。
   * `unref` 让计时器本身不阻止进程退出（即便某条异常路径漏清，也不会吊住进程）。
   */
  private scheduleTimer(ms: number, fire: () => void): () => void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fire();
    }, ms);
    (timer as { unref?: () => void }).unref?.();
    this.timers.add(timer);
    return () => {
      if (this.timers.delete(timer)) clearTimeout(timer);
    };
  }

  /** 一次清掉全部预算计时器（abortAll / 切工作区）。 */
  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  /**
   * 同一对话的工作流排队：后面的派发等前面的结束再开始。
   * 排队不是限制，而是让「再给这两条岗位出稿」不用干等上一条整条跑完。
   * 返回的 Promise 在这一条真正执行结束时 resolve（阻塞派发据此等结果）；
   * 用户点停止（`abort(key)`）时，还排着的条目会被标记取消、不会开跑。
   */
  private runChained(key: ConversationKey, entry: QueuedWorkflow): Promise<void> {
    const list = this.queues.get(key) ?? [];
    list.push(entry);
    this.queues.set(key, list);
    if (!this.draining.has(key)) {
      this.draining.add(key);
      void this.drainChain(key);
    }
    return entry.done;
  }

  /** 顺序跑完一条对话排队的全部工作流。 */
  private async drainChain(key: ConversationKey): Promise<void> {
    try {
      while (true) {
        const head = this.queues.get(key)?.[0];
        if (head === undefined) break;
        if (head.cancelled) {
          head.resolve();
        } else {
          try {
            await head.run();
          } catch {
            // 一条失败不能把后面的队列一起吞掉。
          } finally {
            head.resolve();
          }
        }
        const list = this.queues.get(key);
        if (list === undefined) break;
        if (list[0] === head) list.shift();
      }
    } finally {
      this.queues.delete(key);
      this.draining.delete(key);
    }
  }

  /** 把一条没跑起来的工作流收成终态（排队期间被取消 / 界面显示「运行中」的假象）。 */
  private finalizeCancelled(state: WorkflowState): void {
    // 只处理「没在跑」的那一份：同一对话可能还有另一条工作流正在跑。
    if (this.active.get(state.key) === state) return;
    if (state.status !== "running") return;
    const now = new Date().toISOString();
    for (const task of state.tasks) {
      if (task.status === "running" || task.status === "pending") {
        task.status = "blocked";
        task.error = "排队期间被取消。";
        task.finishedAt = now;
      }
    }
    state.status = "failed";
    state.updatedAt = now;
    this.persist(state);
    this.emit(state);
  }

  constructor(
    private readonly deps: AgentDeps,
    workspace: WorkspacePaths,
    private readonly emit: (state: WorkflowState) => void,
    private readonly hooks: WorkflowHooks = {},
    /** 派发活动面板（对话顶部的活动条）；不传时活动接口全部静默。 */
    private readonly board: DispatchBoard | null = null,
    /** 时间预算；只给测试注入毫秒级值，生产用默认的 20 / 25 分钟与 90 分钟。 */
    timeouts: WorkflowTimeouts = {},
  ) {
    this.dir = workspace.workflows;
    this.taskTimeoutMs = { ...SUBAGENT_TASK_TIMEOUT_MS, ...timeouts.taskTimeoutMs };
    this.workflowBudgetMs = timeouts.workflowBudgetMs ?? WORKFLOW_TOTAL_BUDGET_MS;
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.abortAll();
    this.dir = workspace.workflows;
    this.cache.clear();
    // 旧工作空间的工作流还在收尾：清掉 active，让它的 commit 认不出自己而跳过，
    // 避免把上一个工作空间的状态写进新工作空间。
    this.active.clear();
    this.queues.clear();
    this.draining.clear();
    this.taskControllers.clear();
    // 活动只在内存里且属于旧工作空间：任务已被 abortAll 停掉，这里一并清空。
    this.board?.clear();
  }

  /** 有没有正在跑 / 排队的工作流（工作空间列表的「工作中」用）。 */
  hasActive(): boolean {
    return this.controllers.size > 0 || this.queues.size > 0 || this.draining.size > 0;
  }

  /**
   * 某条对话的后台任务状态（历史对话列表的角标用）。
   * `running` = 有工作流 / 子任务在执行；`queued` = 只有排队的、还没轮到。
   */
  statusOf(key: ConversationKey): "running" | "queued" | null {
    if (this.active.has(key) || (this.controllersByKey.get(key)?.size ?? 0) > 0) {
      return "running";
    }
    if ((this.queues.get(key)?.length ?? 0) > 0) return "queued";
    return null;
  }

  /** 当前 GoodJob 对话的最近一次工作流；没有时返回 null。 */
  get(key: ConversationKey): WorkflowState | null {
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.fileFor(key), "utf8"));
    } catch {
      return null;
    }
    const state = reviveWorkflow(raw, key);
    if (state === null) return null;

    // 上次退出应用时还在跑的任务已经不可能继续：把状态收成终态，
    // 否则右侧栏会永远显示「运行中」。
    if (state.status === "running") {
      const now = new Date().toISOString();
      for (const task of state.tasks) {
        if (task.status === "running") {
          task.status = "failed";
          task.error = "应用退出，任务被中断。";
          task.finishedAt = now;
        } else if (task.status === "pending") {
          task.status = "blocked";
          task.error = "工作流中断，任务未执行。";
          task.finishedAt = now;
        }
      }
      state.status = "failed";
      state.updatedAt = now;
      this.persist(state);
    }
    this.cache.set(key, state);
    return state;
  }

  /** 单个子 agent：直接在 GoodJob run 的 tool execute 里同步返回结果。 */
  async runSubagent(input: SubagentRunInput): Promise<{
    agent: SubagentRole;
    title: string;
    status: "done";
    summary: string;
  }> {
    this.validateRole(input.agent, input.targetId ?? null);
    const summary = await this.executeSubagent(
      input.key,
      input.agent,
      normalizeTarget(input.targetId),
      null,
      input.instruction.trim(),
      input.signal,
    );
    return { agent: input.agent, title: input.title.trim(), status: "done", summary };
  }

  /**
   * 后台派发单个子 agent：立刻返回，结果经 hooks 回到收件箱。
   *
   * 与 `runSubagent` 的区别只有生命周期：这里不继承主 run 的 abortSignal（用户
   * 停止主对话不该把已经派出去的活杀掉）。步数不设上限，总时长按角色预算
   * （`SUBAGENT_TASK_TIMEOUT_MS`）；用户也可以在活动条里单独终止它（`abortTask`），
   * 或用 `abort(key)` 停掉整条对话的后台任务。
   */
  dispatchSubagent(input: SubagentDispatchInput): { taskId: string } {
    this.validateRole(input.agent, input.targetId ?? null);
    const workflowId = input.taskId;
    const task: WorkflowTask = {
      id: input.taskId,
      agent: input.agent,
      title: input.title.trim(),
      instruction: input.instruction.trim(),
      targetId: normalizeTarget(input.targetId),
      parallelKey: null,
      dependsOn: [],
      status: "pending",
      startedAt: null,
      finishedAt: null,
      summary: null,
      error: null,
    };
    // onTaskStart 由 runDetached 统一发：这里再发一次会让界面把同一次任务画两遍。
    // 活动条要在派发返回的这一刻就出现，所以登记在启动之前。
    this.board?.register({
      key: input.key,
      id: workflowId,
      kind: "subagent",
      title: task.title,
      tasks: [task],
    });
    void this.runDetached(input.key, workflowId, [task]);
    log("workflow", "workflow:dispatch-subagent", {
      trace: workflowId,
      key: input.key,
      role: task.agent,
      targetId: task.targetId,
      title: task.title,
    });
    return { taskId: workflowId };
  }

  /** 活动退场：回执已经带进对话，记录改由回执卡承担。 */
  dropActivity(key: ConversationKey, activityId: string): void {
    this.board?.drop(key, activityId);
  }

  /** 一条对话的活动全部清掉（删除对话时）。 */
  dropActivities(key: ConversationKey): void {
    this.board?.remove(key);
  }

  /** 这条对话在跑的活动快照（界面挂载时补齐用）。 */
  activities(key: ConversationKey): DispatchActivity[] {
    return this.board?.list(key) ?? [];
  }
  /**
   * 后台派发一条工作流：立刻返回 workflowId，执行过程照旧推右侧流程图，
   * 结束时经 `onWorkflowDone` 把逐任务结果交给收件箱合成一条回执。
   */
  dispatchWorkflow(input: WorkflowRunInput): { workflowId: string; tasks: WorkflowTask[] } {
    const tasks = input.tasks.map((task) => this.toTask(task));
    if (tasks.length < 2) {
      throw new Error("只有一个任务时不要建工作流，直接调用 subagent_dispatch。");
    }
    if (tasks.length > MAX_WORKFLOW_TASKS) {
      throw new Error(`一次最多派发 ${MAX_WORKFLOW_TASKS} 个任务，请合并或分两次。`);
    }
    this.validateGraph(tasks);

    const state = this.newState(input, tasks);
    // 同一对话已有工作流在跑：排队，不报错。前一条结束时自动接上（顺序执行，
    // 避免两个子 agent 同时写同一份简历 / 岗位）。派发立刻返回，用户不必等。
    const queued = this.active.has(input.key);
    let resolveDone = (): void => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    void this.runChained(input.key, {
      done,
      resolve: resolveDone,
      cancelled: false,
      onCancel: () => {
        // 排队期间被取消：收掉活动条、把状态收成终态并推一条回执。
        this.board?.closeActivity(state.key, state.id, "排队期间被取消。");
        this.finalizeCancelled(state);
        // 给用户一条回执，别让取消静默消失。
        try {
          this.hooks.onWorkflowDone?.({ key: state.key, state });
        } catch {
          // 回执写失败不影响取消本身。
        }
      },
      run: async () => {
        this.markActive(state);
        this.board?.register({
          key: state.key,
          id: state.id,
          kind: "workflow",
          title: state.title,
          tasks,
        });
        this.commit(state);
        await this.executeWorkflow(state, undefined);
      },
    });
    log("workflow", "workflow:dispatch", {
      trace: state.id,
      key: input.key,
      title: state.title,
      queued,
      tasks: state.tasks.map((task) => ({ id: task.id, agent: task.agent, title: task.title })),
    });
    return { workflowId: state.id, tasks: tasks.map((task) => ({ ...task })) };
  }

  /**
   * 后台跑一组任务（单任务派发与工作流共用这个循环）。
   * 差别只在状态载体：单任务不建 WorkflowState，也就不推流程图。
   */
  private async runDetached(
    key: ConversationKey,
    workflowId: string,
    tasks: WorkflowTask[],
  ): Promise<void> {
    const link = this.linkSignal(key, undefined);
    try {
      for (const task of tasks) {
        if (link.signal.aborted) break;
        task.status = "running";
        task.startedAt = new Date().toISOString();
        this.hooks.onTaskStart?.({ key, workflowId, task });
        this.board?.updateTask(key, workflowId, task.id, {
          status: "running",
          startedAt: task.startedAt,
        });
        try {
          const trace = createTaskLiveTrace(this.board, key, workflowId, task.id);
          const summary = await this.executeSubagent(
            key,
            task.agent,
            task.targetId,
            task.parallelKey,
            task.instruction,
            link.signal,
            (tool) => {
              this.hooks.onTaskProgress?.({ key, workflowId, taskId: task.id, tool });
              this.board?.updateTask(key, workflowId, task.id, { progress: tool });
            },
            trace,
            { key, activityId: workflowId, taskId: task.id },
          );
          task.summary = summary;
          task.status = "done";
          task.finishedAt = new Date().toISOString();
          this.board?.updateTask(key, workflowId, task.id, {
            status: "done",
            summary,
            finishedAt: task.finishedAt,
          });
          this.hooks.onTaskDone?.({ key, workflowId, task, summary });
        } catch (error) {
          task.error = link.signal.aborted ? abortMessage(link.signal) : errorMessage(error);
          task.status = "failed";
          task.finishedAt = new Date().toISOString();
          this.board?.updateTask(key, workflowId, task.id, {
            status: "failed",
            error: task.error,
            finishedAt: task.finishedAt,
          });
          this.hooks.onTaskFailed?.({ key, workflowId, task, error: task.error });
        } finally {
          task.finishedAt ??= new Date().toISOString();
          this.hooks.onSubagentDone?.({ key, task });
        }
      }
    } finally {
      // 先摘控制器再推「活动结束」：历史列表的 statusOf 不会因为注销晚一步而残留「运行中」。
      link.dispose();
      // 循环没跑完就跳出（中止 / 提前退出）：没开跑的任务要落终态，否则活动条永远转圈。
      // 正常跑完时这段是空操作——所有任务都已经是终态。
      this.board?.closeActivity(
        key,
        workflowId,
        link.signal.aborted ? "任务被中止。" : "任务未执行。",
      );
      log("workflow", "workflow:subagent-done", {
        trace: workflowId,
        key,
        status: link.signal.aborted ? "aborted" : tasks[0]?.status,
        error: tasks[0]?.error ?? null,
      });
    }
  }

  /**
   * 多任务工作流：先校验图（唯一 id / 依赖存在 / 无环），再按依赖波次执行。
   * 依赖失败的任务标 blocked，不会拖住其他分支。
   */
  async runWorkflow(input: WorkflowRunInput): Promise<WorkflowRunResult> {
    const tasks = input.tasks.map((task) => this.toTask(task));
    if (tasks.length < 2) {
      throw new Error("只有一个任务时不要建工作流，直接调用 subagent_run。");
    }
    if (tasks.length > MAX_WORKFLOW_TASKS) {
      throw new Error(`一次最多派发 ${MAX_WORKFLOW_TASKS} 个任务，请合并或分两次。`);
    }
    this.validateGraph(tasks);

    const state = this.newState(input, tasks);
    let result: WorkflowRunResult | null = null;
    let resolveDone = (): void => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    await this.runChained(input.key, {
      done,
      resolve: resolveDone,
      cancelled: false,
      onCancel: () => this.finalizeCancelled(state),
      run: async () => {
        this.markActive(state);
        this.commit(state);
        result = await this.executeWorkflow(state, input.signal);
      },
    });
    return (
      result ?? {
        workflowId: state.id,
        status: state.status,
        tasks: state.tasks.map((task) => ({
          id: task.id,
          agent: task.agent,
          title: task.title,
          status: task.status,
          summary: task.summary,
          error: task.error,
        })),
      }
    );
  }

  /** 建一条工作流的状态（dispatch 与阻塞两条路共用）。 */
  private newState(input: WorkflowRunInput, tasks: WorkflowTask[]): WorkflowState {
    const now = new Date().toISOString();
    return {
      id: `wf_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      key: input.key,
      title: input.title.trim() || "未命名工作流",
      status: "running",
      tasks,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 工作流主体：按依赖波次执行，每完成一个任务推一次状态。
   * 两条入口共用——`runWorkflow` 等它跑完再返回，`dispatchWorkflow` 放后台。
   */
  private async executeWorkflow(
    state: WorkflowState,
    parentSignal: AbortSignal | undefined,
  ): Promise<WorkflowRunResult> {
    const link = this.linkSignal(state.key, parentSignal);
    // 整条工作流的总预算从开始执行计时（排队时间不算）。到点中止工作流级信号，
    // 在跑的任务走同一条 abort 路径立刻停掉；pending 在收尾里落 blocked。
    let budgetExceeded = false;
    const budgetMessage = workflowBudgetMessage(this.workflowBudgetMs);
    const clearBudgetTimer = this.scheduleTimer(this.workflowBudgetMs, () => {
      budgetExceeded = true;
      link.controller.abort(new Error(budgetMessage));
    });
    // 收尾 / 中途把 pending 落 blocked 时的原因：预算耗尽优先于普通中止。
    const interruptedReason = (): string =>
      budgetExceeded
        ? `${budgetMessage}，任务未执行。`
        : link.signal.aborted
          ? "工作流已中止。"
          : "前置任务没有完成，已跳过。";
    const byId = new Map(state.tasks.map((task) => [task.id, task]));
    // 活动条与工作流状态同步：进这一步时把当前快照推上去（含被跳过 / 中止的任务）。
    const syncBoard = (): void => {
      for (const task of state.tasks) {
        this.board?.updateTask(state.key, state.id, task.id, {
          status: task.status,
          startedAt: task.startedAt,
          finishedAt: task.finishedAt,
          summary: task.summary,
          error: task.error,
        });
      }
    };

    try {
      while (true) {
        if (link.signal.aborted) break;

        // 前置任务失败 / 被跳过：当前任务不会再有机会执行。
        let blocked = false;
        for (const task of state.tasks) {
          if (task.status !== "pending") continue;
          const failed = task.dependsOn.some((id) => {
            const status = byId.get(id)?.status;
            return status === "failed" || status === "blocked";
          });
          if (failed) {
            task.status = "blocked";
            task.error = "前置任务没有完成，已跳过。";
            task.finishedAt = new Date().toISOString();
            this.board?.updateTask(state.key, state.id, task.id, {
              status: "blocked",
              error: task.error,
              finishedAt: task.finishedAt,
            });
            blocked = true;
            this.hooks.onTaskFailed?.({
              key: state.key,
              workflowId: state.id,
              task,
              error: task.error,
            });
          }
        }
        if (blocked) this.commit(state);

        const ready = state.tasks.filter(
          (task) =>
            task.status === "pending" &&
            task.dependsOn.every((id) => byId.get(id)?.status === "done"),
        );
        if (ready.length === 0) {
          // 没有可执行的任务但仍有 pending：只会是图有问题（校验已挡住环）或被中止。
          for (const task of state.tasks) {
            if (task.status !== "pending") continue;
            task.status = "blocked";
            task.error = interruptedReason();
            task.finishedAt = new Date().toISOString();
            this.board?.updateTask(state.key, state.id, task.id, {
              status: "blocked",
              error: task.error,
              finishedAt: task.finishedAt,
            });
            this.hooks.onTaskFailed?.({
              key: state.key,
              workflowId: state.id,
              task,
              error: task.error,
            });
          }
          this.commit(state);
          break;
        }

        // 同一角色的任务默认串行：避免两个子 agent 同时写同一份简历 / 同一个实体。
        // 调研类任务用 parallelKey 按对象 / 分片拆开，异键分组并行、同键仍串行。
        const groups = new Map<string, WorkflowTask[]>();
        for (const task of ready) {
          const groupKey = `${task.agent}:${task.targetId ?? ""}:${task.parallelKey ?? ""}`;
          const list = groups.get(groupKey);
          if (list === undefined) groups.set(groupKey, [task]);
          else list.push(task);
        }
        await runWithConcurrency([...groups.values()], 4, async (group) => {
          for (const task of group) {
            if (link.signal.aborted) return;
            await this.runTask(state, task, link.signal);
          }
        });
      }
    } finally {
      clearBudgetTimer();
      for (const task of state.tasks) {
        if (task.status !== "pending") continue;
        task.status = "blocked";
        task.error = interruptedReason();
        task.finishedAt = new Date().toISOString();
        this.board?.updateTask(state.key, state.id, task.id, {
          status: "blocked",
          error: task.error,
          finishedAt: task.finishedAt,
        });
        this.hooks.onTaskFailed?.({
          key: state.key,
          workflowId: state.id,
          task,
          error: task.error,
        });
      }
      state.status = state.tasks.every((task) => task.status === "done") ? "done" : "failed";
      this.releaseActive(state);
      // 先摘掉控制器，再推终态事件：历史列表查 statusOf 时不会因为「控制器晚一步注销」还显示运行中。
      link.dispose();
      syncBoard();
      this.commit(state);
      log("workflow", "workflow:finish", {
        trace: state.id,
        key: state.key,
        status: state.status,
        aborted: link.signal.aborted,
        tasks: state.tasks.map((task) => ({
          id: task.id,
          agent: task.agent,
          status: task.status,
          error: task.error,
        })),
      });
    }

    try {
      this.hooks.onWorkflowDone?.({ key: state.key, state });
    } catch {
      // hooks 只是通知：收件箱写失败不该掩盖工作流结果。
    }

    return {
      workflowId: state.id,
      status: state.status,
      tasks: state.tasks.map((task) => ({
        id: task.id,
        agent: task.agent,
        title: task.title,
        status: task.status,
        summary: task.summary,
        error: task.error,
      })),
    };
  }

  /** 停掉所有正在跑的任务（应用退出 / 删除工作空间 / 用户停止 GoodJob run）。 */
  abortAll(): void {
    this.clearTimers();
    for (const controller of this.controllers) controller.abort(new Error("工作流已停止。"));
    this.controllers.clear();
    this.controllersByKey.clear();
    this.taskControllers.clear();
    // 排队的也别再开跑。
    for (const [key, list] of this.queues) {
      for (const entry of list) {
        if (entry.cancelled) continue;
        entry.cancelled = true;
        try {
          entry.onCancel?.();
        } catch {
          // 忽略收尾失败。
        }
        entry.resolve();
      }
      this.queues.delete(key);
    }
    this.draining.clear();
  }

  /** 只停某条对话派发出去的子任务（用户在那一侧点「中止」）。 */
  abort(key: ConversationKey): boolean {
    // 排队里还没开跑的：标记取消，它们不会偷偷开跑。
    let queued = 0;
    const list = this.queues.get(key);
    if (list !== undefined) {
      for (const entry of list) {
        if (entry.cancelled) continue;
        // 队头（正在跑的那条）交给下面的 controller 中止；排队的一律取消。
        if (list[0] !== entry) {
          entry.cancelled = true;
          queued += 1;
          // 排队的没收尾：立刻标记终态并推回执，界面不会留一个「运行中」的假象。
          try {
            entry.onCancel?.();
          } catch {
            // 收尾失败不影响其它条目。
          }
          entry.resolve();
        }
      }
    }
    const set = this.controllersByKey.get(key);
    if ((set === undefined || set.size === 0) && queued === 0) return false;
    if (set !== undefined) {
      for (const controller of set) controller.abort(new Error("子任务已中止。"));
      this.controllersByKey.delete(key);
    }
    return true;
  }

  /**
   * 只终止某一个正在跑的子 Agent（活动条 / 实时弹窗里的「终止」）。
   *
   * 不传 taskId 时终止该活动里全部在跑任务；单任务派发的 activityId 就是 taskId。
   * 终止原因固定为「用户手动终止」，任务按失败收尾后照常走回执 / hooks，
   * 主 Agent 会收到一条明确写着用户手动终止的消息。
   */
  abortTask(key: ConversationKey, activityId: string, taskId?: string): boolean {
    let stopped = false;
    for (const entry of this.taskControllers.values()) {
      if (entry.key !== key || entry.activityId !== activityId) continue;
      if (taskId !== undefined && entry.taskId !== taskId) continue;
      entry.controller.abort(new Error(SUBAGENT_USER_CANCELED_REASON));
      stopped = true;
    }
    return stopped;
  }

  private async runTask(
    state: WorkflowState,
    task: WorkflowTask,
    signal: AbortSignal,
  ): Promise<void> {
    task.status = "running";
    task.startedAt = new Date().toISOString();
    task.error = null;
    this.board?.updateTask(state.key, state.id, task.id, {
      status: "running",
      startedAt: task.startedAt,
    });
    this.commit(state);
    this.hooks.onTaskStart?.({ key: state.key, workflowId: state.id, task });

    try {
      const trace = createTaskLiveTrace(this.board, state.key, state.id, task.id);
      const summary = await this.executeSubagent(
        state.key,
        task.agent,
        task.targetId,
        task.parallelKey,
        task.instruction,
        signal,
        (tool) => {
          this.hooks.onTaskProgress?.({
            key: state.key,
            workflowId: state.id,
            taskId: task.id,
            tool,
          });
          this.board?.updateTask(state.key, state.id, task.id, { progress: tool });
        },
        trace,
        { key: state.key, activityId: state.id, taskId: task.id },
      );
      task.summary = summary;
      task.status = "done";
      task.finishedAt = new Date().toISOString();
      this.board?.updateTask(state.key, state.id, task.id, {
        status: "done",
        summary,
        finishedAt: task.finishedAt,
      });
      this.hooks.onTaskDone?.({ key: state.key, workflowId: state.id, task, summary });
    } catch (error) {
      task.status = "failed";
      task.error = signal.aborted ? abortMessage(signal) : errorMessage(error);
      task.finishedAt = new Date().toISOString();
      this.board?.updateTask(state.key, state.id, task.id, {
        status: "failed",
        error: task.error,
        finishedAt: task.finishedAt,
      });
      this.hooks.onTaskFailed?.({
        key: state.key,
        workflowId: state.id,
        task,
        error: task.error,
      });
      // 用户手动终止：工作流可能还要跑很久，先单独回执一条，别让主 Agent 干等
      // 整条工作流结束。最终的工作流回执仍会带这个任务的终态。
      if (isUserCanceledMessage(task.error)) {
        this.hooks.onTaskCanceled?.({
          key: state.key,
          workflowId: state.id,
          task,
        });
      }
    } finally {
      task.finishedAt ??= new Date().toISOString();
      this.commit(state);
    }
  }

  private async executeSubagent(
    /** 发起对话的 key：写进运行日志，便于把子任务归到它的对话上。 */
    originKey: ConversationKey,
    role: SubagentRole,
    targetId: string | null,
    parallelKey: string | null,
    instruction: string,
    parentSignal?: AbortSignal,
    /** 每调一个工具报一次（原始工具名）：活动条据此显示「正在读取简历」。只是通知。 */
    onTool?: (tool: string) => void,
    /** 实时运行记录（弹窗用）：只在后台派发时传，阻塞派发没有活动可挂。 */
    live?: TaskLiveTrace | null,
    /** 登记到哪条活动的哪个任务：用户据此单独终止这个子 Agent。 */
    abortMeta?: { key: ConversationKey; activityId: string; taskId: string } | null,
  ): Promise<string> {
    return withLogWorkspace(this.deps.workspaceId, () =>
      this.executeSubagentInner(originKey, role, targetId, parallelKey, instruction, parentSignal, onTool, live, abortMeta),
    );
  }

  private async executeSubagentInner(
    originKey: ConversationKey,
    role: SubagentRole,
    targetId: string | null,
    parallelKey: string | null,
    instruction: string,
    parentSignal?: AbortSignal,
    onTool?: (tool: string) => void,
    live?: TaskLiveTrace | null,
    abortMeta?: { key: ConversationKey; activityId: string; taskId: string } | null,
  ): Promise<string> {
    this.validateRole(role, targetId);
    if (instruction.trim() === "") throw new Error("子任务说明不能为空。");

    const chain = await requireModelChain(
      this.deps.models,
      // 子 Agent 用自己的默认模型（设置 → 模型 → 子 Agent 默认）；没配就跟随对话默认。
      await this.deps.models.resolveSubagentChain(),
    );
    const target = chain[0]!;
    const key = subagentConversationKey(role, targetId);
    const instructions = buildSubagentInstructions(this.deps, key);
    // 浏览器任务的会话 key 与模块会话分开：子 agent 与用户各用一个 EGO LITE
    // 任务空间，互不影响。子 agent 是一次性任务，结束就**关闭**自己的空间，
    // 不留在 EGO LITE 里等人认领；下一轮需要就重新开一个。
    const browserKey = subagentBrowserKey(role, targetId, parallelKey);
    // 预算跟着当前生效候选走：切到窗口更小的备用模型时门槛也要跟着降。
    let activeTarget = target;
    const agent = new ToolLoopAgent({
      model: createLanguageModelChain(chain, {
        ctx: {
          source: "subagent",
          trace: key,
          fields: { role, targetId },
        },
        onSwitch: (event) => {
          activeTarget = event.to;
          log("subagent", "model:fallback", {
            trace: key,
            key: originKey,
            role,
            targetId,
            from: { provider: event.from.providerName, model: event.from.modelName },
            to: { provider: event.to.providerName, model: event.to.modelName },
            mode: event.mode,
            error: errorMessage(event.error),
          });
        },
        onSuccess: (success) => {
          activeTarget = success;
          // 子 Agent 有自己的默认模型：自动切换只在这次子任务里生效，
          // 不回写主对话的会话生效模型（否则子任务一开跑就把用户的对话模型换掉）。
        },
      }),
      instructions,
      tools: subagentToolsFor(this.deps, role, targetId, browserKey, originKey),
      // 子任务不需要长篇输出；给 GoodJob 留足上下文。
      maxOutputTokens: Math.min(target.maxOutputTokens, 32_000),
      // 步数不设上限：抓一页一个动作，几十步对整站搜岗这类任务是常态。必须显式
      // isLoopFinished()，否则 AI SDK 默认 20 步截断。总时长由角色预算兜底
      // （到点中止本次子 Agent），单次接口调用的 15 分钟超时在模型中间件里。
      stopWhen: isLoopFinished(),
      // 浏览器任务单次快照 18–19K 字符，几十步就能把窗口顶满；接近阈值时裁掉较早的
      // 工具结果，让子 agent 能把任务做完再写总结。
      prepareStep: async ({ messages, stepNumber }) => {
        if (stepNumber === 0) return {};
        if (modelMessagesTokens(messages) < contextBudget(activeTarget).threshold) return {};
        return {
          messages: pruneMessages({
            messages,
            reasoning: "all",
            toolCalls: `before-last-${INLINE_PRUNE_KEEP_MESSAGES}-messages`,
            emptyMessages: "remove",
          }),
        };
      },
      // 工具名就是进度：活动条把它翻成「正在读取简历」，用户就知道子 agent 在干什么。
      onToolExecutionStart: (event) => onTool?.(event.toolCall.toolName),
    });

    const link = this.linkSignal(null, parentSignal);
    // 单任务预算（按角色）：到点直接中止这个子 Agent 的 abort signal。这条信号
    // 同时是模型请求的 abortSignal，所以模型流会被真正断掉，不是只改状态；
    // 任务收尾（成功 / 失败 / 中止）时在 finally 里清掉计时器。
    const taskTimeoutMs = this.taskTimeoutMs[role];
    const clearTaskTimer =
      taskTimeoutMs > 0
        ? this.scheduleTimer(taskTimeoutMs, () =>
            link.controller.abort(new Error(taskTimeoutMessage(taskTimeoutMs))),
          )
        : () => {};
    // 登记到活动 + 任务：用户在活动条 / 实时弹窗里可以单独终止这个子 Agent。
    const abortKey =
      abortMeta === undefined || abortMeta === null ? null : `${abortMeta.activityId}:${abortMeta.taskId}`;
    if (abortMeta !== undefined && abortMeta !== null) {
      this.taskControllers.set(abortKey!, { ...abortMeta, controller: link.controller });
    }
    const startedAt = Date.now();
    log("subagent", "subagent:start", { trace: key, role, targetId, instruction });
    try {
      // 用 stream() 而不是 generate()：弹窗要看到子 agent 正在说什么、调了什么工具，
      // 不能等整轮跑完才一次性拿到正文。流必须消费完，`text` / `steps` 才可用。
      const result = await agent.stream({ prompt: instruction, abortSignal: link.signal });
      let streamError: unknown = null;
      for await (const part of result.stream) {
        switch (part.type) {
          case "text-delta":
            live?.text("text", part.text);
            break;
          case "reasoning-delta":
            live?.text("reasoning", part.text);
            break;
          case "tool-call":
            live?.toolStart(part.toolCallId, part.toolName, part.input);
            break;
          case "tool-result":
            live?.toolEnd(part.toolCallId, part.toolName, part.output);
            break;
          case "tool-error":
            live?.toolEnd(part.toolCallId, part.toolName, null, part.error);
            break;
          case "error":
            streamError ??= part.error;
            live?.error(errorMessage(part.error));
            break;
          case "finish-step":
            // 一步结束：把攒着的正文推出去，下一步的记录从新条目开始。
            live?.stepEnd();
            break;
          default:
            break;
        }
      }
      // 中止 / 流内错误都不会让 for-await 抛错，得在这里还原成「任务失败」。
      if (link.signal.aborted) {
        throw link.signal.reason instanceof Error ? link.signal.reason : new Error("任务被中止。");
      }
      if (streamError !== null) throw streamError;
      const text = (await result.text).trim();
      const stepResults = await result.steps;
      const steps = stepResults.length;
      log("subagent", "subagent:finish", {
        trace: key,
        role,
        targetId,
        status: "ok",
        ms: Date.now() - startedAt,
        steps,
        text,
      });
      if (text !== "") return clip(text, SUBAGENT_SUMMARY_LIMIT);
      // 空结果要知道是「模型没说话」还是「跑到一半被切断」：带上步数与最后的工具，
      // 主会话据此判断该缩小范围还是原样重试。
      const lastTool = lastToolName(stepResults);
      return `（子任务跑了 ${steps} 步工具调用，但模型没有写总结${lastTool === null ? "" : `（最后一个动作：${lastTool}）`}。产出可能已落库，先在 workspace_overview 里确认，再决定是否重派更小范围的任务。）`;
    } catch (error) {
      log("subagent", "subagent:finish", {
        trace: key,
        role,
        targetId,
        status: "error",
        ms: Date.now() - startedAt,
        error: errorMessage(error),
      });
      // 中止（用户手动 / 任务超时）时流的底层错误不一定带着我们写的原因；
      // 统一换成 signal.reason，任务失败原因才是人话。
      if (link.signal.aborted) {
        throw link.signal.reason instanceof Error ? link.signal.reason : new Error("任务被中止。");
      }
      throw error;
    } finally {
      clearTaskTimer();
      if (abortKey !== null) this.taskControllers.delete(abortKey);
      live?.dispose();
      link.dispose();
      // 关掉这个子任务自己的浏览器任务空间：子 agent 的一次性任务结束（成功 /
      // 失败 / 被中止）都不留窗口，主会话的停放页不受影响。
      this.deps.browser.closeTaskSpace(browserKey);
    }
  }

  /**
   * 一条任务链的中止信号：只做「父级中止向下传播 + 登记 / 注销」。
   * 中止来源：用户停止、删除工作空间、应用退出、单任务 / 整条工作流的预算到点。
   */
  private linkSignal(key: ConversationKey | null, parent: AbortSignal | undefined) {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(parent?.reason);
    if (parent?.aborted === true) controller.abort(parent.reason);
    else parent?.addEventListener("abort", onAbort, { once: true });
    this.controllers.add(controller);
    if (key !== null) {
      const set = this.controllersByKey.get(key) ?? new Set<AbortController>();
      set.add(controller);
      this.controllersByKey.set(key, set);
    }
    return {
      controller,
      signal: controller.signal,
      dispose: () => {
        parent?.removeEventListener("abort", onAbort);
        this.controllers.delete(controller);
        if (key !== null) {
          const set = this.controllersByKey.get(key);
          set?.delete(controller);
          if (set !== undefined && set.size === 0) this.controllersByKey.delete(key);
        }
      },
    };
  }

  private toTask(input: WorkflowTaskInput): WorkflowTask {
    const id = input.id.trim();
    const title = input.title.trim();
    const instruction = input.instruction.trim();
    if (id === "" || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
      throw new Error(`任务 id 不合法：${input.id}（用 1-32 位字母 / 数字 / 下划线 / 连字符）`);
    }
    if (title === "") throw new Error(`任务 ${id} 缺少标题。`);
    if (instruction === "") throw new Error(`任务 ${id} 缺少说明。`);
    const parallelKey = normalizeTarget(input.parallelKey);
    if (parallelKey !== null && !/^[A-Za-z0-9_-]{1,32}$/.test(parallelKey)) {
      throw new Error(
        `任务 ${id} 的 parallelKey 不合法：${parallelKey}（用 1-32 位字母 / 数字 / 下划线 / 连字符）`,
      );
    }
    return {
      id,
      agent: input.agent,
      title,
      instruction,
      targetId: normalizeTarget(input.targetId),
      parallelKey,
      dependsOn: [...new Set(input.dependsOn ?? [])],
      status: "pending",
      startedAt: null,
      finishedAt: null,
      summary: null,
      error: null,
    };
  }

  private validateRole(role: SubagentRole, targetId: string | null): void {
    if (!ROLES.includes(role)) throw new Error(`未知的子 agent 角色：${String(role)}`);
    if (role === "job") {
      if (targetId === null || targetId === "") {
        throw new Error("job 角色的子任务必须指定 targetId（岗位 id）。");
      }
      if (this.deps.jobs.get(targetId) === null) {
        throw new Error(`岗位不存在：${targetId}（先用 workspace_overview 查 id）`);
      }
    } else if (targetId !== null) {
      throw new Error(`${role} 角色不接受 targetId；只有 job 需要岗位 id。`);
    }
  }

  private validateGraph(tasks: WorkflowTask[]): void {
    const ids = new Set<string>();
    for (const task of tasks) {
      if (ids.has(task.id)) throw new Error(`任务 id 重复：${task.id}`);
      ids.add(task.id);
    }
    for (const task of tasks) {
      for (const dep of task.dependsOn) {
        if (!ids.has(dep)) throw new Error(`任务 ${task.id} 依赖了不存在的任务：${dep}`);
        if (dep === task.id) throw new Error(`任务 ${task.id} 不能依赖自己。`);
      }
    }
    // Kahn 拓扑排序：有环时无解，提前挡住而不是让执行循环空转。
    const indegree = new Map(tasks.map((task) => [task.id, task.dependsOn.length]));
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const queue = tasks.filter((task) => task.dependsOn.length === 0).map((task) => task.id);
    let visited = 0;
    while (queue.length > 0) {
      const id = queue.shift()!;
      visited += 1;
      for (const task of tasks) {
        if (!task.dependsOn.includes(id)) continue;
        const next = (indegree.get(task.id) ?? 0) - 1;
        indegree.set(task.id, next);
        if (next === 0) queue.push(task.id);
      }
    }
    if (visited !== tasks.length) {
      const cyclic = tasks.filter((task) => (indegree.get(task.id) ?? 0) > 0).map((task) => task.id);
      throw new Error(`任务依赖有环：${cyclic.join(" → ")}`);
    }
    // byId 只用于确认所有 id 都能解析（上面的依赖检查已覆盖），这里保留一个防御。
    for (const task of tasks) {
      for (const dep of task.dependsOn) {
        if (byId.get(dep) === undefined) throw new Error(`任务 ${task.id} 的前置任务不存在：${dep}`);
      }
    }
  }

  private commit(state: WorkflowState): void {
    const active = this.active.get(state.key);
    // 旧工作空间 / 已被替换的收尾提交：active 指向别的状态且缓存也换过了，直接丢弃。
    if (active !== undefined && active !== state) return;
    if (active === undefined && this.cache.get(state.key) !== state) return;
    state.updatedAt = new Date().toISOString();
    this.cache.set(state.key, state);
    this.persist(state);
    this.emit(state);
  }

  private persist(state: WorkflowState): void {
    try {
      ensureDir(this.dir);
      writeJsonFile(this.fileFor(state.key), state);
    } catch {
      // 落盘失败不影响本次运行；内存里仍有完整状态，界面照常更新。
    }
  }

  private fileFor(key: ConversationKey): string {
    return path.join(this.dir, `${encodeURIComponent(key)}.json`);
  }
}

/** 子 agent 对应的会话 key：决定工具集与岗位锁定。 */
export function subagentConversationKey(
  role: SubagentRole,
  targetId: string | null,
): ConversationKey {
  return (
    role === "job" && targetId !== null ? `job:${targetId}` : role
  ) as ConversationKey;
}

/**
 * 子 agent 的浏览器任务 key：与模块会话（用户自己也在用的那个）分开，
 * 免得用户在岗位页里开着网页时，子 agent 被判定成「另一个会话在操作」。
 *
 * 按角色稳定（同一角色同一个岗位复用一把），并行调研的任务靠 `parallelKey`
 * 各分一个任务空间，互不干扰。子任务结束时这个空间会被关闭（子 agent 是一次性
 * 任务），同一个 key 的下一轮任务重新开一个即可。
 */
export function subagentBrowserKey(
  role: SubagentRole,
  targetId: string | null,
  parallelKey: string | null = null,
): ConversationKey {
  const targetSuffix = targetId === null ? "" : `:${targetId}`;
  // 同一角色的并行研究任务各用一个任务空间，否则它们会挤在同一把浏览器锁上。
  const parallelSuffix = parallelKey === null ? "" : `:${parallelKey}`;
  return `${role}${targetSuffix}${parallelSuffix}#subagent` as ConversationKey;
}

function buildSubagentInstructions(deps: AgentDeps, key: ConversationKey): string {
  const base = buildInstructions(deps, key, null, deps.memory.read());
  // 用 scenarioOf 而不是原始 scope：`job:<id>` 要落成 "job"，否则岗位工作台的
  // 子 agent 会丢掉 resume-writing / interview-prep 这些场景技能。
  const skillIndex = subagentSkillIndex(scenarioOf(key));
  return `你是 GoodJob 的子 Agent，由 GoodJob 派发一次性任务。

硬规则：
- 只完成本次任务，不要向用户提问，也不要等待用户确认。信息不足时按已有资料保守完成，并在结果里列出缺口。
- 上传文件只有只读的 upload_list / upload_read，读的是**发起本次任务的对话**的上传目录（和主 Agent 同一份，按对话隔离）；需要附件时以 upload_list 的结果为准，找不到就在结果里说明。
- 浏览器只有只读面：browser_read（打开 / snapshot / get / wait / 滚动）与 browser_tab（list / new / switch / close）。先读系统提示里的「技能库 → ego-browser」。点击、填写、提交一律没有工具——需要写动作时在结果里写清「要在哪一步点什么 / 填什么」，交给 GoodJob 回到会话里带审批执行。
- 你的浏览器任务空间在任务结束时会**自动关闭**，不需要也不能手动 finish；要收拾页面只用 browser_tab close 关标签，不要留给下一轮。
- 招聘站不限 BOSS 直聘：猎聘 / 智联招聘 / 前程无忧 / 拉勾等都按同一套流程。搜岗时先看 instruction 里的条件（会话里有 job_search_preferences 就先读求职偏好），把城市 / 薪资 / 经验 / 学历 / 公司规模 / 行业 / 活跃度用在平台自带的搜索筛选里，再补关键词，减少无关列表；站内筛不了的条件留给本地预筛。
- 浏览器各会话各用一个任务空间，和主会话 / 其他子 agent 同时跑也不会互相抢；同一个会话的动作是串行的。
- 抓页面优先用 browser_read 的 get（带 selector）直接取字段；不要反复用 wait 等页面，wait 的 ref / 文本等待各有 15 秒上限，连着等几轮就会吃掉整个任务预算。确需等待时最多等一次。
- 下载 / 上传文件、发邮件、查当前对话都没有工具。
- 不要创建或修改任务范围之外的数据。
- 最终回复会原样回到 GoodJob，不会直接展示给用户。请给一段可转述的结果摘要：先结论，再写关键事实 / 产出位置（文件、实体 id、分数、来源 URL），最后写风险或未完成项。不要写「已完成」这类空话。

${skillIndex === "" ? "" : `${skillIndex}\n\n---\n\n`}${base}`;
}

/** 工作流的任务 → 收件箱条目里的任务视图（两者字段几乎相同，显式转型避免漂移）。 */
export function toInboxTask(task: WorkflowTask): InboxTaskResult {
  return {
    id: task.id,
    agent: task.agent,
    title: task.title,
    status:
      task.status === "done"
        ? "done"
        : task.status === "blocked"
          ? "blocked"
          : "failed",
    summary: task.summary,
    error: task.error,
  };
}

function normalizeTarget(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…（输出过长已截断）` : text;
}

/** 预算时长的中文写法：正常是「20 分钟」，测试注入的毫秒级预算也能读懂。 */
function formatBudget(ms: number): string {
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} 分钟`;
  if (ms >= 1_000) return `${Math.round(ms / 1_000)} 秒`;
  return `${ms} 毫秒`;
}

/** 单任务超时的失败原因（写进任务 error，界面与回执都读它）。 */
function taskTimeoutMessage(ms: number): string {
  return `任务超时（${formatBudget(ms)}）。`;
}

/** 整条工作流超预算的失败原因（在跑任务的中止原因与 pending 的 blocked 原因共用）。 */
function workflowBudgetMessage(ms: number): string {
  return `工作流超出 ${formatBudget(ms)}总预算。`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `：${error.cause.message}` : "";
    return `${error.message}${cause}`;
  }
  return String(error);
}

/** 中止原因：能拿到 abort 的 reason（用户停止 / 上层中止）就用它，别一律写「任务被中止」。 */
function abortMessage(signal: AbortSignal): string {
  const reason = signal.reason;
  if (reason instanceof Error && reason.message.trim() !== "") return reason.message;
  return "任务被中止。";
}

/** 这条失败原因是不是「用户手动终止」：决定要不要额外发一条即时回执给主 Agent。 */
function isUserCanceledMessage(error: string | null): boolean {
  return error !== null && error.includes(SUBAGENT_USER_CANCELED_REASON);
}

/** 子 agent 空结果时，报一下最后一个动作，便于判断任务停在哪。 */
function lastToolName(steps: Array<{ toolCalls?: Array<{ toolName: string }> }>): string | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const calls = steps[i]?.toolCalls ?? [];
    if (calls.length > 0) return calls[calls.length - 1]!.toolName;
  }
  return null;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await run(items[index]!);
    }
  });
  await Promise.all(workers);
}

function reviveWorkflow(raw: unknown, key: ConversationKey): WorkflowState | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.title !== "string") return null;
  if (!Array.isArray(raw.tasks)) return null;
  const status = WORKFLOW_STATUSES.includes(raw.status as WorkflowStatus)
    ? (raw.status as WorkflowStatus)
    : "failed";
  const tasks: WorkflowTask[] = [];
  for (const item of raw.tasks) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    // 旧快照里的 applications 角色已并入 jobs，回放时按新角色处理。
    const role =
      item.agent === "applications"
        ? "jobs"
        : ROLES.includes(item.agent as SubagentRole)
          ? (item.agent as SubagentRole)
          : null;
    if (role === null) continue;
    tasks.push({
      id: item.id,
      agent: role,
      title: typeof item.title === "string" ? item.title : item.id,
      instruction: typeof item.instruction === "string" ? item.instruction : "",
      targetId: typeof item.targetId === "string" ? item.targetId : null,
      parallelKey: typeof item.parallelKey === "string" ? item.parallelKey : null,
      dependsOn: Array.isArray(item.dependsOn)
        ? item.dependsOn.filter((dep): dep is string => typeof dep === "string")
        : [],
      status: TASK_STATUSES.includes(item.status as SubagentStatus)
        ? (item.status as SubagentStatus)
        : "pending",
      startedAt: typeof item.startedAt === "string" ? item.startedAt : null,
      finishedAt: typeof item.finishedAt === "string" ? item.finishedAt : null,
      summary: typeof item.summary === "string" ? item.summary : null,
      error: typeof item.error === "string" ? item.error : null,
    });
  }
  return {
    id: raw.id,
    key,
    title: raw.title,
    status,
    tasks,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
