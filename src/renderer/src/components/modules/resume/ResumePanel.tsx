import { useCallback, useEffect, useState } from "react";

import {
  Check,
  ChevronsUpDown,
  Gauge,
  Globe,
  LoaderCircle,
  Plus,
  Sparkles,
} from "lucide-react";

import type { ResumeListState, ScorecardTarget } from "@shared/types";

import { useRunningTask, useTaskLaunch } from "@/components/shell/use-task-launch";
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
 * 「写入在线简历」的提示词：只填进对话输入框，由用户补充目标网站后自己发送。
 *
 * 招聘网站不固定（BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾…），所以提示词里不写死
 * 网址；用户没写清楚时，Agent 要先问目标网站，不能默认 BOSS 直聘。
 * 平台细节（入口、分区、保存方式）优先按 browser-playbooks.md 执行。
 */
const ONLINE_RESUME_PROMPT = `请帮我把当前主简历写入招聘网站的在线简历。

目标网站：请在下面补充（例如 BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾）。
如果我还没写清楚目标网站，先问我要写到哪个招聘网站，不要默认 BOSS 直聘，也不要先打开浏览器操作。

确认网站后：
1. 先读当前主简历和该网站的在线简历页面，看清「我的简历 → 在线简历」这类入口与已有内容。用 EGO LITE：先用 ego_skill 读当前安装版本的指南，再按指南用 ego_run 写操作脚本。需要登录、扫码或人机校验时停下交给我操作，不要尝试绕过。
2. 先 snapshot 看清页面结构和已有内容，再把「要改哪些字段、改成什么」列出来给我确认。主简历里没有的信息一律留空或跳过，绝不编造。
3. 按页面结构逐项填写：求职意向、基本信息、教育经历、工作经历、项目经历、专业技能、自我评价。下拉 / 联动字段按页面给出的选项选，日期按页面要求的格式填。
4. 每写完一段回到页面确认保存成功；任何一次保存 / 提交前，先把这次改动摘要列出来，等我确认再执行。
5. 只动在线简历正文：不改隐私设置、简历公开状态，不上传站内附件，不做任何与简历无关的操作。
6. 整轮做完（或确认放弃、交回我操作）时，在最后一次 ego_run 里 task.finish({ keep: [] }) 关掉自己开的 TaskSpace，不要把它留在 EGO LITE 里。`;

/**
 * 简历面板（resume）：主简历的编辑 / 预览 / 导出 / 评测 / 写入招聘平台。
 *
 * `ResumeEditorCard` 原样嵌入（编辑与预览两个模式，CodeMirror 换行、纸面
 * 760px 自适应），这里只在它上面加两条这一页专属的东西：
 * - **主简历选择器**：`ResumeStore` 一直支持多份主简历，但旧界面没有入口，
 *   一个工作空间实际只能用一份；页签化之后这里是最自然的位置。
 * - **评测**：完整性评分是后台任务，报告在弹窗里看（弹层不变）。
 */
export function ResumePanel({
  host,
}: {
  host: {
    modelReady: boolean;
    onOpenModelSettings: () => void;
    /** 把「写入在线简历」的提示词填进主对话输入框（不自动发送）。 */
    onPromptDraft: (text: string) => void;
  };
}) {
  const [state, setState] = useState<ResumeListState | null>(null);
  const [report, setReport] = useState<ScorecardTarget | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [deleting, setDeleting] = useState(false);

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
  const evaluatingTask = useRunningTask("resume-integrity", resumeId);
  const evaluateTask = useTaskLaunch(evaluatingTask, "简历完整性");

  const evaluate = (): void => {
    if (resumeId === null) return;
    if (!host.modelReady) {
      setGateOpen(true);
      return;
    }
    evaluateTask.launch(() => window.goodjob.tasks.run("resume-integrity", resumeId));
  };

  const resumeSelector = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 max-w-36 justify-between gap-1 px-1.5 font-normal"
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
  );

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="min-h-0 flex-1">
        <ResumeEditorCard
          className="rounded-none shadow-none"
          target={{ kind: "main" }}
          emptyText="简历还是空的：在左边对话里上传旧简历、或直接描述你的经历，Agent 整理写入后就能在这里看到排版效果。"
          headerLeading={resumeSelector}
          headerActions={
            <>
              <Button
                variant="ghost"
                size="xs"
                className="gap-1 px-1 text-xs text-muted-foreground"
                disabled={resumeId === null || state?.started !== true}
                title={
                  state?.started === true ? undefined : "主简历还没有内容，填上之后再写入在线简历"
                }
                onClick={() => {
                  if (resumeId === null) return;
                  // 没有可用模型就没法让 Agent 干活：走统一的模型门禁，不伪造结果。
                  if (!host.modelReady) {
                    setGateOpen(true);
                    return;
                  }
                  // 只填输入框，不自动发送：目标招聘网站由用户自己补充。
                  host.onPromptDraft(ONLINE_RESUME_PROMPT);
                }}
              >
                <Globe className="size-3.5" />
                写入在线简历
              </Button>
              <Button
                ref={evaluateTask.buttonRef}
                variant="ghost"
                size="xs"
                className="gap-1 px-1 text-xs text-muted-foreground"
                disabled={resumeId === null || evaluateTask.busy}
                aria-busy={evaluateTask.busy}
                onClick={evaluate}
              >
                {evaluateTask.busy ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                {evaluateTask.busy ? "评测中…" : "评测"}
              </Button>
              {resumeId !== null && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="gap-1 px-1 text-xs text-muted-foreground"
                  onClick={() => setReport({ kind: "integrity", resumeId })}
                >
                  <Gauge className="size-3.5" />
                  报告
                </Button>
              )}
            </>
          }
          banner={
            evaluateTask.error === null ? null : (
              <p
                className="shrink-0 border-b border-border/60 bg-destructive/5 px-3 py-2 text-[11px] leading-relaxed text-destructive"
                role="alert"
              >
                {evaluateTask.error}
              </p>
            )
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

