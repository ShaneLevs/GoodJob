import {
  FileText,
  LoaderCircle,
  MessageSquareText,
  Pencil,
  Send,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";

import type { Job, PipelineConfig, ScriptDoc } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/format";

import { GreetingSection } from "./GreetingSection";
import { ScriptStatusBadge } from "./ScriptDialog";
import { stageDotClass } from "../shared/table-bits";
import { DetailGrid, DetailItem, DetailSection, ExternalLink } from "../shared/detail-bits";

/** 岗位行详情：整行点开，原先行菜单里的动作都落到框底。 */
export function JobDetailDialog({
  job,
  company,
  stage,
  pipeline,
  script,
  hasTailored,
  evaluating,
  onClose,
  onGenerateResume,
  onEvaluate,
  onScript,
  onInterview,
  onAdvance,
  onEdit,
  onDelete,
  onOpenScorecard,
  onGreetingSaved,
}: {
  job: Job | null;
  company: { name: string; dangling: boolean } | null;
  stage: { name: string; index: number; final: boolean; at: string | null } | null;
  pipeline: PipelineConfig | null;
  script: ScriptDoc | null;
  hasTailored: boolean;
  evaluating: boolean;
  onClose: () => void;
  onGenerateResume: () => void;
  onEvaluate: () => void;
  onScript: () => void;
  onInterview: () => void;
  onAdvance: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenScorecard: () => void;
  /** 招呼语保存 / 生成后重拉岗位（详情按 id 定位，重拉会刷新这里）。 */
  onGreetingSaved?: () => void;
}) {
  const open = job !== null;

  const stages = pipeline?.stages ?? [];
  const companyLabel =
    company === null || company.name === ""
      ? "未关联公司"
      : company.dangling
        ? "公司已删除"
        : company.name;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[86vh] flex-col gap-4 overflow-hidden sm:max-w-3xl">
        {job !== null && company !== null && stage !== null && (
          <>
            <DialogHeader>
              <DialogTitle className="pr-10">{job.title}</DialogTitle>
              <DialogDescription>
                {`${companyLabel} · 更新于 ${formatTime(job.updatedAt)}`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
              <DetailSection title="岗位信息">
                <DetailGrid>
                  <DetailItem label="公司">
                    {company.dangling ? (
                      <span className="text-destructive">{company.name}</span>
                    ) : (
                      (company.name || <span className="text-muted-foreground">—</span>)
                    )}
                  </DetailItem>
                  <DetailItem label="薪资带">
                    {job.salaryBand === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      job.salaryBand
                    )}
                  </DetailItem>
                  <DetailItem label="Base地">
                    {job.baseLocation === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      job.baseLocation
                    )}
                  </DetailItem>
                  <DetailItem label="匹配度">
                    {evaluating ? (
                      <Badge variant="secondary" className="gap-1">
                        <LoaderCircle className="animate-spin" />
                        评估中
                      </Badge>
                    ) : job.matchReport !== null ? (
                      <button
                        type="button"
                        className="rounded-md text-left underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
                        onClick={onOpenScorecard}
                      >
                        <span className="font-medium tabular-nums">{job.matchReport.score} 分</span>
                        <span className="ml-1 text-xs text-muted-foreground">
                          {job.matchReport.trace?.reviewed === true ? "查看评分卡（已二次复核）" : "查看评分卡"}
                        </span>
                      </button>
                    ) : job.prefilterSkip !== null ? (
                      <div className="grid gap-0.5">
                        <span className="text-sm text-muted-foreground">已跳过评估</span>
                        <span className="text-xs leading-relaxed text-muted-foreground">
                          {job.prefilterSkip.reason}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {formatTime(job.prefilterSkip.at)} · 可在左栏「求职偏好」页调整
                        </span>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">未评估</span>
                    )}
                  </DetailItem>
                  <DetailItem label="话术">
                    {script !== null ? (
                      <ScriptStatusBadge doc={script} />
                    ) : (
                      <span className="text-muted-foreground">未生成</span>
                    )}
                  </DetailItem>
                  <DetailItem label="当前投递">
                    {job.timeline.length === 0 ? (
                      <span className="text-muted-foreground">未投递</span>
                    ) : (
                      <div className="grid gap-0.5">
                        <span className="inline-flex items-center gap-1.5">
                          <span className={cn("size-1.5 rounded-full", stageDotClass(stage.index))} />
                          <span>{stage.name}</span>
                          {stage.index < 0 && (
                            <span className="text-[11px] text-muted-foreground">（不在流水线）</span>
                          )}
                          {stage.final && (
                            <span className="text-muted-foreground" title="终态">
                              ∎
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatTime(stage.at)}
                        </span>
                      </div>
                    )}
                  </DetailItem>
                  <DetailItem label="链接">
                    {job.url === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ExternalLink href={job.url} />
                    )}
                  </DetailItem>
                  {job.hrActive !== "" && (
                    <DetailItem label="招聘者活跃度">
                      <span className="text-muted-foreground">{job.hrActive}</span>
                    </DetailItem>
                  )}
                </DetailGrid>
              </DetailSection>

              <GreetingSection job={job} onSaved={onGreetingSaved ?? (() => {})} />

              {job.note !== "" && (
                <DetailSection title="投递备注">
                  <p className="text-sm whitespace-pre-wrap">{job.note}</p>
                </DetailSection>
              )}

              {job.offer !== null && (
                <DetailSection title="Offer">
                  <div className="grid gap-2 rounded-xl bg-muted/40 p-3">
                    <DetailGrid className="gap-y-2">
                      <DetailItem label="薪资">
                        {job.offer.salary === "" ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          job.offer.salary
                        )}
                      </DetailItem>
                      <DetailItem label="期权 / 其他">
                        {job.offer.equity === "" ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          job.offer.equity
                        )}
                      </DetailItem>
                    </DetailGrid>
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
                        <span className="text-muted-foreground tabular-nums">
                          {formatTime(entry.at)}
                        </span>
                        {entry.note !== "" && (
                          <span className="text-muted-foreground">· {entry.note}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </DetailSection>
              )}

              <DetailSection title="JD 原文">
                <div className="h-56 overflow-hidden rounded-xl border border-border/60">
                  <DocumentPreview markdown={job.jd} emptyText="还没有填 JD。" />
                </div>
              </DetailSection>
            </div>

            <DialogFooter className="flex-row flex-wrap items-center gap-1.5 border-t border-border/60 pt-3 sm:justify-start">
              <Button variant="outline" size="sm" onClick={onGenerateResume}>
                <FileText />
                {hasTailored ? "定制简历" : "生成简历"}
              </Button>
              <Button variant="outline" size="sm" disabled={evaluating} onClick={onEvaluate}>
                <Sparkles />
                {job.matchReport === null ? "简历评估" : "重新评估"}
              </Button>
              <Button variant="outline" size="sm" onClick={onScript}>
                <MessageSquareText />
                话术管理
              </Button>
              <Button variant="outline" size="sm" onClick={onInterview}>
                <Users />
                模拟面试
              </Button>
              <Button variant="outline" size="sm" onClick={onAdvance}>
                <Send />
                {job.timeline.length === 0 ? "标记投递" : "推进状态"}
              </Button>
              <Button variant="ghost" size="sm" onClick={onEdit}>
                <Pencil />
                编辑
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={onDelete}
              >
                <Trash2 />
                删除
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
