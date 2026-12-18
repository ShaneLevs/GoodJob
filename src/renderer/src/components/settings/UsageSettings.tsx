import { useCallback, useEffect, useMemo, useState } from "react";

import { ChartBar, CircleAlert, RefreshCw } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import type { TokenUsageStats, UsageDayStats } from "@shared/types";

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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  buildUsageHeatmap,
  buildUsageTrend,
  filterUsageDays,
  formatCompactTokenCount,
  formatPercent,
  formatTokenCount,
  partPercent,
  summarizeUsage,
  usageModelTotal,
  type UsageHeatmap,
  type UsageTrendPoint,
  type UsageSummary,
} from "@/lib/usage-stats";

type TokenKind = "input" | "output" | "cache";

const TOKEN_KINDS: {
  kind: TokenKind;
  label: string;
  dot: string;
  bar: string;
  text: string;
}[] = [
  {
    kind: "input",
    label: "输入",
    dot: "bg-sky-500",
    bar: "bg-sky-500",
    text: "text-sky-600 dark:text-sky-400",
  },
  {
    kind: "output",
    label: "输出",
    dot: "bg-emerald-500",
    bar: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
  },
  {
    kind: "cache",
    label: "缓存",
    dot: "bg-amber-500",
    bar: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
  },
];

const TREND_CHART_CONFIG = {
  total: { label: "Token 总量", color: "var(--primary)" },
} satisfies ChartConfig;

const HEAT_COLORS = [
  "bg-muted",
  "bg-primary/15",
  "bg-primary/30",
  "bg-primary/50",
  "bg-primary/70",
  "bg-primary",
];

/**
 * 设置 → 用量统计：总览指标、每日趋势 / GitHub 风格热力图、每日明细、
 * 输入 / 输出 / 缓存三色构成与各模型总量。数据由 main 每次模型响应时记账
 * （`services/usage-stats.ts`），这里只读并在渲染层做日期筛选与汇总。
 */
export function UsageSettings() {
  const [stats, setStats] = useState<TokenUsageStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    void window.goodjob.usageStats
      .get()
      .then((next) => {
        setStats(next);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filteredDays = useMemo(
    () => (stats === null ? [] : filterUsageDays(stats.days, from, to)),
    [stats, from, to],
  );
  const summary = useMemo(() => summarizeUsage(filteredDays), [filteredDays]);
  const heatmap = useMemo(
    () => buildUsageHeatmap(filteredDays, { from, to }),
    [filteredDays, from, to],
  );
  const trend = useMemo(
    () => buildUsageTrend(filteredDays, from, to),
    [filteredDays, from, to],
  );
  const dayByDate = useMemo(
    () => new Map(filteredDays.map((day) => [day.date, day])),
    [filteredDays],
  );

  const filterActive = from.trim() !== "" || to.trim() !== "";
  const invalidRange = from.trim() !== "" && to.trim() !== "" && from > to;

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight">用量统计</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Agent、子 Agent、工作流与后台任务每次调用模型消耗的 Token（跨工作空间汇总）。
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="usage-from" className="text-[11px] font-normal text-muted-foreground">
              开始日期
            </Label>
            <Input
              id="usage-from"
              type="date"
              value={from}
              max={to.trim() !== "" ? to : undefined}
              onChange={(event) => setFrom(event.target.value)}
              className="h-8 w-36 text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="usage-to" className="text-[11px] font-normal text-muted-foreground">
              结束日期
            </Label>
            <Input
              id="usage-to"
              type="date"
              value={to}
              min={from.trim() !== "" ? from : undefined}
              onChange={(event) => setTo(event.target.value)}
              className="h-8 w-36 text-xs"
            />
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={!filterActive}
            onClick={() => {
              setFrom("");
              setTo("");
            }}
          >
            清除
          </Button>
          <Button size="sm" variant="ghost" onClick={load} disabled={loading}>
            <RefreshCw className={cn(loading && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      {invalidRange && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-destructive">
          <CircleAlert className="size-3.5 shrink-0" />
          开始日期晚于结束日期，请调整筛选范围。
        </p>
      )}

      {error !== null && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {stats === null ? (
        <p className="mt-6 text-sm text-muted-foreground">{loading ? "正在读取…" : "没有数据。"}</p>
      ) : stats.days.length === 0 ? (
        <Empty className="mt-6 border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ChartBar />
            </EmptyMedia>
            <EmptyTitle>还没有用量记录</EmptyTitle>
            <EmptyDescription>
              发起一次对话或后台任务后，模型消耗的输入 / 输出 / 缓存 Token 会记录在这里。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <TooltipProvider delayDuration={80}>
          <div className="mt-5 flex min-w-0 max-w-full flex-col gap-5 pb-4">
            <StatsCard summary={summary} />

            <Card size="sm">
              <CardHeader className="gap-1">
                <CardTitle>每日 Token 热力图</CardTitle>
                <CardDescription className="text-xs">
                  {heatmap.start !== "" && heatmap.end !== ""
                    ? `${heatmap.start} ~ ${heatmap.end} · 颜色越深表示当天消耗越多`
                    : "颜色越深表示当天消耗越多"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {heatmap.columns.length === 0 ? (
                  <p className="text-xs text-muted-foreground">日期范围无效，没有可展示的热力图。</p>
                ) : (
                  <HeatmapGrid heatmap={heatmap} dayByDate={dayByDate} />
                )}
              </CardContent>
            </Card>

            <Card size="sm">
              <CardHeader className="gap-1">
                <CardTitle>每日 Token 趋势</CardTitle>
                <CardDescription className="text-xs">
                  筛选范围内每天的 Token 总量（输入 + 输出 + 缓存）。
                </CardDescription>
              </CardHeader>
              <CardContent>
                {trend.length === 0 ? (
                  <p className="text-xs text-muted-foreground">所选范围内没有用量记录。</p>
                ) : (
                  <TrendChart points={trend} />
                )}
              </CardContent>
            </Card>

            <BreakdownCard summary={summary} />

            <ModelTotalsCard summary={summary} />
          </div>
        </TooltipProvider>
      )}
    </div>
  );
}

function StatsCard({ summary }: { summary: UsageSummary }) {
  const metrics = [
    {
      label: "Token 总数",
      value: formatTokenCount(summary.totals.total),
      hint: formatCompactTokenCount(summary.totals.total),
    },
    {
      label: "活跃天数",
      value: `${formatTokenCount(summary.activeDays)} 天`,
      hint: summary.activeDays > 0 ? "有过模型调用的本地日期" : "暂无记录",
    },
    {
      label: "请求次数",
      value: formatTokenCount(summary.totals.requests),
      hint: "完成的模型请求",
    },
    {
      label: "平均缓存命中率",
      value: formatPercent(summary.cacheHitRate),
      hint: `缓存 ${formatCompactTokenCount(summary.totals.cache)} / 总输入 ${formatCompactTokenCount(
        summary.totals.input + summary.totals.cache,
      )}`,
    },
  ];

  return (
    <Card className="min-w-0">
      <CardContent className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-4">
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
  );
}

function HeatmapGrid({
  heatmap,
  dayByDate,
}: {
  heatmap: UsageHeatmap;
  dayByDate: Map<string, UsageDayStats>;
}) {
  const weeks = heatmap.columns.length;
  const cell = 10;
  const gap = 2;
  const monthWidth = cell + gap;
  const gridWidth = weeks * monthWidth - gap;
  const weekdays = ["", "一", "", "三", "", "五", ""];
  // 边界月份可能只有一两列（比如从 12 月中旬开始），标签宽度超过列宽时直接跳过，
  // 避免相邻月份标签叠在一起；完整时间范围已经写在卡片副标题里。
  const visibleMonthLabels = heatmap.monthLabels.filter((label, index) => {
    const left = label.column * monthWidth;
    const width = estimateLabelWidth(label.label);
    const next = heatmap.monthLabels[index + 1];
    const available = (next === undefined ? gridWidth : next.column * monthWidth) - left;
    return width <= available;
  });

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 gap-2">
        <div
          className="grid w-3 shrink-0 text-[10px] leading-[10px] text-muted-foreground"
          style={{ gridTemplateRows: `repeat(7, ${cell}px)`, rowGap: gap }}
          aria-hidden
        >
          {weekdays.map((label, index) => (
            <span key={index}>{label}</span>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto pb-1">
          <div className="w-fit">
            <div
              className="relative mb-1 h-3.5"
              style={{ width: gridWidth }}
              aria-hidden
            >
              {visibleMonthLabels.map((label) => (
                <span
                  key={`${label.column}-${label.label}`}
                  className="absolute top-0 text-[10px] whitespace-nowrap text-muted-foreground"
                  style={{ left: label.column * monthWidth }}
                >
                  {label.label}
                </span>
              ))}
            </div>
            <div
              className="grid gap-[2px]"
              role="grid"
              aria-label="每日 Token 热力图"
              style={{
                gridTemplateRows: `repeat(7, ${cell}px)`,
                gridAutoFlow: "column",
                gridAutoColumns: `${cell}px`,
              }}
            >
              {heatmap.columns.flatMap((column, columnIndex) =>
                column.map((item, rowIndex) => {
                  if (item.date === null) {
                    return (
                      <span
                        key={`blank-${columnIndex}-${rowIndex}`}
                        aria-hidden
                        className="size-[10px]"
                      />
                    );
                  }
                  const day = dayByDate.get(item.date);
                  return (
                    <Tooltip key={item.date}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${item.date}，${formatTokenCount(item.total)} Token`}
                          className={cn(
                            "size-[10px] rounded-[3px] outline-none transition-[box-shadow] hover:ring-2 hover:ring-ring/60 focus-visible:ring-2 focus-visible:ring-ring",
                            HEAT_COLORS[item.level],
                          )}
                        />
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-64 px-2.5 py-2">
                        <div className="flex flex-col gap-0.5 text-left">
                          <span className="font-medium">{item.date}</span>
                          <span>
                            {formatTokenCount(item.total)} Token · {formatTokenCount(item.requests)} 次请求
                          </span>
                          {day !== undefined && day.models.length > 0 && (
                            <span className="text-[11px] whitespace-pre-wrap opacity-80">
                              {day.models
                                .slice(0, 4)
                                .map(
                                  (model) =>
                                    `${model.model}：${formatCompactTokenCount(usageModelTotal(model))}`,
                                )
                                .join("\n")}
                              {day.models.length > 4 ? `\n…等 ${day.models.length} 个模型` : ""}
                            </span>
                          )}
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                }),
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-1.5 text-[10px] text-muted-foreground">
        <span>少</span>
        {HEAT_COLORS.map((color, level) => (
          <span
            key={level}
            aria-hidden
            className={cn("size-[10px] rounded-[3px]", color)}
          />
        ))}
        <span>多</span>
      </div>
    </div>
  );
}

function estimateLabelWidth(label: string): number {
  let width = 0;
  for (const char of label) {
    width += /[\u4e00-\u9fff]/.test(char) ? 10 : 6;
  }
  return width;
}

function TrendChart({ points }: { points: UsageTrendPoint[] }) {
  return (
    <ChartContainer
      config={TREND_CHART_CONFIG}
      className="aspect-auto h-[190px] w-full min-w-0"
    >
      <BarChart accessibilityLayer data={points} margin={{ top: 8, right: 8, left: 4 }}>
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
          width={46}
          tickFormatter={(value: number) => formatCompactTokenCount(value)}
        />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent nameKey="total" />}
        />
        <Bar
          dataKey="total"
          fill="var(--color-total)"
          radius={[4, 4, 0, 0]}
          maxBarSize={24}
        />
      </BarChart>
    </ChartContainer>
  );
}

function BreakdownCard({ summary }: { summary: UsageSummary }) {
  const total = summary.totals.total;
  return (
    <Card size="sm">
      <CardHeader className="gap-1">
        <CardTitle>Token 构成</CardTitle>
        <CardDescription className="text-xs">
          筛选范围内输入、输出、缓存三类 Token 的占比；三类相加就是总 Token。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          role="progressbar"
          aria-label="输入 / 输出 / 缓存 Token 占比"
          aria-valuemin={0}
          aria-valuemax={100}
          className="flex h-2.5 w-full overflow-hidden rounded-2xl bg-muted"
        >
          {TOKEN_KINDS.map((item) => {
            const value = summary.totals[item.kind];
            const percent = partPercent(value, total);
            return (
              <div
                key={item.kind}
                className={cn("h-full transition-[width]", item.bar)}
                style={{ width: `${percent}%` }}
                title={`${item.label} ${formatPercent(percent)}`}
              />
            );
          })}
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2">
          {TOKEN_KINDS.map((item) => {
            const value = summary.totals[item.kind];
            const percent = partPercent(value, total);
            return (
              <div
                key={item.kind}
                className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2"
              >
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span aria-hidden className={cn("size-2 rounded-full", item.dot)} />
                  {item.label}
                </span>
                <span className="flex items-baseline gap-2 tabular-nums">
                  <span className="text-sm font-medium" title={`${formatTokenCount(value)} Token`}>
                    {formatCompactTokenCount(value)}
                  </span>
                  <span className={cn("text-xs font-medium", item.text)}>
                    {formatPercent(percent)}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function ModelTotalsCard({ summary }: { summary: UsageSummary }) {
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader className="gap-1">
        <CardTitle>各模型用量</CardTitle>
        <CardDescription className="text-xs">
          筛选范围内每个模型的累计 Token 总量与输入 / 输出 / 缓存构成。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {summary.models.length === 0 ? (
          <p className="text-xs text-muted-foreground">所选范围内没有模型用量。</p>
        ) : (
          <div className="min-w-0 max-w-full">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[38%]">模型</TableHead>
                  <TableHead className="text-right">总量</TableHead>
                  <TableHead className="text-right">输入</TableHead>
                  <TableHead className="text-right">输出</TableHead>
                  <TableHead className="text-right">缓存</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.models.map((model) => (
                  <TableRow key={`${model.provider}-${model.model}`}>
                    <TableCell className="min-w-0">
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{model.model}</span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {model.provider}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatTokenCount(model.total)}
                    </TableCell>
                    <TableCell className="text-right text-sky-600 tabular-nums dark:text-sky-400">
                      {formatTokenCount(model.input)}
                    </TableCell>
                    <TableCell className="text-right text-emerald-600 tabular-nums dark:text-emerald-400">
                      {formatTokenCount(model.output)}
                    </TableCell>
                    <TableCell className="text-right text-amber-600 tabular-nums dark:text-amber-400">
                      {formatTokenCount(model.cache)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
