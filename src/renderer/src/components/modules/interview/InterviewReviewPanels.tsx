import { useState } from "react";

import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Lightbulb,
  LoaderCircle,
  RotateCw,
} from "lucide-react";

import type {
  Interview,
  InterviewReview,
  InterviewReviewDimension,
  InterviewReviewVerdict,
  InterviewRound,
  InterviewRoundAssessment,
} from "@shared/types";

import { AssistantMarkdown } from "@/components/chat/AssistantMarkdown";
import { DocumentPreview } from "@/components/document/DocumentPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const VERDICT_META: Record<
  InterviewReviewVerdict,
  { label: string; className: string }
> = {
  strong: {
    label: "表现突出",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  mixed: {
    label: "表现一般",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  weak: {
    label: "待提升",
    className: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  },
};

const REFERENCE_LABEL = "参考回答思路（不是标准答案）";

/** 总评分 / 综合参考分徽标：null 显示灰色「未评分」。 */
export function ReviewScoreBadge({ score }: { score: number | null }) {
  if (score === null) {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        未评分
      </Badge>
    );
  }
  const tone = score >= 75 ? "default" : score >= 50 ? "secondary" : "outline";
  return (
    <Badge variant={tone} className="tabular-nums">
      {score}
    </Badge>
  );
}

/** 复盘右栏卡：按状态显示生成中占位 / 失败重试 / 结构化复盘卡 / 旧 Markdown 总评卡。 */
export function ReviewPanel({
  interview,
  retrying,
  onRetry,
}: {
  interview: Interview;
  retrying: boolean;
  onRetry: () => void;
}) {
  const review = interview.review;
  if (review !== null) {
    const structured =
      review.dimensions !== undefined &&
      review.dimensions.length === 4 &&
      review.roundAssessments !== undefined;
    if (structured) return <StructuredReviewCard interview={interview} review={review} />;
    return <LegacyReviewCard interview={interview} review={review} />;
  }
  if (interview.reviewStatus === "generating") return <GeneratingReviewCard />;
  return (
    <FailedReviewCard
      reason={interview.reviewError ?? "复盘生成失败，请重试。"}
      retrying={retrying}
      onRetry={onRetry}
    />
  );
}

function GeneratingReviewCard() {
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <span className="text-sm font-medium">复盘</span>
        <Badge variant="secondary" className="gap-1">
          <LoaderCircle className="animate-spin" />
          复盘中
        </Badge>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
        <div>
          <p className="text-sm font-medium">复盘生成中…</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            独立评估器正在复盘本场问答，完成后会在这里显示结构化复盘。
          </p>
        </div>
        <div className="w-full max-w-xs space-y-2" aria-hidden="true">
          <div className="mx-auto h-2.5 w-3/4 animate-pulse rounded-full bg-muted" />
          <div className="mx-auto h-2.5 w-1/2 animate-pulse rounded-full bg-muted/80" />
          <div className="mx-auto h-2.5 w-2/3 animate-pulse rounded-full bg-muted/60" />
        </div>
      </div>
    </div>
  );
}

function FailedReviewCard({
  reason,
  retrying,
  onRetry,
}: {
  reason: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <span className="text-sm font-medium">复盘</span>
        <Badge variant="destructive" className="gap-1">
          <CircleAlert />
          复盘失败
        </Badge>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <CircleAlert className="size-6 text-destructive" />
        <p className="text-sm font-medium">复盘生成失败</p>
        <p className="max-w-xs break-words text-xs leading-relaxed text-muted-foreground">
          {reason}
        </p>
        <Button size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
          <RotateCw className={cn(retrying && "animate-spin")} />
          重试
        </Button>
      </div>
    </div>
  );
}

/** 旧记录（旧 Markdown 总评，无结构化字段）：保持旧样式，不出现重新评估入口。 */
function LegacyReviewCard({
  interview,
  review,
}: {
  interview: Interview;
  review: InterviewReview;
}) {
  const freeFormat = interview.config.format === "free";
  const unit = freeFormat ? "题" : "轮";
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <span className="text-sm font-medium">总评</span>
        <ReviewScoreBadge score={review.score} />
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {formatTime(interview.finishedAt)}
        </span>
      </div>
      <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-auto p-3">
        <section className="overflow-hidden rounded-xl border border-border/60">
          <DocumentPreview markdown={review.overall} emptyText="总评正文为空。" />
        </section>

        {review.strengths.length > 0 && (
          <ReviewList
            title="亮点"
            icon={<CircleCheck className="text-emerald-600 dark:text-emerald-400" />}
            items={review.strengths}
          />
        )}
        {review.weaknesses.length > 0 && (
          <ReviewList
            title="风险与不足"
            icon={<CircleAlert className="text-amber-600 dark:text-amber-400" />}
            items={review.weaknesses}
          />
        )}
        {review.suggestions.length > 0 && (
          <ReviewList
            title="改进建议"
            icon={<Lightbulb className="text-sky-600 dark:text-sky-400" />}
            items={review.suggestions}
          />
        )}

        {interview.rounds.length > 0 && (
          <section>
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">
              {freeFormat ? "问答记录" : "逐轮记录"}
            </h3>
            <ol className="space-y-3">
              {interview.rounds.map((round) => (
                <li key={round.no} className="border-l-2 border-border/60 pl-3">
                  <p className="text-[11px] font-medium tracking-wide text-muted-foreground">
                    第 {round.no} {unit}
                  </p>
                  <p className="mt-0.5 text-sm font-medium">{round.question}</p>
                  {round.followUps?.map((followUp, index) => (
                    <p key={index} className="mt-1 text-xs text-muted-foreground">
                      追问：{followUp}
                    </p>
                  ))}
                  <p className="mt-1 text-xs leading-relaxed">
                    {round.answer === "" ? "（未记录回答）" : round.answer}
                  </p>
                  {round.note !== undefined && (
                    <p className="mt-1 rounded-md bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
                      小结：{round.note}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </div>
  );
}

/** 新流程的结构化复盘卡（§3.2）。 */
function StructuredReviewCard({
  interview,
  review,
}: {
  interview: Interview;
  review: InterviewReview;
}) {
  const unit = interview.config.format === "free" ? "题" : "轮";
  const dimensions = review.dimensions ?? [];
  const assessments = review.roundAssessments ?? [];
  const roundsByNo = new Map(interview.rounds.map((round) => [round.no, round]));

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <div className="shrink-0 border-b border-border/60 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-sm font-medium">复盘总评</span>
          <ReviewScoreBadge score={review.score} />
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatTime(interview.finishedAt)}
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
          复盘由 AI 根据本场问答生成，仅供参考
        </p>
      </div>
      <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-auto p-3">
        <section className="min-w-0">
          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">总体结论</h3>
          <div className="min-w-0 break-words text-sm leading-relaxed">
            <AssistantMarkdown>{review.overall}</AssistantMarkdown>
          </div>
        </section>

        <section className="min-w-0">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">四维总览</h3>
          <div className="space-y-2">
            {dimensions.map((dimension) => (
              <DimensionCard key={dimension.id} dimension={dimension} unit={unit} />
            ))}
          </div>
        </section>

        <section className="min-w-0">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">逐题复盘</h3>
          {assessments.length === 0 ? (
            <p className="text-xs text-muted-foreground">本场没有可复盘的问答记录。</p>
          ) : (
            <ol className="space-y-2">
              {assessments.map((assessment) => (
                <RoundAssessmentCard
                  key={assessment.roundNo}
                  assessment={assessment}
                  round={roundsByNo.get(assessment.roundNo)}
                  unit={unit}
                />
              ))}
            </ol>
          )}
        </section>

        {review.strengths.length > 0 && (
          <ReviewList
            title="亮点"
            icon={<CircleCheck className="text-emerald-600 dark:text-emerald-400" />}
            items={review.strengths}
          />
        )}
        {review.weaknesses.length > 0 && (
          <ReviewList
            title="风险与不足"
            icon={<CircleAlert className="text-amber-600 dark:text-amber-400" />}
            items={review.weaknesses}
          />
        )}
        {review.suggestions.length > 0 && (
          <ReviewList
            title="改进建议"
            icon={<Lightbulb className="text-sky-600 dark:text-sky-400" />}
            items={review.suggestions}
          />
        )}

        <p className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          以上复盘由 AI 根据本场问答生成，仅供参考，不代表真实面试结论。
        </p>
      </div>
    </div>
  );
}

function DimensionCard({
  dimension,
  unit,
}: {
  dimension: InterviewReviewDimension;
  unit: string;
}) {
  const unassessed = dimension.score === null;
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border p-2.5",
        unassessed
          ? "border-dashed border-border/60 bg-muted/30 text-muted-foreground"
          : "border-border/60 bg-card",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={cn("text-sm font-medium", unassessed && "text-muted-foreground")}
        >
          {dimension.name}
        </span>
        {unassessed ? (
          <Badge
            variant="outline"
            className="ml-auto border-border/60 text-[10px] font-normal text-muted-foreground"
          >
            未考察到
          </Badge>
        ) : (
          <span className="ml-auto shrink-0 text-xs font-medium tabular-nums">
            {dimension.score}/100
          </span>
        )}
      </div>
      {!unassessed && (
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary/80"
            style={{ width: `${dimension.score}%` }}
          />
        </div>
      )}
      <p
        className={cn(
          "mt-2 break-words text-xs leading-relaxed",
          unassessed ? "text-muted-foreground" : "text-foreground/90",
        )}
      >
        {dimension.comment}
      </p>
      {dimension.evidence.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {dimension.evidence.map((evidence, index) => (
            <li
              key={`${evidence.roundNo}-${index}`}
              className="min-w-0 rounded-lg bg-muted/50 px-2 py-1.5"
            >
              <p className="text-[11px] font-medium text-muted-foreground">
                第 {evidence.roundNo} {unit} · 原话
              </p>
              <QuoteText quote={evidence.quote} />
              {evidence.note !== undefined && (
                <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
                  {evidence.note}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QuoteText({ quote }: { quote: string }) {
  const [expanded, setExpanded] = useState(false);
  const longQuote = quote.length > 80;
  return (
    <div className="min-w-0">
      <p
        className={cn(
          "break-words text-xs leading-relaxed",
          longQuote && !expanded && "line-clamp-2",
        )}
      >
        「{quote}」
      </p>
      {longQuote && (
        <button
          type="button"
          className="mt-0.5 text-[11px] text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "收起" : "展开"}
        </button>
      )}
    </div>
  );
}

function RoundAssessmentCard({
  assessment,
  round,
  unit,
}: {
  assessment: InterviewRoundAssessment;
  round: InterviewRound | undefined;
  unit: string;
}) {
  const meta = VERDICT_META[assessment.verdict] ?? VERDICT_META.mixed;
  const [referenceOpen, setReferenceOpen] = useState(false);
  return (
    <li className="min-w-0 rounded-xl border border-border/60 p-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          第 {assessment.roundNo} {unit}
        </span>
        <Badge
          variant="outline"
          className={cn("h-4 px-1.5 text-[10px] font-normal", meta.className)}
        >
          {meta.label}
        </Badge>
      </div>
      {round !== undefined && (
        <>
          <p className="mt-1.5 break-words text-sm font-medium">{round.question}</p>
          {round.followUps?.map((followUp, index) => (
            <p key={index} className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
              追问：{followUp}
            </p>
          ))}
          <div className="mt-1.5 min-w-0">
            <p className="text-[11px] font-medium text-muted-foreground">回答要点</p>
            <p className="mt-0.5 break-words text-xs leading-relaxed text-foreground/90">
              {round.answer.trim() === "" ? "（未记录回答）" : round.answer}
            </p>
          </div>
        </>
      )}
      <p className="mt-2 break-words rounded-lg bg-muted/50 px-2 py-1.5 text-xs leading-relaxed">
        {assessment.summary}
      </p>
      {assessment.gaps.length > 0 && (
        <div className="mt-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">缺什么</p>
          <ul className="mt-0.5 space-y-0.5">
            {assessment.gaps.map((gap, index) => (
              <li key={index} className="flex gap-1.5 break-words text-xs leading-relaxed">
                <span className="mt-[6px] size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                <span className="min-w-0">{gap}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {assessment.referenceAnswer !== undefined && (
        <Collapsible open={referenceOpen} onOpenChange={setReferenceOpen} className="mt-2">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex w-full min-w-0 items-center gap-1.5 rounded-lg border border-border/60 bg-muted/30 px-2 py-1.5 text-left text-xs font-medium outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/30"
              aria-expanded={referenceOpen}
            >
              <ChevronRight
                className={cn(
                  "size-3.5 shrink-0 transition-transform",
                  referenceOpen && "rotate-90",
                )}
              />
              <span className="min-w-0 break-words">{REFERENCE_LABEL}</span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1.5 rounded-lg border border-border/50 bg-muted/20 px-2.5 py-2">
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">
              {stripReferenceLabel(assessment.referenceAnswer)}
            </p>
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}

function stripReferenceLabel(text: string): string {
  const stripped = text
    .replace(/^\s*参考回答思路（不是标准答案）[:：]?\s*/u, "")
    .trim();
  return stripped === "" ? text : stripped;
}

function ReviewList({
  title,
  icon,
  items,
}: {
  title: string;
  icon: React.ReactNode;
  items: string[];
}) {
  return (
    <section>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {icon}
        {title}
      </h3>
      <ul className="space-y-1">
        {items.map((item, index) => (
          <li key={index} className="flex gap-1.5 text-sm leading-relaxed">
            <span className="mt-[7px] size-1 shrink-0 rounded-full bg-muted-foreground/50" />
            <span className="min-w-0 break-words">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
