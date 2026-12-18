import fs from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

import {
  LOG_SOURCES,
  type LogDayInfo,
  type LogEntry,
  type LogPage,
  type LogQuery,
  type LogSource,
} from "@shared/types";

/**
 * 运行日志服务（诊断用）。
 *
 * 一次 run、一次子任务、一次工作流、一次单发 AI 调用、一次崩溃，都往同一条
 * JSONL 里追加一行。按天分目录：`<root>/logs/<YYYY-MM-DD>/runs.jsonl`，
 * 只保留最近 RETENTION_DAYS 天（启动时与每 6 小时各清一次）。
 *
 * 这里是模块级单例（`initRunLog` 在 createAppContext 里调一次），免得把 logger
 * 穿过每个构造函数往 AI 适配层塞。写入失败一律静默：日志拖垮功能是更坏的结果。
 *
 * 安全纪律：
 * - API Key 永不落盘（写盘前按字段名脱敏）；
 * - baseURL 去掉 userinfo / query（调用方用 sanitizeBaseURL 传进来）；
 * - 正文按条截断到 ENTRY_TEXT_LIMIT 字符，图片 data URL 换成字节数占位。
 */

const RETENTION_DAYS = 7;
/** 单条字符串字段的落盘上限：够还原「模型看到了什么」，又不至于把整份简历存几十遍。 */
const ENTRY_TEXT_LIMIT = 3_000;
/** 递归截断的最大深度 / 数组元素上限。 */
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 60;
const CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

/** 命中即替换为 [redacted] 的字段名。 */
const REDACT_KEY = /^(api[-_]?key|apikey|authorization|password|passwd|cookie|secret|access[-_]?token|refresh[-_]?token)$/i;

let logsRoot: string | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;
/** 当前工作空间 id：日志文件跨工作空间统一，条目要带上它才能按工作空间回读。 */
let currentWorkspace: string | null = null;
/**
 * 后台 run / 任务 / 工作流用异步上下文绑住自己的工作空间：并发跑 A、B 时，
 * 全局 currentWorkspace 只能表示「界面上看的是谁」，不能代表这条日志属于谁。
 */
const workspaceContext = new AsyncLocalStorage<string>();

/** 初始化：登记日志根目录，跑一次清理并挂上周期清理。重复调用会重新指向新目录。 */
export function initRunLog(root: string): void {
  logsRoot = root;
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  } catch {
    // 目录建不出来时 write() 每次都会失败，但功能不受影响。
  }
  cleanupOldLogs();
  if (cleanupTimer === null) {
    cleanupTimer = setInterval(cleanupOldLogs, CLEANUP_INTERVAL_MS);
    cleanupTimer.unref?.();
  }
}

/** 登记当前工作空间（启动 / 切工作空间时调用）：之后写入的条目都会带上它。 */
export function setLogWorkspace(workspaceId: string | null): void {
  currentWorkspace = workspaceId;
}

/** 在一个工作空间的异步上下文里跑一段逻辑（后台 run / 任务 / 工作流用）。 */
export function withLogWorkspace<T>(workspaceId: string, run: () => T): T {
  return workspaceContext.run(workspaceId, run);
}

/** 写入日志 / 统计条目时实际所属的工作空间（优先异步上下文，其次当前活动空间）。 */
export function currentLogWorkspace(): string | null {
  return workspaceContext.getStore() ?? currentWorkspace;
}

/** 当前日志根目录；未初始化时返回 null。 */
export function runLogRoot(): string | null {
  return logsRoot;
}

/** 追加一条日志。字段会做脱敏 + 截断后再写盘。 */
export function logEvent(entry: LogEntry): void {
  const root = logsRoot;
  if (root === null) return;
  try {
    const now = new Date();
    const dir = path.join(root, dateKey(now));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = sanitizeEntry({
      ...entry,
      at: entry.at ?? now.toISOString(),
      ...(entry.workspace === undefined
        ? {
            workspace:
              workspaceContext.getStore() ?? currentWorkspace ?? undefined,
          }
        : {}),
    });
    fs.appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify(safe)}\n`, {
      mode: 0o600,
    });
  } catch {
    // 日志写不进去不影响业务（诊断信息而已）。
  }
}

/** 便捷构造 + 写入。 */
export function log(source: LogSource, event: string, fields: Record<string, unknown> = {}): void {
  logEvent({ at: new Date().toISOString(), source, event, ...fields });
}

/** 最近 RETENTION_DAYS 天有日志的日期（最新在前）。 */
export function listLogDays(): LogDayInfo[] {
  const root = logsRoot;
  if (root === null) return [];
  const days: LogDayInfo[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    const dir = path.join(root, name);
    const file = path.join(dir, "runs.jsonl");
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    days.push({ date: name, bytes: stat.size, entries: countLines(file) });
  }
  days.sort((a, b) => b.date.localeCompare(a.date));
  return days.slice(0, RETENTION_DAYS);
}

/** 按条件读一天的日志，倒序（最新在前）分页。 */
export function queryLogs(query: LogQuery): LogPage {
  const root = logsRoot;
  if (root === null) return { entries: [], total: 0, hasMore: false };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(query.date)) return { entries: [], total: 0, hasMore: false };

  const limit = Math.min(Math.max(1, query.limit ?? 200), 1_000);
  const offset = Math.max(0, query.offset ?? 0);
  const keyword = (query.keyword ?? "").trim().toLowerCase();

  let raw: string;
  try {
    raw = fs.readFileSync(path.join(root, query.date, "runs.jsonl"), "utf8");
  } catch {
    return { entries: [], total: 0, hasMore: false };
  }

  const matched: LogEntry[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    if (keyword !== "" && !line.toLowerCase().includes(keyword)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const entry = parsed as LogEntry;
    if (query.source !== undefined && entry.source !== query.source) continue;
    // 旧条目没有 workspace 字段：仍算命中，升级当天不至于整天读不到。
    if (
      query.workspace !== undefined &&
      entry.workspace !== undefined &&
      entry.workspace !== query.workspace
    ) {
      continue;
    }
    matched.push(entry);
  }

  matched.reverse();
  return {
    entries: matched.slice(offset, offset + limit),
    total: matched.length,
    hasMore: offset + limit < matched.length,
  };
}

/** 删除 RETENTION_DAYS 天之前的按天目录（只动符合日期命名的目录）。 */
export function cleanupOldLogs(): void {
  const root = logsRoot;
  if (root === null) return;
  const cutoff = dateKey(new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60_000));
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    if (name >= cutoff) continue;
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
    } catch {
      // 删不掉就下次再删。
    }
  }
}

/** 供渲染层筛选用的来源列表（与类型定义同源）。 */
export function logSources(): readonly LogSource[] {
  return LOG_SOURCES;
}

// —— 内部 ——

function dateKey(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function countLines(file: string): number {
  try {
    const text = fs.readFileSync(file, "utf8");
    let count = 0;
    for (const line of text.split("\n")) if (line.trim() !== "") count += 1;
    return count;
  } catch {
    return 0;
  }
}

/** 穿透脱敏 + 截断，保证落盘的是可安全分享的形态。 */
export function sanitizeEntry(entry: LogEntry): LogEntry {
  return sanitizeValue(entry, 0, null) as LogEntry;
}

function sanitizeValue(value: unknown, depth: number, key: string | null): unknown {
  if (key !== null && REDACT_KEY.test(key)) return "[redacted]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return clipString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= MAX_DEPTH) return "[truncated: depth]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1, null));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      out[childKey] = sanitizeValue(child, depth + 1, childKey);
    }
    return out;
  }
  return String(value);
}

/** 长字符串截断；data URL（图片 / 音频）只留占位。 */
function clipString(text: string): string {
  const dataUrl = /^data:[^;,]+;base64,[A-Za-z0-9+/=]*$/.exec(text.slice(0, 64));
  if (dataUrl !== null) return `<binary ${text.length} chars>`;
  return text.length > ENTRY_TEXT_LIMIT
    ? `${text.slice(0, ENTRY_TEXT_LIMIT)}…（截断，共 ${text.length} 字符）`
    : text;
}
