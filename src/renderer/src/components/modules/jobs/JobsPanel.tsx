import { useMemo, useState } from "react";

import {
  CircleAlert,
  Download,
  FileText,
  History,
  LoaderCircle,
  Plus,
  Settings2,
  Star,
  TrendingUp,
} from "lucide-react";

import { JOB_SOURCE_OPTIONS, jobSourceLabel, normalizeJobSource } from "@shared/job-source";
import {
  defaultJobsPanelFilter,
  type Company,
  type Job,
  type JobsPanelFilter,
  type PipelineConfig,
} from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { buildFunnel } from "@/lib/funnel";
import { formatTime } from "@/lib/format";
import { formatJobLocation } from "@/lib/job-location";
import { cn } from "@/lib/utils";

import { ClearFilters, FilterSearch, FilterSelect } from "../shared/filter-bits";
import { useRestoredListScroll } from "../shared/list-scroll";
import {
  ACTIVITY_OPTIONS,
  buildCityOptions,
  buildFilterOptions,
  cityOf,
  FILTER_ALL,
  FILTER_EMPTY,
  matchesActivity,
  type FilterOption,
} from "../shared/list-filters";
import { JobEditDialog } from "./JobEditDialog";
import { MatchBadge } from "./MatchBadge";
import { OfferCompareDialog } from "./OfferCompareDialog";
import { PipelineDialog } from "./PipelineDialog";
import { ScriptStatusBadge } from "./ScriptDialog";
import { StatusHistoryDialog } from "./StatusHistoryDialog";
import { useJobsView } from "./use-jobs-view";
import { cmpNumber, cmpText, cmpTime, FinalStageTag, stageDotClass, useTableSort } from "../shared/table-bits";

type JobField =
  | "title"
  | "company"
  | "salaryBand"
  | "baseLocation"
  | "match"
  | "script"
  | "stage"
  | "updatedAt";

const STATUS_OPTIONS = [
  { value: FILTER_ALL, label: "状态：全部" },
  { value: "unapplied", label: "状态：未投递" },
  { value: "applied", label: "状态：已投递" },
  { value: "offer", label: "状态：已有 Offer" },
  { value: "unscored", label: "状态：未评估" },
  { value: "scored", label: "状态：已评估" },
  { value: "skipped", label: "状态：已跳过" },
];

/**
 * 岗位面板（右栏列表）：两行布局的窄版列表。
 *
 * 右栏只有 420–760px，8 列表格放不下，也不该放：这里只回答「有哪些岗位、
 * 匹配度多少、推进到哪一步」。完整的 JD、时间线、投递文案（招呼语 / 自我介绍）、投递操作都在
 * `job:<id>` 详情面板里；流水线与 Offer 对比仍是弹层。
 */
export function JobsPanel({
  filter,
  onFilterChange,
  onOpenJob,
  onOpenCompany,
}: {
  filter: JobsPanelFilter;
  onFilterChange: (next: JobsPanelFilter) => void;
  onOpenJob: (jobId: string) => void;
  onOpenCompany: (companyId: string) => void;
}) {
  const view = useJobsView();
  const sort = useTableSort<JobField>("updatedAt", "desc", "jobs");
  const scroll = useRestoredListScroll("jobs", view.jobs !== null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [historyJobId, setHistoryJobId] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  /** 导出失败原样说出来（保存对话框取消时 main 返回 null，不报错）。 */
  const [exportError, setExportError] = useState<string | null>(null);
  /** 收藏置顶失败（写入被拒时不能说成成功）。 */
  const [starError, setStarError] = useState<string | null>(null);
  // 列表筛选（渲染层内存过滤）：搜索 + 城市 + 活跃度 + 公司规模 + 进度状态。
  // 条件住在 App 里：切页签、收起右栏不丢，Agent 也能通过 panel_filter 改。
  const { query, city: cityFilter, source: sourceFilter, activity: activityFilter } = filter;
  const { companyScale: companyScaleFilter, status: statusFilter } = filter;

  const patchFilter = (patch: Partial<JobsPanelFilter>): void => {
    onFilterChange({ ...filter, ...patch });
  };

  const { jobs, pipeline, prefs, companyName, evaluating, scriptOf, stageOf } = view;

  const companyOf = (job: Job): Company | null =>
    job.companyId === null
      ? null
      : (view.companies.find((company) => company.id === job.companyId) ?? null);

  const cityOptions = useMemo(
    () => buildCityOptions((jobs ?? []).map((job) => job.baseLocation)),
    [jobs],
  );
  const sourceOptions = useMemo<FilterOption[]>(() => {
    const seen = new Set<string>();
    for (const job of jobs ?? []) {
      const key = normalizeJobSource(job.sourcePlatform);
      seen.add(key === "" ? FILTER_EMPTY : key);
    }
    const options: FilterOption[] = [{ value: FILTER_ALL, label: "来源：全部" }];
    for (const option of JOB_SOURCE_OPTIONS) {
      if (seen.has(option.value)) {
        options.push({ value: option.value, label: `来源：${option.label}` });
      }
    }
    for (const value of seen) {
      if (value === FILTER_EMPTY || JOB_SOURCE_OPTIONS.some((option) => option.value === value)) {
        continue;
      }
      options.push({ value, label: `来源：${jobSourceLabel(value)}` });
    }
    if (seen.has(FILTER_EMPTY)) {
      options.push({ value: FILTER_EMPTY, label: "来源：手工录入" });
    }
    return options;
  }, [jobs]);

  const companyScaleOptions = useMemo(
    () =>
      buildFilterOptions(
        (jobs ?? []).map((job) => companyOf(job)?.scale ?? ""),
        "公司规模：全部",
        "规模",
      ),
    // companyOf 依赖 view.companies；这里用它的字段也就是整个 companies 列表。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [jobs, view.companies],
  );

  const hasFilters =
    query.trim() !== "" ||
    cityFilter !== FILTER_ALL ||
    sourceFilter !== FILTER_ALL ||
    activityFilter !== FILTER_ALL ||
    companyScaleFilter !== FILTER_ALL ||
    statusFilter !== FILTER_ALL;

  const clearFilters = (): void => {
    onFilterChange(defaultJobsPanelFilter());
  };

  /** 导出岗位表：固定 Excel，只导出列表里当前看到的行（筛选 / 排序后的顺序）。 */
  const exportJobs = (): void => {
    if (rows === null || rows.length === 0) return;
    setExportError(null);
    void window.goodjob.jobs.export(rows.map((job) => job.id)).catch((cause: unknown) => {
      setExportError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  /** 收藏星标：只切换 starred，列表靠 domain 变更事件自动刷新。 */
  const toggleStar = (job: Job): void => {
    setStarError(null);
    void window.goodjob.jobs.update(job.id, { starred: !job.starred }).catch((cause: unknown) => {
      setStarError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const rows = (() => {
    if (jobs === null) return null;
    const rank = (doc: ReturnType<typeof scriptOf>): number =>
      doc === null ? 0 : doc.modifiedSinceFinal ? 2 : doc.final ? 3 : 1;
    const needle = query.trim().toLowerCase();
    const filtered = jobs.filter((job) => {
      const company = companyOf(job);
      if (cityFilter !== FILTER_ALL) {
        const city = cityOf(job.baseLocation);
        if (cityFilter === FILTER_EMPTY) {
          if (city !== "") return false;
        } else if (city !== cityFilter) {
          return false;
        }
      }
      if (sourceFilter !== FILTER_ALL) {
        const source = normalizeJobSource(job.sourcePlatform);
        if (sourceFilter === FILTER_EMPTY) {
          if (source !== "") return false;
        } else if (source !== sourceFilter) {
          return false;
        }
      }
      if (!matchesActivity(job.hrActive, activityFilter)) return false;
      if (companyScaleFilter !== FILTER_ALL) {
        const scale = company?.scale.trim() ?? "";
        if (companyScaleFilter === FILTER_EMPTY) {
          if (scale !== "") return false;
        } else if (scale !== companyScaleFilter) {
          return false;
        }
      }
      switch (statusFilter) {
        case "unapplied":
          if (job.timeline.length !== 0) return false;
          break;
        case "applied":
          if (job.timeline.length === 0) return false;
          break;
        case "offer":
          if (job.offer === null) return false;
          break;
        case "skipped":
          if (job.prefilterSkip === null) return false;
          break;
        case "unscored":
          if (job.matchReport !== null || job.prefilterSkip !== null) return false;
          break;
        case "scored":
          if (job.matchReport === null) return false;
          break;
        default:
          break;
      }
      if (needle === "") return true;
      const haystack = [
        job.title,
        company?.name ?? "",
        job.baseLocation,
        job.salaryBand,
        job.hrActive,
        jobSourceLabel(job.sourcePlatform),
        job.note,
        job.jd,
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(needle);
    });
    return [...filtered].sort((a, b) => {
      // 收藏星标 = 置顶：高于任何排序字段（升序降序都一样），组内再按当前排序字段排。
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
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
          // 空时间线 / 不在流水线里的阶段没有序号（-1）：升序降序都排到最后。
          const left = stageOf(a).index;
          const right = stageOf(b).index;
          const leftUnset = left < 0;
          const rightUnset = right < 0;
          if (leftUnset !== rightUnset) return leftUnset ? 1 : -1;
          if (leftUnset) return 0;
          return asc ? left - right : right - left;
        }
        default:
          return cmpTime(a.updatedAt, b.updatedAt, sort.direction);
      }
    });
  })();

  // 勾选只在当前筛选出来的行里生效：筛选把某些岗位藏起来后，「对比 Offer」与
  // 「已勾 N」不能还算上看不见的那些，否则弹层里会冒出用户没在列表里看到的岗位。
  const selectedJobs = (rows ?? []).filter((job) => selected.has(job.id) && job.offer !== null);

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
        {jobs !== null && (
          <span className="text-xs text-muted-foreground">
            {hasFilters && rows !== null ? `${rows.length} / ${jobs.length} 个` : `${jobs.length} 个`}
          </span>
        )}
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
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={rows === null || rows.length === 0}
            title="导出为 Excel（只包含列表里当前看到的岗位）"
            onClick={exportJobs}
          >
            <Download />
            导出
          </Button>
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
      {starError !== null && (
        <p className="shrink-0 px-3 py-1.5 text-xs text-destructive">收藏失败：{starError}</p>
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-border/40 px-3 py-1 text-[11px] text-muted-foreground">
        {sortChip("updatedAt", "最近更新")}
        {sortChip("match", "匹配度")}
        {sortChip("stage", "状态")}
        <span className="ml-auto">{selectedJobs.length > 0 ? `已勾 ${selectedJobs.length}` : ""}</span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/40 px-2 py-1.5">
        <FilterSearch
          value={query}
          onChange={(next) => patchFilter({ query: next })}
          placeholder="搜岗位 / 公司 / JD"
        />
        <FilterSelect
          value={cityFilter}
          options={cityOptions}
          onChange={(next) => patchFilter({ city: next })}
          ariaLabel="按城市筛选"
        />
        <FilterSelect
          value={sourceFilter}
          options={sourceOptions}
          onChange={(next) => patchFilter({ source: next })}
          ariaLabel="按岗位来源筛选"
        />
        <FilterSelect
          value={activityFilter}
          options={ACTIVITY_OPTIONS}
          onChange={(next) => patchFilter({ activity: next })}
          ariaLabel="按招聘者活跃度筛选"
        />
        <FilterSelect
          value={companyScaleFilter}
          options={companyScaleOptions}
          onChange={(next) => patchFilter({ companyScale: next })}
          ariaLabel="按公司规模筛选"
        />
        <FilterSelect
          value={statusFilter}
          options={STATUS_OPTIONS}
          onChange={(next) =>
            patchFilter({ status: next as JobsPanelFilter["status"] })
          }
          ariaLabel="按进度筛选"
        />
        {hasFilters && <ClearFilters onClear={clearFilters} />}
      </div>

      <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {rows === null ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : rows.length === 0 ? (
          jobs !== null && jobs.length > 0 && hasFilters ? (
            <div className="grid h-full place-items-center p-6 text-center">
              <div className="grid gap-2">
                <p className="text-sm text-muted-foreground">没有符合筛选条件的岗位。</p>
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  清除筛选
                </Button>
              </div>
            </div>
          ) : (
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
          )
        ) : (
          <ul className="divide-y divide-border/50">
            {rows.map((job) => {
              const company = companyName(job.companyId);
              const task = evaluating(job.id);
              const script = scriptOf(job.id);
              const stage = stageOf(job);
              const hasTailored = view.tailoredKeys.has(job.id);
              const belowMin =
                prefs?.scoring.minMatchScore !== null &&
                prefs?.scoring.minMatchScore !== undefined &&
                job.matchReport !== null &&
                job.matchReport.score < prefs.scoring.minMatchScore;
              return (
                <li
                  key={job.id}
                  className="group cursor-pointer px-3 py-2 transition-colors hover:bg-foreground/[0.05]"
                  onClick={() => onOpenJob(job.id)}
                >
                  <div className="flex w-full min-w-0 items-start gap-2">
                    <span className="min-w-0 flex-1">
                      <button
                        type="button"
                        className="block max-w-full truncate rounded-md text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenJob(job.id);
                        }}
                      >
                        {job.title}
                      </button>
                      <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                        {job.companyId === null ? (
                          <span>未关联公司</span>
                        ) : (
                          <button
                            type="button"
                            className={cn(
                              "max-w-44 truncate rounded-md text-left underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30",
                              company.dangling && "text-destructive",
                            )}
                            title="查看公司详情"
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenCompany(job.companyId!);
                            }}
                          >
                            {company.dangling && (
                              <CircleAlert className="mr-0.5 inline size-3 align-[-2px]" />
                            )}
                            {company.name}
                          </button>
                        )}
                        {job.salaryBand !== "" && <span>{job.salaryBand}</span>}
                        {formatJobLocation(job) !== "" && (
                          <span
                            className="max-w-56 truncate"
                            title={formatJobLocation(job)}
                          >
                            {formatJobLocation(job)}
                          </span>
                        )}
                        {job.hrActive !== "" && <span>{job.hrActive}</span>}
                        {job.sourcePlatform !== "" && <span>{jobSourceLabel(job.sourcePlatform)}</span>}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      {task !== null ? (
                        <Badge variant="secondary" className="gap-1" title={task.progress ?? ""}>
                          <LoaderCircle className="animate-spin" />
                          评估中
                        </Badge>
                      ) : job.matchReport !== null ? (
                        <MatchBadge
                          score={job.matchReport.score}
                          belowMin={belowMin}
                          showLabel
                        />
                      ) : job.matchFallback != null ? (
                        <Badge
                          variant="outline"
                          className="gap-1 text-[11px]"
                          title="纯文本评估（未生成匹配度分数，点开岗位详情查看）"
                        >
                          <FileText className="size-3" />
                          文本报告
                        </Badge>
                      ) : job.prefilterSkip !== null ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="cursor-help rounded-md text-[11px] text-muted-foreground underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30">
                              已跳过
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="left" className="max-w-64 text-xs leading-relaxed">
                            {job.prefilterSkip.reason}
                            <span className="mt-1 block text-muted-foreground">
                              可在左栏「求职偏好」页调整，或在岗位详情点「强制重跑」忽略硬筛
                            </span>
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">未评估</span>
                      )}
                      {/* 收藏星标：列表右上角，点它只切换置顶，不打开详情。 */}
                      <button
                        type="button"
                        className={cn(
                          "grid size-6 place-items-center rounded-md outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/30",
                          job.starred ? "text-warning" : "text-muted-foreground/60 hover:text-foreground",
                        )}
                        aria-label={job.starred ? `取消置顶「${job.title}」` : `收藏并置顶「${job.title}」`}
                        aria-pressed={job.starred}
                        title={job.starred ? "取消置顶" : "收藏置顶"}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleStar(job);
                        }}
                      >
                        <Star className={cn("size-4", job.starred && "fill-current")} />
                      </button>
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
                      title="查看状态变更记录"
                      onClick={(event) => {
                        event.stopPropagation();
                        setHistoryJobId(job.id);
                      }}
                    >
                      {job.timeline.length > 0 && (
                        <>
                          <span
                            className={cn("size-1.5 rounded-full", stageDotClass(stage.index))}
                          />
                          <span>{stage.name}</span>
                          {stage.final && <FinalStageTag />}
                        </>
                      )}
                      <History className="size-3" />
                    </button>
                    {job.offer !== null && (
                      <span>Offer {job.offer.salary === "" ? "已记录" : job.offer.salary}</span>
                    )}
                    <Badge
                      variant={hasTailored ? "secondary" : "outline"}
                      className="text-[10px] font-normal"
                    >
                      定制简历：{hasTailored ? "已有" : "未定制"}
                    </Badge>
                    {script === null ? (
                      <Badge variant="outline" className="text-[10px] font-normal">
                        话术：未生成
                      </Badge>
                    ) : (
                      <ScriptStatusBadge doc={script} showLabel className="text-[10px]" />
                    )}
                    <span className="ml-auto tabular-nums">{formatTime(stage.at ?? job.updatedAt)}</span>
                    {job.offer !== null && (
                      <label
                        className="inline-flex cursor-pointer items-center gap-1"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <Checkbox
                          checked={selected.has(job.id)}
                          onCheckedChange={() => toggleSelected(job.id)}
                          aria-label={`对比「${job.title}」的 Offer`}
                          // registry 默认把点击热区外扩 12/8px；这一行很挤，收成 4px。
                          className="after:-inset-1"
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
      <StatusHistoryDialog
        job={historyJobId === null ? null : (jobs?.find((job) => job.id === historyJobId) ?? null)}
        pipeline={pipeline}
        onClose={() => setHistoryJobId(null)}
        onSaved={view.reload}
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

/** 列表头的漏斗（P6 §9）：按流水线阶段分组与顺序累计，没有进入流水线的岗位时不显示。 */
function FunnelLine({ jobs, pipeline }: { jobs: Job[]; pipeline: PipelineConfig | null }) {
  const rows = buildFunnel(jobs, pipeline).stages.filter(
    (stage) => stage.key !== "created" && stage.count > 0,
  );
  if (rows.length === 0) return null;
  return (
    <span
      className="hidden items-center gap-1 text-[11px] text-muted-foreground xl:inline-flex"
      title="按流水线阶段顺序累计：非终态按到达的最靠后阶段计，终态按实际到达计"
    >
      <TrendingUp className="size-3" />
      {rows.map((stage) => `${stage.label} ${stage.count}`).join(" · ")}
    </span>
  );
}
