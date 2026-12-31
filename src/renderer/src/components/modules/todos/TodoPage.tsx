import { useCallback, useEffect, useMemo, useState } from "react";

import {
  AlarmClock,
  CalendarCheck,
  CalendarDays,
  CalendarPlus,
  Check,
  Circle,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  Flag,
  ListTodo,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
  Users,
  X,
} from "lucide-react";

import type {
  Company,
  Job,
  Todo,
  TodoAction,
  TodoUpdateInput,
} from "@shared/types";
import {
  todoPriorityLabel,
  todoReminderLabel,
  type TodoPriority,
} from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

import { useDomainChange } from "../shared/use-domain-change";
import { DeleteDialog } from "../shared/DeleteDialog";
import { MonthCalendar } from "./MonthCalendar";
import { TodoEditorDialog, type TodoEditorTarget } from "./TodoEditorDialog";
import { WeekCalendar } from "./WeekCalendar";
import {
  dateHeading,
  dateKey,
  formatTodoRange,
  groupTodosByDate,
  startAtForDateKey,
} from "./todo-utils";

function humanError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return (
    raw
      .replace(/^Error invoking remote method '[^']+':\s*/i, "")
      .replace(/^Error:\s*/i, "")
      .trim() || "操作失败，请重试。"
  );
}

/**
 * 「待办」模块页（左栏独立页）：
 * - 默认左侧紧凑方形月历（点击日期筛选右侧列表；有任务的日期带完成进度饼图：已完成绿 / 未完成红），
 *   右侧按开始时间升序、按日期分组的待办列表；已完成事项默认隐藏，可在列表头部或右键菜单切换；
 * - 放大后日历占满内容区，可切换月 / 周视图；周视图里拖动待办改时间段，单击打开浮窗；
 * - 所有视图都能新增 / 编辑待办，备注里的按钮可以跳回主 Agent 并打开对应面板；
 * - 日历格、列表行、日期分组和待办列表都带场景化右键菜单。
 */
export function TodoPage({
  onOpenAction,
  focusId = null,
  onFocusConsumed,
}: {
  onOpenAction: (action: TodoAction) => void;
  /** 对话里点击待办 ID 后的一次性定位：进入页面并打开该待办的编辑浮窗。 */
  focusId?: string | null;
  onFocusConsumed?: () => void;
}) {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState(() => new Date());
  const [expanded, setExpanded] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [view, setView] = useState<"month" | "week">("month");
  const [editorTarget, setEditorTarget] = useState<TodoEditorTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Todo | null>(null);

  const reload = useCallback((): void => {
    setError(null);
    void window.goodjob.todos
      .list()
      .then(setTodos)
      .catch((cause: unknown) => setError(humanError(cause)));
  }, []);

  const reloadMeta = useCallback((): void => {
    void window.goodjob.jobs.list().then(setJobs).catch(() => setJobs([]));
    void window.goodjob.companies.list().then(setCompanies).catch(() => setCompanies([]));
  }, []);

  useEffect(() => {
    reload();
    reloadMeta();
  }, [reload, reloadMeta]);

  // 从对话里的记录 ID 跳过来：等待办加载完后定位到那条记录并打开浮窗。
  useEffect(() => {
    if (focusId === null || todos === null) return;
    onFocusConsumed?.();
    const todo = todos.find((item) => item.id === focusId);
    if (todo === undefined) return;
    setAnchor(new Date(todo.startAt));
    setSelectedDate(null);
    setShowCompleted(true);
    setEditorTarget({ mode: "edit", todo });
  }, [focusId, todos, onFocusConsumed]);

  useDomainChange(["todos"], reload);
  useDomainChange(["jobs", "companies"], reloadMeta);

  const groups = useMemo(() => groupTodosByDate(todos ?? []), [todos]);
  const dateGroups = useMemo(
    () => (selectedDate === null ? groups : groups.filter((group) => group.key === selectedDate)),
    [groups, selectedDate],
  );
  const filteredTodos = useMemo(
    () => dateGroups.flatMap((group) => group.todos),
    [dateGroups],
  );
  const visibleGroups = useMemo(
    () =>
      showCompleted
        ? dateGroups
        : dateGroups
            .map((group) => ({
              ...group,
              todos: group.todos.filter((todo) => todo.status !== "done"),
            }))
            .filter((group) => group.todos.length > 0),
    [dateGroups, showCompleted],
  );
  const openCount = filteredTodos.filter((todo) => todo.status === "open").length;
  const doneCount = filteredTodos.length - openCount;
  const selectedDateLabel = useMemo(() => {
    if (selectedDate === null) return "";
    const [, month, day] = selectedDate.split("-").map(Number);
    return `${month ?? 1} 月 ${day ?? 1} 日`;
  }, [selectedDate]);

  const toggleShowCompleted = (): void => {
    setShowCompleted((prev) => !prev);
  };

  const changeAnchor = (next: Date): void => {
    setAnchor(next);
    if (selectedDate !== null && !selectedDate.startsWith(`${dateKey(next).slice(0, 7)}`)) {
      setSelectedDate(null);
    }
  };

  const toggleDateFilter = (key: string): void => {
    setSelectedDate((prev) => (prev === key ? null : key));
  };

  const createAt = (start: Date): void => {
    setEditorTarget({ mode: "create", start });
  };

  const editTodo = (todo: Todo): void => {
    setEditorTarget({ mode: "edit", todo });
  };

  const toggleStatus = (todo: Todo): void => {
    const nextStatus = todo.status === "done" ? "open" : "done";
    setTodos((prev) =>
      prev === null
        ? prev
        : prev.map((item) => (item.id === todo.id ? { ...item, status: nextStatus } : item)),
    );
    void window.goodjob.todos
      .update(todo.id, { status: nextStatus })
      .then(reload)
      .catch((cause: unknown) => {
        setError(humanError(cause));
        reload();
      });
  };

  const updateTime = (id: string, patch: TodoUpdateInput): void => {
    setTodos((prev) =>
      prev === null
        ? prev
        : prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  ...(patch.startAt === undefined ? {} : { startAt: patch.startAt }),
                  ...(patch.endAt === undefined ? {} : { endAt: patch.endAt }),
                }
              : item,
          ),
    );
    void window.goodjob.todos
      .update(id, patch)
      .then(reload)
      .catch((cause: unknown) => {
        setError(humanError(cause));
        reload();
      });
  };

  const removePending = async (): Promise<void> => {
    if (pendingDelete === null) return;
    setError(null);
    try {
      await window.goodjob.todos.remove(pendingDelete.id);
      reload();
    } catch (cause) {
      setError(humanError(cause));
      throw cause;
    }
  };

  const listPanel = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
            <ListTodo className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">
              {selectedDate === null ? "全部待办" : "日期筛选"}
            </span>
            {selectedDate !== null && (
              <button
                type="button"
                className="inline-flex h-6 items-center gap-1 rounded-full bg-foreground/[0.07] px-2 text-xs font-medium text-foreground outline-none transition-colors hover:bg-foreground/[0.12] focus-visible:ring-[3px] focus-visible:ring-ring/30"
                title="清除日期筛选"
                onClick={() => setSelectedDate(null)}
              >
                {selectedDateLabel}
                <X className="size-3 text-muted-foreground" />
              </button>
            )}
            {todos !== null && (
              <span className="text-xs text-muted-foreground">
                {filteredTodos.length} 条 · 未完成 {openCount} · 已完成 {doneCount}
              </span>
            )}
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto gap-1 px-1.5 text-muted-foreground hover:text-foreground"
              title={showCompleted ? "隐藏已完成事项" : "显示已完成事项"}
              onClick={toggleShowCompleted}
            >
              {showCompleted ? <EyeOff /> : <Eye />}
              {showCompleted ? "隐藏已完成" : "显示已完成"}
            </Button>
            {error !== null && (
              <span
                className="min-w-0 max-w-40 flex-1 truncate text-right text-xs text-destructive"
                title={error}
              >
                {error}
              </span>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => createAt(new Date())}>
            <CalendarPlus />
            新增待办
          </ContextMenuItem>
          {selectedDate !== null && (
            <ContextMenuItem onSelect={() => setSelectedDate(null)}>
              <X />
              清除日期筛选
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => setExpanded(true)}>
            <Maximize2 />
            放大日历
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={toggleShowCompleted}>
            {showCompleted ? <EyeOff /> : <Eye />}
            {showCompleted ? "隐藏已完成" : "显示已完成"}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {todos === null ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">正在加载…</div>
        ) : groups.length === 0 ? (
          <div className="grid h-full place-items-center p-6">
            <Empty className="max-w-xs">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarCheck />
                </EmptyMedia>
                <EmptyTitle>还没有待办</EmptyTitle>
                <EmptyDescription>
                  点「新增待办」添加；推进岗位到一面 / 二面 / 终面且时间是未来时，也会自动生成待办。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : dateGroups.length === 0 ? (
          <div className="grid h-full place-items-center p-6">
            <Empty className="max-w-xs">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarDays />
                </EmptyMedia>
                <EmptyTitle>{selectedDateLabel}没有待办</EmptyTitle>
                <EmptyDescription>点其他日期切换筛选，或清除筛选查看全部待办。</EmptyDescription>
              </EmptyHeader>
              <Button variant="outline" size="sm" onClick={() => setSelectedDate(null)}>
                查看全部待办
              </Button>
            </Empty>
          </div>
        ) : visibleGroups.length === 0 ? (
          <div className="grid h-full place-items-center p-6">
            <Empty className="max-w-xs">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Check />
                </EmptyMedia>
                <EmptyTitle>已完成待办已隐藏</EmptyTitle>
                <EmptyDescription>
                  当前筛选下 {doneCount} 条已完成事项已隐藏，默认只看未完成待办。
                </EmptyDescription>
              </EmptyHeader>
              <Button variant="outline" size="sm" onClick={() => setShowCompleted(true)}>
                显示已完成
              </Button>
            </Empty>
          </div>
        ) : (
          <div className="grid gap-4">
            {visibleGroups.map((group) => (
              <section key={group.key} className="grid gap-1.5">
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <h3 className="sticky top-0 z-10 bg-card py-1 text-xs font-medium text-muted-foreground">
                      {group.key === "unknown" ? "时间未知" : dateHeading(group.key)}
                    </h3>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    {group.key !== "unknown" && (
                      <>
                        <ContextMenuItem onSelect={() => createAt(startAtForDateKey(group.key))}>
                          <CalendarPlus />
                          新增待办
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => toggleDateFilter(group.key)}>
                          <Filter />
                          {selectedDate === group.key ? "取消筛选这一天" : "筛选这一天"}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                      </>
                    )}
                    <ContextMenuItem onSelect={toggleShowCompleted}>
                      {showCompleted ? <EyeOff /> : <Eye />}
                      {showCompleted ? "隐藏已完成" : "显示已完成"}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                <ul className="grid gap-1.5">
                  {group.todos.map((todo) => (
                    <TodoRow
                      key={todo.id}
                      todo={todo}
                      showCompleted={showCompleted}
                      onToggle={() => toggleStatus(todo)}
                      onEdit={() => editTodo(todo)}
                      onAction={onOpenAction}
                      onToggleCompleted={toggleShowCompleted}
                      onDelete={() => setPendingDelete(todo)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      {expanded ? (
        <section className="flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card shadow-sm">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3">
            <div className="flex items-center gap-1.5">
              <CalendarDays className="size-4 text-muted-foreground" />
              <span className="text-sm font-medium">待办日历</span>
            </div>
            <div className="mx-auto">
              <Tabs
                value={view}
                onValueChange={(next) => setView(next === "week" ? "week" : "month")}
                className="data-horizontal:flex-row items-center gap-0"
              >
                <TabsList>
                  <TabsTrigger value="month">月</TabsTrigger>
                  <TabsTrigger value="week">周</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" onClick={() => createAt(anchor)}>
                <Plus />
                新增待办
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setExpanded(false)}
                aria-label="收起日历"
              >
                <Minimize2 />
                收起
              </Button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
            {todos === null ? (
              <div className="grid h-full place-items-center text-sm text-muted-foreground">正在加载…</div>
            ) : view === "week" ? (
              <WeekCalendar
                anchor={anchor}
                todos={todos}
                showCompleted={showCompleted}
                onAnchorChange={changeAnchor}
                onToggleCompleted={toggleShowCompleted}
                onCreate={createAt}
                onEdit={editTodo}
                onUpdate={updateTime}
                onToggleStatus={toggleStatus}
                onDelete={(todo) => setPendingDelete(todo)}
              />
            ) : (
              <MonthCalendar
                anchor={anchor}
                todos={todos}
                expanded
                showCompleted={showCompleted}
                onAnchorChange={changeAnchor}
                onToggleCompleted={toggleShowCompleted}
                onCreate={createAt}
                onEdit={editTodo}
              />
            )}
          </div>
        </section>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl bg-card shadow-sm">
          <section className="flex w-[348px] min-w-[280px] max-w-[45%] shrink-0 flex-col border-r border-border/60">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
              <CalendarDays className="size-4 text-muted-foreground" />
              <span className="text-sm font-medium">待办</span>
              <div className="ml-auto flex items-center gap-1">
                <Button size="sm" onClick={() => createAt(new Date())}>
                  <Plus />
                  新增待办
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="放大日历"
                  title="放大日历（可切换周视图）"
                  onClick={() => setExpanded(true)}
                >
                  <Maximize2 />
                </Button>
              </div>
            </div>
            {todos === null ? (
              <div className="grid flex-1 place-items-center text-sm text-muted-foreground">正在加载…</div>
            ) : (
              <MonthCalendar
                anchor={anchor}
                todos={todos}
                selectedDate={selectedDate}
                showCompleted={showCompleted}
                onAnchorChange={changeAnchor}
                onSelectDate={toggleDateFilter}
                onToggleCompleted={toggleShowCompleted}
                onCreate={createAt}
                onEdit={editTodo}
              />
            )}
          </section>
          <section className="min-h-0 min-w-0 flex-1">{listPanel}</section>
        </div>
      )}

      <TodoEditorDialog
        target={editorTarget}
        jobs={jobs}
        companies={companies}
        onClose={() => setEditorTarget(null)}
        onSaved={reload}
      />

      <DeleteDialog
        open={pendingDelete !== null}
        title={`删除待办「${pendingDelete?.title ?? ""}」？`}
        description="删除后不会再提醒，操作不可撤销。"
        onClose={() => setPendingDelete(null)}
        onConfirm={removePending}
      />
    </div>
  );
}

const PRIORITY_STYLE: Record<TodoPriority, string> = {
  1: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  2: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  3: "border-border bg-muted text-muted-foreground",
};

function TodoRow({
  todo,
  showCompleted,
  onToggle,
  onEdit,
  onAction,
  onToggleCompleted,
  onDelete,
}: {
  todo: Todo;
  showCompleted: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onAction: (action: TodoAction) => void;
  onToggleCompleted: () => void;
  onDelete: () => void;
}) {
  const done = todo.status === "done";
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          className={cn(
            "rounded-lg border border-border/60 bg-background/60 p-2.5 transition-colors",
            done && "bg-muted/25",
          )}
        >
          <div className="flex items-start gap-2">
            <Checkbox
              checked={done}
              onCheckedChange={onToggle}
              aria-label={done ? `标记「${todo.title}」未完成` : `标记「${todo.title}」已完成`}
              className="mt-0.5"
            />
            <button
              type="button"
              className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              title="编辑这条待办"
              onClick={onEdit}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    "min-w-0 text-sm font-medium break-words",
                    done && "text-muted-foreground line-through",
                  )}
                >
                  {todo.title}
                </span>
                <Badge variant="outline" className={cn("h-4 px-1.5 text-[10px]", PRIORITY_STYLE[todo.priority])}>
                  <Flag className="size-2.5" />
                  {todoPriorityLabel(todo.priority)}
                </Badge>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                <span className="tabular-nums">{formatTodoRange(todo)}</span>
                <span className="inline-flex items-center gap-0.5">
                  <AlarmClock className="size-3" />
                  {todoReminderLabel(todo.remindBeforeMinutes)}
                </span>
                {todo.source === "job-stage" && <span>来自岗位状态推进</span>}
              </div>
              {todo.note.trim() !== "" && (
                <p className="mt-1.5 rounded-lg bg-muted/45 px-2.5 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
                  {todo.note}
                </p>
              )}
            </button>
          </div>

          {todo.actions.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6">
              {todo.actions.map((action) => (
                <Button
                  key={action.id}
                  variant="outline"
                  size="xs"
                  onClick={() => onAction(action)}
                >
                  {action.type === "interview" ? <Users /> : <ExternalLink />}
                  {action.label}
                </Button>
              ))}
            </div>
          )}
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onEdit}>
          <Pencil />
          编辑待办
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggle}>
          {done ? <Circle /> : <Check />}
          {done ? "标记为未完成" : "标记为已完成"}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggleCompleted}>
          {showCompleted ? <EyeOff /> : <Eye />}
          {showCompleted ? "隐藏已完成" : "显示已完成"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 />
          删除待办
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
