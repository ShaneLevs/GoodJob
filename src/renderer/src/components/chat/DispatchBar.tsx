import { useEffect, useState } from "react";

import {
  Ban,
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleStop,
  LoaderCircle,
  MonitorPlay,
  XCircle,
} from "lucide-react";

import type {
  DispatchActivity,
  DispatchActivityTask,
  SubagentStatus,
} from "@shared/types";
import { SUBAGENT_ROLE_LABELS, SUBAGENT_STATUS_LABELS } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { formatWorkDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

import { AssistantMarkdown } from "./AssistantMarkdown";
import { toolLabel } from "./ToolTrace";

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

/** 每秒走一次的当前时刻：活动条上的耗时只在有任务在跑时才需要更新。 */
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

function elapsedOf(activity: DispatchActivity, now: number): number | null {
  const started = Date.parse(activity.createdAt);
  if (Number.isNaN(started)) return null;
  const finished = activity.tasks.reduce<number | null>((latest, task) => {
    if (task.finishedAt === null) return latest;
    const at = Date.parse(task.finishedAt);
    return Number.isNaN(at) ? latest : Math.max(latest ?? at, at);
  }, null);
  const end = activity.status === "running" ? now : (finished ?? now);
  return Math.max(0, end - started);
}

/** 一条活动的单行摘要：谁在干什么、还剩几个。 */
function activityHeadline(activity: DispatchActivity): string {
  const total = activity.tasks.length;
  const running = activity.tasks.filter((task) => task.status === "running");
  const failed = activity.tasks.filter(
    (task) => task.status === "failed" || task.status === "blocked",
  );

  if (activity.status === "running") {
    const current = running[0];
    const progress =
      current?.progress !== null && current?.progress !== undefined
        ? `正在${toolLabel(current.progress)}`
        : null;
    if (total === 1) return progress ?? "子任务执行中";
    const done = activity.tasks.filter((task) => task.status === "done").length;
    return [`${done}/${total} 已完成`, progress].filter((text) => text !== null).join(" · ");
  }
  if (activity.status === "done") return `${total} 个子任务已完成`;
  return failed.length === 0 ? "子任务已结束" : `${total} 个子任务，${failed.length} 个未完成`;
}

function taskLine(task: DispatchActivityTask): string | null {
  if (task.status === "running") {
    return task.progress === null ? "正在执行…" : `正在${toolLabel(task.progress)}…`;
  }
  if (task.status === "pending") return "等待前置任务完成。";
  return null;
}

function TaskRow({
  task,
  onAbort,
  onOpen,
}: {
  task: DispatchActivityTask;
  onAbort?: () => void;
  /** 左上角「查看实时活动」按钮打开该子 Agent 的实时运行弹窗；卡片本体不打开弹窗。 */
  onOpen?: () => void;
}) {
  const line = taskLine(task);
  return (
    <div className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        {onOpen !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="shrink-0 text-muted-foreground"
            aria-label={`查看实时活动：${task.title}`}
            title="查看实时活动"
            onClick={(event) => {
              event.stopPropagation();
              onOpen();
            }}
          >
            <MonitorPlay className="size-3.5" />
          </Button>
        )}
        <StatusIcon
          status={task.status}
          className={cn(
            "size-3 shrink-0",
            task.status === "running" && "text-primary",
            task.status === "done" && "text-success",
            task.status === "failed" && "text-destructive",
            (task.status === "pending" || task.status === "blocked") && "text-muted-foreground/60",
          )}
        />
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {SUBAGENT_ROLE_LABELS[task.agent]}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{task.title}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground/70">
          {SUBAGENT_STATUS_LABELS[task.status]}
        </span>
        {task.status === "running" && onAbort !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 gap-1 text-[11px] text-muted-foreground hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onAbort();
            }}
            title="手动终止这个子 Agent"
          >
            <CircleStop className="size-3.5" />
            终止
          </Button>
        )}
      </div>
      {line !== null && <p className="mt-1 pl-[18px] text-xs text-muted-foreground">{line}</p>}
      {task.error !== null && task.error !== "" && (
        <p className="mt-1 pl-[18px] text-xs leading-relaxed whitespace-pre-wrap text-destructive">
          {task.error}
        </p>
      )}
      {task.summary !== null && task.status === "done" && (
        <div className="mt-1.5 max-h-56 overflow-y-auto overscroll-contain pl-[18px]">
          <AssistantMarkdown className="text-xs">{task.summary}</AssistantMarkdown>
        </div>
      )}
    </div>
  );
}

function ActivityRow({
  activity,
  onOpenLive,
  onAbortTask,
}: {
  activity: DispatchActivity;
  /** 打开实时运行弹窗；带 taskId 时从页面大活动里定位到那一个子任务。 */
  onOpenLive: (activityId: string, taskId?: string) => void;
  onAbortTask?: (activityId: string, taskId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const running = activity.status === "running";
  const now = useNow(running);
  const elapsed = elapsedOf(activity, now);
  const failed = activity.status === "failed";

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-xl border border-border/70 bg-muted/25">
        <div className="flex items-center gap-1 pr-2">
          <CollapsibleTrigger className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs outline-none transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/30">
            {running ? (
              <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary" />
            ) : failed ? (
              <XCircle className="size-3.5 shrink-0 text-destructive" />
            ) : (
              <CheckCircle2 className="size-3.5 shrink-0 text-success" />
            )}
            <span className="shrink-0 font-medium text-foreground/85">{activity.title}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              · {activityHeadline(activity)}
            </span>
            {elapsed !== null && (
              <span className="shrink-0 tabular-nums text-muted-foreground/70">
                {formatWorkDuration(elapsed)}
              </span>
            )}
            <span className="shrink-0 text-[11px] text-muted-foreground/70">
              {open ? "收起" : "详情"}
            </span>
            <ChevronDown
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/70 transition-transform",
                open && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
          {/* 纯展示的实时窗口：正文、思考、工具调用都在里面，不改变任务本身。 */}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 gap-1 text-[11px] text-muted-foreground"
            title="查看子 Agent 的实时运行输出"
            onClick={() => onOpenLive(activity.id)}
          >
            <MonitorPlay className="size-3.5" />
            实时
          </Button>
        </div>
        <CollapsibleContent>
          <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
            {activity.tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onOpen={() => onOpenLive(activity.id, task.id)}
                onAbort={
                  onAbortTask === undefined
                    ? undefined
                    : () => onAbortTask(activity.id, task.id)
                }
              />
            ))}
            {!running && (
              <p className="px-0.5 text-[11px] text-muted-foreground/70">
                结果已整理，会随这一轮结束带回对话。
              </p>
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

/**
 * 输入框上方的派发活动条：主 Agent 把活派给子 Agent 的那一刻就出现，之后任务每变一次
 * 状态跟着变（执行中 → 某个工具、完成 / 失败），点开原地展开逐任务详情。
 *
 * 活干完、回执被带进对话后这条退场——结果那一下由对话里的回执卡承担，顶上再挂一条
 * 同样的记录只会变成两份。样式与对话里的回执卡一致：系统事件，不冒充任何一方发言。
 */
export function DispatchBar({
  activities,
  onOpenLive,
  onAbortTask,
}: {
  activities: DispatchActivity[];
  /** 打开纯展示的实时运行弹窗；带 taskId 时定位到具体的那个子任务。 */
  onOpenLive: (activityId: string, taskId?: string) => void;
  /** 手动终止某个正在跑的子 Agent。 */
  onAbortTask?: (activityId: string, taskId: string) => void;
}) {
  if (activities.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-slot="dispatch-bar">
      {activities.map((activity) => (
        <ActivityRow
          key={activity.id}
          activity={activity}
          onOpenLive={onOpenLive}
          onAbortTask={onAbortTask}
        />
      ))}
    </div>
  );
}
