import { useCallback, useEffect, useMemo, useState } from "react";

import { ChevronDown, CircleAlert, FolderOpen, RefreshCw } from "lucide-react";

import {
  LOG_SOURCES,
  type LogDayInfo,
  type LogEntry,
  type LogPage,
  type LogSource,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const SOURCE_LABELS: Record<LogSource, string> = {
  app: "应用",
  agent: "主 Agent",
  subagent: "子 Agent",
  workflow: "工作流",
  task: "后台任务",
  digest: "日报 / 周报（历史）",
  summarize: "摘要压缩",
  title: "自动标题",
  probe: "模型探活",
  browser: "浏览器动作",
  "live-assist": "实时听题",
  crash: "崩溃",
};

const PAGE_SIZE = 100;

/** Radix Select 不允许空字符串作为 value，用哨兵值表示「全部来源」。 */
const ALL_SOURCES = "__all__";

/**
 * 设置 → 运行日志：按天看统一运行日志（`~/.goodjob/logs/<date>/runs.jsonl`）。
 * 只读，日志由 main 的 logging/service.ts 写入；这里只查询与展示。
 */
export function LogSettings() {
  const [days, setDays] = useState<LogDayInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [source, setSource] = useState<LogSource | "">("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState<LogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);

  const refreshDays = useCallback(() => {
    void window.goodjob.logs
      .days()
      .then((next) => {
        setDays(next);
        setLoadError(null);
        setDate((prev) => prev ?? next[0]?.date ?? null);
      })
      .catch((cause: unknown) => {
        setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);

  useEffect(() => {
    refreshDays();
  }, [refreshDays]);

  const query = useMemo(() => {
    if (date === null) return null;
    return { date, source: source === "" ? undefined : source, keyword, limit, offset: 0 };
  }, [date, source, keyword, limit]);

  useEffect(() => {
    if (query === null) return;
    let alive = true;
    setLoading(true);
    void window.goodjob.logs
      .query(query)
      .then((next) => {
        if (alive) setPage(next);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [query]);

  if (loadError !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">运行日志</h1>
        <div className="mt-6 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">运行日志</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            主 Agent、子 Agent、工作流、后台任务与单次 AI 调用的事件。只保留最近 7 天。
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="ghost" onClick={refreshDays}>
            <RefreshCw />
            刷新
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void window.goodjob.logs.openDir()}>
            <FolderOpen />
            打开日志目录
          </Button>
        </div>
      </div>

      <div className="mt-4 flex min-h-0 flex-1 gap-4">
        <aside className="flex w-40 shrink-0 flex-col gap-0.5 overflow-y-auto">
          {days === null ? (
            <p className="px-2 text-xs text-muted-foreground">正在读取…</p>
          ) : days.length === 0 ? (
            <p className="px-2 text-xs text-muted-foreground">还没有日志。</p>
          ) : (
            days.map((day) => (
              <Button
                key={day.date}
                variant="ghost"
                className={cn(
                  "justify-between gap-2 font-normal text-muted-foreground",
                  date === day.date && "bg-accent font-medium text-accent-foreground",
                )}
                onClick={() => {
                  setDate(day.date);
                  setLimit(PAGE_SIZE);
                }}
              >
                <span>{day.date}</span>
                <span className="text-[11px] tabular-nums">{formatBytes(day.bytes)}</span>
              </Button>
            ))
          )}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={source === "" ? ALL_SOURCES : source}
              onValueChange={(next) => setSource(next === ALL_SOURCES ? "" : (next as LogSource))}
            >
              <SelectTrigger size="sm" className="w-36 text-xs" aria-label="按来源过滤">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value={ALL_SOURCES}>全部来源</SelectItem>
                {LOG_SOURCES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {SOURCE_LABELS[item]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="按关键词过滤（模型名、错误、key…）"
              aria-label="按关键词过滤"
              className="min-w-0 flex-1 text-xs"
            />
            {page !== null && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {page.total} 条
                {loading && " · 读取中"}
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
            {page === null ? (
              <p className="p-4 text-xs text-muted-foreground">正在读取…</p>
            ) : page.entries.length === 0 ? (
              <p className="p-4 text-xs text-muted-foreground">没有匹配的日志。</p>
            ) : (
              <ul className="divide-y">
                {page.entries.map((entry, index) => (
                  <LogRow key={`${entry.at}-${index}`} entry={entry} />
                ))}
              </ul>
            )}
          </div>

          {page !== null && page.hasMore && (
            <Button size="sm" variant="ghost" className="self-start" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
              加载更多
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function LogRow({ entry }: { entry: LogEntry }) {
  const [open, setOpen] = useState(false);
  const time = entry.at.slice(11, 19);
  const level = entry.level ?? "info";
  return (
    <li>
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/40"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{time}</span>
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[10px]",
            level === "error"
              ? "bg-destructive/15 text-destructive"
              : level === "warn"
                ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                : "bg-muted text-muted-foreground",
          )}
        >
          {SOURCE_LABELS[entry.source] ?? entry.source}
        </span>
        <span className="shrink-0 font-mono text-[11px]">{entry.event}</span>
        {typeof entry.trace === "string" && (
          <span className="truncate text-[11px] text-muted-foreground">{entry.trace}</span>
        )}
        <ChevronDown
          className={cn("ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all border-t bg-muted/20 px-3 py-2 font-mono text-[11px] leading-relaxed">
          {JSON.stringify(entry, null, 2)}
        </pre>
      )}
    </li>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
