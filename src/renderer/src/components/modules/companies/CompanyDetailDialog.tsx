import { useEffect } from "react";

import { BookOpenText, Pencil, Trash2 } from "lucide-react";

import type { Company } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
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

import { DetailGrid, DetailItem, DetailSection, ExternalLink } from "../shared/detail-bits";

/** 公司行详情：整行点开，原先行菜单里的动作都落到框底。 */
export function CompanyDetailDialog({
  company,
  onClose,
  onEdit,
  onResearch,
  onDelete,
  onOverlayChange,
}: {
  company: Company | null;
  onClose: () => void;
  onEdit: () => void;
  onResearch: () => void;
  onDelete: () => void;
  onOverlayChange: (open: boolean) => void;
}) {
  // 内嵌浏览器是原生视图，弹层用它自己的开关状态兜住程序化打开 / 关闭。
  const open = company !== null;
  useEffect(() => {
    onOverlayChange(open);
    return () => onOverlayChange(false);
  }, [open, onOverlayChange]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[86vh] flex-col gap-4 overflow-hidden sm:max-w-xl">
        {company !== null && (
          <>
            <DialogHeader>
              <DialogTitle className="pr-10">{company.name}</DialogTitle>
              <DialogDescription>
                {`${company.industry === "" ? "未填行业" : company.industry} · 更新于 ${formatTime(company.updatedAt)}`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
              <DetailSection title="公司信息">
                <DetailGrid>
                  <DetailItem label="行业">
                    {company.industry === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      company.industry
                    )}
                  </DetailItem>
                  <DetailItem label="规模">
                    {company.scale === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      company.scale
                    )}
                  </DetailItem>
                  <DetailItem label="城市">
                    {company.city === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      company.city
                    )}
                  </DetailItem>
                  <DetailItem label="来源">
                    {company.source === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      company.source
                    )}
                  </DetailItem>
                  <DetailItem label="官网" className="col-span-2">
                    {company.website === "" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ExternalLink href={company.website} />
                    )}
                  </DetailItem>
                </DetailGrid>
              </DetailSection>

              <DetailSection
                title={
                  company.researchedAt === null
                    ? "调研快照"
                    : `调研快照 · 更新于 ${formatTime(company.researchedAt)}`
                }
              >
                <div className="h-56 overflow-hidden rounded-xl border border-border/60">
                  <DocumentPreview
                    markdown={company.research}
                    emptyText="还没有调研快照。点下面的「调研快照」写一份，或让 Agent 整理。"
                  />
                </div>
              </DetailSection>
            </div>

            <DialogFooter className="flex-row flex-wrap items-center gap-1.5 border-t border-border/60 pt-3 sm:justify-start">
              <Button variant="outline" size="sm" onClick={onEdit}>
                <Pencil />
                编辑资料
              </Button>
              <Button variant="outline" size="sm" onClick={onResearch}>
                <BookOpenText />
                调研快照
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
