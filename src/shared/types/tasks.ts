/*
 * —— 后台任务（P2）——
 *
 * 技能双入口（表格按钮 / 会话内工具）触发的是同一个 TaskManager.run；
 * 注册表只在内存里：应用退出即停、不做断点续跑（结果已落库，重启可重跑）。
 */

export type TaskType =
  | "job-match"
  | "resume-integrity"
  | "job-greeting"
  | "job-self-intro"
  | "corpus-import-interview"
  | "corpus-optimize-answer";

export type TaskStatus = "running" | "done" | "failed";

/** 发起 / 重跑任务的可选开关。 */
export interface TaskRunOptions {
  /**
   * 仅 job-match 生效：忽略求职偏好里的硬筛条件，强制调用模型评估
   * （用于被预筛跳过的岗位想再评一次的场景）。
   */
  force?: boolean;
  /**
   * 仅 job-greeting / job-self-intro / corpus-optimize-answer 生效：
   * 用户填写的额外要求 / 优化方向（可选，空值等同未填；trim 后最多 1000 字）。
   * 只调整表达重点、结构、语气、详略与长度，不能越过真实事实边界。
   */
  direction?: string;
}

/**
 * task.target：
 * - job-match → 岗位 id；
 * - resume-integrity → 简历 id；
 * - job-greeting → 岗位 id；
 * - job-self-intro → 岗位 id；
 * - corpus-import-interview → 面试 id；
 * - corpus-optimize-answer → 语料卡片 id。
 */
export interface TaskState {
  id: string;
  type: TaskType;
  target: string;
  status: TaskStatus;
  /** 人类可读的进度提示（如「正在读取简历与 JD」）。 */
  progress: string | null;
  /** 失败原因（status === "failed" 时非空）。 */
  error: string | null;
  /** 完成时的结果摘要（如「匹配度 72/100」），详情在实体 / 报告文件里。 */
  result: string | null;
  /** 仅 job-greeting / job-self-intro / corpus-optimize-answer：本次任务记录的用户额外要求 / 优化方向（重跑时沿用）。 */
  direction?: string;
  createdAt: string;
  updatedAt: string;
}

/** main → 渲染层的任务事件：每次状态变化发一次，task 是变化后的全量。 */
export type TaskEvent =
  | { type: "start"; task: TaskState }
  | { type: "update"; task: TaskState }
  | { type: "finish"; task: TaskState };
