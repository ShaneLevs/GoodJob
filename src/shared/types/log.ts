/*
 * —— 运行日志（诊断）——
 *
 * 统一日志层：主 Agent / 子 Agent / 工作流 / 后台任务 / 单次 AI 调用 / 崩溃，
 * 都往同一条 JSONL 里追加。按天分目录，只保留最近 7 天（main 的 logging/service.ts）。
 *
 * 落盘位置：`~/.goodjob/logs/<YYYY-MM-DD>/runs.jsonl`（跨工作空间统一）。
 * 安全纪律：API Key 永不落盘；baseURL 去掉 userinfo / query；正文按条截断。
 */

/** 一条日志的来源。渲染层日志页按它做筛选。 */
export type LogSource =
  | "app"
  | "agent"
  | "subagent"
  | "workflow"
  | "task"
  | "digest"
  | "summarize"
  | "title"
  | "probe"
  | "browser"
  | "live-assist"
  | "crash";

export const LOG_SOURCES: readonly LogSource[] = [
  "app",
  "agent",
  "subagent",
  "workflow",
  "task",
  "digest",
  "summarize",
  "title",
  "probe",
  "browser",
  "live-assist",
  "crash",
];

export type LogLevel = "info" | "warn" | "error";

/** 一条日志记录（JSONL 的一行，也是渲染层看到的结构）。 */
export interface LogEntry {
  /** ISO 时间戳。 */
  at: string;
  source: LogSource;
  /**
   * 写这条日志时所在的工作空间 id。日志文件跨工作空间统一，工作日志这类"某个工作空间
   * 的视角"读的时候要按它过滤；旧版本写的条目没有这个字段。
   */
  workspace?: string;
  /** 同一次 run / 子任务 / 工作流的关联 id（可选）。 */
  trace?: string;
  /** 事件名，例如 `run:start` / `ai:request` / `task:finish`。 */
  event: string;
  level?: LogLevel;
  /** 事件自带的字段：供应商、模型、耗时、token、截断后的正文、错误栈等。 */
  [field: string]: unknown;
}

/** 日志页左栏一天的信息。 */
export interface LogDayInfo {
  /** `YYYY-MM-DD`。 */
  date: string;
  /** 这一天的日志文件字节数。 */
  bytes: number;
  /** 行数（条数）；文件读不出来时按已解析行数给。 */
  entries: number;
}

/** 日志页查询条件。 */
export interface LogQuery {
  /** `YYYY-MM-DD`。 */
  date: string;
  source?: LogSource;
  /** 只取这个工作空间的条目（缺字段的旧条目仍算命中，避免升级当天丢掉整天的记录）。 */
  workspace?: string;
  /** 关键词（在整行 JSON 文本上做大小写不敏感匹配）。 */
  keyword?: string;
  /** 最多返回多少条（默认 200，上限 1000）。 */
  limit?: number;
  /** 跳过多少条（分页用）。 */
  offset?: number;
}

/** 日志页一页结果：倒序（最新在前）。 */
export interface LogPage {
  entries: LogEntry[];
  /** 过滤后命中的总条数。 */
  total: number;
  hasMore: boolean;
}
