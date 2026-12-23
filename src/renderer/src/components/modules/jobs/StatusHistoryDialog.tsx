import type { Job, PipelineConfig } from "@shared/types";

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
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { stageDotClass } from "../shared/table-bits";

/** 岗位状态变更记录弹窗：完整展示历史流转（阶段、时间）与每次切换时的备注。 */
export function StatusHistoryDialog({
  job,
  pipeline,
  onClose,
}: {
  job: Job | null;
  pipeline: PipelineConfig | null;
  onClose: () => void;
}) {
  const stages = pipeline?.stages ?? [];
  const timeline = job?.timeline ?? [];
  const lastIndex = timeline.length - 1;

  return (
    <Dialog
      open={job !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>状态变更记录</DialogTitle>
          <DialogDescription>
            {job === null
              ? ""
              : timeline.length === 0
                ? `「${job.title}」还没有投递记录。`
                : `「${job.title}」的投递状态流转，按时间从早到晚排列，共 ${timeline.length} 条。`}
          </DialogDescription>
        </DialogHeader>

        {timeline.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            在岗位详情里点「标记投递」记录第一次状态；每次推进都可以填写备注。
          </p>
        ) : (
          <ol className="max-h-[60vh] overflow-y-auto pr-1">
            {timeline.map((entry, index) => {
              const stageIndex = stages.findIndex((stage) => stage.name === entry.stage);
              const final = stages[stageIndex]?.final ?? false;
              const isCurrent = index === lastIndex;
              return (
                <li
                  key={`${entry.at}-${entry.stage}-${index}`}
                  className="relative flex gap-3 pb-4 last:pb-0"
                >
                  {index < lastIndex && (
                    <span
                      aria-hidden
                      className="absolute top-3 left-[5px] h-[calc(100%-0.5rem)] w-px bg-border"
                    />
                  )}
                  <span
                    className={cn(
                      "relative mt-1.5 size-3 shrink-0 rounded-full ring-4 ring-popover",
                      stageDotClass(stageIndex),
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-medium">{entry.stage}</span>
                      {final && (
                        <Badge variant="outline" className="text-[10px] font-normal">
                          终态
                        </Badge>
                      )}
                      {isCurrent && (
                        <Badge variant="secondary" className="text-[10px] font-normal">
                          当前
                        </Badge>
                      )}
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                        {formatTime(entry.at)}
                      </span>
                    </div>
                    {entry.note !== "" && (
                      <p className="mt-1.5 rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
                        {entry.note}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
