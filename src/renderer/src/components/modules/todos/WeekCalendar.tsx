import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Eye,
  EyeOff,
  Pencil,
  Trash2,
} from "lucide-react";

import type { Todo, TodoUpdateInput } from "@shared/types";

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
  addDays,
  dateKey,
  defaultStartForDay,
  formatClock,
  isSameDay,
  monthTitle,
  snapMinutes,
  startOfWeek,
  todoCalendarTone,
  todoIntersection,
  WEEKDAYS,
} from "./todo-utils";

const HOUR_HEIGHT = 56;
const DAY_MS = 24 * 60 * 60_000;
const SNAP_MINUTES = 15;

interface DragPreview {
  id: string;
  startAt: string;
  endAt: string;
}

/**
 * 周视图（放大日历后切换）：7 列 × 24 小时时间网格，当前时间红线。
 * 点击空白格新增；单击待办打开浮窗；拖动整块移动开始 / 结束时间，拖底部手柄改结束时间。
 */
export function WeekCalendar({
  anchor,
  todos,
  showCompleted = false,
  onAnchorChange,
  onToggleCompleted,
  onCreate,
  onEdit,
  onUpdate,
  onToggleStatus,
  onDelete,
}: {
  anchor: Date;
  todos: Todo[];
  showCompleted?: boolean;
  onAnchorChange: (next: Date) => void;
  onToggleCompleted?: () => void;
  onCreate: (start: Date) => void;
  onEdit: (todo: Todo) => void;
  onUpdate: (id: string, patch: TodoUpdateInput) => void;
  onToggleStatus?: (todo: Todo) => void;
  onDelete?: (todo: Todo) => void;
}) {
  const weekStart = useMemo(() => startOfWeek(anchor), [anchor]);
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)),
    [weekStart],
  );
  const gridRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contextStartRef = useRef<Date | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // 进入周视图时滚动到当前时间附近（今天不在本周就停在 08:00）。
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const todayIndex = days.findIndex((day) => isSameDay(day, new Date()));
    const hour = todayIndex >= 0 ? Math.max(0, new Date().getHours() - 1) : 8;
    scroller.scrollTop = hour * HOUR_HEIGHT;
  }, [weekStart, days]);

  const visibleTodos = useMemo(
    () => (showCompleted ? todos : todos.filter((todo) => todo.status !== "done")),
    [todos, showCompleted],
  );

  const displayTodos = useMemo(() => {
    if (preview === null) return visibleTodos;
    return visibleTodos.map((todo) =>
      todo.id === preview.id
        ? { ...todo, startAt: preview.startAt, endAt: preview.endAt }
        : todo,
    );
  }, [visibleTodos, preview]);

  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_HEIGHT;
  const todayKey = dateKey(now);

  const startMove = (
    event: ReactPointerEvent,
    todo: Todo,
  ): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const grid = gridRef.current;
    if (grid === null) return;
    const colWidth = grid.getBoundingClientRect().width / 7;
    const originX = event.clientX;
    const originY = event.clientY;
    const originalStart = Date.parse(todo.startAt);
    const originalEnd = Date.parse(todo.endAt);
    if (!Number.isFinite(originalStart) || !Number.isFinite(originalEnd)) return;
    const duration = Math.max(15 * 60_000, originalEnd - originalStart);
    let moved = false;
    let latest: DragPreview | null = null;

    const onMove = (moveEvent: PointerEvent): void => {
      const dx = moveEvent.clientX - originX;
      const dy = moveEvent.clientY - originY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const dayDelta = Math.round(dx / Math.max(1, colWidth));
      const rawMinutes = (dy / HOUR_HEIGHT) * 60;
      const minutesDelta =
        Math.round(rawMinutes / SNAP_MINUTES) * SNAP_MINUTES;
      const nextStart = snapMinutes(
        new Date(originalStart + dayDelta * DAY_MS + minutesDelta * 60_000),
        SNAP_MINUTES,
      );
      const nextEnd = new Date(nextStart.getTime() + duration);
      latest = {
        id: todo.id,
        startAt: nextStart.toISOString(),
        endAt: nextEnd.toISOString(),
      };
      setPreview(latest);
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setPreview(null);
      if (moved && latest !== null) {
        onUpdate(todo.id, {
          startAt: latest.startAt,
          endAt: latest.endAt,
        });
      } else if (!moved) {
        onEdit(todo);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startResize = (
    event: ReactPointerEvent,
    todo: Todo,
  ): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const originY = event.clientY;
    const originalStart = Date.parse(todo.startAt);
    const originalEnd = Date.parse(todo.endAt);
    if (!Number.isFinite(originalStart) || !Number.isFinite(originalEnd)) return;
    let moved = false;
    let latest: DragPreview | null = null;

    const onMove = (moveEvent: PointerEvent): void => {
      const dy = moveEvent.clientY - originY;
      if (!moved && Math.abs(dy) < 3) return;
      moved = true;
      const minutesDelta = Math.round((dy / HOUR_HEIGHT) * 60 / SNAP_MINUTES) * SNAP_MINUTES;
      const minEnd = originalStart + SNAP_MINUTES * 60_000;
      const nextEnd = snapMinutes(
        new Date(Math.max(minEnd, originalEnd + minutesDelta * 60_000)),
        SNAP_MINUTES,
      );
      latest = {
        id: todo.id,
        startAt: new Date(originalStart).toISOString(),
        endAt: nextEnd.toISOString(),
      };
      setPreview(latest);
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setPreview(null);
      if (moved && latest !== null) {
        onUpdate(todo.id, { startAt: latest.startAt, endAt: latest.endAt });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startAtPointer = (
    event: ReactMouseEvent<HTMLDivElement>,
    day: Date,
  ): Date => {
    const rect = event.currentTarget.getBoundingClientRect();
    const y = Math.max(0, Math.min(rect.height - 1, event.clientY - rect.top));
    const minutes = Math.min(23 * 60 + 45, Math.floor((y / HOUR_HEIGHT) * 60 / 30) * 30);
    const start = new Date(day);
    start.setHours(0, minutes, 0, 0);
    return start;
  };

  const createAtPointer = (
    event: ReactMouseEvent<HTMLDivElement>,
    day: Date,
  ): void => {
    onCreate(startAtPointer(event, day));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-1 pb-2">
        <h2 className="text-2xl font-semibold tracking-tight">{monthTitle(anchor)}</h2>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="上一周"
            onClick={() => onAnchorChange(addDays(weekStart, -7))}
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
            aria-label="下一周"
            onClick={() => onAnchorChange(addDays(weekStart, 7))}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>

      {/* 星期表头（与下方 7 列对齐，左侧留给时间刻度）。 */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex shrink-0 items-stretch border-t border-b border-border/50">
        <div className="w-14 shrink-0" />
        <div className="grid min-w-0 flex-1 grid-cols-7">
          {days.map((day) => {
            const today = dateKey(day) === todayKey;
            return (
              <div
                key={dateKey(day)}
                className="flex flex-col items-center gap-0.5 border-l border-border/40 py-2 text-xs text-muted-foreground"
              >
                <span className="flex items-center gap-1 tabular-nums">
                  <span
                    className={cn(
                      "grid size-6 place-items-center rounded-full text-sm font-medium",
                      today && "bg-primary text-primary-foreground",
                    )}
                  >
                    {day.getDate()}
                  </span>
                  <span>{WEEKDAYS[day.getDay()]}</span>
                </span>
              </div>
            );
          })}
        </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => onCreate(defaultStartForDay(new Date()))}>
            <CalendarPlus />
            新增待办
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

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div
          className="flex"
          style={{ height: 24 * HOUR_HEIGHT }}
        >
          {/* 小时刻度 */}
          <div className="relative w-14 shrink-0">
            {Array.from({ length: 24 }, (_, hour) => (
              <div
                key={hour}
                className="absolute right-2 -translate-y-1/2 text-[10px] text-muted-foreground tabular-nums"
                style={{ top: hour * HOUR_HEIGHT }}
              >
                {hour === 0 ? "00:00" : `${String(hour).padStart(2, "0")}:00`}
              </div>
            ))}
          </div>

          <div
            ref={gridRef}
            className="relative grid min-w-0 flex-1 grid-cols-7"
            style={{ height: 24 * HOUR_HEIGHT }}
          >
            {days.map((day) => {
              const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate());
              const dayKey = dateKey(day);
              const isToday = dayKey === todayKey;
              return (
                <div
                  key={dayKey}
                  className={cn(
                    "relative border-l border-border/40",
                    isToday && "bg-primary/[0.025]",
                  )}
                  onClick={(event) => createAtPointer(event, day)}
                >
                  {Array.from({ length: 24 }, (_, hour) => (
                    <div
                      key={hour}
                      className="h-14 border-b border-border/30"
                      style={{ height: HOUR_HEIGHT }}
                    />
                  ))}
                  {/* 空白时间格的右键菜单（在待办块下层，避免嵌套菜单）。 */}
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <div
                        data-week-blank={dayKey}
                        className="absolute inset-0 z-0"
                        onContextMenu={(event) => {
                          contextStartRef.current = startAtPointer(
                            event as unknown as ReactMouseEvent<HTMLDivElement>,
                            day,
                          );
                        }}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem
                        onSelect={() =>
                          onCreate(contextStartRef.current ?? defaultStartForDay(day))
                        }
                      >
                        <CalendarPlus />
                        新增待办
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

                  {displayTodos.map((todo) => {
                    const segment = todoIntersection(todo, dayStart);
                    if (segment === null) return null;
                    const startMin =
                      (segment.start.getTime() - dayStart.getTime()) / 60_000;
                    const endMin =
                      (segment.end.getTime() - dayStart.getTime()) / 60_000;
                    const top = (startMin / 60) * HOUR_HEIGHT;
                    const height = Math.max(18, ((endMin - startMin) / 60) * HOUR_HEIGHT - 2);
                    const done = todo.status === "done";
                    const tone = todoCalendarTone(todo);
                    const dragging = preview?.id === todo.id;
                    const clock = `${formatClock(new Date(todo.startAt))}–${formatClock(new Date(todo.endAt))}`;
                    return (
                      <ContextMenu key={`${todo.id}-${dayKey}`}>
                        <ContextMenuTrigger asChild>
                          <div
                            role="button"
                            tabIndex={0}
                            aria-label={`${todo.title} ${clock}`}
                            className={cn(
                              "group absolute right-0.5 left-0.5 z-10 flex touch-none flex-col overflow-hidden rounded-lg px-1.5 py-0.5 text-[11px] leading-tight shadow-xs transition-shadow outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                              tone.block,
                              dragging && "z-30 cursor-grabbing opacity-90 ring-2 ring-primary/40",
                              !dragging && "cursor-grab",
                            )}
                        style={{ top: top + 1, height }}
                        onClick={(event) => event.stopPropagation()}
                        onPointerDown={(event) => startMove(event, todo)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onEdit(todo);
                          }
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-1">
                          <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                          <span
                            className={cn(
                              "truncate font-medium",
                              done && "line-through opacity-70",
                            )}
                          >
                            {todo.title}
                          </span>
                        </div>
                        {height >= 34 && (
                          <span className="mt-0.5 truncate text-[10px] opacity-75 tabular-nums">
                            {clock}
                            {segment.continuesBefore ? "（续）" : ""}
                            {segment.continuesAfter ? "（续）" : ""}
                          </span>
                        )}
                            <span
                              role="separator"
                              aria-label="拖动调整结束时间"
                              className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize bg-transparent after:mx-auto after:block after:h-0.5 after:w-4 after:rounded-full after:bg-current after:opacity-0 group-hover:after:opacity-40"
                              onPointerDown={(event) => startResize(event, todo)}
                              onClick={(event) => event.stopPropagation()}
                            />
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem onSelect={() => onEdit(todo)}>
                            <Pencil />
                            编辑待办
                          </ContextMenuItem>
                          {onToggleStatus !== undefined && (
                            <ContextMenuItem onSelect={() => onToggleStatus(todo)}>
                              {done ? <Circle /> : <Check />}
                              {done ? "标记为未完成" : "标记为已完成"}
                            </ContextMenuItem>
                          )}
                          {onToggleCompleted !== undefined && (
                            <ContextMenuItem onSelect={onToggleCompleted}>
                              {showCompleted ? <EyeOff /> : <Eye />}
                              {showCompleted ? "隐藏已完成" : "显示已完成"}
                            </ContextMenuItem>
                          )}
                          {onDelete !== undefined && (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuItem variant="destructive" onSelect={() => onDelete(todo)}>
                                <Trash2 />
                                删除待办
                              </ContextMenuItem>
                            </>
                          )}
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })}
                </div>
              );
            })}

            {/* 当前时间红线（今天在本周时显示）。 */}
            {days.some((day) => dateKey(day) === todayKey) && (
              <div
                aria-hidden
                className="pointer-events-none absolute right-0 left-0 z-20 h-px bg-red-500"
                style={{ top: nowTop }}
              >
                <span className="absolute -top-2.5 -left-11 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] leading-none text-white tabular-nums">
                  {formatClock(now)}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
