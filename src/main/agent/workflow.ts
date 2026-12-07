import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ToolLoopAgent } from "ai";

import {
  MAX_WORKFLOW_TASKS,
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
import type { AgentDeps } from "./deps";
import type { DispatchBoard } from "./dispatch-board";
import { buildInstructions } from "./instructions";
import { createLanguageModel, requireActiveModel } from "./model-provider";
import { scenarioOf } from "./skills";
import { subagentSkillIndex, subagentToolsFor } from "./tools";

/** 子 agent 单次任务上限：避免一个任务卡住整条工作流。 */
const SUBAGENT_TIMEOUT_MS = 5 * 60_000;
/** 整个工作流的上限：所有任务共享这一条时间预算。 */
const WORKFLOW_TIMEOUT_MS = 30 * 60_000;
/** 子 agent 流式期间的心跳：重置 AgentRuntime 的 90 秒首字节看门狗。 */
const HEARTBEAT_MS = 20_000;
/** 子 agent 输出回灌 GoodJob 时的截断上限。 */
const SUBAGENT_SUMMARY_LIMIT = 12_000;
/**
 * 子 agent 的工具循环步数上限。
 *
 * 原来写死 20：抓 JD / 查公司这类子任务也拿浏览器只读面，一步一个动作，
 * 20 步很容易在快照来回里烧完，模型没写总结就被切掉，回执变成一句
 * 「（子 agent 没有产出文字结果）」。给到 40，配合 SUBAGENT_TIMEOUT_MS 兜底。
 */
const SUBAGENT_MAX_STEPS = 40;

export interface WorkflowTaskInput {
  id: string;
  agent: SubagentRole;
  title: string;
  instruction: string;
  dependsOn?: string[];
  targetId?: string | null;
}

export interface WorkflowRunInput {
  key: ConversationKey;
  title: string;
  tasks: WorkflowTaskInput[];
  signal?: AbortSignal;
  touch?: () => void;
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
  /** 单任务后台派发结束（成功或失败都调一次）。工作流不走这里。 */
  onSubagentDone?(event: { key: ConversationKey; task: WorkflowTask }): void;
  /** 整条工作流结束（含被中止）。单任务派发不会触发它。 */
  onWorkflowDone?(event: { key: ConversationKey; state: WorkflowState }): void;
}

export interface WorkflowRunResult {
  workflowId: string;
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
  agent: SubagentRole;
  title: string;
  instruction: string;
  targetId?: string | null;
  signal?: AbortSignal;
  touch?: () => void;
}

/** 后台派发一条子任务：多了发起它的对话 key 与调用方给的 taskId。 */
export interface SubagentDispatchInput extends SubagentRunInput {
  key: ConversationKey;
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
  private readonly active = new Map<ConversationKey, WorkflowState>();

  constructor(
    private readonly deps: AgentDeps,
    workspace: WorkspacePaths,
    private readonly emit: (state: WorkflowState) => void,
    private readonly hooks: WorkflowHooks = {},
    /** 派发活动面板（对话顶部的活动条）；不传时活动接口全部静默。 */
    private readonly board: DispatchBoard | null = null,
  ) {
    this.dir = workspace.workflows;
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.abortAll();
    this.dir = workspace.workflows;
    this.cache.clear();
    // 旧工作区的工作流还在收尾：清掉 active，让它的 commit 认不出自己而跳过，
    // 避免把上一个工作区的状态写进新工作区。
    this.active.clear();
    // 活动只在内存里且属于旧工作区：任务已被 abortAll 停掉，这里一并清空。
    this.board?.clear();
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

    // 上次退出 / 切工作区时还在跑的任务已经不可能继续：把状态收成终态，
    // 否则右侧栏会永远显示「运行中」。
    if (state.status === "running") {
      const now = new Date().toISOString();
      for (const task of state.tasks) {
        if (task.status === "running") {
          task.status = "failed";
          task.error = "应用退出或工作区切换，任务被中断。";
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
      input.agent,
      normalizeTarget(input.targetId),
      input.instruction.trim(),
      input.signal,
      input.touch,
    );
    return { agent: input.agent, title: input.title.trim(), status: "done", summary };
  }

  /**
   * 后台派发单个子 agent：立刻返回，结果经 hooks 回到收件箱。
   *
   * 与 `runSubagent` 的区别只有生命周期：这里不继承主 run 的 abortSignal（用户
   * 停止主对话不该把已经派出去的活杀掉），也没有 5 分钟之外的第二层超时——
   * `executeSubagent` 自己那条仍在。停止了由 `abort(key)` 收掉。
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
    void this.runDetached(input.key, workflowId, [task], input.touch);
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
    if (this.active.has(input.key)) {
      throw new Error("这个对话已经有一条工作流在运行，等它结束再派发新的。");
    }
    const tasks = input.tasks.map((task) => this.toTask(task));
    if (tasks.length < 2) {
      throw new Error("只有一个任务时不要建工作流，直接调用 subagent_dispatch。");
    }
    if (tasks.length > MAX_WORKFLOW_TASKS) {
      throw new Error(`一次最多派发 ${MAX_WORKFLOW_TASKS} 个任务，请合并或分两次。`);
    }
    this.validateGraph(tasks);

    const state = this.newState(input, tasks);
    this.active.set(input.key, state);
    this.board?.register({
      key: input.key,
      id: state.id,
      kind: "workflow",
      title: state.title,
      tasks,
    });
    this.commit(state);
    void this.executeWorkflow(state, undefined, input.touch);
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
    touch?: () => void,
  ): Promise<void> {
    const link = this.linkSignal(key, undefined, WORKFLOW_TIMEOUT_MS);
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
          const summary = await this.executeSubagent(
            task.agent,
            task.targetId,
            task.instruction,
            link.signal,
            touch,
            (tool) => {
              this.hooks.onTaskProgress?.({ key, workflowId, taskId: task.id, tool });
              this.board?.updateTask(key, workflowId, task.id, { progress: tool });
            },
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
          task.error = link.signal.aborted ? "任务被中止。" : errorMessage(error);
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
      // 循环没跑完就跳出（中止 / 提前退出）：没开跑的任务要落终态，否则活动条永远转圈。
      // 正常跑完时这段是空操作——所有任务都已经是终态。
      this.board?.closeActivity(
        key,
        workflowId,
        link.signal.aborted ? "任务被中止。" : "任务未执行。",
      );
      link.dispose();
    }
  }

  /**
   * 多任务工作流：先校验图（唯一 id / 依赖存在 / 无环），再按依赖波次执行。
   * 依赖失败的任务标 blocked，不会拖住其他分支。
   */
  async runWorkflow(input: WorkflowRunInput): Promise<WorkflowRunResult> {
    if (this.active.has(input.key)) {
      throw new Error("这个对话已经有一条工作流在运行，等它结束再派发新的。");
    }
    const tasks = input.tasks.map((task) => this.toTask(task));
    if (tasks.length < 2) {
      throw new Error("只有一个任务时不要建工作流，直接调用 subagent_run。");
    }
    if (tasks.length > MAX_WORKFLOW_TASKS) {
      throw new Error(`一次最多派发 ${MAX_WORKFLOW_TASKS} 个任务，请合并或分两次。`);
    }
    this.validateGraph(tasks);

    const state = this.newState(input, tasks);
    this.active.set(input.key, state);
    this.commit(state);
    return await this.executeWorkflow(state, input.signal, input.touch);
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
    touch?: () => void,
  ): Promise<WorkflowRunResult> {
    const link = this.linkSignal(state.key, parentSignal, WORKFLOW_TIMEOUT_MS);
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
            task.error = link.signal.aborted ? "工作流已中止。" : "前置任务没有完成，已跳过。";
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

        // 同一角色的任务串行：避免两个子 agent 同时写同一份简历 / 同一个实体。
        // 不同角色（以及不同岗位的 job 工作台）可以并行。
        const groups = new Map<string, WorkflowTask[]>();
        for (const task of ready) {
          const groupKey = `${task.agent}:${task.targetId ?? ""}`;
          const list = groups.get(groupKey);
          if (list === undefined) groups.set(groupKey, [task]);
          else list.push(task);
        }
        await runWithConcurrency([...groups.values()], 3, async (group) => {
          for (const task of group) {
            if (link.signal.aborted) return;
            await this.runTask(state, task, link.signal, touch);
          }
        });
      }
    } finally {
      for (const task of state.tasks) {
        if (task.status !== "pending") continue;
        task.status = "blocked";
        task.error = link.signal.aborted ? "工作流已中止。" : "前置任务没有完成，已跳过。";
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
      this.active.delete(state.key);
      syncBoard();
      this.commit(state);
      link.dispose();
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

  /** 停掉所有正在跑的任务（应用退出 / 切工作区 / 用户停止 GoodJob run）。 */
  abortAll(): void {
    for (const controller of this.controllers) controller.abort(new Error("工作流已停止。"));
    this.controllers.clear();
    this.controllersByKey.clear();
  }

  /** 只停某条对话派发出去的子任务（用户在那一侧点「中止」）。 */
  abort(key: ConversationKey): boolean {
    const set = this.controllersByKey.get(key);
    if (set === undefined || set.size === 0) return false;
    for (const controller of set) controller.abort(new Error("子任务已中止。"));
    this.controllersByKey.delete(key);
    return true;
  }

  private async runTask(
    state: WorkflowState,
    task: WorkflowTask,
    signal: AbortSignal,
    touch?: () => void,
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
      const summary = await this.executeSubagent(
        task.agent,
        task.targetId,
        task.instruction,
        signal,
        touch,
        (tool) => {
          this.hooks.onTaskProgress?.({
            key: state.key,
            workflowId: state.id,
            taskId: task.id,
            tool,
          });
          this.board?.updateTask(state.key, state.id, task.id, { progress: tool });
        },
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
      task.error = signal.aborted ? "任务被中止。" : errorMessage(error);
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
    } finally {
      task.finishedAt ??= new Date().toISOString();
      this.commit(state);
    }
  }

  private async executeSubagent(
    role: SubagentRole,
    targetId: string | null,
    instruction: string,
    parentSignal?: AbortSignal,
    touch?: () => void,
    /** 每调一个工具报一次（原始工具名）：活动条据此显示「正在读取简历」。只是通知。 */
    onTool?: (tool: string) => void,
  ): Promise<string> {
    this.validateRole(role, targetId);
    if (instruction.trim() === "") throw new Error("子任务说明不能为空。");

    const target = await requireActiveModel(this.deps.models);
    const key = subagentConversationKey(role, targetId);
    const instructions = buildSubagentInstructions(this.deps, key);
    // 浏览器任务的会话 key 与模块会话分开：子 agent 与用户在同一个模块里
    // 同时开网页时，不该被对方当成「另一个会话在操作」。任务结束必须 endTask
    // 释放这把锁，否则它一直挂到下一个任务来抢——用户回会话里点浏览器就会被
    // 判成「另一个会话正在操作」。
    const browserKey = subagentBrowserKey(role, targetId);
    let hitStepLimit = false;
    const agent = new ToolLoopAgent({
      model: createLanguageModel(target),
      instructions,
      tools: subagentToolsFor(this.deps, role, targetId, browserKey),
      // 子任务不需要长篇输出；给 GoodJob 留足上下文。
      maxOutputTokens: Math.min(target.maxOutputTokens, 32_000),
      // 撞上限要能分辨：否则回执只会是「没有产出文字结果」，看不出是被步数切断的。
      stopWhen: ({ steps }) => {
        if (steps.length < SUBAGENT_MAX_STEPS) return false;
        hitStepLimit = true;
        return true;
      },
      onStepFinish: () => touch?.(),
      // 工具名就是进度：活动条把它翻成「正在读取简历」，用户就知道子 agent 在干什么。
      onToolExecutionStart: (event) => onTool?.(event.toolCall.toolName),
    });

    const link = this.linkSignal(null, parentSignal, SUBAGENT_TIMEOUT_MS);
    const heartbeat = setInterval(() => touch?.(), HEARTBEAT_MS);
    touch?.();
    try {
      const result = await agent.generate({ prompt: instruction, abortSignal: link.signal });
      const text = result.text.trim();
      if (text !== "") return clip(text, SUBAGENT_SUMMARY_LIMIT);
      // 空结果分两种：撞步数上限（任务没做完）与模型真的没说话。前者必须说清楚，
      // 否则 GoodJob 会把「做了一半」当成「没查到」继续往下派。
      return hitStepLimit
        ? `（子任务连续执行了 ${SUBAGENT_MAX_STEPS} 步工具调用后被中止，没来得及给出结论。任务可能只完成了一部分，请把范围缩小后重试。）`
        : "（子 agent 没有产出文字结果）";
    } finally {
      clearInterval(heartbeat);
      link.dispose();
      // 释放这把子 agent 的浏览器锁（任务空间会停放，页面不丢）。
      this.deps.browser.endTask(browserKey);
    }
  }

  private linkSignal(
    key: ConversationKey | null,
    parent: AbortSignal | undefined,
    timeoutMs: number,
  ) {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(parent?.reason);
    if (parent?.aborted === true) controller.abort(parent.reason);
    else parent?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("任务执行超时。")), timeoutMs);
    this.controllers.add(controller);
    if (key !== null) {
      const set = this.controllersByKey.get(key) ?? new Set<AbortController>();
      set.add(controller);
      this.controllersByKey.set(key, set);
    }
    return {
      signal: controller.signal,
      dispose: () => {
        clearTimeout(timer);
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
    return {
      id,
      agent: input.agent,
      title,
      instruction,
      targetId: normalizeTarget(input.targetId),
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
    // 旧工作区 / 旧工作流的收尾提交：active 已被清掉且缓存也换过了，直接丢弃。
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
 * 按角色稳定（同一角色同一个岗位复用一把），这样上一轮停放的任务空间能在
 * 下一轮恢复；用随机 key 会让每次停放都变成没人认领的死页面。同一角色的
 * 任务本来就被工作流串行执行，不会互相抢这把锁。
 */
export function subagentBrowserKey(role: SubagentRole, targetId: string | null): ConversationKey {
  const suffix = targetId === null ? "" : `:${targetId}`;
  return `${role}${suffix}#subagent` as ConversationKey;
}

function buildSubagentInstructions(deps: AgentDeps, key: ConversationKey): string {
  const base = buildInstructions(deps, key, null, deps.memory.read());
  // 用 scenarioOf 而不是原始 scope：`job:<id>` 要落成 "job"，否则岗位工作台的
  // 子 agent 会丢掉 resume-writing / interview-prep 这些场景技能。
  const skillIndex = subagentSkillIndex(scenarioOf(key));
  return `你是 GoodJob 的子 Agent，由 GoodJob 派发一次性任务。

硬规则：
- 只完成本次任务，不要向用户提问，也不要等待用户确认。信息不足时按已有资料保守完成，并在结果里列出缺口。
- 上传文件只有只读的 upload_list / upload_read，读的是 GoodJob 会话的 uploads/ 目录；下文模块指令里提到的模块 upload/ 目录你没有工具访问。需要附件时以 upload_list 的结果为准，找不到就在结果里说明。
- 浏览器只有只读面：browser_read（打开 / snapshot / get / wait / 滚动）与 browser_tab（list / new / switch / close）。先读系统提示里的「技能库 → ego-browser」。点击、填写、提交一律没有工具——需要写动作时在结果里写清「要在哪一步点什么 / 填什么」，交给 GoodJob 回到会话里带审批执行。
- 浏览器同时只允许一个任务，撞上「另一个会话正在操作浏览器」就停下，把这件事写进结果，不要重试。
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

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `：${error.cause.message}` : "";
    return `${error.message}${cause}`;
  }
  return String(error);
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
