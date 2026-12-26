import { useState } from "react";

import { CheckCircle2, ChevronDown, Circle, ListTodo, LoaderCircle } from "lucide-react";

import type { PlanItemStatus, TaskPlan } from "@shared/types";
import { PLAN_STATUS_LABELS } from "@shared/types";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

function StatusIcon({ status }: { status: PlanItemStatus }) {
  switch (status) {
    case "in_progress":
      return <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" />;
    case "done":
      return <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />;
    default:
      return <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />;
  }
}

/**
 * 输入框上方的 To Do 清单：主 Agent 执行长任务时用 plan_write 维护的工作计划。
 *
 * 默认展开，可折叠；折叠时标题行显示进度（已完成 / 总数）与当前正在做的一项。
 * 样式与派发活动条 / 对话里的回执卡一致——系统事件，不冒充任何一方发言。
 */
export function PlanBar({ plan }: { plan: TaskPlan }) {
  const [open, setOpen] = useState(true);
  const total = plan.items.length;
  if (total === 0) return null;
  const done = plan.items.filter((item) => item.status === "done").length;
  const active = plan.items.find((item) => item.status === "in_progress") ?? null;
  const allDone = done === total;
  const title = plan.title !== null && plan.title.trim() !== "" ? plan.title.trim() : "To Do 清单";

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-xl border border-border/70 bg-muted/25" data-slot="plan-bar">
        <CollapsibleTrigger
          className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs outline-none transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/30"
          aria-label={`${title}，${done}/${total} 已完成，${open ? "收起" : "展开"}`}
        >
          {allDone ? (
            <CheckCircle2 className="size-3.5 shrink-0 text-success" />
          ) : active !== null ? (
            <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary" />
          ) : (
            <ListTodo className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 font-medium text-foreground/85">{title}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {allDone
              ? "· 已全部完成"
              : active !== null
                ? `· 进行中：${active.content}`
                : `· ${total - done} 项待办`}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground/70">
            {done}/{total}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground/70">
            {open ? "收起" : "展开"}
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground/70 transition-transform",
              open && "rotate-180",
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="flex flex-col gap-1 px-3 pb-2.5" aria-label={title}>
            {plan.items.map((item) => (
              <li
                key={item.id}
                className="flex items-start gap-2 text-xs"
                title={PLAN_STATUS_LABELS[item.status]}
              >
                <StatusIcon status={item.status} />
                <span
                  className={cn(
                    "min-w-0 flex-1 leading-relaxed break-words",
                    item.status === "done" && "text-muted-foreground line-through",
                    item.status === "in_progress" && "text-foreground",
                    item.status === "pending" && "text-foreground/80",
                  )}
                >
                  {item.content}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground/60">
                  {PLAN_STATUS_LABELS[item.status]}
                </span>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
