/*
 * —— Token 用量统计（设置 → 用量统计）——
 *
 * 每次经 AI SDK 的模型调用完成后，由 main 的 logging/middleware 统一记账，
 * 按「工作空间 / 本地日期 / 供应商 + 模型」累加。渲染层拿到的是合并后的跨工作空间数据，
 * 日期筛选与汇总在渲染层完成（数据量很小，默认展示全部历史）。
 *
 * 三类 token 互不重叠，加起来就是总 token：
 * - input：未命中缓存的输入（noCache + cacheWrite）；
 * - output：输出（含推理）；
 * - cache：缓存命中的输入（cacheRead）。
 */

export interface UsageModelStats {
  provider: string;
  model: string;
  /** 未命中缓存的输入 token。 */
  input: number;
  output: number;
  /** 缓存命中的输入 token（cacheRead）。 */
  cache: number;
  /** 该模型在这一天 / 这段时间内完成的模型请求次数。 */
  requests: number;
}

export interface UsageDayStats {
  /** 本地日期 `YYYY-MM-DD`。 */
  date: string;
  models: UsageModelStats[];
}

/** `usage:stats-get` 返回：按日期升序的全部用量记录。 */
export interface TokenUsageStats {
  days: UsageDayStats[];
}
