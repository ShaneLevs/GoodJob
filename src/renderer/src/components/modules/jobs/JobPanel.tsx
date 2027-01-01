import { useEffect, useMemo, useState } from "react";

import {
  CircleAlert,
  FileText,
  History,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  Plus,
  RotateCw,
  Send,
  Sparkles,
  Star,
  Trash2,
  Users,
} from "lucide-react";

import { jobSourceLabel } from "@shared/job-source";
import type { Job } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { useTaskLaunch } from "@/components/shell/use-task-launch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatTime } from "@/lib/format";
import { formatJobLocation, jobMapUrl } from "@/lib/job-location";
import { cn } from "@/lib/utils";

import { ApplicationCopyDialog } from "./ApplicationCopyDialog";
import { ApplicationCopySection } from "./ApplicationCopySection";
import { InterviewStartDialog } from "./InterviewStartDialog";
import { JobEditDialog } from "./JobEditDialog";
import { JobMapDialog } from "./JobMapDialog";
import { MatchBadge } from "./MatchBadge";
import { ScriptDialog } from "./ScriptDialog";
import { StatusHistoryDialog } from "./StatusHistoryDialog";
import { useJobsView } from "./use-jobs-view";
import { FinalStageTag, stageDotClass } from "../shared/table-bits";
import { ModelGateDialog } from "../shared/ModelGateDialog";
import { DeleteDialog } from "../shared/DeleteDialog";
import { ScorecardDialog } from "../shared/ScorecardDialog";
import { ResumeEditorCard } from "../shared/ResumeEditorCard";
import { DetailGrid, DetailItem, DetailSection, ExternalLink, MapLink } from "../shared/detail-bits";

/** 无定制稿时让主 Agent 起草的指令（填进对话输入框，不自动发送）。 */
const TAILORED_DRAFT_PROMPT =
  "请基于主简历的最新定稿基准（先用 resume_versions_list 查最新定稿版本，再用 resume_read({ version }) 读取；还没有定稿时用 resume_read() 读当前稿）和这个岗位的 JD，生成一份定制简历初稿：针对 JD 取舍改写，用 resume_tailored_write 写入。写完简述你做了哪些取舍。";
/** 已有定制稿时只把优化提示词填进输入框。 */
const TAILORED_OPTIMIZE_PROMPT =
  "请先读一遍这个岗位的定制简历（resume_tailored_read），再用 resume_versions_list / resume_read({ version }) 读主简历的最新定稿基准（还没有定稿时读当前稿），对照 JD 找出最该优化的 2–3 处；然后直接改写并用 resume_tailored_write 整体覆写，写完说明这次改了什么。";
/** 无话术时让主 Agent 起草的指令。 */
const SCRIPT_DRAFT_PROMPT =
  "请为这个岗位生成面试话术初稿：先看 JD（workspace_overview）和主简历最新定稿基准（用 resume_versions_list 查版本后 resume_read({ version })；还没有定稿时读当前稿）；按「自我介绍 / 项目深挖 / 反问环节」组织，用 script_write 写入。";

/** 面板与主对话 / 其它面板之间的钩子（父级 App 提供）。 */
export interface PanelHostActions {
  /** 把一段提示词填进主对话输入框（不自动发送）。 */
  onPromptDraft: (text: string) => void;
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
  /** 打开 设置 → 地图与通勤（地图弹窗里没配 Key 的引导入口）。 */
  onOpenMapSettings: () => void;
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
export function JobPanel({
  jobId,
  host,
  interviewRequest,
  onInterviewRequestConsumed,
}: {
  jobId: string;
  host: PanelHostActions;
  /** 从待办「前往面试」按钮跳过来时的一次性请求：自动打开该岗位的模拟面试发起弹窗。 */
  interviewRequest?: { jobId: string; token: number } | null;
  onInterviewRequestConsumed?: (token: number) => void;
}) {
  const view = useJobsView();
  const [tab, setTab] = useState<"profile" | "resume">("profile");
  const [editing, setEditing] = useState<Job | "new" | null>(null);
  const [deleting, setDeleting] = useState<Job | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scriptJob, setScriptJob] = useState<Job | null>(null);
  const [interviewJob, setInterviewJob] = useState<Job | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [scorecard, setScorecard] = useState<{ kind: "job"; jobId: string } | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  /** 收藏置顶失败：如实报错，不假装成功。 */
  const [starError, setStarError] = useState<string | null>(null);
  /** 后台任务注册表里这条岗位真的在跑；起飞反馈与运行中禁用由统一的 launch hook 管。 */
  const evaluating = view.evaluating(jobId) !== null;
  const evaluateTask = useTaskLaunch(evaluating, "匹配度评估");

  const job = useMemo(
    () => (view.jobs === null ? null : (view.jobs.find((item) => item.id === jobId) ?? null)),
    [view.jobs, jobId],
  );

  // 待办里的「前往面试」：等岗位数据加载出来后自动弹出模拟面试发起弹窗，并消费掉请求。
  useEffect(() => {
    if (interviewRequest === undefined || interviewRequest === null) return;
    if (interviewRequest.jobId !== jobId || job === null) return;
    setInterviewJob(job);
    onInterviewRequestConsumed?.(interviewRequest.token);
  }, [interviewRequest, jobId, job, onInterviewRequestConsumed]);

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
  const evaluateBusy = evaluateTask.busy;
  const stages = view.pipeline?.stages ?? [];
  const location = formatJobLocation(job);
  const mapHref = jobMapUrl(job);

  /** 跳过态优先：有预筛跳过标记时（即使有旧报告）只走强制重跑，否则走普通评估。 */
  const forced = job.prefilterSkip !== null;
  const evaluate = (): void => {
    requireModel(() =>
      evaluateTask.launch(() =>
        window.goodjob.tasks.run("job-match", job.id, forced ? { force: true } : undefined),
      ),
    );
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
            ) : job.matchFallback != null ? (
              <button
                type="button"
                className="rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                aria-label="查看纯文本评估"
                onClick={() => setScorecard({ kind: "job", jobId: job.id })}
              >
                <Badge variant="outline" className="gap-1">
                  <FileText className="size-3" />
                  文本报告
                </Badge>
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

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* 只保留一个评估按钮：跳过态优先，点击按当前状态决定是否带 force。 */}
          <ButtonGroup>
            <Button
              ref={evaluateTask.buttonRef}
              variant="outline"
              size="sm"
              disabled={evaluateBusy}
              aria-busy={evaluateBusy}
              title={
                forced ? "忽略求职偏好里的硬筛条件，本次强制调用模型评估" : undefined
              }
              onClick={evaluate}
            >
              {evaluateBusy ? (
                <LoaderCircle className="animate-spin" />
              ) : forced ? (
                <RotateCw />
              ) : (
                <Sparkles />
              )}
              {evaluateBusy
                ? "评估中…"
                : forced
                  ? "强制重跑"
                  : job.matchReport === null && job.matchFallback == null
                    ? "匹配度评估"
                    : "重新评估"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setInterviewJob(job)}>
              <Users />
              模拟面试
            </Button>
          </ButtonGroup>
          <ButtonGroup>
            <Button variant="outline" size="sm" onClick={() => setScriptJob(job)}>
              <MessageSquareText />
              话术
            </Button>
            <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
              <Send />
              状态推进
            </Button>
            <Button variant="outline" size="sm" onClick={() => setEditing(job)}>
              <Pencil />
              编辑
            </Button>
          </ButtonGroup>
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
        {job.prefilterSkip !== null && (
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            上次评估已跳过：{job.prefilterSkip.reason}。点「强制重跑」只在本次忽略这条硬筛，直接调用模型评估，不会修改求职偏好。
          </p>
        )}
        {evaluateTask.error !== null && (
          <p className="mt-1 text-[11px] leading-relaxed text-destructive" role="alert">
            {evaluateTask.error}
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
                {location === "" && mapHref === null ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {location !== "" && <span className="min-w-0">{location}</span>}
                    {mapHref !== null && <MapLink onClick={() => setMapOpen(true)} />}
                  </span>
                )}
              </DetailItem>
              <DetailItem label="投递状态">
                <button
                  type="button"
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md text-left underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  title="查看状态变更记录"
                  onClick={() => setHistoryOpen(true)}
                >
                  {job.timeline.length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <>
                      <span className={cn("size-1.5 shrink-0 rounded-full", stageDotClass(stage.index))} />
                      <span>{stage.name}</span>
                      {stage.final && <FinalStageTag />}
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatTime(stage.at)}
                      </span>
                    </>
                  )}
                  <History className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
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
              <DetailItem label="来源">
                {job.sourcePlatform === "" ? (
                  <span className="text-muted-foreground">手工录入</span>
                ) : (
                  <span>{jobSourceLabel(job.sourcePlatform)}</span>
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

          <ApplicationCopySection job={job} onOpen={() => setCopyOpen(true)} />

          {job.note !== "" && (
            <DetailSection title="投递备注">
              <p className="text-sm whitespace-pre-wrap">{job.note}</p>
            </DetailSection>
          )}

          {job.offer !== null && (
            <DetailSection title="Offer">
              <div className="grid gap-1 rounded-lg bg-muted/40 p-3 text-sm">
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
            <div className="h-[32rem] max-h-[70vh] overflow-hidden rounded-lg border border-border/60">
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
        <div className="h-[calc(100%-2.5rem)] overflow-hidden rounded-lg border border-border/60">
          <ResumeEditorCard
            target={{ kind: "tailored", name: job.id }}
            emptyText="还没有定制稿：在左边对话里让 Agent 基于 JD 和主简历起草一份，或直接在这里写。"
            exportFileName={`${job.title}-定制简历`}
          />
        </div>
      </TabsContent>

      <ApplicationCopyDialog
        job={job}
        open={copyOpen}
        onOpenChange={setCopyOpen}
        onSaved={view.reload}
      />
      {mapOpen && (
        <JobMapDialog
          job={job}
          companyName={company.name}
          open
          onOpenSettings={() => {
            setMapOpen(false);
            host.onOpenMapSettings();
          }}
          onClose={() => setMapOpen(false)}
        />
      )}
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
      <StatusHistoryDialog
        job={historyOpen ? job : null}
        pipeline={view.pipeline}
        onClose={() => setHistoryOpen(false)}
        onSaved={view.reload}
      />
      <DeleteDialog
        open={deleting !== null}
        title={`删除「${deleting?.title ?? ""}」？`}
        description="删除这个岗位、投递记录，以及它专属的定制简历、话术和模拟面试（含面试对话）。操作不可撤销。"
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
