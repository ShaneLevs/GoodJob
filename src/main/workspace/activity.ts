import fs from "node:fs";

import { writeJsonFile, workspacePaths } from "./paths";

const VERSION = 1;
const KEEP_DAYS = 35;
const FLUSH_INTERVAL_MS = 5_000;

interface ActivityDoc {
  version: number;
  /** 有改动的工作日志日期（YYYY-MM-DD），只保留最近 KEEP_DAYS 天。 */
  days: string[];
}

/**
 * 每个工作空间的「当天有没有改动」标记。
 *
 * 工作日志调度只在标记命中当天时才调用模型；打开应用、切页签、改界面布局都
 * 不会产生标记。写入按 5 秒节流（流式对话会每 600ms 触发一次），进程关闭前
 * 由 `flushAll()` 落盘。
 */
export class WorkspaceActivity {
  private readonly docs = new Map<string, Set<string>>();
  private readonly lastFlush = new Map<string, number>();

  constructor(private readonly root: string) {}

  has(workspaceId: string, date: string): boolean {
    return this.load(workspaceId).has(date);
  }

  /** 当前工作空间记录的有改动日期（`YYYY-MM-DD` 升序，最多保留 KEEP_DAYS 天）。 */
  list(workspaceId: string): string[] {
    return [...this.load(workspaceId)].sort();
  }

  /** 工作空间里发生了真实改动：记下本地日期。 */
  touch(workspaceId: string): void {
    const days = this.load(workspaceId);
    const today = localDate(Date.now());
    if (days.has(today)) {
      this.flushIfDue(workspaceId);
      return;
    }
    days.add(today);
    this.trim(days);
    this.flushIfDue(workspaceId, true);
  }

  /** 退出应用前把内存里的日期同步落盘。 */
  flushAll(): void {
    for (const workspaceId of this.docs.keys()) this.flush(workspaceId);
  }

  private load(workspaceId: string): Set<string> {
    const cached = this.docs.get(workspaceId);
    if (cached !== undefined) return cached;

    const days = new Set<string>();
    try {
      const raw: unknown = JSON.parse(
        fs.readFileSync(workspacePaths(this.root, workspaceId).activity, "utf8"),
      );
      if (typeof raw === "object" && raw !== null) {
        const record = raw as { days?: unknown };
        if (Array.isArray(record.days)) {
          for (const day of record.days) {
            if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) days.add(day);
          }
        }
      }
    } catch {
      // 没写过 / 坏了都从空开始：最坏是少生成一篇日志，不能影响业务。
    }
    this.trim(days);
    this.docs.set(workspaceId, days);
    return days;
  }

  private flushIfDue(workspaceId: string, force = false): void {
    const now = Date.now();
    const last = this.lastFlush.get(workspaceId) ?? 0;
    if (!force && now - last < FLUSH_INTERVAL_MS) return;
    this.flush(workspaceId);
  }

  private flush(workspaceId: string): void {
    const days = this.docs.get(workspaceId);
    if (days === undefined) return;
    this.trim(days);
    const doc: ActivityDoc = { version: VERSION, days: [...days].sort() };
    try {
      writeJsonFile(workspacePaths(this.root, workspaceId).activity, doc);
      this.lastFlush.set(workspaceId, Date.now());
    } catch {
      // 写不进去不影响业务；下一次 touch 会再试。
    }
  }

  private trim(days: Set<string>): void {
    if (days.size <= KEEP_DAYS) return;
    const keep = [...days].sort().slice(-KEEP_DAYS);
    days.clear();
    for (const day of keep) days.add(day);
  }
}

/** 本地日期 YYYY-MM-DD（与 Memory/worklog 文件名同一口径）。 */
export function localDate(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
