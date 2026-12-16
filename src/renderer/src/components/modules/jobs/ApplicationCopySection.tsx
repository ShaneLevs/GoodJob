import { ChevronRight } from "lucide-react";

import type { Job } from "@shared/types";

import { Button } from "@/components/ui/button";
import { formatTime } from "@/lib/format";

import { DetailSection } from "../shared/detail-bits";

/** 紧凑状态摘要：不展开正文，只给一眼状态。 */
function CopyStatus({ value }: { value: Job["greeting"] | Job["selfIntro"] }) {
  if (value === null) return <span className="text-muted-foreground">未生成</span>;
  if (value.confirmedAt !== null) {
    return <span className="text-foreground">已确认 · {formatTime(value.confirmedAt)}</span>;
  }
  return <span className="text-foreground">草稿（待确认）</span>;
}

/**
 * 岗位详情「岗位信息」下方的紧凑「投递文案」摘要区（2026-12-17）。
 *
 * 只显示招呼语 / 自我介绍各自的状态与打开入口，不渲染正文编辑框或操作按钮；
 * 完整生成、编辑、确认、复制都在 ApplicationCopyDialog 弹窗里。
 */
export function ApplicationCopySection({ job, onOpen }: { job: Job; onOpen: () => void }) {
  return (
    <DetailSection title="投递文案">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-muted/40 p-3 text-xs">
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">招呼语</span>
          <CopyStatus value={job.greeting} />
        </span>
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">自我介绍</span>
          <CopyStatus value={job.selfIntro} />
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto h-7 px-2.5"
          aria-haspopup="dialog"
          onClick={onOpen}
        >
          打开投递文案
          <ChevronRight />
        </Button>
      </div>
    </DetailSection>
  );
}
