import { useEffect, useRef, useState } from "react";

import { Ban, CheckCircle2, ChevronDown, Circle, LoaderCircle, XCircle } from "lucide-react";

import type {
  DispatchActivity,
  DispatchActivityTask,
  DispatchTraceEntry,
  SubagentStatus,
} from "@shared/types";
import { SUBAGENT_ROLE_LABELS, SUBAGENT_STATUS_LABELS } from "@shared/types";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatWorkDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

import { AssistantMarkdown } from "./AssistantMarkdown";
import { toolLabel } from "./ToolTrace";

/**
 * 子 Agent 的实时运行弹窗（纯展示）。
 *
 * 派发活动条只给一行「谁在跑、跑到哪个工具」；这个弹窗把流式正文、思考、工具调用
 * 与结果按发生顺序摊开，用户不用等回执回来才知道子 Agent 干了什么。它是只读的：
 * 没有批准、停止、重试——那些动作仍然留在对话与顶栏。
 */
export function SubagentLiveDialog({
  open,
  onOpenChange,
  activity,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activity: DispatchActivity | null;
}) {
  // 活动在回执投递后会退场：保留最后一份快照，别让正看着的弹窗瞬间变空白。
  const [snapshot, setSnapshot] = useState<DispatchActivity | null>(activity);
  useEffect(() => {
    if (activity !== null) setSnapshot(activity);
  }, [activity]);

  const shown = activity ?? snapshot;
  const retired = activity === null && snapshot !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82vh] flex-col gap-4 overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0 pr-10">
          <DialogTitle className="flex items-center gap-2 text-sm">
            {shown === null ? (
              "子 Agent 实时运行"
            ) : (
              <>
                {shown.status === "running" ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary" />
                ) : shown.status === "done" ? (
                  <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                ) : (
                  <XCircle className="size-3.5 shrink-0 text-destructive" />
                )}
                <span className="min-w-0 truncate">{shown.title}</span>
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {shown === null
              ? "没有正在运行的后台任务。"
              : retired
                ? "任务已结束，结果已整理成回执带回对话。"
                : "实时展示子 Agent 的正文、思考与工具调用；这里只读，不会影响任务。"}
          </DialogDescription>
        </DialogHeader>

        {shown !== null && shown.tasks.length > 0 && (
          <ActivityTrace activity={shown} live={activity !== null} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 弹窗主体：滚到底时自动跟随最新输出，用户往上翻就不再抢滚动。 */
function ActivityTrace({ activity, live }: { activity: DispatchActivity; live: boolean }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);

  useEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    if (live && atBottomRef.current) body.scrollTop = body.scrollHeight;
  }, [activity.updatedAt, live]);

  return (
    <div
      ref={bodyRef}
      onScroll={() => {
        const body = bodyRef.current;
        if (body === null) return;
        atBottomRef.current = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
      }}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1"
    >
      <div className="flex flex-col gap-5 pb-1">
        {activity.tasks.map((task) => (
          <TaskSection key={task.id} task={task} live={live} />
        ))}
      </div>
    </div>
  );
}

function TaskSection({ task, live }: { task: DispatchActivityTask; live: boolean }) {
  const running = task.status === "running";
  const now = useNow(running);
  const elapsed = elapsedOf(task, now);

  return (
    <section className="flex flex-col gap-2" data-slot="subagent-live-task">
      <div className="flex items-center gap-1.5">
        <StatusIcon
          status={task.status}
          className={cn(
            "size-3.5 shrink-0",
            running && "text-primary",
            task.status === "done" && "text-success",
            task.status === "failed" && "text-destructive",
            (task.status === "pending" || task.status === "blocked") &&
              "text-muted-foreground/60",
          )}
        />
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {SUBAGENT_ROLE_LABELS[task.agent]}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{task.title}</span>
        {elapsed !== null && (
          <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground/70">
            {formatWorkDuration(elapsed)}
          </span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground/70">
          {SUBAGENT_STATUS_LABELS[task.status]}
        </span>
      </div>

      {task.error !== null && task.error !== "" && (
        <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs leading-relaxed whitespace-pre-wrap text-destructive">
          {task.error}
        </p>
      )}

      {task.trace.length > 0 ? (
        <div className="flex flex-col gap-2">
          {task.trace.map((entry, index) => (
            <TraceEntryView
              key={entry.id}
              entry={entry}
              streaming={live && running && index === task.trace.length - 1 && entry.kind === "text"}
            />
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {running ? "等待模型输出…" : "这次任务没有留下运行记录。"}
        </p>
      )}

      {task.summary !== null && task.status === "done" && (
        <div className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2">
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">交付摘要</p>
          <AssistantMarkdown className="text-xs">{task.summary}</AssistantMarkdown>
        </div>
      )}
    </section>
  );
}

function TraceEntryView({ entry, streaming }: { entry: DispatchTraceEntry; streaming: boolean }) {
  if (entry.kind === "text") {
    // 空正文块是流刚起头时的占位，等第一个 delta 到了再画。
    if (entry.text === "") return null;
    return (
      <AssistantMarkdown className="text-xs" streaming={streaming}>
        {entry.text}
      </AssistantMarkdown>
    );
  }
  if (entry.kind === "reasoning") {
    if (entry.text === "") return null;
    return (
      <div className="rounded-md border border-dashed border-border/70 bg-muted/25 px-2 py-1.5">
        <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">思考</p>
        <p className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {entry.text}
        </p>
      </div>
    );
  }
  if (entry.kind === "error") {
    return (
      <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs leading-relaxed whitespace-pre-wrap text-destructive">
        {entry.text}
      </p>
    );
  }
  return <ToolEntryRow entry={entry} />;
}

/** 一次工具调用：标题是工具名，参数 / 结果按需展开。 */
function ToolEntryRow({ entry }: { entry: DispatchTraceEntry }) {
  const [open, setOpen] = useState(false);
  const failed = entry.state === "failed";
  const running = entry.state === "running";
  const hasDetail = (entry.input ?? "") !== "" || (entry.output ?? "") !== "";

  const line = (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
      <StatusIcon
        status={failed ? "failed" : running ? "running" : "done"}
        className={cn(
          "size-3 shrink-0",
          running && "text-primary",
          !running && !failed && "text-muted-foreground",
          failed && "text-destructive",
        )}
      />
      <span className={cn("truncate font-medium", failed && "text-destructive")}>
        运行 {toolLabel(entry.text)}
        {failed ? " 失败" : ""}
      </span>
      {running && <span className="shrink-0 text-muted-foreground/70">执行中…</span>}
      {hasDetail && (
        <ChevronDown
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform",
            open && "rotate-180",
          )}
        />
      )}
    </div>
  );

  if (!hasDetail) return line;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start rounded-md px-1 py-0.5 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/30">
        {line}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-border/60 bg-muted/20 p-2">
          {(entry.input ?? "") !== "" && (
            <ToolDetailField label="参数" text={entry.input ?? ""} />
          )}
          {(entry.output ?? "") !== "" && (
            <ToolDetailField label={failed ? "错误" : "结果"} text={entry.output ?? ""} />
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToolDetailField({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <pre className="max-h-48 overflow-auto overscroll-contain rounded bg-background/70 p-1.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  );
}

function StatusIcon({ status, className }: { status: SubagentStatus; className?: string }) {
  switch (status) {
    case "running":
      return <LoaderCircle className={cn("animate-spin", className)} />;
    case "done":
      return <CheckCircle2 className={className} />;
    case "failed":
      return <XCircle className={className} />;
    case "blocked":
      return <Ban className={className} />;
    default:
      return <Circle className={className} />;
  }
}

/** 每秒走一次的当前时刻：只在任务还在跑时需要耗时变化。 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function elapsedOf(task: DispatchActivityTask, now: number): number | null {
  if (task.startedAt === null) return null;
  const started = Date.parse(task.startedAt);
  if (Number.isNaN(started)) return null;
  const finished = task.finishedAt === null ? null : Date.parse(task.finishedAt);
  const end = task.status === "running" || finished === null ? now : finished;
  return Math.max(0, end - started);
}
