import type { TokenUsageStats, UsageDayStats, UsageModelStats } from "@shared/types";

/**
 * 设置 → 用量统计的纯计算：按日期筛选、汇总、构建热力图与趋势数据。
 * 不碰 DOM / IPC，渲染层组件与冒烟脚本共用同一套口径。
 */

export interface UsageTotals {
  input: number;
  output: number;
  cache: number;
  /** input + output + cache（三类互不重叠）。 */
  total: number;
  requests: number;
}

export interface UsageModelTotal extends UsageModelStats {
  total: number;
}

export interface UsageSummary {
  totals: UsageTotals;
  activeDays: number;
  /** 缓存命中率（%）= cache / (input + cache)，整体加权。 */
  cacheHitRate: number;
  models: UsageModelTotal[];
}

export function usageModelTotal(model: UsageModelStats): number {
  return model.input + model.output + model.cache;
}

export function usageDayTotal(day: UsageDayStats): number {
  return day.models.reduce((sum, model) => sum + usageModelTotal(model), 0);
}

export function usageDayRequests(day: UsageDayStats): number {
  return day.models.reduce((sum, model) => sum + model.requests, 0);
}

/** 按 `YYYY-MM-DD` 范围筛选（含端点）；from / to 空字符串表示不限；反向区间返回空。 */
export function filterUsageDays(
  days: readonly UsageDayStats[],
  from: string | undefined,
  to: string | undefined,
): UsageDayStats[] {
  const start = from?.trim() ?? "";
  const end = to?.trim() ?? "";
  if (start !== "" && end !== "" && start > end) return [];
  return days.filter(
    (day) =>
      (start === "" || day.date >= start) && (end === "" || day.date <= end),
  );
}

/** 当前筛选范围内的顶部统计、三色构成与逐模型总量。 */
export function summarizeUsage(days: readonly UsageDayStats[]): UsageSummary {
  const totals: UsageTotals = { input: 0, output: 0, cache: 0, total: 0, requests: 0 };
  const modelMap = new Map<string, UsageModelTotal>();
  let activeDays = 0;

  for (const day of days) {
    let dayTotal = 0;
    let dayRequests = 0;
    for (const model of day.models) {
      const total = usageModelTotal(model);
      dayTotal += total;
      dayRequests += model.requests;
      totals.input += model.input;
      totals.output += model.output;
      totals.cache += model.cache;
      totals.requests += model.requests;
      const key = `${model.provider}\u0000${model.model}`;
      const existing = modelMap.get(key);
      if (existing === undefined) {
        modelMap.set(key, { ...model, total });
      } else {
        existing.input += model.input;
        existing.output += model.output;
        existing.cache += model.cache;
        existing.requests += model.requests;
        existing.total += total;
      }
    }
    totals.total += dayTotal;
    if (dayTotal > 0 || dayRequests > 0) activeDays += 1;
  }

  const inputWithCache = totals.input + totals.cache;
  return {
    totals,
    activeDays,
    cacheHitRate: inputWithCache > 0 ? (totals.cache / inputWithCache) * 100 : 0,
    models: [...modelMap.values()].sort(
      (a, b) =>
        b.total - a.total ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    ),
  };
}

/** 兼容已有调用：从整份统计返回筛选后的数据集。 */
export function filterTokenUsageStats(
  stats: TokenUsageStats,
  from: string | undefined,
  to: string | undefined,
): TokenUsageStats {
  return { days: filterUsageDays(stats.days, from, to) };
}

// —— 日期工具（全部按本地时区，与统计落盘的 YYYY-MM-DD 一致）——

export function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 严格解析 `YYYY-MM-DD` 为本地零点；非法日期返回 null。 */
export function parseDateKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function shiftDateKey(key: string, deltaDays: number): string {
  const date = parseDateKey(key);
  if (date === null) return key;
  date.setDate(date.getDate() + deltaDays);
  return localDateKey(date);
}

// —— 热力图（GitHub contribution 风格）——

export interface UsageHeatmapCell {
  /** 范围外的补齐格为 null。 */
  date: string | null;
  total: number;
  requests: number;
  /** 0 表示无用量，1–5 从浅到深。 */
  level: 0 | 1 | 2 | 3 | 4 | 5;
}

export interface UsageHeatmapMonthLabel {
  label: string;
  /** 第几列（0 起）。 */
  column: number;
  /** 横跨几列。 */
  span: number;
}

export interface UsageHeatmap {
  /** 每列 7 天（周日到周六）。 */
  columns: UsageHeatmapCell[][];
  monthLabels: UsageHeatmapMonthLabel[];
  start: string;
  end: string;
}

/**
 * 构建热力图。没填日期时像 GitHub 一样看最近 365 天；填了日期就覆盖筛选区间
 * （只填一端时另一端自动补成今天 / 往前一年）。补全首尾所在周的空白格对齐星期。
 */
export function buildUsageHeatmap(
  days: readonly UsageDayStats[],
  options: { from?: string; to?: string; today?: string } = {},
): UsageHeatmap {
  const today = options.today ?? localDateKey(new Date());
  const from = options.from?.trim() ?? "";
  const to = options.to?.trim() ?? "";
  const end = to !== "" ? to : today;
  const start = from !== "" ? from : shiftDateKey(end, -364);
  if (parseDateKey(start) === null || parseDateKey(end) === null || start > end) {
    return { columns: [], monthLabels: [], start, end };
  }

  const byDate = new Map<string, UsageDayStats>();
  for (const day of days) {
    if (day.date >= start && day.date <= end) byDate.set(day.date, day);
  }

  const startDate = parseDateKey(start)!;
  const endDate = parseDateKey(end)!;
  const gridStart = shiftDateKey(start, -startDate.getDay());
  const gridEnd = shiftDateKey(end, 6 - endDate.getDay());
  const totalDays = diffCalendarDays(gridStart, gridEnd) + 1;
  const weeks = Math.max(1, Math.ceil(totalDays / 7));

  let max = 0;
  for (const day of byDate.values()) max = Math.max(max, usageDayTotal(day));

  const columns: UsageHeatmapCell[][] = Array.from({ length: weeks }, () => []);
  let cursor = gridStart;
  for (let week = 0; week < weeks; week += 1) {
    for (let row = 0; row < 7; row += 1) {
      const date = cursor;
      if (date >= start && date <= end) {
        const day = byDate.get(date);
        const total = day === undefined ? 0 : usageDayTotal(day);
        const requests = day === undefined ? 0 : usageDayRequests(day);
        columns[week]!.push({
          date,
          total,
          requests,
          level: heatLevel(total, max),
        });
      } else {
        columns[week]!.push({ date: null, total: 0, requests: 0, level: 0 });
      }
      cursor = shiftDateKey(cursor, 1);
    }
  }

  // 月份标签：按「该列第一个实际日期」的月份合并相邻列。
  const monthLabels: UsageHeatmapMonthLabel[] = [];
  let current: (UsageHeatmapMonthLabel & { key: string }) | null = null;
  for (let column = 0; column < columns.length; column += 1) {
    const first = columns[column]!.find((cell) => cell.date !== null);
    if (first?.date === null || first?.date === undefined) continue;
    const key = first.date.slice(0, 7);
    if (current !== null && current.key === key) {
      current.span += 1;
    } else {
      if (current !== null) monthLabels.push(stripKey(current));
      current = { label: `${Number(key.slice(5))}月`, key, column, span: 1 };
    }
  }
  if (current !== null) monthLabels.push(stripKey(current));

  return { columns, monthLabels, start, end };
}

function stripKey(label: UsageHeatmapMonthLabel & { key: string }): UsageHeatmapMonthLabel {
  return { label: label.label, column: label.column, span: label.span };
}

/** 两个 `YYYY-MM-DD` 之间的日历天数差（不受夏令时影响）。 */
function diffCalendarDays(a: string, b: string): number {
  const parse = (key: string): number => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((parse(b) - parse(a)) / 86_400_000);
}

export function heatLevel(total: number, max: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (total <= 0 || max <= 0) return 0;
  const ratio = total / max;
  if (ratio <= 0.15) return 1;
  if (ratio <= 0.35) return 2;
  if (ratio <= 0.6) return 3;
  if (ratio <= 0.8) return 4;
  return 5;
}

// —— 趋势图 ——

export interface UsageTrendPoint {
  date: string;
  total: number;
  input: number;
  output: number;
  cache: number;
}

/** 筛选范围内的每日总量序列（没有数据的日子补 0，保持时间轴连续）。 */
export function buildUsageTrend(
  days: readonly UsageDayStats[],
  from: string | undefined,
  to: string | undefined,
  today?: string,
): UsageTrendPoint[] {
  if (days.length === 0) return [];
  const startKey = from?.trim() ?? "";
  const endKey = to?.trim() ?? "";
  if (startKey !== "" && endKey !== "" && startKey > endKey) return [];
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted[0]!.date;
  const last = sorted[sorted.length - 1]!.date;
  const start = startKey !== "" ? startKey : first;
  const end = endKey !== "" ? endKey : startKey !== "" ? (today ?? localDateKey(new Date())) : last;
  if (parseDateKey(start) === null || parseDateKey(end) === null || start > end) return [];

  const byDate = new Map(sorted.map((day) => [day.date, day]));
  const points: UsageTrendPoint[] = [];
  let cursor = start;
  // 上限兜底：极端区间（误输入 1900 年）不至于卡住界面。
  for (let guard = 0; guard < 3660 && cursor <= end; guard += 1) {
    const day = byDate.get(cursor);
    let input = 0;
    let output = 0;
    let cache = 0;
    if (day !== undefined) {
      for (const model of day.models) {
        input += model.input;
        output += model.output;
        cache += model.cache;
      }
    }
    points.push({ date: cursor, total: input + output + cache, input, output, cache });
    cursor = shiftDateKey(cursor, 1);
  }
  return points;
}

// —— 数字格式 ——

export function formatTokenCount(value: number): string {
  return Math.round(value).toLocaleString("zh-CN");
}

/** 紧凑表达（K / M / B），用于格子与图表的坐标 / 提示。 */
export function formatCompactTokenCount(value: number): string {
  const n = Math.max(0, Math.round(value));
  if (n >= 1_000_000_000) return `${stripZero((n / 1_000_000_000).toFixed(2))}B`;
  if (n >= 1_000_000) return `${stripZero((n / 1_000_000).toFixed(2))}M`;
  if (n >= 10_000) return `${stripZero((n / 1_000).toFixed(1))}K`;
  if (n >= 1_000) return `${stripZero((n / 1_000).toFixed(2))}K`;
  return `${n}`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  return `${stripZero(value.toFixed(1))}%`;
}

export function partPercent(part: number, total: number): number {
  if (total <= 0) return 0;
  return (part / total) * 100;
}

function stripZero(text: string): string {
  return text.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}
