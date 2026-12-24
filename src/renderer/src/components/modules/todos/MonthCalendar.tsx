import { useMemo } from "react";

import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Filter,
  RotateCcw,
} from "lucide-react";

import type { Todo } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";

import {
  addMonths,
  dateKey,
  defaultStartForDay,
  isSameDay,
  isSameMonth,
  monthGridDays,
  monthTitle,
  progressByDay,
  startOfDay,
  todoCalendarTone,
  WEEKDAYS,
  type DayProgress,
} from "./todo-utils";

/** 任务完成进度饼图：已完成绿色，未完成红色（月历日期格子的底图）。 */
export function ProgressPie({
  progress,
  size = 28,
  className,
}: {
  progress: DayProgress;
  size?: number;
  className?: string;
}) {
  if (progress.total === 0) return null;
  const doneDeg = Math.max(0, Math.min(360, progress.ratio * 360));
  return (
    <span
      role="img"
      aria-label={`已完成 ${progress.done} / 共 ${progress.total}`}
      title={`已完成 ${progress.done} / 共 ${progress.total}`}
      className={cn("pointer-events-none block rounded-full", className)}
      style={{
        width: size,
        height: size,
        background: `conic-gradient(#22c55e 0deg ${doneDeg}deg, #ef4444 ${doneDeg}deg 360deg)`,
      }}
    />
  );
}

/** 月历：6 行 × 7 列（周日开头），日期格有任务的显示完成进度饼图。 */
export function MonthCalendar({
  anchor,
  todos,
  expanded = false,
  selectedDate = null,
  showCompleted = false,
  onAnchorChange,
  onSelectDate,
  onToggleCompleted,
  onCreate,
  onEdit,
}: {
  anchor: Date;
  todos: Todo[];
  expanded?: boolean;
  selectedDate?: string | null;
  showCompleted?: boolean;
  onAnchorChange: (next: Date) => void;
  onSelectDate?: (key: string) => void;
  onToggleCompleted?: () => void;
  onCreate: (start: Date) => void;
  onEdit: (todo: Todo) => void;
}) {
  const today = new Date();
  const days = useMemo(() => monthGridDays(anchor), [anchor]);
  const progress = useMemo(() => progressByDay(todos), [todos]);
  const byDay = useMemo(() => {
    const map = new Map<string, Todo[]>();
    for (const todo of todos) {
      const start = new Date(todo.startAt);
      if (Number.isNaN(start.getTime())) continue;
      const key = dateKey(start);
      const bucket = map.get(key);
      if (bucket === undefined) map.set(key, [todo]);
      else bucket.push(todo);
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => a.startAt.localeCompare(b.startAt));
    }
    return map;
  }, [todos]);

  const maxChips = expanded ? 4 : 2;

  return (
    <div className={cn("flex flex-col", expanded && "min-h-0 flex-1")}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "flex shrink-0 items-center gap-2 px-3",
              expanded ? "pt-2 pb-2" : "pt-1.5 pb-1",
            )}
          >
            <h2 className={cn("font-semibold tracking-tight", expanded ? "text-2xl" : "text-sm")}>
              {monthTitle(anchor)}
            </h2>
            <div className="ml-auto flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="上个月"
                onClick={() => onAnchorChange(addMonths(anchor, -1))}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => onAnchorChange(new Date())}
              >
                今天
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="下个月"
                onClick={() => onAnchorChange(addMonths(anchor, 1))}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => onCreate(defaultStartForDay(new Date()))}>
            <CalendarPlus />
            新增待办
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onAnchorChange(new Date())}>
            <RotateCcw />
            回到今天
          </ContextMenuItem>
          {onToggleCompleted !== undefined && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={onToggleCompleted}>
                {showCompleted ? <EyeOff /> : <Eye />}
                {showCompleted ? "隐藏已完成" : "显示已完成"}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>

      <div
        className={cn(
          "grid shrink-0 grid-cols-7 text-center text-muted-foreground",
          expanded ? "border-t border-border/50 text-[11px]" : "px-2 text-[10px]",
        )}
      >
        {WEEKDAYS.map((label) => (
          <div key={label} className={expanded ? "py-1.5" : "py-1"}>
            {label}
          </div>
        ))}
      </div>

      <div
        className={cn(
          "grid grid-cols-7 grid-rows-6",
          expanded && "min-h-0 flex-1 border-t border-l border-border/50",
          !expanded && "px-2 pb-2",
        )}
      >
        {days.map((day) => {
          const key = dateKey(day);
          const dayTodos = byDay.get(key) ?? [];
          const chipTodos =
            expanded && !showCompleted
              ? dayTodos.filter((todo) => todo.status !== "done")
              : dayTodos;
          const dayProgress = progress.get(key);
          const inMonth = isSameMonth(day, anchor);
          const isToday = isSameDay(day, today);
          const selected = !expanded && selectedDate === key;
          const visible = chipTodos.slice(0, maxChips);
          const hiddenCount = chipTodos.length - visible.length;
          return (
            <ContextMenu key={key}>
              <ContextMenuTrigger asChild>
                <div
                  role="gridcell"
                  tabIndex={-1}
                  data-date={key}
                  data-selected={selected ? "true" : undefined}
                  aria-label={`${day.getMonth() + 1} 月 ${day.getDate()} 日，${dayTodos.length} 条待办`}
                  aria-selected={selected}
                  className={cn(
                    "relative min-w-0 outline-none transition-colors",
                    expanded
                      ? "flex cursor-default flex-col gap-1 overflow-hidden border-r border-b border-border/50 p-1.5 hover:bg-foreground/[0.025]"
                      : "flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg hover:bg-foreground/[0.06]",
                    !inMonth &&
                      (expanded ? "bg-muted/30 text-muted-foreground" : "text-muted-foreground/55"),
                    expanded && "min-h-[88px]",
                  )}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("[data-todo-chip]") !== null) return;
                    if (!expanded && onSelectDate !== undefined) {
                      onSelectDate(key);
                      return;
                    }
                    onCreate(defaultStartForDay(day));
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    if (!expanded && onSelectDate !== undefined) {
                      onSelectDate(key);
                      return;
                    }
                    onCreate(defaultStartForDay(day));
                  }}
                >
                  {expanded ? (
                    <div className="flex shrink-0 items-center justify-between gap-1">
                      <span
                        className={cn(
                          "grid size-7 place-items-center rounded-full text-sm tabular-nums",
                          isToday && "bg-primary font-semibold text-primary-foreground",
                          !inMonth && !isToday && "text-muted-foreground/70",
                        )}
                      >
                        {day.getDate()}
                      </span>
                      {dayProgress !== undefined && (
                        <ProgressPie progress={dayProgress} size={26} className="opacity-85" />
                      )}
                    </div>
                  ) : (
                    <>
                      {dayProgress !== undefined && (
                        <ProgressPie
                          progress={dayProgress}
                          size={32}
                          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 opacity-70"
                        />
                      )}
                      <span
                        className={cn(
                          "relative z-10 text-sm tabular-nums",
                          dayProgress !== undefined && "font-semibold",
                          isToday &&
                            "font-semibold text-primary underline decoration-primary decoration-2 underline-offset-4",
                          !inMonth && !isToday && !selected && "text-muted-foreground/55",
                          selected && "text-primary",
                        )}
                      >
                        {day.getDate()}
                      </span>
                    </>
                  )}

                  {expanded && (
                    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden">
                      {visible.map((todo) => {
                        const done = todo.status === "done";
                        const tone = todoCalendarTone(todo);
                        return (
                          <button
                            key={todo.id}
                            type="button"
                            data-todo-chip
                            className={cn(
                              "flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left text-[11px] leading-tight outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/30",
                              tone.chip,
                            )}
                            title={`${todo.title} · ${new Date(todo.startAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onEdit(todo);
                            }}
                          >
                            <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                            <span className={cn("truncate", done && "line-through opacity-70")}>
                              {`${new Date(todo.startAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${todo.title}`}
                            </span>
                          </button>
                        );
                      })}
                      {hiddenCount > 0 && (
                        <span className="px-1 text-[10px] text-muted-foreground">+{hiddenCount} 条</span>
                      )}
                    </div>
                  )}
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onCreate(defaultStartForDay(day))}>
                  <CalendarPlus />
                  新增待办
                </ContextMenuItem>
                {!expanded && onSelectDate !== undefined && (
                  <ContextMenuItem onSelect={() => onSelectDate(key)}>
                    <Filter />
                    {selected ? "取消筛选这一天" : "筛选这一天"}
                  </ContextMenuItem>
                )}
                {onToggleCompleted !== undefined && (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={onToggleCompleted}>
                      {showCompleted ? <EyeOff /> : <Eye />}
                      {showCompleted ? "隐藏已完成" : "显示已完成"}
                    </ContextMenuItem>
                  </>
                )}
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}

/** 供页面判断「这一天有没有任务」的小工具（不额外再算一遍）。 */
export function hasTodosOnDay(todos: readonly Todo[], day: Date): boolean {
  const key = dateKey(startOfDay(day));
  return todos.some((todo) => dateKey(new Date(todo.startAt)) === key);
}
