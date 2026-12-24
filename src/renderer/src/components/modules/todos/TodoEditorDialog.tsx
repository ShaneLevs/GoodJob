import { useEffect, useState } from "react";

import { ChevronDown, Plus, Trash2 } from "lucide-react";

import type {
  Company,
  Job,
  PanelKind,
  Todo,
  TodoActionDraft,
  TodoPriority,
  TodoReminderMinutes,
} from "@shared/types";
import {
  DEFAULT_TODO_PRIORITY,
  DEFAULT_TODO_REMINDER,
  TODO_PRIORITY_OPTIONS,
  TODO_REMINDER_OPTIONS,
  todoPriorityLabel,
  todoReminderLabel,
} from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PickerDialog, type PickerOption } from "@/components/shared/PickerDialog";
import { cn } from "@/lib/utils";

import { DeleteDialog } from "../shared/DeleteDialog";
import {
  fromLocalDateTimeInput,
  localDateTimeInput,
} from "./todo-utils";

export type TodoEditorTarget =
  | { mode: "create"; start: Date }
  | { mode: "edit"; todo: Todo };

interface ActionForm {
  localId: string;
  kind: "interview" | PanelKind;
  label: string;
  targetId: string;
}

const ACTION_KINDS: Array<{ value: "interview" | PanelKind; label: string }> = [
  { value: "job", label: "打开岗位" },
  { value: "company", label: "打开公司" },
  { value: "resume", label: "打开简历" },
  { value: "jobs", label: "打开岗位列表" },
  { value: "companies", label: "打开公司列表" },
  { value: "workflow", label: "打开任务流" },
  { value: "interview", label: "前往面试（关联岗位）" },
];

function newLocalActionId(): string {
  return `local_${Math.random().toString(36).slice(2, 10)}`;
}

function needsTarget(kind: ActionForm["kind"]): boolean {
  return kind === "job" || kind === "company" || kind === "interview";
}

function actionFromTodo(todo: Todo): ActionForm[] {
  return todo.actions.map((action) =>
    action.type === "interview"
      ? {
          localId: action.id,
          kind: "interview",
          label: action.label,
          targetId: action.jobId,
        }
      : {
          localId: action.id,
          kind: action.panel,
          label: action.label,
          targetId: action.targetId ?? "",
        },
  );
}

function defaultActionLabel(kind: ActionForm["kind"]): string {
  return ACTION_KINDS.find((item) => item.value === kind)?.label ?? "打开面板";
}

/** 待办里选岗位时的展示文案：岗位名 + 公司 + 薪资 + 地点（对齐右栏岗位列表，避免同名岗位分不清）。 */
function jobOptionLabel(job: Job, companies: Company[]): string {
  const company =
    job.companyId === null
      ? ""
      : (companies.find((item) => item.id === job.companyId)?.name ?? "");
  const location = [job.baseLocation.trim(), job.locationDetail.trim()]
    .filter((part) => part !== "")
    .join(" · ");
  return [
    job.title,
    company === "" ? "未关联公司" : company,
    job.salaryBand.trim(),
    location,
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

function pickerOptionsFor(
  action: ActionForm,
  jobs: Job[],
  companies: Company[],
): PickerOption[] {
  if (action.kind === "job" || action.kind === "interview") {
    const options: PickerOption[] = jobs.map((job) => {
      const label = jobOptionLabel(job, companies);
      const company =
        job.companyId === null
          ? "未关联公司"
          : (companies.find((item) => item.id === job.companyId)?.name ?? "未关联公司");
      const location = [job.baseLocation.trim(), job.locationDetail.trim()]
        .filter((part) => part !== "")
        .join(" · ");
      return {
        id: job.id,
        label: job.title,
        description: [company, job.salaryBand.trim(), location]
          .filter((part) => part !== "")
          .join(" · "),
        searchText: label,
      };
    });
    if (action.targetId !== "" && !jobs.some((job) => job.id === action.targetId)) {
      options.unshift({ id: action.targetId, label: `${action.targetId}（已删除）` });
    }
    return options;
  }
  if (action.kind === "company") {
    const options: PickerOption[] = companies.map((company) => ({
      id: company.id,
      label: company.name,
      description: [company.industry, company.city].filter((part) => part !== "").join(" · "),
      searchText: company.name,
    }));
    if (
      action.targetId !== "" &&
      !companies.some((company) => company.id === action.targetId)
    ) {
      options.unshift({ id: action.targetId, label: `${action.targetId}（已删除）` });
    }
    return options;
  }
  return [];
}

function selectedTargetLabel(
  action: ActionForm,
  jobs: Job[],
  companies: Company[],
): string {
  if (action.targetId === "") return "";
  if (action.kind === "job" || action.kind === "interview") {
    const job = jobs.find((item) => item.id === action.targetId);
    return job === undefined ? `${action.targetId}（已删除）` : jobOptionLabel(job, companies);
  }
  if (action.kind === "company") {
    const company = companies.find((item) => item.id === action.targetId);
    return company === undefined ? `${action.targetId}（已删除）` : company.name;
  }
  return "";
}

/**
 * 新增 / 编辑待办的浮窗（Dialog）：
 * 标题、优先级、时间段、提前提醒、备注正文与备注按钮（岗位 / 公司 / 简历面板或前往面试）。
 * 完成状态由列表前面的复选框切换，浮窗里不再提供状态字段。
 */
export function TodoEditorDialog({
  target,
  jobs,
  companies,
  onClose,
  onSaved,
}: {
  target: TodoEditorTarget | null;
  jobs: Job[];
  companies: Company[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = target?.mode === "edit" ? target.todo : null;
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TodoPriority>(DEFAULT_TODO_PRIORITY);
  const [remind, setRemind] = useState<TodoReminderMinutes>(DEFAULT_TODO_REMINDER);
  const [startInput, setStartInput] = useState("");
  const [endInput, setEndInput] = useState("");
  const [note, setNote] = useState("");
  const [actions, setActions] = useState<ActionForm[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pickerIndex, setPickerIndex] = useState<number | null>(null);

  useEffect(() => {
    if (target === null) return;
    setError(null);
    setSaving(false);
    setDeleting(false);
    setPickerIndex(null);
    if (target.mode === "edit") {
      const todo = target.todo;
      setTitle(todo.title);
      setPriority(todo.priority);
      setRemind(todo.remindBeforeMinutes);
      setStartInput(localDateTimeInput(new Date(todo.startAt)));
      setEndInput(localDateTimeInput(new Date(todo.endAt)));
      setNote(todo.note);
      setActions(actionFromTodo(todo));
      return;
    }
    const start = target.start;
    const end = new Date(start.getTime() + 60 * 60_000);
    setTitle("");
    setPriority(DEFAULT_TODO_PRIORITY);
    setRemind(DEFAULT_TODO_REMINDER);
    setStartInput(localDateTimeInput(start));
    setEndInput(localDateTimeInput(end));
    setNote("");
    setActions([]);
  }, [target]);

  if (target === null) return null;

  const patchAction = (index: number, patch: Partial<ActionForm>): void => {
    setActions((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  };

  const addAction = (): void => {
    setActions((prev) => [
      ...prev,
      { localId: newLocalActionId(), kind: "resume", label: "", targetId: "" },
    ]);
  };

  const buildActions = (): TodoActionDraft[] | string => {
    const result: TodoActionDraft[] = [];
    for (const action of actions) {
      if (needsTarget(action.kind) && action.targetId.trim() === "") {
        return `「${action.label.trim() || defaultActionLabel(action.kind)}」还没选${action.kind === "interview" ? "关联岗位" : "对象"}。`;
      }
      const label = action.label.trim();
      if (action.kind === "interview") {
        result.push({
          type: "interview",
          jobId: action.targetId.trim(),
          ...(label === "" ? {} : { label }),
        });
      } else {
        result.push({
          type: "panel",
          panel: action.kind,
          ...(action.kind === "job" || action.kind === "company"
            ? { targetId: action.targetId.trim() }
            : {}),
          ...(label === "" ? {} : { label }),
        });
      }
    }
    return result;
  };

  const save = (): void => {
    const trimmed = title.trim();
    if (trimmed === "") {
      setError("事项标题不能为空。");
      return;
    }
    const start = fromLocalDateTimeInput(startInput);
    const end = fromLocalDateTimeInput(endInput);
    if (start === null || end === null) {
      setError("请填写合法的开始与结束时间。");
      return;
    }
    if (end.getTime() < start.getTime()) {
      setError("结束时间不能早于开始时间。");
      return;
    }
    const built = buildActions();
    if (typeof built === "string") {
      setError(built);
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      title: trimmed,
      status: editing?.status ?? "open",
      priority,
      remindBeforeMinutes: remind,
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      note,
      actions: built,
    };
    const request =
      editing === null
        ? window.goodjob.todos.create(payload)
        : window.goodjob.todos.update(editing.id, payload);
    void request
      .then(() => {
        onSaved();
        onClose();
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setSaving(false));
  };

  const remove = async (): Promise<void> => {
    if (editing === null) return;
    await window.goodjob.todos.remove(editing.id);
    onSaved();
    onClose();
  };

  const pickerAction = pickerIndex === null ? undefined : actions[pickerIndex];

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DialogContent className="min-w-0 overflow-hidden sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing === null ? "新增待办" : "编辑待办"}</DialogTitle>
            <DialogDescription>
              到开始时间与提前提醒时刻都会发送系统通知并尝试发邮件。
            </DialogDescription>
          </DialogHeader>

          <div
            data-todo-editor-scroll
            className="grid max-h-[70vh] min-w-0 gap-3 overflow-x-hidden overflow-y-auto pr-1"
          >
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="todo-title" className="text-xs">
                事项标题
              </Label>
              <Input
                id="todo-title"
                value={title}
                autoFocus
                placeholder="例如：一面 · 字节跳动 / 提交简历定稿"
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-2">
              <div className="grid min-w-0 gap-1">
                <Label className="text-xs">优先级</Label>
                <Select
                  value={String(priority)}
                  onValueChange={(value) => setPriority(Number(value) as TodoPriority)}
                >
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TODO_PRIORITY_OPTIONS.map((item) => (
                      <SelectItem key={item} value={String(item)}>
                        {todoPriorityLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid min-w-0 gap-1">
                <Label className="text-xs">提前提醒</Label>
                <Select
                  value={String(remind)}
                  onValueChange={(value) => setRemind(Number(value) as TodoReminderMinutes)}
                >
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TODO_REMINDER_OPTIONS.map((item) => (
                      <SelectItem key={item} value={String(item)}>
                        {todoReminderLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-2">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="todo-start" className="text-xs">
                  开始时间
                </Label>
                <Input
                  id="todo-start"
                  type="datetime-local"
                  step={60}
                  value={startInput}
                  aria-invalid={fromLocalDateTimeInput(startInput) === null}
                  onChange={(event) => setStartInput(event.target.value)}
                />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="todo-end" className="text-xs">
                  结束时间
                </Label>
                <Input
                  id="todo-end"
                  type="datetime-local"
                  step={60}
                  value={endInput}
                  aria-invalid={fromLocalDateTimeInput(endInput) === null}
                  onChange={(event) => setEndInput(event.target.value)}
                />
              </div>
            </div>

            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="todo-note" className="text-xs">
                备注
              </Label>
              <Textarea
                id="todo-note"
                value={note}
                rows={3}
                placeholder="写点准备事项 / 面试官 / 链接说明…"
                className="min-h-20"
                onChange={(event) => setNote(event.target.value)}
              />
            </div>

            <div className="grid min-w-0 gap-2 rounded-xl border border-border/60 bg-muted/20 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-muted-foreground">备注按钮（可点击跳转）</div>
                <Button variant="outline" size="xs" onClick={addAction}>
                  <Plus />
                  添加按钮
                </Button>
              </div>
              {actions.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  可以添加「打开岗位 / 公司 / 简历」或「前往面试（关联岗位）」按钮，点击后切回主 Agent 并打开对应面板。
                </p>
              ) : (
                <div className="grid min-w-0 gap-2">
                  {actions.map((action, index) => (
                      <div key={action.localId} className="grid min-w-0 gap-1.5 rounded-lg bg-background/70 p-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Select
                            value={action.kind}
                            onValueChange={(value) => {
                              const kind = value as ActionForm["kind"];
                              patchAction(index, {
                                kind,
                                targetId: "",
                                label: action.label === defaultActionLabel(action.kind) ? "" : action.label,
                              });
                            }}
                          >
                            <SelectTrigger size="sm" className="min-w-0 flex-1">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {ACTION_KINDS.map((item) => (
                                <SelectItem key={item.value} value={item.value}>
                                  {item.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-destructive"
                            aria-label="移除这个按钮"
                            onClick={() => setActions((prev) => prev.filter((_, i) => i !== index))}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                        {needsTarget(action.kind) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-todo-target-picker
                            className="h-8 w-full min-w-0 justify-between gap-2 rounded-2xl border-transparent bg-input/50 px-3 text-left font-normal hover:bg-input/70"
                            onClick={() => setPickerIndex(index)}
                          >
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate text-xs",
                                selectedTargetLabel(action, jobs, companies) === "" &&
                                  "text-muted-foreground",
                              )}
                            >
                              {selectedTargetLabel(action, jobs, companies) ||
                                (action.kind === "interview"
                                  ? "选择要前往面试的岗位"
                                  : action.kind === "job"
                                    ? "选择岗位"
                                    : "选择公司")}
                            </span>
                            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                          </Button>
                        )}
                        <Input
                          value={action.label}
                          className="h-7 min-w-0 text-xs"
                          placeholder={`按钮文案（默认：${defaultActionLabel(action.kind)}）`}
                          onChange={(event) => patchAction(index, { label: event.target.value })}
                        />
                      </div>
                  ))}
                </div>
              )}
            </div>

            {editing !== null && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <Badge variant="outline" className="text-[10px]">
                  {editing.source === "job-stage"
                    ? "来自岗位状态推进"
                    : editing.source === "agent"
                      ? "Agent 创建"
                      : "手动创建"}
                </Badge>
                <span>已发送提醒：{editing.remindedAdvanceAt !== null || editing.remindedStartAt !== null ? "是" : "否"}</span>
              </div>
            )}

            {error !== null && (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="justify-between gap-2 sm:justify-between">
            <div>
              {editing !== null && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setDeleting(true)}
                >
                  <Trash2 />
                  删除
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                取消
              </Button>
              <Button size="sm" disabled={saving} onClick={save}>
                {saving ? "保存中…" : editing === null ? "创建待办" : "保存修改"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PickerDialog
        open={pickerIndex !== null && actions[pickerIndex] !== undefined}
        onOpenChange={(next) => {
          if (!next) setPickerIndex(null);
        }}
        title={
          pickerAction?.kind === "interview"
            ? "选择要前往面试的岗位"
            : pickerAction?.kind === "company"
              ? "选择公司"
              : "选择岗位"
        }
        description={
          pickerAction?.kind === "company"
            ? "按公司名称、行业或城市筛选；点一项即可选中。"
            : "按岗位名称、公司、薪资或地点筛选；点一项即可选中。"
        }
        searchPlaceholder={pickerAction?.kind === "company" ? "搜索公司名称 / 行业 / 城市…" : "搜索岗位名称 / 公司 / 薪资 / 地点…"}
        emptyText={pickerAction?.kind === "company" ? "没有匹配的公司" : "没有匹配的岗位"}
        options={
          pickerAction === undefined
            ? []
            : pickerOptionsFor(pickerAction, jobs, companies)
        }
        selectedId={pickerAction?.targetId ?? null}
        onSelect={(id) => {
          if (pickerIndex !== null) patchAction(pickerIndex, { targetId: id });
        }}
      />

      <DeleteDialog
        open={deleting}
        title={`删除待办「${editing?.title ?? ""}」？`}
        description="删除后不会再提醒，操作不可撤销。"
        onClose={() => setDeleting(false)}
        onConfirm={remove}
      />
    </>
  );
}
