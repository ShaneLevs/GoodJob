import { useCallback, useEffect, useState } from "react";

import { Check, ChevronsUpDown, Gauge, LoaderCircle, Plus, Sparkles } from "lucide-react";

import type { ResumeListState, ScorecardTarget } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { ModelGateDialog } from "../shared/ModelGateDialog";
import { ResumeEditorCard } from "../shared/ResumeEditorCard";
import { ScorecardDialog } from "../shared/ScorecardDialog";
import { DeleteDialog } from "../shared/DeleteDialog";

/**
 * 简历面板（`resume`）：主简历的编辑 / 预览 / 导出 / 评测。
 *
 * `ResumeEditorCard` 原样嵌入（编辑与预览两个模式，CodeMirror 换行、纸面
 * 760px 自适应），这里只在它上面加两条这一页专属的东西：
 * - **主简历选择器**：`ResumeStore` 一直支持多份主简历，但旧界面没有入口，
 *   一个工作区实际只能用一份；页签化之后这里是最自然的位置。
 * - **评测**：完整性评分是后台任务，报告在弹窗里看（弹层不变）。
 */
export function ResumePanel({
  host,
}: {
  host: {
    modelReady: boolean;
    onOpenModelSettings: () => void;
  };
}) {
  const [state, setState] = useState<ResumeListState | null>(null);
  const [report, setReport] = useState<ScorecardTarget | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  const apply = useCallback((next: ResumeListState): void => setState(next), []);

  useEffect(() => {
    void window.goodjob.resume.list().then(apply);
    // 新建 / 重命名 / 切换主简历都伴随文件变化；代价是一次很小的 list 调用。
    return window.goodjob.resume.onFileChanged(() => {
      void window.goodjob.resume.list().then(apply);
    });
  }, [apply]);

  const current = state?.items.find((item) => item.id === state.currentId) ?? null;
  const resumeId = state?.currentId ?? null;

  const evaluate = (): void => {
    if (resumeId === null) return;
    if (!host.modelReady) {
      setGateOpen(true);
      return;
    }
    setEvaluating(true);
    void window.goodjob.tasks
      .run("resume-integrity", resumeId)
      .finally(() => setEvaluating(false));
  };

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* 面板头：简历选择器 + 这一页专属动作（评测在编辑器头上，那里也有一个入口）。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 max-w-56 justify-between gap-2 px-2 font-normal"
              aria-label="切换主简历"
              disabled={state === null}
            >
              <span className="truncate">{current?.name ?? "主简历"}</span>
              <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs text-muted-foreground">主简历</DropdownMenuLabel>
            {(state?.items ?? []).map((item) => {
              const active = item.id === state?.currentId;
              return (
                <DropdownMenuItem
                  key={item.id}
                  onSelect={() => {
                    if (active) return;
                    void window.goodjob.resume.select(item.id).then(apply);
                  }}
                >
                  <span className="truncate">{item.name}</span>
                  <Check className={cn("ml-auto size-4", active ? "opacity-100" : "opacity-0")} />
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setNaming("new")}>
              <Plus />
              新建简历
            </DropdownMenuItem>
            <DropdownMenuItem disabled={current === null} onSelect={() => setNaming("rename")}>
              重命名当前简历
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={(state?.items.length ?? 0) <= 1}
              variant="destructive"
              onSelect={() => setDeleting(true)}
            >
              删除当前简历
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={resumeId === null} onClick={evaluate}>
            {evaluating ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
            评测
          </Button>
          {resumeId !== null && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setReport({ kind: "integrity", resumeId })}
            >
              <Gauge />
              报告
            </Button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 p-2">
        <ResumeEditorCard
          target={{ kind: "main" }}
          emptyText="简历还是空的：在左边对话里上传旧简历、或直接描述你的经历，Agent 整理写入后就能在这里看到排版效果。"
          onOpenReport={
            resumeId === null ? undefined : () => setReport({ kind: "integrity", resumeId })
          }
        />
      </div>

      <NameDialog
        mode={naming}
        initial={current?.name ?? ""}
        onClose={() => setNaming(null)}
        onSubmit={(name) => {
          const request =
            naming === "new"
              ? window.goodjob.resume.create(name)
              : window.goodjob.resume.rename(resumeId ?? "", name);
          void request.then(apply).finally(() => setNaming(null));
        }}
      />
      <DeleteDialog
        open={deleting}
        title={`删除「${current?.name ?? ""}」？`}
        description="这份主简历连同它的定制稿、话术与评分报告都会从磁盘删除，无法恢复。"
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          if (resumeId === null) return;
          const next = await window.goodjob.resume.remove(resumeId);
          apply(next);
        }}
      />
      <ModelGateDialog
        open={gateOpen}
        onClose={() => setGateOpen(false)}
        onOpenSettings={host.onOpenModelSettings}
      />
      <ScorecardDialog target={report} onClose={() => setReport(null)} />
    </div>
  );
}

function NameDialog({
  mode,
  initial,
  onClose,
  onSubmit,
}: {
  mode: "new" | "rename" | null;
  initial: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [value, setValue] = useState("");

  useEffect(() => {
    if (mode !== null) setValue(mode === "rename" ? initial : "");
  }, [mode, initial]);

  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{mode === "new" ? "新建主简历" : "重命名主简历"}</DialogTitle>
          <DialogDescription>
            名字只进索引，磁盘目录名始终是 ID——改名不会动已写的文件。
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={value}
          placeholder="如：后端简历"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && value.trim() !== "") onSubmit(value.trim());
          }}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button disabled={value.trim() === ""} onClick={() => onSubmit(value.trim())}>
            {mode === "new" ? "创建" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
