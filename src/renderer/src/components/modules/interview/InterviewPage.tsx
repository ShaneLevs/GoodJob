import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { UIMessage } from "ai";
import {
  CircleAlert,
  FileText,
  FileUser,
  LoaderCircle,
  Trash2,
  Users,
} from "lucide-react";

import type { Interview, Job } from "@shared/types";

import { useConversationInitial, useModuleChat } from "@/components/chat/use-module-chat";
import { useTaskLaunch } from "@/components/shell/use-task-launch";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";

import { ModelGateDialog } from "../shared/ModelGateDialog";
import { ModuleLoadingCard, useModuleActive, type ModulePageProps } from "../shared/module-page";
import { useDomainChange } from "../shared/use-domain-change";
import { formatTime } from "@/lib/format";

import { latestTaskFor, useTaskFeed } from "../corpus/use-corpus-tasks";
import { ReviewPanel, ReviewScoreBadge } from "./InterviewReviewPanels";
import { JobPreviewDialog, ResumePreviewDialog } from "./InterviewPreviewDialogs";
import { useVoiceInterview } from "./use-voice-interview";

const LIST_MIN_WIDTH = 264;
const CHAT_MIN_WIDTH = 380;
const REVIEW_MIN_WIDTH = 300;

/** 不可见但保留拖拽：透明 8px 热区，不画竖线，也没有 hover / 拖动变色（同主界面 ResizeGrip）。 */
const INTERVIEW_RESIZE_HANDLE_CLASS =
  "w-2 shrink-0 cursor-col-resize bg-transparent after:hidden focus-visible:ring-0";

function focusOf(interview: Interview): string {
  return typeof interview.config.focus === "string" ? interview.config.focus : "";
}

/** 头部摘要：多行侧重点压成单行展示，完整原文放在 title 里悬停可见。 */
function focusSummary(focus: string): string {
  return focus.trim().replace(/\s+/g, " ");
}

/** 进入一场还没开始对话的面试时，自动发给面试官的开场指令（附带侧重点）。 */
function openingPrompt(interview: Interview): string {
  const rawFocus = focusOf(interview);
  const focus = rawFocus.trim();
  const focusSuffix =
    focus === ""
      ? ""
      : `\n\n本次面试侧重点（用户设定，必须在提问与取舍里体现，但不得编造候选人经历）：\n${focus}`;
  return `（面试开始）请先用工具读取这个岗位的 JD、公司档案与调研快照（company_info）以及简历资料（有定制稿用定制稿，没有就用主简历），然后开始自由提问：不设固定题数，一次一题。${focusSuffix}`;
}

/** 「结束并出总评」按钮发给面试官的指令：只调用 interview_finish，不自写总评。 */
const INTERVIEW_FINISH_PROMPT =
  "（我选择提前结束）请立即收束这场面试：调用 interview_finish 结束面试，由独立复盘评估器在后台生成复盘；回复只给一句简短结束语，不要输出评分、亮点 / 风险 / 建议或逐题小结。";

export interface InterviewPageProps extends ModulePageProps {
  /** 从岗位页发起后的一次性定位：进入时选中这场面试（用完即清）。 */
  focusId: string | null;
  onFocusConsumed: () => void;
}

/**
 * 「面试」模块页（P3 M1 文本模拟面试）：
 * 左内容卡 = 面试列表（进行中置顶），中间 = 当前面试会话（key = `interview:<id>`，
 * 结束并出总评），右侧 = 结束后的总评卡（总评 Markdown + 逐题时间线）。
 * 面试从岗位页发起；这里不提供新建入口。
 */
export function InterviewPage({
  models,
  onSelectModel,
  onOpenModelSettings,
  onSetCompactionThreshold,
  onOpenVoiceSettings,
  focusId,
  onFocusConsumed,
}: InterviewPageProps) {
  const [interviews, setInterviews] = useState<Interview[] | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Interview | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [gateOpen, setGateOpen] = useState(false);

  const reload = useCallback((): void => {
    setError(null);
    void window.goodjob.interviews
      .list()
      .then(setInterviews)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);

  useEffect(() => reload(), [reload]);
  // 面试记录由面试官 Agent 在会话里写回：写完就刷新轮次与状态。
  useDomainChange(["interviews"], reload);

  useEffect(() => {
    void window.goodjob.jobs.list().then(setJobs).catch(() => setJobs([]));
  }, []);

  // 岗位页发起后的定位：选中目标面试并立刻消费掉（避免下次进入又跳回）。
  useEffect(() => {
    if (focusId === null) return;
    onFocusConsumed();
    setSelectedId(focusId);
  }, [focusId, onFocusConsumed]);

  // 列表顺序：进行中的置顶（新的在前），已结束按时间倒序。
  const ordered = useMemo(() => {
    if (interviews === null) return null;
    const byCreatedDesc = (a: Interview, b: Interview): number =>
      b.createdAt.localeCompare(a.createdAt);
    const running = interviews
      .filter((item) => item.status === "running")
      .sort(byCreatedDesc);
    const finished = interviews
      .filter((item) => item.status === "finished")
      .sort(byCreatedDesc);
    return [...running, ...finished];
  }, [interviews]);

  // 选中项被删掉（或还没有选中）时落到列表头部；用户的手动选择保持不变。
  useEffect(() => {
    if (ordered === null) return;
    setSelectedId(
      (prev) =>
        (prev !== null && ordered.some((item) => item.id === prev) ? prev : ordered[0]?.id) ??
        null,
    );
  }, [ordered]);

  const selected = ordered?.find((item) => item.id === selectedId) ?? null;
  const jobOf = useCallback(
    (jobId: string): Job | undefined => jobs.find((item) => item.id === jobId),
    [jobs],
  );

  const modelReady = models?.activeModel?.ready === true;

  const removeInterview = (interview: Interview): void => {
    void window.goodjob.interviews
      .remove(interview.id)
      .then(() => {
        setDeleting(null);
        reload();
      })
      .catch(() => setDeleting(null));
  };

  const retryReview = (interview: Interview): void => {
    if (retryingId === interview.id) return;
    setRetryingId(interview.id);
    void window.goodjob.interviews
      .retryReview(interview.id)
      .then(() => {
        setRetryingId(null);
        reload();
      })
      .catch((cause: unknown) => {
        setRetryingId(null);
        setError(cause instanceof Error ? cause.message : String(cause));
        reload();
      });
  };

  const showReviewPanel =
    selected !== null &&
    selected.status === "finished" &&
    (selected.review !== null ||
      selected.reviewStatus === "generating" ||
      selected.reviewStatus === "failed");

  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel id="interview-list" minSize={LIST_MIN_WIDTH} defaultSize="26%">
        <div className="flex h-full flex-col overflow-hidden rounded-xl bg-card shadow-sm">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
            <span className="text-sm font-medium">模拟面试</span>
            {interviews !== null && (
              <span className="text-xs text-muted-foreground">{interviews.length}</span>
            )}
            {error !== null && (
              <span className="min-w-0 flex-1 truncate text-right text-xs text-destructive" title={error}>
                {error}
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {ordered === null ? (
              <div className="grid h-full place-items-center text-sm text-muted-foreground">
                正在加载…
              </div>
            ) : ordered.length === 0 ? (
              <div className="grid h-full place-items-center p-6">
                <Empty className="max-w-xs">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Users />
                    </EmptyMedia>
                    <EmptyTitle>还没有模拟面试</EmptyTitle>
                    <EmptyDescription>
                      去岗位页，在岗位的行操作里点「模拟面试」发起一场。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : (
              ordered.map((interview) => (
                <InterviewRow
                  key={interview.id}
                  interview={interview}
                  job={jobOf(interview.jobId)}
                  selected={interview.id === selectedId}
                  onSelect={() => setSelectedId(interview.id)}
                  onDelete={() => setDeleting(interview)}
                />
              ))
            )}
          </div>
        </div>
      </ResizablePanel>
      {/* 不可见的 8px 拖拽热区：只保留左右拖动，不画竖线。 */}
      <ResizableHandle className={INTERVIEW_RESIZE_HANDLE_CLASS} />
      <ResizablePanel id="interview-chat" minSize={CHAT_MIN_WIDTH} defaultSize="46%">
        {selected === null ? (
          <div className="grid h-full place-items-center rounded-xl bg-card text-sm text-muted-foreground shadow-sm">
            从左边选一场面试
          </div>
        ) : (
          <InterviewChatCard
            key={selected.id}
            interview={selected}
            job={jobOf(selected.jobId)}
            models={models}
            modelReady={modelReady}
            onSelectModel={onSelectModel}
            onOpenModelSettings={onOpenModelSettings}
            onSetCompactionThreshold={onSetCompactionThreshold}
            onOpenVoiceSettings={onOpenVoiceSettings}
            onRequireModel={() => setGateOpen(true)}
            onChanged={reload}
          />
        )}
      </ResizablePanel>
      {showReviewPanel && selected !== null && (
        <>
          <ResizableHandle className={INTERVIEW_RESIZE_HANDLE_CLASS} />
          <ResizablePanel id="interview-review" minSize={REVIEW_MIN_WIDTH} defaultSize="30%">
            <ReviewPanel
              interview={selected}
              retrying={retryingId === selected.id}
              onRetry={() => retryReview(selected)}
            />
          </ResizablePanel>
        </>
      )}

      <DeleteInterviewDialog
        interview={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => deleting !== null && removeInterview(deleting)}
      />
      <ModelGateDialog
        open={gateOpen}
        onClose={() => setGateOpen(false)}
        onOpenSettings={onOpenModelSettings}
      />
    </ResizablePanelGroup>
  );
}

function modeLabel(mode: Interview["config"]["mode"]): string {
  return mode === "voice" ? "语音" : "文本";
}

function roundsLabel(interview: Interview): string {
  return interview.status === "finished"
    ? `共 ${interview.rounds.length} 题`
    : `已记录 ${interview.rounds.length} 题`;
}

/** 列表行：岗位（悬空提示）/ 时间 · 轮次 · 模式 + 进行中或总评分徽标；悬停出现删除。 */
function InterviewRow({
  interview,
  job,
  selected,
  onSelect,
  onDelete,
}: {
  interview: Interview;
  job: Job | undefined;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const dangling = job === undefined;
  return (
    <div
      className={cn(
        "group flex items-start border-b border-border/40 last:border-b-0",
        selected ? "bg-muted" : "hover:bg-muted/50",
      )}
    >
      <button
        type="button"
        className="min-w-0 flex-1 px-3 py-2.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        onClick={onSelect}
        aria-current={selected || undefined}
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {dangling && <CircleAlert className="mr-1 inline size-3.5 text-destructive" />}
            {dangling ? "岗位已删除" : job.title}
          </span>
          {interview.status === "running" ? (
            <Badge variant="secondary" className="gap-1">
              <LoaderCircle className="animate-spin" />
              进行中
            </Badge>
          ) : interview.review !== null ? (
            <ReviewScoreBadge score={interview.review.score} />
          ) : interview.reviewStatus === "generating" ? (
            <Badge variant="secondary" className="gap-1">
              <LoaderCircle className="animate-spin" />
              复盘中
            </Badge>
          ) : interview.reviewStatus === "failed" ? (
            <Badge variant="destructive" className="gap-1">
              <CircleAlert />
              复盘失败
            </Badge>
          ) : null}
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
          <span>{formatTime(interview.createdAt)}</span>
          <span>·</span>
          <span>{roundsLabel(interview)}</span>
          <span>·</span>
          <span>{modeLabel(interview.config.mode)}</span>
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        className="mt-2 mr-2 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        aria-label="删除这场面试"
        onClick={onDelete}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

/** 中栏：当前面试的会话卡（会话 key = interview:<id>），头部带收尾按钮。 */
function InterviewChatCard({
  interview,
  job,
  models,
  modelReady,
  onSelectModel,
  onOpenModelSettings,
  onSetCompactionThreshold,
  onOpenVoiceSettings,
  onRequireModel,
  onChanged,
}: {
  interview: Interview;
  job: Job | undefined;
  models: ModulePageProps["models"];
  modelReady: boolean;
  onSelectModel: ModulePageProps["onSelectModel"];
  onOpenModelSettings: () => void;
  onSetCompactionThreshold: ModulePageProps["onSetCompactionThreshold"];
  onOpenVoiceSettings: () => void;
  onRequireModel: () => void;
  onChanged: () => void;
}) {
  const key = `interview:${interview.id}` as const;
  const initial = useConversationInitial(key);
  if (initial === null) return <ModuleLoadingCard />;
  return (
    <InterviewChatLoaded
      key={interview.id}
      interview={interview}
      job={job}
      initialMessages={initial}
      models={models}
      modelReady={modelReady}
      onSelectModel={onSelectModel}
      onOpenModelSettings={onOpenModelSettings}
      onSetCompactionThreshold={onSetCompactionThreshold}
      onOpenVoiceSettings={onOpenVoiceSettings}
      onRequireModel={onRequireModel}
      onChanged={onChanged}
    />
  );
}

function InterviewChatLoaded({
  interview,
  job,
  initialMessages,
  models,
  modelReady,
  onSelectModel,
  onOpenModelSettings,
  onSetCompactionThreshold,
  onOpenVoiceSettings,
  onRequireModel,
  onChanged,
}: {
  interview: Interview;
  job: Job | undefined;
  initialMessages: UIMessage[];
} & Omit<Parameters<typeof InterviewChatCard>[0], "interview" | "job">) {
  const chat = useModuleChat(`interview:${interview.id}` as const, initialMessages);
  const busy = chat.status === "submitted" || chat.status === "streaming";
  const running = interview.status === "running";
  const focus = focusOf(interview);
  const hasFocus = focus.trim() !== "";
  const voiceEnabled = interview.config.mode === "voice";
  const pageActive = useModuleActive();
  const [preview, setPreview] = useState<"jd" | "resume" | null>(null);
  /** 输入框里是否已有手打草稿：朗读结束后不自动开麦，草稿优先。 */
  const voiceDraftRef = useRef(false);
  const voice = useVoiceInterview({
    enabled: voiceEnabled,
    interviewRunning: running,
    pageActive,
    messages: chat.messages,
    status: chat.status,
    send: chat.send,
    canAutoListen: () => !voiceDraftRef.current,
  });

  // 整理到面试语料库：后台任务走 tasks.run，按钮状态来自任务注册表与语料库整理记录。
  const tasks = useTaskFeed();
  const importRunning = tasks.some(
    (task) =>
      task.type === "corpus-import-interview" &&
      task.target === interview.id &&
      task.status === "running",
  );
  const importTask = useTaskLaunch(importRunning, "面试整理");
  const latestImport = latestTaskFor(tasks, "corpus-import-interview", interview.id);
  const importError =
    importTask.error ??
    (latestImport?.status === "failed"
      ? (latestImport.error ?? "整理失败，请重试。")
      : null);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const loadImported = useCallback((): void => {
    if (interview.status !== "finished") {
      setImportedCount(null);
      return;
    }
    void window.goodjob.corpus
      .list()
      .then((snapshot) => {
        const record = snapshot.importedInterviews[interview.id];
        setImportedCount(record === undefined ? null : record.count);
      })
      .catch(() => undefined);
  }, [interview.id, interview.status]);
  useEffect(() => loadImported(), [loadImported]);
  useDomainChange(["corpus"], loadImported);
  useEffect(() => {
    if (latestImport?.status === "done") loadImported();
  }, [latestImport?.status, latestImport?.updatedAt, loadImported]);

  const startImport = (): void => {
    importTask.clearError();
    importTask.launch(() => window.goodjob.tasks.run("corpus-import-interview", interview.id));
  };

  // run 结束（含出错）后刷新面试记录：轮次落账与总评都发生在 run 里。
  useEffect(() => {
    if (chat.status !== "ready" && chat.status !== "error") return;
    onChanged();
  }, [chat.status, onChanged]);

  // 开场：进行中 + 会话还是空的 + 模型可用 → 自动让面试官开始（发一次后历史非空，不会重复）。
  // 推迟到本轮 effect 之后发：StrictMode 的模拟卸载会 stop() 掉刚发出的请求，
  // 直接发的话开场指令必定被中止；清理函数同时消掉重放带来的第二次发送。
  useEffect(() => {
    if (!running || initialMessages.length > 0 || !modelReady) return;
    const timer = window.setTimeout(() => chat.send(openingPrompt(interview), []), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在空会话进入时发一次。
  }, [running, initialMessages, modelReady]);

  const finish = (): void => {
    if (!running || busy) return;
    if (!modelReady) {
      onRequireModel();
      return;
    }
    chat.send(INTERVIEW_FINISH_PROMPT, []);
  };

  const reviewGenerating =
    interview.status === "finished" &&
    interview.review === null &&
    interview.reviewStatus === "generating";
  const reviewFailed =
    interview.status === "finished" &&
    interview.review === null &&
    interview.reviewStatus === "failed";
  const inputDisabled = reviewGenerating || reviewFailed;
  const placeholder =
    interview.status === "running"
      ? "回答面试官的问题；想提前结束就点右上角「结束并出总评」"
      : reviewGenerating
        ? "复盘生成中，稍后可继续追问改进建议"
        : reviewFailed
          ? "复盘未生成，重试成功后可继续追问改进建议"
          : interview.review !== null
            ? "复盘已生成，可继续追问改进建议"
            : "这场面试已结束，可继续基于本场记录交流";
  const finishedBadge =
    interview.review !== null
      ? `已结束 · ${interview.review.score === null ? "未评分" : `${interview.review.score} 分`}`
      : "已结束";
  const emptyDescription = modelReady
    ? running
      ? "面试官马上开始自由提问。"
      : reviewGenerating
        ? "复盘正在生成中，完成后可在右侧查看。"
        : reviewFailed
          ? "复盘生成失败，请在右侧点「重试」。"
          : interview.review !== null
            ? "复盘在右边；对话区可以继续追问改进建议。"
            : "对话区可以继续回顾本场内容。"
    : "还没有可用的模型：在下方选择或去设置配置一个，面试官会自动开始提问。";

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl bg-card shadow-sm">
      <div className="shrink-0 border-b border-border/60">
        <div className="flex min-h-11 items-center gap-2 px-3">
          <span className="min-w-0 truncate text-sm font-medium">
            {job === undefined ? "岗位已删除" : job.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {modeLabel(interview.config.mode)}
          </span>
          {running ? (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={finish}>
                结束并出总评
              </Button>
            </div>
          ) : (
            <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
              <Button
                ref={importTask.buttonRef}
                size="xs"
                variant="outline"
                disabled={importTask.busy || importedCount !== null}
                title={
                  importedCount === null
                    ? undefined
                    : importedCount === 0
                      ? "这场面试的问题在语料库里都已经有了，没有新增卡片"
                      : "这场面试的问答已经整理到面试语料库"
                }
                onClick={startImport}
              >
                {importedCount !== null ? (
                  importedCount === 0 ? "已整理（无新增）" : `已整理 ${importedCount} 题`
                ) : importTask.busy ? (
                  <>
                    <LoaderCircle className="animate-spin" />
                    正在整理…
                  </>
                ) : (
                  "整理到面试语料库"
                )}
              </Button>
              <Badge variant="secondary" className="shrink-0">
                {finishedBadge}
              </Badge>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={job === undefined}
            title={job === undefined ? "岗位已删除，无法查看 JD" : "只读预览岗位 JD"}
            onClick={() => setPreview("jd")}
          >
            <FileText />
            查看岗位JD
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            title="只读预览这场面试使用的基准简历"
            onClick={() => setPreview("resume")}
          >
            <FileUser />
            查看简历
          </Button>
        </div>
        {!running && importError !== null && (
          <p className="px-3 pb-2 text-xs leading-relaxed break-words text-destructive" role="alert">
            {importError}
          </p>
        )}
        {hasFocus && (
          <p
            className="truncate px-3 pb-2 text-xs text-muted-foreground"
            title={focus}
          >
            侧重点：{focusSummary(focus)}
          </p>
        )}
      </div>
      <ChatPanel
        messages={chat.messages}
        status={chat.status}
        errorText={chat.errorText}
        models={models}
        emptyTitle={running ? "这场面试还没有开始" : "这场面试没有留下对话"}
        disabled={inputDisabled}
        emptyDescription={emptyDescription}
        placeholder={placeholder}
        onSelectModel={onSelectModel}
        onOpenModelSettings={onOpenModelSettings}
        onSetCompactionThreshold={onSetCompactionThreshold}
        onSend={chat.send}
        onStop={chat.stop}
        onApprovalResponse={chat.respondApproval}
        onApprovalAlwaysAllow={chat.allowBrowserPermanently}
        conversationKey={`interview:${interview.id}`}
        voice={voiceEnabled && running ? voice : undefined}
        voiceDraftRef={voiceDraftRef}
        onOpenVoiceSettings={onOpenVoiceSettings}
      />
      <JobPreviewDialog
        job={preview === "jd" ? (job ?? null) : null}
        onClose={() => setPreview(null)}
      />
      <ResumePreviewDialog
        interview={preview === "resume" ? interview : null}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}

function DeleteInterviewDialog({
  interview,
  onClose,
  onDeleted,
}: {
  interview: Interview | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  return (
    <AlertDialog
      open={interview !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这场面试记录？</AlertDialogTitle>
          <AlertDialogDescription>
            面试的对话与逐轮记录、总评会一并删除，不可恢复；岗位本身不受影响。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive/10 text-destructive hover:bg-destructive/20"
            onClick={(event) => {
              event.preventDefault();
              onDeleted();
            }}
          >
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
