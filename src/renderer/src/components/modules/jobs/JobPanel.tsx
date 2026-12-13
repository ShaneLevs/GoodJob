import { useEffect, useMemo, useRef, useState } from "react";

import {
  CircleAlert,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  Plus,
  Send,
  Sparkles,
  Star,
  Trash2,
  Users,
} from "lucide-react";

import type { Job } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { flyToTasks } from "@/components/shell/task-flight";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatTime } from "@/lib/format";
import { formatJobLocation, jobMapUrl } from "@/lib/job-location";
import { cn } from "@/lib/utils";

import { AdvanceDialog } from "./AdvanceDialog";
import { GreetingSection } from "./GreetingSection";
import { InterviewStartDialog } from "./InterviewStartDialog";
import { JobEditDialog } from "./JobEditDialog";
import { MatchBadge } from "./MatchBadge";
import { ScriptDialog } from "./ScriptDialog";
import { useJobsView } from "./use-jobs-view";
import { stageDotClass } from "../shared/table-bits";
import { ModelGateDialog } from "../shared/ModelGateDialog";
import { DeleteDialog } from "../shared/DeleteDialog";
import { ScorecardDialog } from "../shared/ScorecardDialog";
import { ResumeEditorCard } from "../shared/ResumeEditorCard";
import { DetailGrid, DetailItem, DetailSection, ExternalLink, MapLink } from "../shared/detail-bits";

/** 无定制稿时让主 Agent 起草的指令（填进对话输入框，不自动发送）。 */
const TAILORED_DRAFT_PROMPT =
  "请基于主简历（resume_read）和这个岗位的 JD，生成一份定制简历初稿：针对 JD 取舍改写，用 resume_tailored_write 写入。写完简述你做了哪些取舍。";
/** 已有定制稿时只把优化提示词填进输入框。 */
const TAILORED_OPTIMIZE_PROMPT =
  "请先读一遍这个岗位的定制简历（resume_tailored_read）和主简历，对照 JD 找出最该优化的 2–3 处；然后直接改写并用 resume_tailored_write 整体覆写，写完说明这次改了什么。";
/** 无话术时让主 Agent 起草的指令。 */
const SCRIPT_DRAFT_PROMPT =
  "请为这个岗位生成面试话术初稿：先看 JD（workspace_overview）和主简历（resume_read）；按「自我介绍 / 项目深挖 / 反问环节」组织，用 script_write 写入。";

/** 面板与主对话 / 其它面板之间的钩子（父级 App 提供）。 */
export interface PanelHostActions {
  /** 把一段提示词填进主对话输入框（不自动发送）。 */
  onPromptDraft: (text: string) => void;
  /**
   * 直接把一段提示词发给主 Agent 并开始一轮（面板里已和用户确认过的任务用）。
   * 与 `onPromptDraft` 的区别只有「要不要用户再按一次回车」。
   */
  onRunPrompt: (text: string) => void;
  /** 关掉当前面板（实体被删后）。 */
  onCloseSelf: () => void;
  /** 打开某个公司的详情页签（岗位详情里的公司名 / 列表里的公司）。 */
  onOpenCompany: (companyId: string) => void;
  /** 发起模拟面试成功 → 跳到面试模块。 */
  onOpenInterview: (interviewId: string) => void;
  /** 模型是否可用（不可用时不伪造结果，弹模型门）。 */
  modelReady: boolean;
  onOpenModelSettings: () => void;
  onOpenVoiceSettings: () => void;
}

/**
 * 岗位详情面板（`job:<id>`）：档案 / 定制简历两个内页。
 *
 * 列表点进来就是这个面板，**不再有二级页**。定制简历的编辑就在第二个内页里
 * （`ResumeEditorCard` 原样复用），生成 / 优化由主对话的 Agent 做——面板只负责
 * 把提示词填进输入框，不自己起一轮对话。
 *
 * 所有有副作用的动作仍然是弹窗：推进、编辑、话术、发起面试、删除、评分卡。
 */
export function JobPanel({ jobId, host }: { jobId: string; host: PanelHostActions }) {
  const view = useJobsView();
  const [tab, setTab] = useState<"profile" | "resume">("profile");
  const [editing, setEditing] = useState<Job | "new" | null>(null);
  const [deleting, setDeleting] = useState<Job | null>(null);
  const [advancing, setAdvancing] = useState<Job | null>(null);
  const [scriptJob, setScriptJob] = useState<Job | null>(null);
  const [interviewJob, setInterviewJob] = useState<Job | null>(null);
  const [scorecard, setScorecard] = useState<{ kind: "job"; jobId: string } | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  /** 本地「已点过」标记：任务事件回到渲染层之前先把按钮按住，避免连点。 */
  const [starting, setStarting] = useState(false);
  const [evaluateError, setEvaluateError] = useState<string | null>(null);
  /** 收藏置顶失败：如实报错，不假装成功。 */
  const [starError, setStarError] = useState<string | null>(null);
  const evaluateButtonRef = useRef<HTMLButtonElement | null>(null);
  const startFallbackRef = useRef<number | null>(null);
  /** 后台任务注册表里这条岗位真的在跑。用 jobId 取，才能写在下面的提前 return 之前。 */
  const evaluating = view.evaluating(jobId) !== null;

  // 任务事件一到就交还给注册表判断；本地「已点」标记只顶住事件回来之前的空白期。
  useEffect(() => {
    if (evaluating) setStarting(false);
  }, [evaluating]);

  // 卸载时清掉兜底计时器，避免对着已经不在的面板 setState。
  useEffect(() => {
    return () => {
      if (startFallbackRef.current !== null) window.clearTimeout(startFallbackRef.current);
    };
  }, []);

  const job = useMemo(
    () => (view.jobs === null ? null : (view.jobs.find((item) => item.id === jobId) ?? null)),
    [view.jobs, jobId],
  );

  const requireModel = (action: () => void): void => {
    if (!host.modelReady) {
      setGateOpen(true);
      return;
    }
    action();
  };

  if (view.jobs !== null && job === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-warning">岗位可能已被删除（悬空引用）。</p>
        <Button variant="outline" size="sm" onClick={host.onCloseSelf}>
          关闭这个面板
        </Button>
      </div>
    );
  }

  if (job === null) {
    return (
      <div className="grid h-full place-items-center text-sm text-muted-foreground">
        正在加载…
      </div>
    );
  }

  const company = view.companyName(job.companyId);
  const stage = view.stageOf(job);
  const script = view.scriptOf(job.id);
  const hasTailored = view.tailoredKeys.has(job.id);
  /** 任务事件回到渲染层之前也算忙碌：点下去按钮立刻按住，不给连点的窗口。 */
  const evaluateBusy = evaluating || starting;
  const stages = view.pipeline?.stages ?? [];
  const location = formatJobLocation(job);
  const mapHref = jobMapUrl(job);

  const evaluate = (): void => {
    requireModel(() => {
      if (evaluateBusy) return;
      setEvaluateError(null);
      setStarting(true);
      void window.goodjob.tasks
        .run("job-match", job.id)
        // 起飞放在启动成功之后：重复启动 / 岗位已删这类失败不该也飞一次。
        .then(() => {
          if (evaluateButtonRef.current !== null) {
            flyToTasks(evaluateButtonRef.current, "简历评估");
          }
        })
        // 以前这里是裸 `void`：错误只进控制台，界面上毫无反应。
        .catch((cause: unknown) => {
          setStarting(false);
          setEvaluateError(cause instanceof Error ? cause.message : String(cause));
        });
      // 兜底：任务事件万一没回来，3 秒后自己松开，别把按钮锁死。
      if (startFallbackRef.current !== null) window.clearTimeout(startFallbackRef.current);
      startFallbackRef.current = window.setTimeout(() => setStarting(false), 3000);
    });
  };

  /** 收藏星标：和列表共用同一个字段，切换后由 domain 变更事件刷新。 */
  const toggleStar = (): void => {
    setStarError(null);
    void window.goodjob.jobs.update(job.id, { starred: !job.starred }).catch((cause: unknown) => {
      setStarError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next === "resume" ? "resume" : "profile")}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      {/* 面板头：岗位标题 + 关键属性 + 动作。动作是弹窗入口，不改这里的布局。 */}
      <div className="shrink-0 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold">{job.title}</h2>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              更新于 {formatTime(job.updatedAt)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {job.matchReport !== null ? (
              <button
                type="button"
                className="rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                aria-label="查看评分卡"
                onClick={() => setScorecard({ kind: "job", jobId: job.id })}
              >
                <MatchBadge score={job.matchReport.score} belowMin={false} showLabel />
              </button>
            ) : (
              <span className="text-[11px] text-muted-foreground">未评估</span>
            )}
            {/* 收藏星标：与列表右上角是同一个开关，只控制列表置顶。 */}
            <button
              type="button"
              className={cn(
                "grid size-7 place-items-center rounded-md outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/30",
                job.starred ? "text-warning" : "text-muted-foreground/60 hover:text-foreground",
              )}
              aria-label={job.starred ? "取消置顶" : "收藏并置顶"}
              aria-pressed={job.starred}
              title={job.starred ? "取消置顶" : "收藏置顶"}
              onClick={toggleStar}
            >
              <Star className={cn("size-4", job.starred && "fill-current")} />
            </button>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            ref={evaluateButtonRef}
            variant="outline"
            size="sm"
            disabled={evaluateBusy}
            aria-busy={evaluateBusy}
            onClick={evaluate}
          >
            {evaluateBusy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
            {evaluateBusy ? "评估中…" : job.matchReport === null ? "简历评估" : "重新评估"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setInterviewJob(job)}>
            <Users />
            模拟面试
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setScriptJob(job)}>
            <MessageSquareText />
            话术
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setAdvancing(job)}>
            <Send />
            {job.timeline.length === 0 ? "标记投递" : "推进"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setEditing(job)}>
            <Pencil />
            编辑
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setDeleting(job)}
          >
            <Trash2 />
            删除
          </Button>
        </div>
        {evaluateError !== null && (
          <p className="mt-1 text-[11px] leading-relaxed text-destructive" role="alert">
            {evaluateError}
          </p>
        )}
        {starError !== null && (
          <p className="mt-1 text-[11px] leading-relaxed text-destructive" role="alert">
            收藏失败：{starError}
          </p>
        )}
      </div>

      <TabsList className="mx-3 mt-2 shrink-0 self-start">
        <TabsTrigger value="profile">岗位档案</TabsTrigger>
        <TabsTrigger value="resume">定制简历</TabsTrigger>
      </TabsList>

      <TabsContent value="profile" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="grid gap-4">
          <DetailSection title="岗位信息">
            <DetailGrid>
              <DetailItem label="公司">
                {job.companyId === null ? (
                  <span className="text-muted-foreground">未关联公司</span>
                ) : (
                  <button
                    type="button"
                    className={cn(
                      "max-w-full truncate rounded-md text-left underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      company.dangling && "text-destructive",
                    )}
                    onClick={() => host.onOpenCompany(job.companyId!)}
                    title="查看公司详情"
                  >
                    {company.dangling && (
                      <CircleAlert className="mr-0.5 inline size-3 align-[-2px]" />
                    )}
                    {company.name}
                  </button>
                )}
              </DetailItem>
              <DetailItem label="薪资">
                {job.salaryBand === "" ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span>{job.salaryBand}</span>
                )}
              </DetailItem>
              <DetailItem label="工作地点" className="col-span-2">
                {location === "" ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0">{location}</span>
                    {mapHref !== null && <MapLink href={mapHref} />}
                  </span>
                )}
              </DetailItem>
              <DetailItem label="投递状态">
                {job.timeline.length === 0 ? (
                  <span className="text-muted-foreground">未投递</span>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("size-1.5 rounded-full", stageDotClass(stage.index))} />
                    {stage.name}
                    {stage.final && <span title="终态">∎</span>}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {formatTime(stage.at)}
                    </span>
                  </span>
                )}
              </DetailItem>
              <DetailItem label="话术">
                {script === null ? (
                  <span className="text-muted-foreground">未生成</span>
                ) : (
                  <span>
                    {script.modifiedSinceFinal ? "已定稿但有修改" : script.final ? "已定稿" : "草稿"}
                  </span>
                )}
              </DetailItem>
              <DetailItem label="链接">
                {job.url === "" ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <ExternalLink href={job.url} />
                )}
              </DetailItem>
              <DetailItem label="招聘者活跃度">
                {job.hrActive === "" ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span>{job.hrActive}</span>
                )}
              </DetailItem>
            </DetailGrid>
          </DetailSection>

          <GreetingSection job={job} onSaved={view.reload} />

          {job.note !== "" && (
            <DetailSection title="投递备注">
              <p className="text-sm whitespace-pre-wrap">{job.note}</p>
            </DetailSection>
          )}

          {job.offer !== null && (
            <DetailSection title="Offer">
              <div className="grid gap-1 rounded-xl bg-muted/40 p-3 text-sm">
                <span>薪资：{job.offer.salary === "" ? "—" : job.offer.salary}</span>
                <span>期权 / 其他：{job.offer.equity === "" ? "—" : job.offer.equity}</span>
                {job.offer.note !== "" && (
                  <p className="text-xs whitespace-pre-wrap text-muted-foreground">
                    {job.offer.note}
                  </p>
                )}
              </div>
            </DetailSection>
          )}

          {job.timeline.length > 0 && (
            <DetailSection title="投递时间线">
              <ul className="grid gap-1.5">
                {job.timeline.map((entry, index) => (
                  <li
                    key={`${entry.at}-${entry.stage}-${index}`}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
                  >
                    <span
                      className={cn(
                        "size-1.5 shrink-0 self-center rounded-full",
                        stageDotClass(stages.findIndex((item) => item.name === entry.stage)),
                      )}
                    />
                    <span className="font-medium">{entry.stage}</span>
                    <span className="text-muted-foreground tabular-nums">{formatTime(entry.at)}</span>
                    {entry.note !== "" && (
                      <span className="text-muted-foreground">· {entry.note}</span>
                    )}
                  </li>
                ))}
              </ul>
            </DetailSection>
          )}

          <DetailSection title="JD 原文">
            <div className="h-72 overflow-hidden rounded-xl border border-border/60">
              <DocumentPreview markdown={job.jd} emptyText="还没有填 JD。" />
            </div>
          </DetailSection>
        </div>
      </TabsContent>

      <TabsContent value="resume" className="min-h-0 flex-1 px-3 py-3">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {hasTailored ? (
            <Badge variant="secondary" className="text-[10px]">
              已有定制稿
            </Badge>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              还没有定制稿：让 Agent 起草，或直接在这里写
            </span>
          )}
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                requireModel(() =>
                  host.onPromptDraft(hasTailored ? TAILORED_OPTIMIZE_PROMPT : TAILORED_DRAFT_PROMPT),
                )
              }
            >
              {hasTailored ? <Sparkles /> : <Plus />}
              {hasTailored ? "让 Agent 优化" : "让 Agent 起草"}
            </Button>
          </div>
        </div>
        <div className="h-[calc(100%-2.5rem)] overflow-hidden rounded-xl border border-border/60">
          <ResumeEditorCard
            target={{ kind: "tailored", name: job.id }}
            emptyText="还没有定制稿：在左边对话里让 Agent 基于 JD 和主简历起草一份，或直接在这里写。"
            exportFileName={`${job.title}-定制简历`}
          />
        </div>
      </TabsContent>

      <JobEditDialog
        target={editing}
        companies={view.companies}
        onClose={() => setEditing(null)}
        onSaved={view.reload}
      />
      <ScriptDialog
        job={scriptJob}
        onClose={() => setScriptJob(null)}
        onSaved={() => view.reload()}
        onGenerate={() => {
          setScriptJob(null);
          requireModel(() => host.onPromptDraft(SCRIPT_DRAFT_PROMPT));
        }}
      />
      <InterviewStartDialog
        job={interviewJob}
        hasTailored={hasTailored}
        onClose={() => setInterviewJob(null)}
        requireModel={requireModel}
        onOpenJobWorkbench={() => {
          setInterviewJob(null);
          setTab("resume");
          requireModel(() => host.onPromptDraft(TAILORED_DRAFT_PROMPT));
        }}
        onEditJob={() => {
          setInterviewJob(null);
          setEditing(job);
        }}
        onOpenVoiceSettings={host.onOpenVoiceSettings}
        onStarted={host.onOpenInterview}
      />
      <AdvanceDialog
        job={advancing}
        pipeline={view.pipeline}
        stageOf={view.stageOf}
        onClose={() => setAdvancing(null)}
        onSaved={view.reload}
      />
      <DeleteDialog
        open={deleting !== null}
        title={`删除「${deleting?.title ?? ""}」？`}
        description="只删这个岗位及其投递记录；定制简历、话术和模拟面试都会保留，显示为悬空引用。"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting === null) return;
          await window.goodjob.jobs.remove(deleting.id);
          setDeleting(null);
          // 这个面板指向的实体没了：关掉它，回到列表。
          host.onCloseSelf();
        }}
      />
      <ModelGateDialog
        open={gateOpen}
        onClose={() => setGateOpen(false)}
        onOpenSettings={host.onOpenModelSettings}
      />
      <ScorecardDialog target={scorecard} onClose={() => setScorecard(null)} />
    </Tabs>
  );
}
