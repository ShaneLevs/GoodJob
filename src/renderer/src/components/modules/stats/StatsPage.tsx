import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ChartBar, CircleAlert, LoaderCircle, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  buildDashboardStats,
  rangeLabel,
  STATS_RANGES,
  type ActivityStats,
  type DashboardInput,
  type DashboardStats,
  type RankedCount,
  type StatsRange,
} from "@/lib/dashboard-stats";
import {
  formatCompactTokenCount,
  formatPercent,
  formatTokenCount,
  localDateKey,
} from "@/lib/usage-stats";
import { cn } from "@/lib/utils";

import { cityOf } from "../shared/list-filters";
import { useModuleActive } from "../shared/module-page";
import { useDomainChange } from "../shared/use-domain-change";

const USAGE_CHART_CONFIG = {
  total: { label: "Token 总量", color: "var(--primary)" },
} satisfies ChartConfig;

const INTERVIEW_CHART_CONFIG = {
  score: { label: "综合参考分", color: "var(--primary)" },
} satisfies ChartConfig;

const REFRESH_DEBOUNCE_MS = 400;

/**
 * 「求职面板」模块页：当前工作空间的可视化仪表盘。
 *
 * 数据全部来自现有 store / IPC，在渲染层用 `lib/dashboard-stats.ts` 的纯函数聚合：
 * 求职漏斗与阶段分布、匹配度与材料覆盖、模拟面试复盘与趋势、岗位来源、公司调研、
 * 面试语料库、活动热力图、Token 用量与简历产出。
 *
 * 时间范围只影响随时间变化的部分（活动 / 用量 / 综合分趋势 / 范围内新增数），
 * 结构性统计按当前工作空间全量计算；页面常驻，切回本页时自动重读一次。
 */
export function StatsPage() {
  const [range, setRange] = useState<StatsRange>("30d");
  const [input, setInput] = useState<DashboardInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const moduleActive = useModuleActive();
  const activeRef = useRef(moduleActive);
  activeRef.current = moduleActive;

  const load = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const next = await fetchDashboardInput();
      setInput(next);
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  // 挂载 + 每次切回本页都重读：Agent 可能刚在对话里改了岗位 / 简历 / 公司。
  useEffect(() => {
    if (!moduleActive) return;
    void load();
  }, [moduleActive, load]);

  // 领域集合写入（Agent 工具或界面操作）后防抖重读。
  useDomainChange(["jobs", "companies", "interviews", "job-search", "corpus"], () => {
    void load();
  });

  // 简历文件变化：只在本页可见时轻量重读。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (!activeRef.current) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, REFRESH_DEBOUNCE_MS);
    };
    const offResume = window.goodjob.resume.onFileChanged(schedule);
    return () => {
      if (timer !== null) clearTimeout(timer);
      offResume();
    };
  }, [load]);

  const today = localDateKey(new Date());
  const stats = useMemo(
    () => (input === null ? null : buildDashboardStats(input, range, today, cityOf)),
    [input, range, today],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <header className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border/60 px-6 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-medium">求职面板</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            当前工作空间的求职进展、材料质量、面试复盘、公司调研与模型用量。时间范围只影响活动 /
            用量 / 综合分趋势与新增数，其余指标按当前工作空间全量计算。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div
            role="group"
            aria-label="统计时间范围"
            className="flex items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
          >
            {STATS_RANGES.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={range === item.key}
                onClick={() => setRange(item.key)}
                className={cn(
                  "rounded-md px-2 py-1 text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  range === item.key
                    ? "bg-card font-medium text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={busy}>
            {busy ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
            刷新
          </Button>
        </div>
      </header>

      {error !== null && (
        <div className="mx-6 mt-3 flex shrink-0 items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 sm:pt-5">
        {stats === null || input === null ? (
          <div className="grid h-full place-items-center text-xs text-muted-foreground">
            {busy || error === null ? (
              <span className="inline-flex items-center gap-2">
                <LoaderCircle className="size-4 animate-spin" />
                正在加载统计数据…
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <ChartBar className="size-4" />
                暂时没有可展示的统计。
              </span>
            )}
          </div>
        ) : (
          <TooltipProvider delayDuration={80}>
            <DashboardContent input={input} stats={stats} range={range} />
          </TooltipProvider>
        )}
      </div>
    </div>
  );
}

async function fetchDashboardInput(): Promise<DashboardInput> {
  const workspace = await window.goodjob.workspace.get();
  const workspaceId = workspace.currentId;
  const [
    jobs,
    companies,
    interviews,
    corpus,
    pipeline,
    activityDays,
    usage,
    resumeState,
    tailored,
  ] = await Promise.all([
    window.goodjob.jobs.list(),
    window.goodjob.companies.list(),
    window.goodjob.interviews.list(),
    window.goodjob.corpus.list(),
    window.goodjob.pipeline.get(),
    window.goodjob.activity.days(),
    window.goodjob.usageStats.get(workspaceId),
    window.goodjob.resume.list(),
    window.goodjob.resume.listTailored(),
  ]);

  const integrityScore = await loadIntegrityScore(resumeState.currentId);

  return {
    jobs,
    companies,
    interviews,
    corpus,
    pipeline,
    activityDays,
    usage,
    tailoredCount: tailored.length,
    integrityScore,
  };
}

async function loadIntegrityScore(resumeId: string | null): Promise<number | null> {
  if (resumeId === null) return null;
  try {
    const reports = await window.goodjob.resume.integrityReports(resumeId);
    const latest = [...reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return latest?.score ?? null;
  } catch {
    return null;
  }
}

function messageOf(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw
    .replace(/^Error invoking remote method .[^.]*.:\s*/, "")
    .replace(/^Error:\s*/, "")
    .trim();
}

// —— 页面内容 ——

function DashboardContent({
  input,
  stats,
  range,
}: {
  input: DashboardInput;
  stats: DashboardStats;
  range: StatsRange;
}) {
  const funnelStages = stats.funnel.funnel.stages;
  const stageByKey = (key: string) => funnelStages.find((stage) => stage.key === key);
  const rangeText = rangeLabel(range);
  const jobs = input.jobs;

  const metrics: { label: string; value: string; hint: string }[] = [
    {
      label: "岗位总数",
      value: String(jobs.length),
      hint: range === "all" ? "当前全部岗位" : `${rangeText}新增 ${stats.newInRange.jobs}`,
    },
    {
      label: "已投递",
      value: String(stageByKey("applied")?.count ?? 0),
      hint: `投递率 ${ratioText(stats.funnel.appliedRate)}`,
    },
    {
      label: "面试",
      value: String(stageByKey("interview")?.count ?? 0),
      hint: `有回复后转化 ${ratioText(stageByKey("interview")?.rate ?? null)}`,
    },
    {
      label: "Offer",
      value: String(stageByKey("offer")?.count ?? 0),
      hint: `面试后转化 ${ratioText(stageByKey("offer")?.rate ?? null)}`,
    },
    {
      label: "模拟面试",
      value: String(stats.interviews.total),
      hint: `已结束 ${stats.interviews.finished} · 复盘完成 ${stats.interviews.reviewReady}`,
    },
    {
      label: "语料卡片",
      value: String(stats.corpus.total),
      hint: `已回答 ${formatPercent(stats.corpus.answeredRate)}`,
    },
    {
      label: "公司档案",
      value: String(stats.companies.total),
      hint: `已写调研 ${stats.companies.researched}`,
    },
    {
      label: "定制简历",
      value: String(stats.resumes.tailoredCount),
      hint:
        stats.resumes.integrityScore === null
          ? "主简历完整性未评测"
          : `主简历完整性 ${stats.resumes.integrityScore}/100`,
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4 pb-2">
      <Card className="min-w-0">
        <CardContent className="grid min-w-0 grid-cols-2 gap-4 sm:grid-cols-4">
          {metrics.map((metric) => (
            <div key={metric.label} className="flex min-w-0 flex-col gap-1">
              <span className="text-xs text-muted-foreground">{metric.label}</span>
              <span className="truncate text-xl font-semibold tracking-tight tabular-nums">
                {metric.value}
              </span>
              <span className="truncate text-[11px] text-muted-foreground" title={metric.hint}>
                {metric.hint}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* CSS 多列瀑布流（与面试语料库同款）：卡片等宽、高度自然、不拆列、不按行对齐。 */}
      <div className="columns-1 gap-4 xl:columns-2" data-testid="stats-masonry">
        <FunnelCard stats={stats} totalJobs={jobs.length} />
        <StageCard stats={stats} />

        <MatchScoreCard stats={stats} />
        <MaterialsCard stats={stats} totalJobs={jobs.length} />

        <InterviewReviewCard stats={stats} />
        <InterviewTrendCard stats={stats} range={range} />

        <JobProfileCard stats={stats} totalJobs={jobs.length} />
        <CompanyCard stats={stats} />

        <CorpusCard stats={stats} />
        <ResumesCard stats={stats} />

        <ActivityCard stats={stats} range={range} />
        <UsageCard stats={stats} range={range} />
      </div>
    </div>
  );
}

function Panel({
  title,
  description,
  className,
  children,
}: {
  title: string;
  description?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mb-4 min-w-0 break-inside-avoid", className)}>
      <Card size="sm" className="min-w-0">
        <CardHeader className="gap-1">
          <CardTitle className="text-sm">{title}</CardTitle>
          {description !== undefined && (
            <CardDescription className="text-xs leading-relaxed">{description}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="min-w-0">{children}</CardContent>
      </Card>
    </div>
  );
}

function RatioStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="truncate text-lg font-semibold tracking-tight tabular-nums">{value}</span>
      {hint !== undefined && (
        <span className="truncate text-[11px] text-muted-foreground" title={hint}>
          {hint}
        </span>
      )}
    </div>
  );
}

function FunnelCard({ stats, totalJobs }: { stats: DashboardStats; totalJobs: number }) {
  const rows = stats.funnel.funnel.stages;
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <Panel
      title="求职漏斗"
      description="已建档 → 已投递 → 有回复 → 面试 → Offer；阶段名可改，按时间线位置派生，不加持久化字段。"
    >
      {totalJobs === 0 ? (
        <EmptyHint text="还没有岗位，先在对话里或岗位面板里建档。" />
      ) : (
        <div className="flex flex-col gap-2.5">
          {rows.map((row, index) => (
            <div key={row.key} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate text-foreground/80">{row.label}</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                  {row.count} 个
                  {index > 0 && row.rate !== null && (
                    <span className="ml-1.5 text-[11px]">
                      转化 {formatPercent(row.rate)}
                    </span>
                  )}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary/70"
                  style={{ width: `${(row.count / max) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function StageCard({ stats }: { stats: DashboardStats }) {
  const rows = stats.stageDistribution;
  const hasJobs = rows.some((row) => row.count > 0);
  return (
    <Panel
      title="当前阶段分布"
      description="每个岗位按时间线最后一条归到当前阶段；空时间线记为未投递。"
    >
      {!hasJobs ? (
        <EmptyHint text="还没有岗位阶段数据。" />
      ) : (
        <BarList
          items={rows.map((row) => ({
            label: row.name,
            count: row.count,
            right: `${row.count} 个`,
            title: row.final ? `${row.name}（终态）` : row.name,
            muted: row.count === 0,
          }))}
        />
      )}
    </Panel>
  );
}

function MatchScoreCard({ stats }: { stats: DashboardStats }) {
  const match = stats.match;
  const max = Math.max(1, match.evaluated);
  return (
    <Panel title="匹配度分布" description="有匹配度报告的岗位按分数分段；平均分与报告数量见顶部。">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <RatioStat
            label="平均匹配分"
            value={match.averageScore === null ? "—" : `${match.averageScore}`}
            hint={`${match.evaluated} 份报告`}
          />
          <RatioStat
            label="最高档（80+）"
            value={`${match.buckets[3]?.count ?? 0} 个`}
            hint={`占已评估 ${formatPercent(match.buckets[3]?.percent ?? 0)}`}
          />
        </div>
        {match.evaluated === 0 ? (
          <EmptyHint text="还没有岗位匹配度报告，可在岗位列表里发起评估。" />
        ) : (
          <BarList
            items={match.buckets.map((bucket) => ({
              label: `${bucket.label} 分`,
              count: bucket.count,
              right: `${bucket.count} 个 · ${formatPercent(bucket.percent)}`,
              muted: bucket.count === 0,
            }))}
            maxOverride={max}
          />
        )}
      </div>
    </Panel>
  );
}

function MaterialsCard({ stats, totalJobs }: { stats: DashboardStats; totalJobs: number }) {
  const match = stats.match;
  const coverage = [
    { label: "已评估匹配度", value: match.evaluated },
    { label: "招呼语已生成", value: match.greetingGenerated },
    { label: "招呼语已确认", value: match.greetingConfirmed },
    { label: "自我介绍已生成", value: match.selfIntroGenerated },
    { label: "自我介绍已确认", value: match.selfIntroConfirmed },
  ];
  return (
    <Panel
      title="投递材料覆盖"
      description="按当前全部岗位计算：匹配度报告、招呼语与自我介绍的生成 / 确认比例，以及预筛跳过原因。"
    >
      <div className="flex flex-col gap-4">
        {totalJobs === 0 ? (
          <EmptyHint text="还没有岗位，暂无覆盖数据。" />
        ) : (
          <div className="flex flex-col gap-3">
            {coverage.map((item) => (
              <CoverageRow
                key={item.label}
                label={item.label}
                count={item.value}
                total={totalJobs}
              />
            ))}
          </div>
        )}
        <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium">预筛跳过原因</span>
            <span className="text-[11px] text-muted-foreground">
              跳过 {match.prefilterSkipped} 个 · 未处理 {match.unassessed} 个
            </span>
          </div>
          {match.skipReasons.length === 0 ? (
            <p className="text-xs text-muted-foreground">没有被硬筛条件拦下的岗位。</p>
          ) : (
            <BarList
              items={match.skipReasons.map((reason) => ({
                label: reason.label,
                count: reason.count,
                right: `${reason.count} 个`,
              }))}
            />
          )}
        </div>
      </div>
    </Panel>
  );
}

function InterviewReviewCard({ stats }: { stats: DashboardStats }) {
  const review = stats.interviews;
  const verdictTotal = review.verdicts.strong + review.verdicts.mixed + review.verdicts.weak;
  return (
    <Panel
      title="模拟面试复盘"
      description="综合参考分、四维平均分与逐题表现分布；只统计已生成的结构化复盘，旧记录未考察到的维度不计入均分。"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <RatioStat
            label="平均综合分"
            value={review.averageScore === null ? "—" : `${review.averageScore}`}
            hint="满分 100"
          />
          <RatioStat
            label="场次"
            value={`${review.total}`}
            hint={`文本 ${review.text} · 语音 ${review.voice}`}
          />
          <RatioStat
            label="复盘状态"
            value={`${review.reviewReady} 完成`}
            hint={`生成中 ${review.reviewGenerating} · 失败 ${review.reviewFailed}`}
          />
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium">四维平均分</span>
          {review.dimensions.every((dim) => dim.average === null) ? (
            <p className="text-xs text-muted-foreground">还没有带四维分数的复盘。</p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {review.dimensions.map((dim) => (
                <div key={dim.id} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-foreground/80">{dim.name}</span>
                    <span className="whitespace-nowrap tabular-nums text-muted-foreground">
                      {dim.average === null ? "—" : `${dim.average} / 100`}
                      {dim.count > 0 && (
                        <span className="ml-1.5 text-[11px]">（{dim.count} 场）</span>
                      )}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary/70"
                      style={{ width: `${dim.average ?? 0}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium">逐题表现分布</span>
            <span className="text-[11px] text-muted-foreground">{verdictTotal} 题</span>
          </div>
          {verdictTotal === 0 ? (
            <p className="text-xs text-muted-foreground">
              还没有逐题复盘记录；结构化复盘生成后，这里会统计已复盘题目中表现突出 / 一般 / 待提升的比例。
            </p>
          ) : (
            <>
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-emerald-500"
                  style={{ width: `${(review.verdicts.strong / verdictTotal) * 100}%` }}
                  title={`表现突出 ${review.verdicts.strong}`}
                />
                <div
                  className="h-full bg-amber-500"
                  style={{ width: `${(review.verdicts.mixed / verdictTotal) * 100}%` }}
                  title={`表现一般 ${review.verdicts.mixed}`}
                />
                <div
                  className="h-full bg-rose-500"
                  style={{ width: `${(review.verdicts.weak / verdictTotal) * 100}%` }}
                  title={`待提升 ${review.verdicts.weak}`}
                />
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <VerdictLegend color="bg-emerald-500" label="表现突出" count={review.verdicts.strong} />
                <VerdictLegend color="bg-amber-500" label="表现一般" count={review.verdicts.mixed} />
                <VerdictLegend color="bg-rose-500" label="待提升" count={review.verdicts.weak} />
              </div>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

function VerdictLegend({
  color,
  label,
  count,
}: {
  color: string;
  label: string;
  count: number;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("size-2 rounded-full", color)} />
      {label} {count}
    </span>
  );
}

function InterviewTrendCard({ stats, range }: { stats: DashboardStats; range: StatsRange }) {
  const review = stats.interviews;
  return (
    <Panel
      title="面试综合分趋势"
      description={`按面试日期排列的综合参考分（${rangeLabel(range)}）；时间范围只影响走势与新增场次。`}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <RatioStat
            label="范围内新增"
            value={`${review.newInRange} 场`}
            hint={`全部 ${review.finished} 场已结束 / ${review.running} 场进行中`}
          />
          <RatioStat
            label="时间范围"
            value={rangeLabel(range)}
            hint={`范围内 ${review.trend.length} 个带分数的复盘`}
          />
        </div>
        {review.trend.length === 0 ? (
          <EmptyHint text="所选范围内还没有带综合分的面试复盘。" />
        ) : (
          <ChartContainer
            config={INTERVIEW_CHART_CONFIG}
            className="aspect-auto h-[176px] w-full min-w-0"
          >
            <LineChart accessibilityLayer data={review.trend} margin={{ top: 8, right: 8, left: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={20}
              />
              <YAxis
                domain={[0, 100]}
                tickLine={false}
                axisLine={false}
                width={30}
                tickCount={5}
              />
              <ChartTooltip
                cursor={false}
                content={<ChartTooltipContent nameKey="score" />}
              />
              <Line
                type="monotone"
                dataKey="score"
                stroke="var(--color-score)"
                strokeWidth={2}
                dot={{ r: 2.5 }}
                activeDot={{ r: 4 }}
              />
            </LineChart>
          </ChartContainer>
        )}
      </div>
    </Panel>
  );
}

function JobProfileCard({ stats, totalJobs }: { stats: DashboardStats; totalJobs: number }) {
  return (
    <Panel
      title="岗位来源与 Base 地"
      description="按来源平台与 Base 地（只取城市首段）统计当前全部岗位，最多展示前 8 项。"
    >
      {totalJobs === 0 ? (
        <EmptyHint text="还没有岗位数据。" />
      ) : (
        <div className="grid min-w-0 gap-5 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2.5">
            <span className="text-xs font-medium">来源平台</span>
            <BarList
              items={stats.jobs.platforms.map((item) => ({
                label: item.label,
                count: item.count,
                right: `${item.count} 个`,
              }))}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2.5">
            <span className="text-xs font-medium">Base 地</span>
            <BarList
              items={stats.jobs.cities.map((item) => ({
                label: item.label,
                count: item.count,
                right: `${item.count} 个`,
              }))}
            />
          </div>
        </div>
      )}
    </Panel>
  );
}

function CompanyCard({ stats }: { stats: DashboardStats }) {
  const companies = stats.companies;
  return (
    <Panel
      title="公司档案与调研"
      description="行业 / 城市 / 规模分布与调研快照、司法检索覆盖；最多展示前 8 项。"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <CoverageRow
            label="已写调研快照"
            count={companies.researched}
            total={companies.total}
            className="flex-1 basis-40"
          />
          <CoverageRow
            label="已做司法检索"
            count={companies.legalChecked}
            total={companies.total}
            className="flex-1 basis-40"
          />
        </div>
        {companies.total === 0 ? (
          <EmptyHint text="还没有公司档案。" />
        ) : (
          <>
            <div className="grid min-w-0 gap-5 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-2.5">
                <span className="text-xs font-medium">行业分布</span>
                <BarList
                  items={topRanking(companies.industries).map((item) => ({
                    label: item.label,
                    count: item.count,
                    right: `${item.count} 家`,
                  }))}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-2.5">
                <span className="text-xs font-medium">城市分布</span>
                <BarList
                  items={topRanking(companies.cities).map((item) => ({
                    label: item.label,
                    count: item.count,
                    right: `${item.count} 家`,
                  }))}
                />
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-2.5 border-t border-border/60 pt-3">
              <span className="text-xs font-medium">规模分布</span>
              <BarList
                items={topRanking(companies.scales).map((item) => ({
                  label: item.label,
                  count: item.count,
                  right: `${item.count} 家`,
                }))}
              />
            </div>
            {companies.legalChecked > 0 && (
              <p className="text-[11px] text-muted-foreground">
                已检索公司的公开劳动争议合计 {companies.laborDisputes} 起（按档案记录累加）。
              </p>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

function CorpusCard({ stats }: { stats: DashboardStats }) {
  const corpus = stats.corpus;
  return (
    <Panel
      title="面试语料库"
      description="问题卡片数量、回答覆盖率与待确认的优化建议。"
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <RatioStat label="卡片总数" value={`${corpus.total}`} />
          <RatioStat label="已回答" value={`${corpus.answered}`} hint={formatPercent(corpus.answeredRate)} />
          <RatioStat label="未回答" value={`${corpus.unanswered}`} />
          <RatioStat label="来自面试" value={`${corpus.fromInterview}`} />
          <RatioStat label="手动添加" value={`${corpus.manual}`} />
          <RatioStat
            label="待确认建议"
            value={`${corpus.pendingSuggestions}`}
            hint={`已整理 ${corpus.importedInterviews} 场面试`}
          />
        </div>
        {corpus.total > 0 && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>回答覆盖率</span>
              <span className="tabular-nums">{formatPercent(corpus.answeredRate)}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary/70"
                style={{ width: `${corpus.answeredRate}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

function ResumesCard({ stats }: { stats: DashboardStats }) {
  const resumes = stats.resumes;
  return (
    <Panel
      title="简历产出"
      description="当前主简历的岗位定制稿数量与最近一次完整性评测分数。"
    >
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <RatioStat label="岗位定制稿" value={`${resumes.tailoredCount} 份`} hint="resumes/tailored" />
        <RatioStat
          label="主简历完整性"
          value={resumes.integrityScore === null ? "—" : `${resumes.integrityScore}/100`}
          hint={
            resumes.integrityScore === null
              ? "还没有完整性报告"
              : "最近一次完整性评测"
          }
        />
      </div>
      {resumes.integrityScore === null && (
        <p className="mt-4 text-xs text-muted-foreground">
          可在简历面板的「评测」里发起完整性检查，结果会记录在这里。
        </p>
      )}
    </Panel>
  );
}

function ActivityCard({ stats, range }: { stats: DashboardStats; range: StatsRange }) {
  const activity = stats.activity;
  const description =
    range === "all"
      ? "活动标记最多保留最近 35 天，因此「全部」按近 35 天展示；只记录真实数据改动，不包含切页签或界面布局变化。"
      : `${rangeLabel(range)}内有改动的日期（打开应用 / 切页签 / 改布局不算）。`;
  return (
    <Panel title="活动热力图" description={description}>
      <ActivityCalendar activity={activity} />
    </Panel>
  );
}

function ActivityCalendar({ activity }: { activity: ActivityStats }) {
  const weeks = activity.grid.columns;
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <div className="flex flex-col gap-3">
          <RatioStat
            label="活跃天数"
            value={`${activity.activeDays} 天`}
            hint={`近 ${activity.windowDays} 天窗口`}
          />
          <RatioStat label="当前连续" value={`${activity.currentStreak} 天`} />
          <RatioStat label="最长连续" value={`${activity.longestStreak} 天`} />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="size-2.5 rounded-sm border border-border/70 bg-muted/30" />
            无改动
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="size-2.5 rounded-sm bg-primary" />
            有改动
          </span>
        </div>
      </div>
      <div className="mx-auto flex shrink-0 flex-col gap-1.5 sm:mx-0">
        <div className="grid grid-cols-7 gap-1" role="grid" aria-label="每日活动热力图">
          {weekdays.map((label) => (
            <span
              key={label}
              className="pb-0.5 text-center text-[10px] font-normal text-muted-foreground"
            >
              {label}
            </span>
          ))}
          {weeks.flatMap((week, weekIndex) =>
            week.map((cellItem, dayIndex) => {
              if (cellItem.date === null) {
                return (
                  <span
                    key={`blank-${weekIndex}-${dayIndex}`}
                    aria-hidden
                    className="size-8"
                  />
                );
              }
              const dayNumber = Number(cellItem.date.slice(8, 10));
              return (
                <Tooltip key={cellItem.date}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={`${cellItem.date}，${cellItem.active ? "有改动" : "无改动"}`}
                      className={cn(
                        "flex size-8 items-center justify-center rounded-lg border text-[11px] leading-none font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                        cellItem.active
                          ? "border-primary/40 bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
                          : "border-border/70 bg-muted/30 text-muted-foreground hover:bg-muted/60",
                      )}
                    >
                      {dayNumber}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="px-2.5 py-1.5 text-xs">
                    {cellItem.date} · {cellItem.active ? "有改动" : "无改动"}
                  </TooltipContent>
                </Tooltip>
              );
            }),
          )}
        </div>
        <span className="text-right text-[10px] text-muted-foreground">
          {activity.grid.start.slice(5)} ~ {activity.grid.end.slice(5)}
        </span>
      </div>
    </div>
  );
}

function UsageCard({ stats, range }: { stats: DashboardStats; range: StatsRange }) {
  const usage = stats.usage;
  const summary = usage.summary;
  const description = `当前工作空间的模型调用消耗（输入 / 输出 / 缓存），按${rangeLabel(range)}汇总。`;
  const peakHint =
    usage.peak === null
      ? undefined
      : `峰值 ${usage.peak.date} · ${formatCompactTokenCount(usage.peak.total)}`;
  return (
    <Panel title="Token 用量" description={description}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <RatioStat
            label="Token 总数"
            value={formatCompactTokenCount(summary.totals.total)}
            hint={formatTokenCount(summary.totals.total)}
          />
          <RatioStat
            label="请求次数"
            value={formatTokenCount(summary.totals.requests)}
            hint="完成的模型请求"
          />
          <RatioStat
            label="活跃天数"
            value={`${summary.activeDays} 天`}
            hint={peakHint}
          />
          <RatioStat
            label="平均缓存命中率"
            value={formatPercent(summary.cacheHitRate)}
            hint={`缓存 ${formatCompactTokenCount(summary.totals.cache)} / 总输入 ${formatCompactTokenCount(
              summary.totals.input + summary.totals.cache,
            )}`}
          />
        </div>
        {usage.trend.length === 0 ? (
          <EmptyHint text="所选范围内没有模型用量记录。" />
        ) : (
          <ChartContainer
            config={USAGE_CHART_CONFIG}
            className="aspect-auto h-[176px] w-full min-w-0"
          >
            <BarChart accessibilityLayer data={usage.trend} margin={{ top: 8, right: 8, left: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="date"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
                tickFormatter={(value: string) => value.slice(5)}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={42}
                tickFormatter={(value: number) => formatCompactTokenCount(value)}
              />
              <ChartTooltip cursor={false} content={<ChartTooltipContent nameKey="total" />} />
              <Bar
                dataKey="total"
                fill="var(--color-total)"
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
              />
            </BarChart>
          </ChartContainer>
        )}
      </div>
    </Panel>
  );
}

// —— 通用小部件 ——

function EmptyHint({ text }: { text: string }) {
  return <p className="py-1 text-xs leading-relaxed text-muted-foreground">{text}</p>;
}

function CoverageRow({
  label,
  count,
  total,
  className,
}: {
  label: string;
  count: number;
  total: number;
  className?: string;
}) {
  const percent = total > 0 ? (count / total) * 100 : 0;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate text-foreground/80">{label}</span>
        <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
          {count} / {total}
          <span className="ml-1.5 text-[11px]">{formatPercent(percent)}</span>
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary/70"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

interface BarItem {
  label: string;
  count: number;
  right?: string;
  title?: string;
  muted?: boolean;
}

function BarList({
  items,
  maxOverride,
}: {
  items: BarItem[];
  maxOverride?: number;
}) {
  const max = Math.max(1, maxOverride ?? Math.max(...items.map((item) => item.count), 0));
  if (items.length === 0) {
    return <p className="text-xs text-muted-foreground">暂无数据。</p>;
  }
  return (
    <div className="flex flex-col gap-2.5">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
            <span
              className="min-w-0 truncate text-foreground/80"
              title={item.title ?? item.label}
            >
              {item.label}
            </span>
            <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
              {item.right ?? `${item.count}`}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", item.muted ? "bg-primary/25" : "bg-primary/70")}
              style={{ width: `${Math.min(100, (item.count / max) * 100)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function ratioText(value: number | null): string {
  return value === null ? "—" : formatPercent(value);
}

/** 公司分布取前 6 项，卡片里不拉太长。 */
function topRanking(items: RankedCount[]): RankedCount[] {
  return items.slice(0, 6);
}
