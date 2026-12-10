import type { ConversationKey } from "./chat";

/** 单条工作流的任务上限：控制一次派发的成本与右侧流程图的规模。 */
export const MAX_WORKFLOW_TASKS = 20;

/**
 * 用户手动终止子 Agent 时写入任务 error 的原因。
 *
 * 后台派发与工作流共用同一套流程：终止信号带这个原因，任务按失败收尾，
 * 回执正文 / 主 Agent 看到的就是「用户手动终止」，与真正的执行失败区分开。
 */
export const SUBAGENT_USER_CANCELED_REASON = "用户手动终止了该子任务。";

/** 渲染层「终止某个子 Agent」的 IPC 入参。 */
export interface DispatchAbortPayload {
  key: ConversationKey;
  /** 派发活动 id：单任务派发是 taskId，工作流是 workflowId。 */
  activityId: string;
  /** 只终止工作流里的某一个任务；省略时终止该活动的全部在跑任务。 */
  taskId?: string;
}

/**
 * GoodJob Agent 可以派发的子 Agent 角色。每个角色对应一个已有模块的能力边界：
 * resume = 简历，companies = 公司档案，jobs = 岗位档案与投递状态，
 * job = 某个岗位的二级工作台（定制简历 / 话术）。
 */
export type SubagentRole = "resume" | "companies" | "jobs" | "job";

/**
 * 单个子任务的运行状态。
 * blocked = 前置任务失败或工作流被中止，任务不会再执行。
 */
export type SubagentStatus = "pending" | "running" | "done" | "failed" | "blocked";

export type WorkflowStatus = "pending" | "running" | "done" | "failed";

/** 角色 / 状态的中文标签：工作流侧栏与对话顶部的活动条共用一份，避免两处措辞漂移。 */
export const SUBAGENT_ROLE_LABELS: Record<SubagentRole, string> = {
  resume: "简历",
  companies: "公司",
  jobs: "岗位与投递",
  job: "岗位定制",
};

export const SUBAGENT_STATUS_LABELS: Record<SubagentStatus, string> = {
  pending: "等待",
  running: "运行中",
  done: "完成",
  failed: "失败",
  blocked: "已跳过",
};

export interface WorkflowTask {
  /** 任务内唯一 id（短英文 / 数字 / 连字符），dependsOn 用它引用。 */
  id: string;
  agent: SubagentRole;
  title: string;
  /** 派发给子 Agent 的完整任务说明。子 Agent 看不到 GoodJob 对话，必须自带上下文。 */
  instruction: string;
  /** job 角色必填：要操作的岗位 id；其余角色为 null。 */
  targetId: string | null;
  /**
   * 并行隔离键：同一角色下 `parallelKey` 相同（或都为空）的任务串行执行，
   * 不同的任务可以并行。调研类任务按对象 / 分片各给一个稳定短键，就能让多个
   * 子 agent 各占一个浏览器任务空间同时跑；省略时保持原来的「同角色串行」。
   */
  parallelKey: string | null;
  /** 前置任务 id；空数组表示可以立即开始。 */
  dependsOn: string[];
  status: SubagentStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** 子 Agent 的最终交付摘要。 */
  summary: string | null;
  error: string | null;
}

/**
 * 一次工作流的持久化快照。一个 GoodJob 对话只保留最近一次工作流，
 * 右侧栏按当前对话 key 读取 / 订阅。
 */
export interface WorkflowState {
  id: string;
  key: ConversationKey;
  title: string;
  status: WorkflowStatus;
  tasks: WorkflowTask[];
  createdAt: string;
  updatedAt: string;
}

/**
 * —— 派发活动 ——
 *
 * 派发是后台的，结果要等任务跑完才以回执进对话；在那之前界面对「谁在替我干活」
 * 一无所知。活动快照就是这段空白期的凭据：`subagent_dispatch` / `workflow_dispatch`
 * 一返回就登记一条，任务状态每变一次推一次。
 *
 * 回执投递进对话后活动才退场：结果那一下要能看见「完成」，标记改由对话里的回执卡承担。
 * 只活在 main 的内存里——应用退出时后台任务已经不可能继续，没有可回放的活动。
 */
export type DispatchKind = "subagent" | "workflow";

/**
 * 子 Agent 实时运行记录的一条，只给弹窗展示用（纯只读）。
 *
 * 派发活动原本只有「状态 + 最近一个工具名」，用户看不到子 Agent 究竟输出了什么、
 * 逐步跑了什么。这里把流式正文、思考、工具调用与结果按发生顺序记下来，随活动
 * 快照一起推给渲染层。它只活在 main 的内存里、随活动一起退场：不落盘、不进模型
 * 上下文，也不参与回执。
 */
export type DispatchTraceKind = "text" | "reasoning" | "tool" | "error";

export interface DispatchTraceEntry {
  id: string;
  kind: DispatchTraceKind;
  at: string;
  /** text / reasoning 的正文；tool 的工具名；error 的错误信息。 */
  text: string;
  /** tool 的入参摘要（已截断）；其余为 null。 */
  input: string | null;
  /** tool 的结果摘要（已截断）；未完成 / 非工具为 null。 */
  output: string | null;
  /** tool 恒为 running → done / failed；文本条目为 done。 */
  state: "running" | "done" | "failed";
}

export interface DispatchActivityTask {
  id: string;
  agent: SubagentRole;
  title: string;
  status: SubagentStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** 子 Agent 的交付摘要；跑完才有。 */
  summary: string | null;
  error: string | null;
  /** 正在跑时最近一次工具调用（原始工具名），界面用 `toolLabel` 翻成人话。 */
  progress: string | null;
  /** 实时运行记录（弹窗用，只读；活动退场时一起消失）。 */
  trace: DispatchTraceEntry[];
}

export interface DispatchActivity {
  /** 单任务派发是 taskId，工作流是 workflowId。 */
  id: string;
  key: ConversationKey;
  kind: DispatchKind;
  title: string;
  /** 由任务状态推出：还有 pending / running 就是 running。 */
  status: WorkflowStatus;
  tasks: DispatchActivityTask[];
  createdAt: string;
  updatedAt: string;
}

export interface DispatchBoardState {
  key: ConversationKey;
  activities: DispatchActivity[];
}
