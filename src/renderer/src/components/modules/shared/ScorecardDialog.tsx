import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import DOMPurify from "dompurify";

import type {
  IntegrityReport,
  JobMatchCapKind,
  JobMatchComponent,
  JobMatchFallback,
  JobMatchReport,
  JobMatchTrace,
  ScorecardTarget,
} from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { RankBarChart } from "@/components/ui/chart";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { formatTime } from "@/lib/format";

type Loaded =
  | {
      kind: "job";
      title: string;
      subtitle: string;
      report: JobMatchReport;
      /** 最近一次评估退回纯文本时的原文（旧报告仍保留）。 */
      fallback: JobMatchFallback | null;
    }
  | { kind: "job-text"; title: string; subtitle: string; fallback: JobMatchFallback }
  | { kind: "integrity"; title: string; subtitle: string; report: IntegrityReport }
  | { kind: "missing"; message: string };

/**
 * 评分卡弹窗：后台评分类任务写回的报告。
 * 两种定位：岗位匹配度（Job.matchReport，由 job-match 任务写回）与
 * 主简历完整性（新版 report.html 直接渲染整页；旧版 reports/ 里的结构化字段兜底）。
 * 右栏工作台删除后，这里是报告唯一的展示入口（岗位表点匹配度徽标 / 简历页点完整性报告）。
 */
export function ScorecardDialog({
  target,
  onClose,
}: {
  /** null = 弹窗关闭；带定位即打开并读这份报告。 */
  target: ScorecardTarget | null;
  onClose: () => void;
}) {
  const [report, setReport] = useState<Loaded | null>(null);

  const open = target !== null;

  const load = useCallback(async (wanted: ScorecardTarget) => {
    if (wanted.kind === "job") {
      const [jobs, companies] = await Promise.all([
        window.goodjob.jobs.list(),
        window.goodjob.companies.list(),
      ]);
      const job = jobs.find((item) => item.id === wanted.jobId) ?? null;
      if (job === null) {
        setReport({ kind: "missing", message: "这个岗位已被删除，报告找不到了。" });
        return;
      }
      if (job.matchReport === null && job.matchFallback == null) {
        setReport({
          kind: "missing",
          message: `「${job.title}」还没有匹配度报告：在岗位详情里点「简历评估」。`,
        });
        return;
      }
      const companyName = companies.find((item) => item.id === job.companyId)?.name ?? "";
      const subtitle = companyName === "" ? "简历匹配度" : `${companyName} · 简历匹配度`;
      if (job.matchReport === null) {
        setReport({
          kind: "job-text",
          title: job.title,
          subtitle,
          fallback: job.matchFallback!,
        });
        return;
      }
      setReport({
        kind: "job",
        title: job.title,
        subtitle,
        report: job.matchReport,
        fallback: job.matchFallback ?? null,
      });
      return;
    }

    const [reports, resumeState] = await Promise.all([
      window.goodjob.resume.integrityReports(wanted.resumeId),
      window.goodjob.resume.list(),
    ]);
    const latest = reports[0] ?? null;
    const name = resumeState.items.find((item) => item.id === wanted.resumeId)?.name ?? "简历";
    if (latest === null) {
      setReport({ kind: "missing", message: "这份简历还没有完整性报告。" });
      return;
    }
    setReport({ kind: "integrity", title: name, subtitle: "主简历完整性", report: latest });
  }, []);

  // 打开时读一次；定位变了（换了岗位 / 简历）重新读。
  useEffect(() => {
    setReport(null);
    if (target === null) return;
    void load(target).catch(() => setReport({ kind: "missing", message: "报告读取失败。" }));
  }, [target, load]);

  // 弹窗开着时又跑完一次评分：重拉，免得停在旧分数上。
  useEffect(() => {
    if (target === null) return;
    return window.goodjob.tasks.onEvent((event) => {
      if (event.type !== "finish" || event.task.status !== "done") return;
      const hit =
        (target.kind === "job" &&
          event.task.type === "job-match" &&
          event.task.target === target.jobId) ||
        (target.kind === "integrity" &&
          event.task.type === "resume-integrity" &&
          event.task.target === target.resumeId);
      if (hit) void load(target).catch(() => undefined);
    });
  }, [target, load]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={cn(
          "flex max-h-[86vh] flex-col gap-4 overflow-hidden",
          target?.kind === "integrity"
            ? "sm:max-w-3xl"
            : (report?.kind === "job" &&
                  report.report.trace !== null &&
                  report.report.trace !== undefined) ||
                report?.kind === "job-text"
              ? "sm:max-w-2xl"
              : "sm:max-w-lg",
        )}
      >
        {report === null ? (
          <ReportShell title="正在读取报告…" subtitle="">
            <p className="py-6 text-center text-sm text-muted-foreground">正在读取…</p>
          </ReportShell>
        ) : report.kind === "missing" ? (
          <ReportShell title="没有报告" subtitle="">
            <p className="py-6 text-center text-sm text-muted-foreground">{report.message}</p>
          </ReportShell>
        ) : (
          <ReportShell title={report.title} subtitle={report.subtitle}>
            {report.kind === "integrity" && report.report.html !== undefined ? (
              <HtmlReport html={report.report.html} />
            ) : report.kind === "job-text" ? (
              <FallbackReport fallback={report.fallback} />
            ) : (
              <ReportBody report={report} />
            )}
          </ReportShell>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReportShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle className="truncate">{title}</DialogTitle>
        {subtitle !== "" && <DialogDescription>{subtitle}</DialogDescription>}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </>
  );
}

/**
 * 报告来自模型，进 iframe 前先过 DOMPurify；iframe 里再注入 CSP，
 * 双保险地禁掉脚本、表单与外部资源。`allow-same-origin` 只用于量高度，
 * 没有 `allow-scripts`，模型写的 JS 不会执行。
 */
const REPORT_CSP =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">";

const REPORT_FORBID_TAGS = [
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "link",
  "meta",
  "base",
  "a",
];

function buildReportDocument(raw: string): string {
  const clean = DOMPurify.sanitize(raw, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: REPORT_FORBID_TAGS,
    FORBID_ATTR: ["srcdoc", "formaction"],
  });
  // DOMPurify 可能丢掉 doctype；补回来，避免 iframe 落进怪异模式。
  const doc = /^<!doctype/i.test(clean) ? clean : `<!doctype html>${clean}`;
  // 报告只由外层弹窗滚动；在文档里强制隐藏内部滚动条，避免超长内容再出现第二根。
  const layout = `<style>html,body{max-width:100%;overflow:hidden!important}body{margin:0}table,img{max-width:100%}</style>`;
  if (/<head[^>]*>/i.test(doc)) {
    return doc.replace(/<head([^>]*)>/i, `<head$1>${REPORT_CSP}${layout}`);
  }
  if (/<html[^>]*>/i.test(doc)) {
    return doc.replace(/<html([^>]*)>/i, `<html$1><head>${REPORT_CSP}${layout}</head>`);
  }
  return `<!doctype html><html><head>${REPORT_CSP}${layout}</head><body>${doc}</body></html>`;
}

/**
 * 新版 HTML 报告：等宽纸面 + 自动高度；内容自带样式，外层只负责边框和滚动。
 *
 * 关键：iframe 高度必须跟报告内容真实高度一致，不能封顶。封顶后 iframe 内部
 * 会自己出现滚动条，外层 ReportShell 又有滚动条，就会出现双滚动条。这里让
 * iframe 本身不滚动（scrolling="no"），高度由文档 scrollHeight 决定，超长弹窗
 * 只由最外层 ReportShell 滚动。报告里的异常横向溢出也在 iframe 内裁掉，避免
 * 第二根横向滚动条。
 */
function HtmlReport({ html }: { html: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(560);
  const srcDoc = useMemo(() => buildReportDocument(html), [html]);

  const measure = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    const next = Math.max(
      Math.ceil(doc.documentElement.scrollHeight),
      Math.ceil(doc.body?.scrollHeight ?? 0),
    );
    if (Number.isFinite(next) && next > 0) {
      // 报告整页交给外层弹窗滚动：iframe 不设高度上限，多留 48px 避免
      // 字体 / 排版落定后刚好差一点，重新出现内部滚动条。
      setHeight((previous) => {
        const wanted = Math.max(next + 48, 360);
        return previous === wanted ? previous : wanted;
      });
    }
  }, []);

  const handleLoad = useCallback(() => {
    measure();
    // 报告不执行脚本，但系统字体替换 / 内嵌图片解码可能晚于 load；再量一次兜底。
    const fonts = frameRef.current?.contentDocument?.fonts;
    if (fonts !== undefined) void fonts.ready.then(measure).catch(() => undefined);
  }, [measure]);

  // 弹窗宽度随窗口变化，报告换行后高度也会变；iframe 必须跟着重新量高，
  // 否则 overflow hidden 下会裁掉底部内容。
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  return (
    <iframe
      ref={frameRef}
      title="简历完整性报告"
      sandbox="allow-same-origin"
      scrolling="no"
      srcDoc={srcDoc}
      onLoad={handleLoad}
      className="block w-full overflow-hidden rounded-lg border bg-white"
      style={{ height }}
    />
  );
}

function ReportBody({
  report,
}: {
  report: Extract<Loaded, { kind: "job" | "integrity" }>;
}) {
  const data = report.report;
  const dimensions = data.dimensions ?? [];
  const conclusion = data.conclusion ?? "";
  const trace = report.kind === "job" ? (report.report.trace ?? null) : null;
  return (
    <>
      <div className="mb-4 flex items-center gap-4 rounded-xl bg-muted/40 p-4">
        <ScoreDial score={data.score} />
        <div className="min-w-0 flex-1">
          {trace !== null && trace.rawScore !== trace.finalScore && (
            <p className="mb-1 text-xs font-medium text-amber-700 dark:text-amber-300">
              证据原始分 {trace.rawScore}，{trace.caps.map((cap) => capKindLabel(cap.kind)).join("、")}
              封顶至 {trace.finalScore}
            </p>
          )}
          {conclusion !== "" && (
            <p className="text-sm leading-relaxed text-muted-foreground">{conclusion}</p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {trace !== null
          ? traceComponents(trace).map(([label, component]) => (
              <TraceDimension key={label} label={label} component={component} />
            ))
          : dimensions.map((dimension) => (
              <div key={dimension.name} className="rounded-lg border border-border/60 p-3">
                <div className="mb-1.5 flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{dimension.name}</span>
                  <Badge
                    variant={
                      dimension.score >= 75 ? "default" : dimension.score >= 50 ? "secondary" : "outline"
                    }
                  >
                    <span className="tabular-nums">{dimension.score}</span>
                  </Badge>
                </div>
                <RankBarChart
                  className="mb-2"
                  hideCategoryAxis
                  max={100}
                  barSize={8}
                  height={16}
                  items={[
                    {
                      label: dimension.name,
                      value: Math.max(0, Math.min(100, dimension.score)),
                      display: `${dimension.score}`,
                      color:
                        dimension.score >= 75
                          ? "#10b981"
                          : dimension.score >= 50
                            ? "#f59e0b"
                            : "#f43f5e",
                    },
                  ]}
                />
                <p className="text-xs leading-relaxed text-muted-foreground">{dimension.comment}</p>
              </div>
            ))}
      </div>

      {trace !== null &&
        (trace.caps.length > 0 || trace.hardGaps.length > 0 || trace.missing !== "") && (
          <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
            <p className="text-xs font-medium">投递判断</p>
            {trace.missing !== "" && (
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                最大缺口：{trace.missing}
              </p>
            )}
            {trace.hardGaps.length > 0 && (
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                {trace.hardGaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            )}
            {trace.caps.map((cap) => (
              <p key={cap.kind} className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {capKindLabel(cap.kind)}：{cap.reason}（最高 {cap.maxScore} 分）
              </p>
            ))}
          </div>
        )}

      <p className="mt-4 pb-1 text-[11px] text-muted-foreground">
        {report.kind === "job"
          ? `评估于 ${formatTime(report.report.evaluatedAt)}${trace === null ? "" : ` · 基于${trace.resumeSource === "tailored" ? "岗位定制简历" : "主简历"}`}`
          : `报告生成于 ${formatTime(report.report.createdAt)}`}
      </p>
      {report.kind === "job" && report.fallback !== null && (
        <FallbackTextBlock fallback={report.fallback} />
      )}
    </>
  );
}

/** 纯文本兜底报告：模型输出未通过评分结构校验时，保留原文并按纯文本展示（不伪造分数）。 */
function FallbackReport({ fallback }: { fallback: JobMatchFallback }) {
  return (
    <>
      <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
        <p className="text-sm font-medium">本次评估未生成匹配度分数</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          模型输出没有通过评分结构或数据完整性校验，已按纯文本保留原文供参考
          {fallback.reason !== "" ? `（${fallback.reason}）` : ""}。需要分数可以点「重新评估」。
        </p>
      </div>
      <pre className="max-h-[56vh] overflow-y-auto rounded-lg border border-border/60 bg-muted/30 p-3 text-xs leading-relaxed break-words whitespace-pre-wrap">
        {fallback.text.trim() === "" ? "（模型没有返回可展示的文本）" : fallback.text}
      </pre>
      <p className="mt-4 pb-1 text-[11px] text-muted-foreground">
        评估于 {formatTime(fallback.evaluatedAt)} · 基于{fallback.resumeSource === "tailored" ? "岗位定制简历" : "主简历"}
      </p>
    </>
  );
}

function FallbackTextBlock({ fallback }: { fallback: JobMatchFallback }) {
  return (
    <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <p className="text-xs font-medium">最近一次评估仅返回纯文本</p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        没有通过评分结构或数据完整性校验，未生成新分数
        {fallback.reason !== "" ? `（${fallback.reason}）` : ""} · 评估于 {formatTime(fallback.evaluatedAt)}
      </p>
      <pre className="mt-2 max-h-64 overflow-y-auto rounded-lg bg-background/60 p-2 text-xs leading-relaxed break-words whitespace-pre-wrap">
        {fallback.text.trim() === "" ? "（模型没有返回可展示的文本）" : fallback.text}
      </pre>
    </div>
  );
}

function TraceDimension({ label, component }: { label: string; component: JobMatchComponent }) {
  const percent = Math.round((component.score / component.maxScore) * 100);
  return (
    <div className="rounded-lg border border-border/60 p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {component.score} / {component.maxScore}
        </span>
      </div>
      <RankBarChart
        className="mb-2"
        hideCategoryAxis
        max={100}
        barSize={8}
        height={16}
        items={[
          {
            label,
            value: Math.max(0, Math.min(100, percent)),
            display: `${component.score} / ${component.maxScore}`,
            color:
              percent >= 75 ? "#10b981" : percent >= 50 ? "#f59e0b" : "#f43f5e",
          },
        ]}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{component.evidence}</p>
    </div>
  );
}

function traceComponents(trace: JobMatchTrace): Array<[string, JobMatchComponent]> {
  return [
    ["核心职责匹配", trace.components.coreDuties],
    ["可迁移证据", trace.components.transferableEvidence],
    ["硬性要求", trace.components.hardRequirements],
    ["工具与行业", trace.components.toolsIndustry],
    ["实际条件", trace.components.practicalFit],
  ];
}

function capKindLabel(kind: JobMatchCapKind): string {
  if (kind === "technical_required") return "必需硬技术缺口";
  if (kind === "sales_acquisition_core") return "核心销售获客缺口";
  return "核心职责迁移较弱";
}

function ScoreDial({ score }: { score: number }) {
  const tone =
    score >= 75
      ? "text-emerald-600 dark:text-emerald-400"
      : score >= 50
        ? "text-amber-600 dark:text-amber-400"
        : "text-rose-600 dark:text-rose-400";
  return (
    <div className="flex shrink-0 flex-col items-center">
      <span className={cn("text-3xl leading-none font-semibold tabular-nums", tone)}>{score}</span>
      <span className="mt-1 text-[11px] text-muted-foreground">/ 100</span>
    </div>
  );
}
