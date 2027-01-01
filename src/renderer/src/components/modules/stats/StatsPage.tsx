import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ChartBar, CircleAlert, LoaderCircle, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Funnel,
  FunnelChart,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  XAxis,
  YAxis,
} from "recharts";

import type { Job, JobMatchDimension } from "@shared/types";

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
  RankBarChart,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  buildDashboardStats,
  buildMatchRadar,
  MATCH_CITY_ALL,
  rangeLabel,
  STATS_RANGES,
  type DashboardInput,
  type DashboardStats,
  type RankedCount,
  type StatsRange,
} from "@/lib/dashboard-stats";
import { formatPercent, localDateKey } from "@/lib/usage-stats";
import { cn } from "@/lib/utils";

import { cityOf } from "../shared/list-filters";
import { useModuleActive } from "../shared/module-page";
import { useDomainChange } from "../shared/use-domain-change";

const FUNNEL_CHART_CONFIG = {
  count: { label: "岗位数", color: "var(--primary)" },
} satisfies ChartConfig;

const INTERVIEW_CHART_CONFIG = {
  score: { label: "综合参考分", color: "var(--primary)" },
} satisfies ChartConfig;

const MATCH_RADAR_CHART_CONFIG = {
  score: { label: "平均分", color: "var(--primary)" },
} satisfies ChartConfig;

const MATERIALS_CHART_CONFIG = {
  count: { label: "岗位数", color: "var(--primary)" },
  percent: { label: "覆盖率", color: "var(--primary)" },
} satisfies ChartConfig;

const INTERVIEW_DIM_CHART_CONFIG = {
  average: { label: "平均分", color: "var(--primary)" },
} satisfies ChartConfig;

const VERDICT_CHART_CONFIG = {
  count: { label: "题数", color: "var(--primary)" },
  strong: { label: "表现突出", color: "#10b981" },
  mixed: { label: "表现一般", color: "#f59e0b" },
  weak: { label: "待提升", color: "#f43f5e" },
} satisfies ChartConfig;

const CORPUS_CHART_CONFIG = {
  count: { label: "卡片数", color: "var(--primary)" },
  answered: { label: "已回答", color: "var(--primary)" },
  unanswered: {
    label: "未回答",
    color: "color-mix(in oklab, var(--muted-foreground) 30%, transparent)",
  },
} satisfies ChartConfig;

const RESUME_RADAR_CHART_CONFIG = {
  score: { label: "维度得分", color: "var(--primary)" },
} satisfies ChartConfig;

const REFRESH_DEBOUNCE_MS = 400;

/**
 * 「求职面板」模块页：当前工作空间的可视化仪表盘。
 *
 * 数据全部来自现有 store / IPC，在渲染层用 `lib/dashboard-stats.ts` 的纯函数聚合：
 * 求职漏斗与阶段分布、匹配度雷达与分段、材料覆盖、简历评分雷达、模拟面试复盘与趋势、
 * 岗位来源、公司调研、面试语料库与简历产出。
 *
 * 时间范围只影响随时间变化的部分（综合分趋势 / 范围内新增数），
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
    <div className="flex h-full flex-col overflow-hidden rounded-xl bg-card shadow-sm">
      <header className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border/60 px-6 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-medium">求职面板</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            当前工作空间的求职进展、材料质量、面试复盘与公司调研。时间范围只影响综合分趋势与
            新增数，其余指标按当前工作空间全量计算。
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
          <DashboardContent input={input} stats={stats} range={range} />
        )}
      </div>
    </div>
  );
}

async function fetchDashboardInput(): Promise<DashboardInput> {
  const [jobs, companies, interviews, corpus, pipeline, resumeState, tailored] =
    await Promise.all([
      window.goodjob.jobs.list(),
      window.goodjob.companies.list(),
      window.goodjob.interviews.list(),
      window.goodjob.corpus.list(),
      window.goodjob.pipeline.get(),
      window.goodjob.resume.list(),
      window.goodjob.resume.listTailored(),
    ]);

  const integrity = await loadLatestIntegrityReport(resumeState.currentId);

  return {
    jobs,
    companies,
    interviews,
    corpus,
    pipeline,
    tailoredCount: tailored.length,
    integrityScore: integrity.score,
    integrityDimensions: integrity.dimensions,
  };
}

async function loadLatestIntegrityReport(resumeId: string | null): Promise<{
  score: number | null;
  dimensions: JobMatchDimension[] | null;
}> {
  if (resumeId === null) return { score: null, dimensions: null };
  try {
    const reports = await window.goodjob.resume.integrityReports(resumeId);
    const latest = [...reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return {
      score: latest?.score ?? null,
      dimensions: latest?.dimensions ?? null,
    };
  } catch {
    return { score: null, dimensions: null };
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
  const rangeText = rangeLabel(range);
  const jobs = input.jobs;
  const stageRows = stats.stageDistribution;
  const unappliedCount = stageRows.find((row) => row.kind === "unapplied")?.count ?? 0;
  const startedCount = Math.max(0, jobs.length - unappliedCount);
  const finalCount = stageRows
    .filter((row) => row.final)
    .reduce((sum, row) => sum + row.count, 0);

  const metrics: { label: string; value: string; hint: string }[] = [
    {
      label: "岗位总数",
      value: String(jobs.length),
      hint: range === "all" ? "当前全部岗位" : `${rangeText}新增 ${stats.newInRange.jobs}`,
    },
    {
      label: "未投递",
      value: String(unappliedCount),
      hint: "时间线为空的岗位数",
    },
    {
      label: "已推进",
      value: String(startedCount),
      hint: `入流水线率 ${ratioText(stats.funnel.startedRate)}`,
    },
    {
      label: "终态",
      value: String(finalCount),
      hint: `占全部岗位 ${ratioText(jobs.length > 0 ? (finalCount / jobs.length) * 100 : null)}`,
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

        <MatchRadarCard jobs={jobs} />
        <MatchScoreCard stats={stats} />

        <MaterialsCard stats={stats} totalJobs={jobs.length} />
        <ResumeRadarCard stats={stats} />

        <ResumesCard stats={stats} />
        <InterviewReviewCard stats={stats} />
        <InterviewTrendCard stats={stats} range={range} />

        <JobProfileCard stats={stats} totalJobs={jobs.length} />
        <CompanyCard stats={stats} />

        <CorpusCard stats={stats} />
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
  const rows = stats.funnel.funnel.stages.filter((row) => row.count > 0 || row.key === "created");
  const funnelData = rows.map((row, index) => ({
    ...row,
    fill: `color-mix(in oklab, var(--primary) ${funnelOpacity(index)}%, transparent)`,
  }));
  return (
    <Panel
      title="求职漏斗"
      description="按流水线阶段分组与顺序累计（已建档 → 各阶段 → 终态）；终态只计到达数、不算转化率；阶段名可改，按时间线位置派生，不加持久化字段。"
    >
      {totalJobs === 0 ? (
        <EmptyHint text="还没有岗位，先在对话里或岗位面板里建档。" />
      ) : (
        <div className="flex flex-col gap-3">
          <ChartContainer
            config={FUNNEL_CHART_CONFIG}
            className="aspect-auto h-[184px] w-full min-w-0"
          >
            <FunnelChart accessibilityLayer margin={{ top: 4, right: 8, left: 8, bottom: 4 }}>
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    hideLabel
                    nameKey="count"
                    formatter={(value, _name, item) => {
                      const row = (item?.payload ?? {}) as { label?: string; rate?: number | null };
                      return (
                        <span className="tabular-nums">
                          {row.label} · {Number(value)} 个
                          {row.rate !== null && row.rate !== undefined ? ` · 转化 ${formatPercent(row.rate)}` : ""}
                        </span>
                      );
                    }}
                  />
                }
              />
              <Funnel
                data={funnelData}
                dataKey="count"
                nameKey="label"
                stroke="var(--card)"
                strokeWidth={2}
                lastShapeType="rectangle"
                isAnimationActive={false}
              />
            </FunnelChart>
          </ChartContainer>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
            {rows.map((row, index) => (
              <span key={row.key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-[2px]"
                  style={{
                    backgroundColor: `color-mix(in oklab, var(--primary) ${funnelOpacity(index)}%, transparent)`,
                  }}
                />
                <span className="text-foreground/80">{row.label}</span>
                <span className="tabular-nums">{row.count} 个</span>
                {index > 0 && row.rate !== null && (
                  <span className="tabular-nums">· 转化 {formatPercent(row.rate)}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}

function funnelOpacity(index: number): number {
  return Math.max(28, 100 - index * 16);
}

function StageCard({ stats }: { stats: DashboardStats }) {
  const rows = stats.stageDistribution;
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const data = rows
    .map((row, index) => ({
      name: row.name,
      count: row.count,
      final: row.final,
      kind: row.kind,
      fill: stageColor(index),
    }))
    .filter((row) => row.count > 0);
  return (
    <Panel
      title="当前阶段分布"
      description="每个岗位按时间线最后一条归到当前阶段；空时间线记为未投递。"
    >
      {total === 0 ? (
        <EmptyHint text="还没有岗位阶段数据。" />
      ) : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="relative size-[168px] shrink-0">
            <ChartContainer config={{}} className="aspect-square size-[168px] w-[168px]">
              <PieChart accessibilityLayer>
                <ChartTooltip
                  cursor={false}
                  content={
                    <ChartTooltipContent
                      hideLabel
                      nameKey="name"
                      formatter={(value) => `${Number(value)} 个`}
                    />
                  }
                />
                <Pie
                  data={data}
                  dataKey="count"
                  nameKey="name"
                  innerRadius={52}
                  outerRadius={74}
                  paddingAngle={2}
                  minAngle={6}
                  stroke="var(--card)"
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl leading-none font-semibold tabular-nums">{total}</span>
              <span className="mt-1 text-[10px] text-muted-foreground">岗位</span>
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {rows.map((row, index) => (
              <div key={row.name} className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{
                      backgroundColor:
                        row.count > 0 ? stageColor(index) : "color-mix(in oklab, var(--muted-foreground) 25%, transparent)",
                    }}
                  />
                  <span
                    className={cn(
                      "truncate",
                      row.count > 0 ? "text-foreground/80" : "text-muted-foreground/70",
                    )}
                    title={row.final ? `${row.name}（终态）` : row.name}
                  >
                    {row.name}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 tabular-nums",
                    row.count > 0 ? "text-muted-foreground" : "text-muted-foreground/60",
                  )}
                >
                  {row.count} 个
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}

function stageColor(index: number): string {
  return `color-mix(in oklab, var(--primary) ${Math.max(32, 100 - index * 14)}%, transparent)`;
}

function MatchRadarCard({ jobs }: { jobs: Job[] }) {
  const [city, setCity] = useState<string>(MATCH_CITY_ALL);
  const filterCity = city === MATCH_CITY_ALL ? null : city;
  const radar = useMemo(() => buildMatchRadar(jobs, cityOf, filterCity), [jobs, filterCity]);
  const cities = useMemo(() => buildMatchRadar(jobs, cityOf, null).cities, [jobs]);
  const radarData = radar.dimensions.map((dim) => ({
    dimension: dim.name,
    score: dim.average ?? 0,
    average: dim.average,
    count: dim.count,
  }));
  const hasDimensions = radar.dimensions.some((dim) => dim.average !== null);

  return (
    <Panel
      title="匹配度雷达"
      description="岗位匹配报告五维平均分（各维按满分折算到 100）与平均匹配分；只统计有匹配度报告的岗位，可按 Base 地城市筛选。"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            <RatioStat
              label="平均匹配分"
              value={radar.averageScore === null ? "—" : `${radar.averageScore}`}
              hint={`${radar.evaluated} 份报告`}
            />
            <RatioStat
              label="已评估"
              value={`${radar.evaluated} 个`}
              hint={filterCity === null ? "全部城市" : `Base 地：${filterCity}`}
            />
          </div>
          <Select value={city} onValueChange={setCity}>
            <SelectTrigger size="sm" className="w-[132px] bg-muted/60 text-xs" aria-label="城市筛选">
              <SelectValue placeholder="城市：全部" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={MATCH_CITY_ALL}>城市：全部</SelectItem>
              {cities.map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {radar.evaluated === 0 ? (
          <EmptyHint
            text={
              filterCity === null
                ? "还没有岗位匹配度报告，可在岗位列表里发起评估。"
                : "所选城市还没有岗位匹配度报告。"
            }
          />
        ) : !hasDimensions ? (
          <EmptyHint text="这些匹配度报告没有五维分（旧版报告），重新评估后会显示雷达图。" />
        ) : (
          <ChartContainer
            config={MATCH_RADAR_CHART_CONFIG}
            className="aspect-auto h-[220px] w-full min-w-0"
          >
            <RadarChart accessibilityLayer data={radarData} outerRadius="72%">
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    nameKey="score"
                    labelFormatter={(_value, payload) =>
                      payload?.[0]?.payload?.dimension ?? "五维平均分"
                    }
                  />
                }
              />
              <PolarGrid />
              <PolarAngleAxis dataKey="dimension" tick={{ fontSize: 10 }} />
              <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
              <Radar
                dataKey="score"
                fill="var(--color-score)"
                fillOpacity={0.22}
                stroke="var(--color-score)"
                strokeWidth={2}
                dot={{ r: 2.5 }}
                isAnimationActive={false}
              />
            </RadarChart>
          </ChartContainer>
        )}
      </div>
    </Panel>
  );
}

function ResumeRadarCard({ stats }: { stats: DashboardStats }) {
  const radar = stats.resumes.radar;
  const radarData = radar.dimensions.map((dim) => ({
    dimension: dim.name,
    score: dim.score,
  }));
  return (
    <Panel
      title="简历评分雷达"
      description="主简历最近一次完整性评测的七维得分（各维按满分折算到 100）；新版报告会带七维分，旧报告只有总分。"
    >
      <div className="flex flex-col gap-3">
        <RatioStat
          label="主简历总分"
          value={radar.score === null ? "—" : `${radar.score}/100`}
          hint={radar.score === null ? "还没有完整性报告" : "最近一次完整性评测"}
        />
        {radar.score === null ? (
          <EmptyHint text="可在简历面板的「评测」里发起完整性检查，结果会记录在这里。" />
        ) : radar.dimensions.length === 0 ? (
          <EmptyHint text="这版报告只有总分；重新评测后会生成七维评分雷达图。" />
        ) : (
          <ChartContainer
            config={RESUME_RADAR_CHART_CONFIG}
            className="aspect-auto h-[240px] w-full min-w-0"
          >
            <RadarChart accessibilityLayer data={radarData} outerRadius="68%">
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    nameKey="score"
                    labelFormatter={(_value, payload) =>
                      payload?.[0]?.payload?.dimension ?? "维度得分"
                    }
                  />
                }
              />
              <PolarGrid />
              <PolarAngleAxis dataKey="dimension" tick={{ fontSize: 10 }} />
              <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
              <Radar
                dataKey="score"
                fill="var(--color-score)"
                fillOpacity={0.22}
                stroke="var(--color-score)"
                strokeWidth={2}
                dot={{ r: 2.5 }}
                isAnimationActive={false}
              />
            </RadarChart>
          </ChartContainer>
        )}
      </div>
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
    { label: "已评估匹配度", short: "匹配度", value: match.evaluated },
    { label: "招呼语已生成", short: "招呼语\n生成", value: match.greetingGenerated },
    { label: "招呼语已确认", short: "招呼语\n确认", value: match.greetingConfirmed },
    { label: "自我介绍已生成", short: "自我介绍\n生成", value: match.selfIntroGenerated },
    { label: "自我介绍已确认", short: "自我介绍\n确认", value: match.selfIntroConfirmed },
  ];
  const coverageData = coverage.map((item) => ({
    ...item,
    count: item.value,
    percent: totalJobs > 0 ? (item.value / totalJobs) * 100 : 0,
  }));
  return (
    <Panel
      title="投递材料覆盖"
      description="按当前全部岗位计算：匹配度报告、招呼语与自我介绍的生成 / 确认比例，以及预筛跳过原因。"
    >
      <div className="flex flex-col gap-4">
        {totalJobs === 0 ? (
          <EmptyHint text="还没有岗位，暂无覆盖数据。" />
        ) : (
          <ChartContainer
            config={MATERIALS_CHART_CONFIG}
            className="aspect-auto h-[220px] w-full min-w-0"
          >
            <BarChart accessibilityLayer data={coverageData} margin={{ top: 16, right: 4, left: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="short"
                tickLine={false}
                axisLine={false}
                tickMargin={6}
                interval={0}
                height={46}
                tick={<MaterialsAxisTick />}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickLine={false}
                axisLine={false}
                width={34}
                tickFormatter={(value: number) => `${value}%`}
              />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    hideLabel
                    nameKey="count"
                    formatter={(value, _name, item) => {
                      const row = (item?.payload ?? {}) as {
                        label?: string;
                        count?: number;
                        percent?: number;
                      };
                      return (
                        <span className="tabular-nums">
                          {row.label} · {row.count ?? Number(value)} / {totalJobs} ·{" "}
                          {formatPercent(row.percent ?? 0)}
                        </span>
                      );
                    }}
                  />
                }
              />
              <Bar
                dataKey="percent"
                radius={[4, 4, 0, 0]}
                maxBarSize={38}
                isAnimationActive={false}
              >
                {coverageData.map((row) => (
                  <Cell
                    key={row.label}
                    fill={
                      row.count > 0
                        ? "var(--color-percent)"
                        : "color-mix(in oklab, var(--muted-foreground) 18%, transparent)"
                    }
                  />
                ))}
                <LabelList
                  dataKey="percent"
                  position="top"
                  offset={4}
                  className="fill-muted-foreground"
                  fontSize={10}
                  formatter={(value) => formatPercent(Number(value))}
                />
              </Bar>
            </BarChart>
          </ChartContainer>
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

type AxisTickProps = {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string | number };
};

/** 柱状图 X 轴：标签用 \n 拆行，避免窄卡片里五个分类名互相遮挡。 */
function MaterialsAxisTick({ x, y, payload }: AxisTickProps) {
  const lines = String(payload?.value ?? "").split("\n");
  return (
    <g transform={`translate(${Number(x ?? 0)},${Number(y ?? 0)})`}>
      <text
        x={0}
        y={10}
        textAnchor="middle"
        className="fill-muted-foreground"
        fontSize={10}
      >
        {lines.map((line, index) => (
          <tspan key={line} x={0} dy={index === 0 ? 0 : 11}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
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
              <ChartContainer
                config={INTERVIEW_DIM_CHART_CONFIG}
                className="aspect-auto h-[168px] w-full min-w-0"
              >
                <BarChart
                  accessibilityLayer
                  data={review.dimensions.map((dim) => ({
                    name: dim.name,
                    average: dim.average,
                    count: dim.count,
                  }))}
                  margin={{ top: 16, right: 4, left: 0 }}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={6}
                    interval={0}
                    tick={{ fontSize: 10 }}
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
                    content={
                      <ChartTooltipContent
                        hideLabel
                        nameKey="average"
                        formatter={(value, _name, item) => {
                          const row = (item?.payload ?? {}) as {
                            name?: string;
                            average?: number | null;
                            count?: number;
                          };
                          const num = Number(value);
                          return (
                            <span className="tabular-nums">
                              {row.name ?? "维度"} ·{" "}
                              {row.average === null || row.average === undefined
                                ? "—"
                                : `${num} / 100`}
                              {(row.count ?? 0) > 0 ? ` · ${row.count} 场` : ""}
                            </span>
                          );
                        }}
                      />
                    }
                  />
                  <Bar
                    dataKey="average"
                    fill="var(--color-average)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={34}
                    isAnimationActive={false}
                  >
                    <LabelList
                      dataKey="average"
                      position="top"
                      offset={4}
                      className="fill-muted-foreground"
                      fontSize={10}
                      formatter={(value) =>
                        value === null || value === undefined ? "" : `${Number(value)}`
                      }
                    />
                  </Bar>
                </BarChart>
              </ChartContainer>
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
            <div className="flex flex-col gap-2">
              <ChartContainer
                config={VERDICT_CHART_CONFIG}
                className="aspect-auto h-[150px] w-full min-w-0"
              >
                <BarChart
                  accessibilityLayer
                  data={[
                    { name: "表现突出", value: review.verdicts.strong, fill: "var(--color-strong)" },
                    { name: "表现一般", value: review.verdicts.mixed, fill: "var(--color-mixed)" },
                    { name: "待提升", value: review.verdicts.weak, fill: "var(--color-weak)" },
                  ]}
                  margin={{ top: 16, right: 4, left: 0 }}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={6}
                    interval={0}
                    tick={{ fontSize: 10 }}
                  />
                  <YAxis
                    allowDecimals={false}
                    tickLine={false}
                    axisLine={false}
                    width={30}
                    tickCount={4}
                  />
                  <ChartTooltip
                    cursor={false}
                    content={
                      <ChartTooltipContent
                        hideLabel
                        nameKey="count"
                        formatter={(_value, _name, item) => {
                          const row = (item?.payload ?? {}) as { name?: string; value?: number };
                          const value = Number(row.value ?? 0);
                          return (
                            <span className="tabular-nums">
                              {row.name} · {value} 题 ·{" "}
                              {formatPercent((value / verdictTotal) * 100)}
                            </span>
                          );
                        }}
                      />
                    }
                  />
                  <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={38} isAnimationActive={false}>
                    <Cell fill="var(--color-strong)" />
                    <Cell fill="var(--color-mixed)" />
                    <Cell fill="var(--color-weak)" />
                    <LabelList
                      dataKey="value"
                      position="top"
                      offset={4}
                      className="fill-muted-foreground"
                      fontSize={10}
                      formatter={(value) => String(Number(value))}
                    />
                  </Bar>
                </BarChart>
              </ChartContainer>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <VerdictLegend color="bg-emerald-500" label="表现突出" count={review.verdicts.strong} />
                <VerdictLegend color="bg-amber-500" label="表现一般" count={review.verdicts.mixed} />
                <VerdictLegend color="bg-rose-500" label="待提升" count={review.verdicts.weak} />
              </div>
            </div>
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
      description="按岗位来源与 Base 地（只取城市首段）统计当前全部岗位，最多展示前 8 项。"
    >
      {totalJobs === 0 ? (
        <EmptyHint text="还没有岗位数据。" />
      ) : (
        <div className="grid min-w-0 gap-5 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2.5">
            <span className="text-xs font-medium">岗位来源</span>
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
          <ChartContainer
            config={CORPUS_CHART_CONFIG}
            className="aspect-auto h-[140px] w-full min-w-0"
          >
            <BarChart
              accessibilityLayer
              data={[
                { name: "已回答", value: corpus.answered, fill: "var(--color-answered)" },
                { name: "未回答", value: corpus.unanswered, fill: "var(--color-unanswered)" },
              ]}
              margin={{ top: 16, right: 4, left: 0 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="name"
                tickLine={false}
                axisLine={false}
                tickMargin={6}
                interval={0}
                tick={{ fontSize: 10 }}
              />
              <YAxis
                allowDecimals={false}
                tickLine={false}
                axisLine={false}
                width={30}
                tickCount={4}
              />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    hideLabel
                    nameKey="count"
                    formatter={(_value, _name, item) => {
                      const row = (item?.payload ?? {}) as { name?: string; value?: number };
                      const value = Number(row.value ?? 0);
                      return (
                        <span className="tabular-nums">
                          {row.name} · {value} 张 ·{" "}
                          {formatPercent((value / corpus.total) * 100)}
                        </span>
                      );
                    }}
                  />
                }
              />
              <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={38} isAnimationActive={false}>
                <Cell fill="var(--color-answered)" />
                <Cell fill="var(--color-unanswered)" />
                <LabelList
                  dataKey="value"
                  position="top"
                  offset={4}
                  className="fill-muted-foreground"
                  fontSize={10}
                  formatter={(value) => String(Number(value))}
                />
              </Bar>
            </BarChart>
          </ChartContainer>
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
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate text-foreground/80">{label}</span>
        <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
          {count} / {total}
          <span className="ml-1.5">{formatPercent(percent)}</span>
        </span>
      </div>
      <RankBarChart
        hideCategoryAxis
        hideValueLabel
        max={total}
        barSize={8}
        height={14}
        items={[{ label, value: count }]}
      />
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
  return (
    <RankBarChart
      max={maxOverride}
      items={items.map((item) => ({
        label: item.label,
        value: item.count,
        display: item.right ?? `${item.count}`,
        title: item.title,
        muted: item.muted,
      }))}
    />
  );
}

function ratioText(value: number | null): string {
  return value === null ? "—" : formatPercent(value);
}

/** 公司分布取前 6 项，卡片里不拉太长。 */
function topRanking(items: RankedCount[]): RankedCount[] {
  return items.slice(0, 6);
}
