import fs from "node:fs";
import path from "node:path";

import type { TokenUsageStats, UsageModelStats } from "@shared/types";

import { currentLogWorkspace } from "../logging/service";
import { localDate } from "../workspace/activity";
import { writeJsonFile, workspacePaths } from "../workspace/paths";

/**
 * Token 用量统计（每个工作空间一份 `usage.json`，0600）。
 *
 * 记账入口只有 `logging/middleware.ts` 的模型中间件：每次经 AI SDK 的请求结束后
 * 调 `recordModelUsage`，按「本地日期 + 供应商 + 模型」累加 input / output / cache
 * 和请求次数。多个工作空间各自写自己的文件；设置页读的是所有工作空间合并后的结果
 * （设置是全局的，统计不跟着活动工作空间跳）。
 *
 * 写盘按 1 秒节流，退出前 `flushUsageStats()` 同步落盘——流式工具循环里一次 run
 * 会触发很多次记账，不能每步都同步写 JSON。
 */

const VERSION = 1;
const FLUSH_DELAY_MS = 1_000;

interface UsageModelRecord extends UsageModelStats {
  provider: string;
  model: string;
  input: number;
  output: number;
  cache: number;
  requests: number;
}

interface UsageStatsDoc {
  version: number;
  /** `YYYY-MM-DD` → `${provider}\u0000${model}` → 累加值。 */
  days: Record<string, Record<string, UsageModelRecord>>;
}

export interface NormalizedUsage {
  /** 未命中缓存的输入（noCache + cacheWrite）。 */
  input: number;
  output: number;
  /** 缓存命中的输入（cacheRead）。 */
  cache: number;
}

export interface RecordUsageInput {
  providerName?: string;
  modelId: string;
  /** AI SDK 中间件拿到的 raw usage：兼容 v7 的嵌套形态与数字形态。 */
  usage: unknown;
  /** 记账时间（毫秒）；缺省当前时间。 */
  at?: number;
  /** 测试 / 特殊调用可直接指定工作空间；默认取日志同款工作空间上下文。 */
  workspaceId?: string;
}

let usageRoot: string | null = null;
const docs = new Map<string, UsageStatsDoc>();
const dirty = new Set<string>();
let flushTimer: NodeJS.Timeout | null = null;

/** 初始化（createAppContext 里调一次）：登记配置根目录并清空内存缓存。 */
export function initUsageStats(root: string): void {
  usageRoot = root;
  docs.clear();
  dirty.clear();
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

/** 记一次模型请求的用量。写不进去不影响业务（与日志同纪律）。 */
export function recordModelUsage(input: RecordUsageInput): void {
  const root = usageRoot;
  if (root === null) return;
  const workspaceId = input.workspaceId ?? currentLogWorkspace();
  if (workspaceId === null || workspaceId.trim() === "") return;

  const doc = loadDoc(workspaceId);
  const date = localDate(input.at ?? Date.now());
  const provider = input.providerName?.trim() || "未知供应商";
  const model = input.modelId.trim() || "未知模型";
  const usage = normalizeModelUsage(input.usage);
  const day = (doc.days[date] ??= {});
  const key = modelKey(provider, model);
  const current: UsageModelRecord = day[key] ?? {
    provider,
    model,
    input: 0,
    output: 0,
    cache: 0,
    requests: 0,
  };
  current.input += usage.input;
  current.output += usage.output;
  current.cache += usage.cache;
  current.requests += 1;
  day[key] = current;
  markDirty(workspaceId);
}

/** 合并多个工作空间的统计（按日期升序；每个日期内按总 token 降序）。 */
export function readUsageStats(workspaceIds: readonly string[]): TokenUsageStats {
  if (usageRoot === null) return { days: [] };
  const merged = new Map<string, Map<string, UsageModelRecord>>();
  for (const workspaceId of workspaceIds) {
    const doc = loadDoc(workspaceId);
    for (const [date, models] of Object.entries(doc.days)) {
      let target = merged.get(date);
      if (target === undefined) {
        target = new Map();
        merged.set(date, target);
      }
      for (const [key, entry] of Object.entries(models)) {
        const existing = target.get(key);
        if (existing === undefined) {
          target.set(key, { ...entry });
        } else {
          existing.input += entry.input;
          existing.output += entry.output;
          existing.cache += entry.cache;
          existing.requests += entry.requests;
        }
      }
    }
  }
  return {
    days: [...merged.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, models]) => ({
        date,
        models: [...models.values()]
          .sort(
            (a, b) =>
              b.input + b.output + b.cache - (a.input + a.output + a.cache) ||
              a.provider.localeCompare(b.provider) ||
              a.model.localeCompare(b.model),
          )
          .map(({ provider, model, input, output, cache, requests }) => ({
            provider,
            model,
            input,
            output,
            cache,
            requests,
          })),
      })),
  };
}

/** 删除工作空间时清掉缓存，避免内存里还留着已删空间的用量。 */
export function dropUsageStats(workspaceId: string): void {
  docs.delete(workspaceId);
  dirty.delete(workspaceId);
}

/** 退出应用前把还没写的统计同步落盘。 */
export function flushUsageStats(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  for (const workspaceId of [...dirty]) writeDoc(workspaceId);
}

/**
 * 把 AI SDK 的 usage 归一成三类互不重叠的 token：
 * - v7 中间件（LanguageModelV4Usage）：`{ inputTokens: { total, noCache, cacheRead, cacheWrite }, outputTokens: { total } }`；
 * - 高层 LanguageModelUsage 数字形态：`{ inputTokens, inputTokenDetails: {...}, outputTokens }`。
 */
export function normalizeModelUsage(raw: unknown): NormalizedUsage {
  const record = asRecord(raw);
  if (record === null) return { input: 0, output: 0, cache: 0 };

  const inputRaw = record.inputTokens;
  let inputTotal: number | undefined;
  let noCache: number | undefined;
  let cacheRead = 0;
  let cacheWrite = 0;

  if (asRecord(inputRaw) !== null) {
    const detail = asRecord(inputRaw)!;
    inputTotal = nonNeg(detail.total);
    noCache = nonNeg(detail.noCache);
    cacheRead = nonNeg(detail.cacheRead) ?? 0;
    cacheWrite = nonNeg(detail.cacheWrite) ?? 0;
  } else {
    inputTotal = nonNeg(inputRaw);
    const detail = asRecord(record.inputTokenDetails);
    if (detail !== null) {
      noCache = nonNeg(detail.noCacheTokens);
      cacheRead = nonNeg(detail.cacheReadTokens) ?? 0;
      cacheWrite = nonNeg(detail.cacheWriteTokens) ?? 0;
    }
  }

  const resolvedInputTotal =
    inputTotal ??
    (noCache !== undefined ? noCache + cacheRead + cacheWrite : cacheRead + cacheWrite);
  const input =
    noCache !== undefined
      ? noCache + cacheWrite
      : Math.max(0, resolvedInputTotal - cacheRead);

  const outputRaw = record.outputTokens;
  let output: number | undefined;
  if (asRecord(outputRaw) !== null) {
    const detail = asRecord(outputRaw)!;
    output = nonNeg(detail.total);
    if (output === undefined) {
      output = (nonNeg(detail.text) ?? 0) + (nonNeg(detail.reasoning) ?? 0);
    }
  } else {
    output = nonNeg(outputRaw);
    if (output === undefined) {
      const detail = asRecord(record.outputTokenDetails);
      if (detail !== null) {
        output = nonNeg(detail.textTokens) ?? nonNeg(detail.reasoningTokens);
      }
    }
  }
  if (output === undefined) {
    const total = nonNeg(record.totalTokens);
    if (total !== undefined) output = Math.max(0, total - resolvedInputTotal);
  }

  return {
    input: Math.max(0, Math.round(input)),
    output: Math.max(0, Math.round(output ?? 0)),
    cache: Math.max(0, Math.round(cacheRead)),
  };
}

// —— 内部 ——

function modelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
}

function loadDoc(workspaceId: string): UsageStatsDoc {
  const cached = docs.get(workspaceId);
  if (cached !== undefined) return cached;
  let doc: UsageStatsDoc = { version: VERSION, days: {} };
  try {
    const raw: unknown = JSON.parse(
      fs.readFileSync(workspacePaths(usageRoot ?? "", workspaceId).usage, "utf8"),
    );
    doc = parseDoc(raw);
  } catch {
    // 没写过 / 写坏了都从空开始：统计少几天，不影响对话。
    doc = { version: VERSION, days: {} };
  }
  docs.set(workspaceId, doc);
  return doc;
}

function parseDoc(raw: unknown): UsageStatsDoc {
  const record = asRecord(raw);
  if (record === null) return { version: VERSION, days: {} };
  const days: Record<string, Record<string, UsageModelRecord>> = {};
  const rawDays = asRecord(record.days);
  if (rawDays === null) return { version: VERSION, days };
  for (const [date, rawModels] of Object.entries(rawDays)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const modelsRecord = asRecord(rawModels);
    if (modelsRecord === null) continue;
    const models: Record<string, UsageModelRecord> = {};
    for (const [key, rawEntry] of Object.entries(modelsRecord)) {
      const entry = asRecord(rawEntry);
      if (entry === null) continue;
      const provider = typeof entry.provider === "string" ? entry.provider : "";
      const model = typeof entry.model === "string" ? entry.model : "";
      if (provider === "" || model === "") continue;
      models[key] = {
        provider,
        model,
        input: nonNeg(entry.input) ?? 0,
        output: nonNeg(entry.output) ?? 0,
        cache: nonNeg(entry.cache) ?? 0,
        requests: nonNeg(entry.requests) ?? 0,
      };
    }
    if (Object.keys(models).length > 0) days[date] = models;
  }
  return { version: VERSION, days };
}

function markDirty(workspaceId: string): void {
  dirty.add(workspaceId);
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    for (const id of [...dirty]) writeDoc(id);
  }, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

function writeDoc(workspaceId: string): void {
  const doc = docs.get(workspaceId);
  const root = usageRoot;
  if (doc === undefined || root === null) {
    dirty.delete(workspaceId);
    return;
  }
  try {
    const file = workspacePaths(root, workspaceId).usage;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJsonFile(file, doc);
    dirty.delete(workspaceId);
  } catch {
    // 写不进去不影响业务；下一次记账或退出前 flush 再试。
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNeg(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.round(value));
}
