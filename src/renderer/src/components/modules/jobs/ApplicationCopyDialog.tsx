import { useCallback, useEffect, useRef, useState } from "react";

import { Check, CircleAlert, Copy, LoaderCircle, Sparkles } from "lucide-react";

import type { Job, JobGreeting, JobSelfIntro, TaskType } from "@shared/types";

import { useRunningTask, useTaskLaunch } from "@/components/shell/use-task-launch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 与 main 侧 CORPUS_MAX_DIRECTION_CHARS 保持一致（任务 direction 统一上限）。 */
const EXTRA_REQUIREMENTS_MAX_LENGTH = 1000;

type CopyFieldKey = "greeting" | "selfIntro";
type CopyValue = JobGreeting | JobSelfIntro | null;
type CopyTaskType = Extract<TaskType, "job-greeting" | "job-self-intro">;

interface CopyFieldMeta {
  label: string;
  taskType: CopyTaskType;
  warnAt: number;
  warnTone: "destructive" | "amber";
  placeholder: string;
  requirementsPlaceholder: string;
  ariaLabel: string;
  lockedTitle: string;
  note: string;
}

const FIELD_META: Record<CopyFieldKey, CopyFieldMeta> = {
  greeting: {
    label: "招呼语",
    taskType: "job-greeting",
    warnAt: 300,
    warnTone: "destructive",
    placeholder: "点「生成草稿」让 Agent 按 JD + 简历写一版；也可以自己写。",
    requirementsPlaceholder:
      "可选，例如：突出支付项目经验，控制在 60 字以内，语气更口语化。",
    ariaLabel: "招呼语正文",
    lockedTitle: "已人工确认，AI 不会覆盖；要改请直接编辑",
    note: "确认后文本锁定，AI 重生成不会覆盖；发送不在这里——复制到平台后，提交走审批，提交前仍应把内容摘要给你确认。",
  },
  selfIntro: {
    label: "自我介绍",
    taskType: "job-self-intro",
    warnAt: 500,
    warnTone: "amber",
    placeholder: "点「生成草稿」按岗位 JD 与主简历写一版自我介绍；也可以自己写。",
    requirementsPlaceholder:
      "可选，例如：重点讲支付稳定性项目，控制在 250 字以内，分两段。",
    ariaLabel: "自我介绍正文",
    lockedTitle: "自我介绍已人工确认，AI 不会覆盖；要改请直接编辑",
    note: "确认后文本锁定，AI 重生成不会覆盖；发送不在这里——复制到平台或填写自我介绍栏后，提交仍走单独审批。",
  },
};

function statusOf(value: CopyValue): "empty" | "draft" | "confirmed" {
  if (value === null) return "empty";
  return value.confirmedAt !== null ? "confirmed" : "draft";
}

/**
 * 单个字段的完整「生成 → 草稿 → 确认锁定 → 复制」体验。
 * 两个字段各自持有状态，弹窗用 forceMount 保留未保存编辑，切页签不丢。
 */
function CopyFieldEditor({
  job,
  field,
  value,
  onSaved,
  onDirtyChange,
}: {
  job: Job;
  field: CopyFieldKey;
  value: CopyValue;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const meta = FIELD_META[field];
  const serverText = value?.text ?? "";
  const serverConfirmedAt = value?.confirmedAt ?? null;
  const status = statusOf(value);
  const locked = status === "confirmed";

  const [draft, setDraft] = useState(serverText);
  const [requirements, setRequirements] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [incoming, setIncoming] = useState<{ text: string } | null>(null);
  const baselineRef = useRef(serverText);
  const copyTimerRef = useRef<number | null>(null);

  const running = useRunningTask(meta.taskType, job.id);
  const generateTask = useTaskLaunch(running, meta.label);

  // Background task / Agent draft arrives through updated job props.
  useEffect(() => {
    const next = value?.text ?? "";
    if (next === baselineRef.current) return;
    const previous = baselineRef.current;
    baselineRef.current = next;
    if (draft.trim() === previous.trim()) {
      setDraft(next);
      setIncoming(null);
      setError(null);
      setCopied(false);
    } else if (next !== "") {
      setIncoming({ text: next });
    }
  }, [value?.text, draft]);

  const dirty = draft.trim() !== serverText.trim();
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  // Runtime task failure (empty resume / model error / empty body) stays red inside this field.
  useEffect(
    () =>
      window.goodjob.tasks.onEvent((event) => {
        if (event.task.type !== meta.taskType || event.task.target !== job.id) return;
        if (event.type === "start") {
          setTaskError(null);
          return;
        }
        if (event.type === "finish") {
          setTaskError(
            event.task.status === "failed" ? (event.task.error ?? "生成失败，请重试。") : null,
          );
        }
      }),
    [meta.taskType, job.id],
  );

  const save = useCallback(
    async (confirm: boolean): Promise<void> => {
      if (draft.trim() === "") {
        setError(`${meta.label}不能为空。`);
        return;
      }
      setSaving(true);
      setError(null);
      try {
        const payload = {
          text: draft,
          source: "manual" as const,
          expectedText: serverText,
          expectedConfirmedAt: serverConfirmedAt,
          confirm,
        };
        const saved =
          field === "greeting"
            ? await window.goodjob.jobGreeting.save(job.id, payload)
            : await window.goodjob.jobSelfIntro.save(job.id, payload);
        const savedValue = field === "greeting" ? saved.greeting : saved.selfIntro;
        baselineRef.current = savedValue?.text ?? draft.trim();
        setDraft(savedValue?.text ?? draft.trim());
        setIncoming(null);
        setCopied(false);
        setError(null);
        onSaved();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    },
    [draft, field, job.id, meta.label, onSaved, serverConfirmedAt, serverText],
  );

  const generate = useCallback((): void => {
    setError(null);
    setTaskError(null);
    const trimmedRequirements = requirements.trim();
    generateTask.launch(() =>
      window.goodjob.tasks.run(
        meta.taskType,
        job.id,
        trimmedRequirements === "" ? undefined : { direction: trimmedRequirements },
      ),
    );
  }, [generateTask, job.id, meta.taskType, requirements]);

  const copy = useCallback(async (): Promise<void> => {
    if (draft.trim() === "") return;
    try {
      // Copy the latest visible textbox content, including unsaved local edits.
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("复制失败（系统剪贴板不可用），请手动选中复制。");
    }
  }, [draft]);

  const length = draft.trim().length;
  const tooLong = length > meta.warnAt;
  const countTone =
    tooLong && meta.warnTone === "destructive"
      ? "text-destructive"
      : tooLong
        ? "text-amber-700 dark:text-amber-400"
        : "text-muted-foreground";
  const notes = value?.styleNotes ?? [];
  const showLiveLongNote =
    field === "selfIntro" &&
    length > meta.warnAt &&
    !notes.some((note) => note.includes("偏长"));

  return (
    <section
      aria-label={`${meta.label}字段`}
      data-copy-field={field}
      className="grid gap-2 rounded-xl bg-muted/35 p-3"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {status === "empty" ? (
          <Badge variant="outline" className="text-[11px] font-normal text-muted-foreground">
            还没有生成
          </Badge>
        ) : locked ? (
          <Badge variant="secondary" className="gap-1 text-[11px]">
            <Check className="size-3" />
            已确认 · {formatTime(value?.confirmedAt ?? null)}
          </Badge>
        ) : (
          <Badge variant="outline" className="text-[11px]">
            草稿（待确认）
          </Badge>
        )}
        {value?.source === "ai" && (
          <span className="text-[11px] text-muted-foreground">AI 生成</span>
        )}
        {draft.trim() !== "" && (
          <span className={cn("ml-auto text-[11px] tabular-nums", countTone)}>{length} 字</span>
        )}
      </div>

      <Textarea
        value={draft}
        placeholder={meta.placeholder}
        className="min-h-44 max-h-72 resize-none overflow-y-auto text-sm leading-relaxed"
        aria-label={meta.ariaLabel}
        onChange={(event) => {
          setDraft(event.target.value);
          setCopied(false);
        }}
      />

      {incoming !== null && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300"
        >
          <span className="min-w-0 flex-1">
            「{meta.label}」有新版到了。你正在编辑，本地草稿没有被覆盖。
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5"
            onClick={() => {
              setDraft(incoming.text);
              setIncoming(null);
              setError(null);
              setCopied(false);
            }}
          >
            重新载入新版
          </Button>
        </div>
      )}

      {(notes.length > 0 || showLiveLongNote) && (
        <ul className="grid gap-0.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
          {showLiveLongNote && (
            <li className="flex items-start gap-1">
              <CircleAlert className="mt-0.5 size-3 shrink-0" />
              <span>
                偏长（当前 {length} 字，超过 {meta.warnAt} 字），建议压到 150–300 字；全文已保留，不会截断。
              </span>
            </li>
          )}
          {notes.map((note) => (
            <li key={note} className="flex items-start gap-1">
              <CircleAlert className="mt-0.5 size-3 shrink-0" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}

      {error !== null && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {generateTask.error !== null && (
        <p className="text-xs text-destructive" role="alert">
          {generateTask.error}
        </p>
      )}
      {taskError !== null && (
        <p className="text-xs text-destructive" role="alert">
          {taskError}
        </p>
      )}

      <div className="grid gap-1">
        <label htmlFor={`copy-${field}-requirements`} className="text-xs font-medium">
          额外要求（可选）
        </label>
        <Input
          id={`copy-${field}-requirements`}
          data-testid={`copy-${field}-requirements`}
          aria-label={`${meta.label}额外要求`}
          value={requirements}
          maxLength={EXTRA_REQUIREMENTS_MAX_LENGTH}
          disabled={locked}
          placeholder={meta.requirementsPlaceholder}
          onChange={(event) => setRequirements(event.target.value)}
        />
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          生成 / 重新生成时按它调整切入点、语气和篇幅；不会编造简历里没有的经历。最多{" "}
          {EXTRA_REQUIREMENTS_MAX_LENGTH} 字。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          ref={generateTask.buttonRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={generateTask.busy || locked || saving}
          aria-busy={generateTask.busy}
          title={locked ? meta.lockedTitle : undefined}
          onClick={generate}
        >
          {generateTask.busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
          {generateTask.busy ? "生成中…" : value === null ? "生成草稿" : "重新生成"}
        </Button>
        {!locked && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || !dirty || draft.trim() === ""}
            onClick={() => void save(false)}
          >
            保存草稿
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          disabled={saving || (!dirty && locked) || draft.trim() === ""}
          onClick={() => void save(true)}
        >
          {locked ? "保存修改" : "确认这版"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={draft.trim() === ""}
          onClick={() => void copy()}
        >
          {copied ? <Check className="text-emerald-600 dark:text-emerald-400" /> : <Copy />}
          {copied ? "已复制" : "复制"}
        </Button>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">{meta.note}</p>
    </section>
  );
}

/**
 * 岗位详情「投递文案」弹窗（2026-12-17）：招呼语与自我介绍两个独立字段。
 * 页签切换不丢未保存编辑；关闭 / Esc / 取消时有未保存修改先确认；关闭不发送。
 */
export function ApplicationCopyDialog({
  job,
  open,
  onOpenChange,
  onSaved,
}: {
  job: Job;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [tab, setTab] = useState<CopyFieldKey>("greeting");
  const [dirtyMap, setDirtyMap] = useState<Record<CopyFieldKey, boolean>>({
    greeting: false,
    selfIntro: false,
  });
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const anyDirty = dirtyMap.greeting || dirtyMap.selfIntro;

  useEffect(() => {
    if (!open) {
      setTab("greeting");
      setDirtyMap({ greeting: false, selfIntro: false });
      setConfirmCloseOpen(false);
    }
  }, [open]);

  const markGreetingDirty = useCallback((dirty: boolean): void => {
    setDirtyMap((prev) => (prev.greeting === dirty ? prev : { ...prev, greeting: dirty }));
  }, []);
  const markSelfIntroDirty = useCallback((dirty: boolean): void => {
    setDirtyMap((prev) => (prev.selfIntro === dirty ? prev : { ...prev, selfIntro: dirty }));
  }, []);

  const requestClose = useCallback((): void => {
    if (anyDirty) setConfirmCloseOpen(true);
    else onOpenChange(false);
  }, [anyDirty, onOpenChange]);

  const discardAndClose = useCallback((): void => {
    setConfirmCloseOpen(false);
    setDirtyMap({ greeting: false, selfIntro: false });
    onOpenChange(false);
  }, [onOpenChange]);

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <DialogContent className="flex max-h-[min(86vh,768px)] w-[min(680px,calc(100vw-2rem))] max-w-none flex-col gap-3 overflow-hidden p-4 sm:max-w-none sm:p-5">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{job.title} · 投递文案</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              招呼语与自我介绍各自独立保存、确认与锁定；确认后 AI 不会覆盖。复制当前正文到平台后手动发送，这里不发送任何消息。
            </DialogDescription>
          </DialogHeader>

          <Tabs
            value={tab}
            onValueChange={(next) => setTab(next === "selfIntro" ? "selfIntro" : "greeting")}
            className="min-h-0 flex-1 flex-col gap-2"
          >
            <TabsList className="grid w-full shrink-0 grid-cols-2">
              <TabsTrigger value="greeting">招呼语</TabsTrigger>
              <TabsTrigger value="selfIntro">自我介绍</TabsTrigger>
            </TabsList>
            <TabsContent
              value="greeting"
              forceMount
              className="min-h-0 flex-1 overflow-y-auto pr-1 data-[state=inactive]:hidden"
            >
              <CopyFieldEditor
                job={job}
                field="greeting"
                value={job.greeting}
                onSaved={onSaved}
                onDirtyChange={markGreetingDirty}
              />
            </TabsContent>
            <TabsContent
              value="selfIntro"
              forceMount
              className="min-h-0 flex-1 overflow-y-auto pr-1 data-[state=inactive]:hidden"
            >
              <CopyFieldEditor
                job={job}
                field="selfIntro"
                value={job.selfIntro}
                onSaved={onSaved}
                onDirtyChange={markSelfIntroDirty}
              />
            </TabsContent>
          </Tabs>

          <DialogFooter className="shrink-0 items-center justify-between gap-2 sm:justify-between">
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              关闭弹窗不会发送任何内容。
            </p>
            <Button type="button" variant="outline" size="sm" onClick={requestClose}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmCloseOpen} onOpenChange={setConfirmCloseOpen}>
        <AlertDialogContent className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>有未保存的修改</AlertDialogTitle>
            <AlertDialogDescription>
              关闭后未保存的修改会丢失。要继续编辑，还是放弃并关闭？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">继续编辑</AlertDialogCancel>
            <AlertDialogAction size="sm" variant="destructive" onClick={discardAndClose}>
              放弃并关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
