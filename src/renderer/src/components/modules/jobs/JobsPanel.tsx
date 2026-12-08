import { useState } from "react";

import { CircleAlert, Download, LoaderCircle, Plus, Settings2, TrendingUp } from "lucide-react";

import type { Job, JobExportFormat, PipelineConfig } from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { buildFunnel } from "@/lib/funnel";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { JobEditDialog } from "./JobEditDialog";
import { MatchBadge } from "./MatchBadge";
import { OfferCompareDialog } from "./OfferCompareDialog";
import { PipelineDialog } from "./PipelineDialog";
import { ScriptStatusBadge } from "./ScriptDialog";
import { useJobsView } from "./use-jobs-view";
import { cmpNumber, cmpText, cmpTime, stageDotClass, useTableSort } from "../shared/table-bits";

type JobField =
  | "title"
  | "company"
  | "salaryBand"
  | "baseLocation"
  | "match"
  | "script"
  | "stage"
  | "updatedAt";

/**
 * 岗位面板（右栏列表）：两行布局的窄版列表。
 *
 * 右栏只有 420–760px，8 列表格放不下，也不该放：这里只回答「有哪些岗位、
 * 匹配度多少、推进到哪一步」。完整的 JD、时间线、招呼语、投递操作都在
 * `job:<id>` 详情面板里；流水线与 Offer 对比仍是弹层。
 */
export function JobsPanel({ onOpenJob }: { onOpenJob: (jobId: string) => void }) {
  const view = useJobsView();
  const sort = useTableSort<JobField>("updatedAt", "desc");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  /** 导出失败原样说出来（保存对话框取消时 main 返回 null，不报错）。 */
  const [exportError, setExportError] = useState<string | null>(null);

  const { jobs, pipeline, prefs, companyName, evaluating, scriptOf, stageOf } = view;

  /** 导出岗位表：main 起保存对话框；取消时静默返回。 */
  const exportJobs = (format: JobExportFormat): void => {
    setExportError(null);
    void window.goodjob.jobs.export(format).catch((cause: unknown) => {
      setExportError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const rows = (() => {
    if (jobs === null) return null;
    const rank = (doc: ReturnType<typeof scriptOf>): number =>
      doc === null ? 0 : doc.modifiedSinceFinal ? 2 : doc.final ? 3 : 1;
    return [...jobs].sort((a, b) => {
      const asc = sort.direction === "asc";
      switch (sort.sortKey) {
        case "title":
          return asc ? cmpText(a.title, b.title) : cmpText(b.title, a.title);
        case "company": {
          const left = companyName(a.companyId).name;
          const right = companyName(b.companyId).name;
          return asc ? cmpText(left, right) : cmpText(right, left);
        }
        case "salaryBand":
          return asc ? cmpText(a.salaryBand, b.salaryBand) : cmpText(b.salaryBand, a.salaryBand);
        case "baseLocation":
          return asc
            ? cmpText(a.baseLocation, b.baseLocation)
            : cmpText(b.baseLocation, a.baseLocation);
        case "match":
          return cmpNumber(a.matchReport?.score ?? null, b.matchReport?.score ?? null, sort.direction);
        case "script":
          return asc
            ? rank(scriptOf(a.id)) - rank(scriptOf(b.id))
            : rank(scriptOf(b.id)) - rank(scriptOf(a.id));
        case "stage": {
          const left = stageOf(a).index;
          const right = stageOf(b).index;
          return asc ? left - right : right - left;
        }
        default:
          return cmpTime(a.updatedAt, b.updatedAt, sort.direction);
      }
    });
  })();

  const selectedJobs = (jobs ?? []).filter((job) => selected.has(job.id) && job.offer !== null);

  const toggleSelected = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const sortChip = (key: JobField, label: string) => (
    <button
      type="button"
      className={cn(
        "rounded-md px-1.5 py-0.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        sort.sortKey === key ? "text-foreground" : "hover:text-foreground",
      )}
      onClick={() => sort.toggle(key)}
    >
      {label}
      {sort.sortKey === key ? (sort.direction === "asc" ? " ↑" : " ↓") : ""}
    </button>
  );

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* 工具条：计数 + 漏斗 + 流水线 / 导出 / Offer 对比 / 新建。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2">
        {jobs !== null && <span className="text-xs text-muted-foreground">{jobs.length} 个</span>}
        {jobs !== null && jobs.length > 0 && <FunnelLine jobs={jobs} pipeline={pipeline} />}
        <div className="ml-auto flex items-center gap-1">
          {selectedJobs.length >= 2 && (
            <Button variant="outline" size="sm" onClick={() => setCompareOpen(true)}>
              对比 Offer（{selectedJobs.length}）
            </Button>
          )}
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setPipelineOpen(true)}>
            <Settings2 />
            流水线
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-muted-foreground">
                <Download />
                导出
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => exportJobs("json")}>
                导出 JSON（完整快照）
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => exportJobs("csv")}>
                导出 CSV（表格列）
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus />
            新建
          </Button>
        </div>
      </div>

      {view.error !== null && (
        <p className="shrink-0 px-3 py-1.5 text-xs text-destructive">{view.error}</p>
      )}
      {exportError !== null && (
        <p className="shrink-0 px-3 py-1.5 text-xs text-destructive">导出失败：{exportError}</p>
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-border/40 px-3 py-1 text-[11px] text-muted-foreground">
        {sortChip("updatedAt", "最近更新")}
        {sortChip("match", "匹配度")}
        {sortChip("stage", "投递")}
        <span className="ml-auto">{selected.size > 0 ? `已勾 ${selected.size}` : ""}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows === null ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : rows.length === 0 ? (
          <div className="grid h-full place-items-center p-6">
            <Empty className="max-w-xs">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Plus />
                </EmptyMedia>
                <EmptyTitle>还没有岗位</EmptyTitle>
                <EmptyDescription>
                  在左边对话里粘贴 JD 让 Agent 归档，或点上面的「新建」手填。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <ul className="divide-y divide-border/50">
            {rows.map((job) => {
              const company = companyName(job.companyId);
              const task = evaluating(job.id);
              const script = scriptOf(job.id);
              const stage = stageOf(job);
              const belowMin =
                prefs?.scoring.minMatchScore !== null &&
                prefs?.scoring.minMatchScore !== undefined &&
                job.matchReport !== null &&
                job.matchReport.score < prefs.scoring.minMatchScore;
              return (
                <li key={job.id} className="px-3 py-2">
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-start gap-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    onClick={() => onOpenJob(job.id)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{job.title}</span>
                      <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className={cn("truncate", company.dangling && "text-destructive")}>
                          {company.dangling && (
                            <CircleAlert className="mr-0.5 inline size-3 align-[-2px]" />
                          )}
                          {company.name === "" ? "未关联公司" : company.name}
                        </span>
                        {job.salaryBand !== "" && <span>{job.salaryBand}</span>}
                        {job.baseLocation !== "" && <span>{job.baseLocation}</span>}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {task !== null ? (
                        <Badge variant="secondary" className="gap-1" title={task.progress ?? ""}>
                          <LoaderCircle className="animate-spin" />
                          评估中
                        </Badge>
                      ) : job.matchReport !== null ? (
                        <MatchBadge score={job.matchReport.score} belowMin={belowMin} />
                      ) : job.prefilterSkip !== null ? (
                        <span
                          className="text-[11px] text-muted-foreground"
                          title={`${job.prefilterSkip.reason}（可在左栏「求职偏好」页调整）`}
                        >
                          已跳过
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">未评估</span>
                      )}
                    </span>
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                    {job.timeline.length === 0 ? (
                      <span>未投递</span>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <span className={cn("size-1.5 rounded-full", stageDotClass(stage.index))} />
                        {stage.name}
                        {stage.final && <span title="终态">∎</span>}
                      </span>
                    )}
                    {job.offer !== null && (
                      <span>Offer {job.offer.salary === "" ? "已记录" : job.offer.salary}</span>
                    )}
                    {script !== null && <ScriptStatusBadge doc={script} />}
                    <span className="ml-auto tabular-nums">{formatTime(stage.at ?? job.updatedAt)}</span>
                    {job.offer !== null && (
                      <label className="inline-flex cursor-pointer items-center gap-1">
                        <input
                          type="checkbox"
                          className="size-3 accent-[var(--primary)]"
                          checked={selected.has(job.id)}
                          aria-label={`对比「${job.title}」的 Offer`}
                          onChange={() => toggleSelected(job.id)}
                        />
                        对比
                      </label>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <JobEditDialog
        target={creating ? "new" : null}
        companies={view.companies}
        onClose={() => setCreating(false)}
        onSaved={() => view.reload()}
      />
      <PipelineDialog
        open={pipelineOpen}
        config={pipeline}
        onClose={() => setPipelineOpen(false)}
        onSaved={() => view.reload()}
      />
      <OfferCompareDialog
        open={compareOpen}
        selected={selectedJobs}
        companies={view.companies}
        pipeline={pipeline}
        onClose={() => setCompareOpen(false)}
      />
    </div>
  );
}

/** 列表头的漏斗（P6 §9）：由时间线与流水线纯函数派生，没有投递时不显示。 */
function FunnelLine({ jobs, pipeline }: { jobs: Job[]; pipeline: PipelineConfig | null }) {
  const funnel = buildFunnel(jobs, pipeline);
  const applied = funnel.stages.find((stage) => stage.key === "applied")?.count ?? 0;
  if (applied === 0) return null;
  return (
    <span
      className="hidden items-center gap-1 text-[11px] text-muted-foreground xl:inline-flex"
      title="由投递时间线派生：有回复 = 投递之后又推进过阶段"
    >
      <TrendingUp className="size-3" />
      {funnel.stages
        .filter((stage) => stage.key !== "created")
        .map((stage) => `${stage.label} ${stage.count}`)
        .join(" · ")}
    </span>
  );
}
