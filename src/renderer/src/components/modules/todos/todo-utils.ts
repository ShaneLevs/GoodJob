import type { Todo } from "@shared/types";

/** 本地日期键：YYYY-MM-DD。 */
export function dateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function localDateTimeInput(date: Date): string {
  const value = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (input: number): string => String(input).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

export function fromLocalDateTimeInput(value: string): Date | null {
  if (value.trim() === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/** 周视图从周日开始（与参考图一致）。 */
export function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  return addDays(day, -day.getDay());
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

/** 默认新增时间：今天取下一个 30 分钟刻度，其它日期取当天 09:00。 */
export function defaultStartForDay(day: Date, now = new Date()): Date {
  if (isSameDay(day, now)) {
    const next = new Date(now);
    next.setMinutes(Math.ceil((next.getMinutes() + 1) / 30) * 30, 0, 0);
    return next;
  }
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0, 0, 0);
}

/** 按本地日期键（YYYY-MM-DD）算出在该日新增待办的默认开始时间。 */
export function startAtForDateKey(key: string, now = new Date()): Date {
  const [year, month, day] = key.split("-").map(Number);
  return defaultStartForDay(new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1), now);
}

/** 月历 6 行 × 7 列（周日开头），返回每天的本地 0 点。 */
export function monthGridDays(anchor: Date): Date[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
}

export function monthTitle(date: Date): string {
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

export const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export function dateHeading(key: string, now = new Date()): string {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  const weekday = WEEKDAYS[date.getDay()] ?? "";
  const today = dateKey(now);
  const tomorrow = dateKey(addDays(now, 1));
  const yesterday = dateKey(addDays(now, -1));
  const relative =
    key === today ? " · 今天" : key === tomorrow ? " · 明天" : key === yesterday ? " · 昨天" : "";
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${weekday}${relative}`;
}

export function formatClock(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 列表里的时间段文案：同一天 `YYYY-MM-DD HH:mm–HH:mm`，跨天写全两端。 */
export function formatTodoRange(todo: Pick<Todo, "startAt" | "endAt">): string {
  const start = new Date(todo.startAt);
  const end = new Date(todo.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "—";
  const startDay = dateKey(start);
  const endDay = dateKey(end);
  if (startDay === endDay) return `${startDay} ${formatClock(start)}–${formatClock(end)}`;
  return `${startDay} ${formatClock(start)} – ${endDay} ${formatClock(end)}`;
}

export interface TodoGroup {
  key: string;
  todos: Todo[];
}

/** 按开始时间日期分组；组内按开始时间升序，组间按日期升序。 */
export function groupTodosByDate(todos: readonly Todo[]): TodoGroup[] {
  const sorted = [...todos].sort((a, b) => a.startAt.localeCompare(b.startAt));
  const map = new Map<string, Todo[]>();
  for (const todo of sorted) {
    const date = new Date(todo.startAt);
    const key = Number.isNaN(date.getTime()) ? "unknown" : dateKey(date);
    const bucket = map.get(key);
    if (bucket === undefined) map.set(key, [todo]);
    else bucket.push(todo);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({ key, todos: items }));
}

export interface TodoCalendarTone {
  dot: string;
  /** 放大月历里的待办卡片。 */
  chip: string;
  /** 周视图里的待办块（不带左侧高亮边框）。 */
  block: string;
}

const PRIORITY_TONES: Record<Todo["priority"], TodoCalendarTone> = {
  1: {
    dot: "bg-rose-500",
    chip: "bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:text-rose-300",
    block: "bg-rose-500/15 text-rose-900 hover:bg-rose-500/20 dark:text-rose-100",
  },
  2: {
    dot: "bg-amber-500",
    chip: "bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300",
    block: "bg-amber-500/15 text-amber-900 hover:bg-amber-500/20 dark:text-amber-100",
  },
  3: {
    dot: "bg-sky-500",
    chip: "bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300",
    block: "bg-sky-500/15 text-sky-900 hover:bg-sky-500/20 dark:text-sky-100",
  },
};

const DONE_TONE: TodoCalendarTone = {
  dot: "bg-muted-foreground/45",
  chip: "bg-muted/60 text-muted-foreground opacity-65 hover:bg-muted/80",
  block: "bg-muted/50 text-muted-foreground opacity-55 hover:bg-muted/70",
};

/** 月 / 周视图的事项配色：未完成按优先级区分颜色，已完成统一灰色淡化。 */
export function todoCalendarTone(todo: Pick<Todo, "priority" | "status">): TodoCalendarTone {
  return todo.status === "done" ? DONE_TONE : PRIORITY_TONES[todo.priority];
}

export interface DayProgress {
  total: number;
  done: number;
  open: number;
  /** 已完成比例（0–1）。 */
  ratio: number;
}

/** 某个本地日期（YYYY-MM-DD）上与这一天有交集的待办完成进度（用于月历饼图）。 */
export function progressByDay(todos: readonly Todo[]): Map<string, DayProgress> {
  const map = new Map<string, { total: number; done: number }>();
  for (const todo of todos) {
    const start = new Date(todo.startAt);
    const end = new Date(todo.endAt);
    if (Number.isNaN(start.getTime())) continue;
    const last = Number.isNaN(end.getTime()) || end < start ? start : end;
    const firstDay = startOfDay(start);
    const lastDay = startOfDay(last);
    // 时间段最多跨 366 天就截断，避免坏数据撑爆。
    const days = Math.min(366, Math.round((lastDay.getTime() - firstDay.getTime()) / 86_400_000) + 1);
    for (let i = 0; i < days; i++) {
      const key = dateKey(addDays(firstDay, i));
      const bucket = map.get(key) ?? { total: 0, done: 0 };
      bucket.total += 1;
      if (todo.status === "done") bucket.done += 1;
      map.set(key, bucket);
    }
  }
  return new Map(
    [...map.entries()].map(([key, value]) => [
      key,
      {
        total: value.total,
        done: value.done,
        open: value.total - value.done,
        ratio: value.total === 0 ? 0 : value.done / value.total,
      },
    ]),
  );
}

/** 某一天与待办时间段的交集（用于周视图分日展示跨天待办）。 */
export function todoIntersection(
  todo: Todo,
  dayStart: Date,
): { start: Date; end: Date; continuesBefore: boolean; continuesAfter: boolean } | null {
  const todoStart = new Date(todo.startAt);
  const todoEnd = new Date(todo.endAt);
  if (Number.isNaN(todoStart.getTime())) return null;
  const safeEnd =
    Number.isNaN(todoEnd.getTime()) || todoEnd < todoStart
      ? new Date(todoStart.getTime() + 60 * 60_000)
      : todoEnd;
  const dayEnd = addDays(dayStart, 1);
  if (todoStart >= dayEnd || safeEnd <= dayStart) return null;
  const start = todoStart < dayStart ? dayStart : todoStart;
  const end = safeEnd > dayEnd ? dayEnd : safeEnd;
  if (end <= start) return null;
  return {
    start,
    end,
    continuesBefore: todoStart < dayStart,
    continuesAfter: safeEnd > dayEnd,
  };
}

/** 把日期按 15 分钟对齐，方便周视图拖拽。 */
export function snapMinutes(date: Date, step = 15): Date {
  const ms = step * 60_000;
  return new Date(Math.round(date.getTime() / ms) * ms);
}
