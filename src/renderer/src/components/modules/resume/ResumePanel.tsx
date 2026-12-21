import { useCallback, useEffect, useMemo, useState } from "react";

import {
  Check,
  ChevronsUpDown,
  Gauge,
  Globe,
  LoaderCircle,
  Sparkles,
} from "lucide-react";

import type {
  ResumeDocTarget,
  ResumeFinalizeResult,
  ResumeListState,
  ScorecardTarget,
} from "@shared/types";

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
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/format";

import { ModelGateDialog } from "../shared/ModelGateDialog";
import { ResumeEditorCard } from "../shared/ResumeEditorCard";
import { ScorecardDialog } from "../shared/ScorecardDialog";

/**
 * 「写入在线简历」的提示词：只填进对话输入框，由用户补充目标网站后自己发送。
 *
 * 招聘网站不固定（BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾…），所以提示词里不写死
 * 网址；用户没写清楚时，Agent 要先问目标网站，不能默认 BOSS 直聘。
 * 平台细节（入口、分区、保存方式）优先按 browser-playbooks.md 执行。
 */
const ONLINE_RESUME_PROMPT = `请帮我把最新定稿的主简历写入招聘网站的在线简历。

目标网站：请在下面补充（例如 BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾）。
如果我还没写清楚目标网站，先问我要写到哪个招聘网站，不要默认 BOSS 直聘，也不要先打开浏览器操作。

确认网站后：
1. 先用 resume_versions_list / resume_read 读最新定稿主简历（还没有定稿时读当前稿），再读该网站的在线简历页面，看清「我的简历 → 在线简历」这类入口与已有内容。用 EGO LITE：先用 ego_skill 读当前安装版本的指南，再按指南用 ego_run 写操作脚本。需要登录、扫码或人机校验时停下交给我操作，不要尝试绕过。
2. 先 snapshot 看清页面结构和已有内容，再把「要改哪些字段、改成什么」列出来给我确认。主简历里没有的信息一律留空或跳过，绝不编造。
3. 按页面结构逐项填写：求职意向、基本信息、教育经历、工作经历、项目经历、专业技能、自我评价。下拉 / 联动字段按页面给出的选项选，日期按页面要求的格式填。
4. 每写完一段回到页面确认保存成功；任何一次保存 / 提交前，先把这次改动摘要列出来，等我确认再执行。
5. 只动在线简历正文：不改隐私设置、简历公开状态，不上传站内附件，不做任何与简历无关的操作。
6. 整轮做完（或确认放弃、交回我操作）时，在最后一次 ego_run 里 task.finish({ keep: [] }) 关掉自己开的 TaskSpace，不要把它留在 EGO LITE 里。`;

/**
 * 简历面板（resume）：唯一一份主简历的编辑 / 预览 / 定稿版本 / 导出 / 评测 / 写入招聘平台。
 *
 * - 当前稿（resume.md）永远可改；点「定稿」把当前内容抽成不可变版本（v1、v2…）。
 * - 编辑预览左边的下拉不再是「主简历选择器」，而是版本选择器：当前稿 + 各定稿版本
 *   （选到定稿版本时只读预览 / 可导出 PDF，不能编辑）。
 * - 当前稿的编辑器常驻（切去看定稿版本时只隐藏、不卸载），未保存的编辑不会因切换丢失。
 * - 评测：完整性评分是后台任务，报告在弹窗里看（弹层不变）。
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
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [report, setReport] = useState<ScorecardTarget | null>(null);
  const [gateOpen, setGateOpen] = useState(false);

  const apply = useCallback((next: ResumeListState): void => {
    setState(next);
    setSelectedVersion((previous) => {
      if (previous === null) return null;
      return next.versions.some((item) => item.version === previous) ? previous : null;
    });
  }, []);

  useEffect(() => {
    void window.goodjob.resume.list().then(apply);
    // 保存 / 定稿 / Agent 写入都伴随文件变化；代价是一次很小的 list 调用。
    return window.goodjob.resume.onFileChanged(() => {
      void window.goodjob.resume.list().then(apply);
    });
  }, [apply]);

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

  const currentTarget = useMemo<ResumeDocTarget>(() => ({ kind: "main" }), []);
  const versionTarget = useMemo<ResumeDocTarget | null>(
    () => (selectedVersion === null ? null : { kind: "finalized", version: selectedVersion }),
    [selectedVersion],
  );

  const onFinalize = useCallback(
    async (draft: string): Promise<ResumeFinalizeResult> => {
      const result = await window.goodjob.resume.finalize(draft);
      apply(result.state);
      return result;
    },
    [apply],
  );

  const finalizeAction = useMemo(
    () => ({
      available: resumeId !== null && state?.started === true,
      upToDate: state !== null && state.versions.length > 0 && !state.modifiedSinceFinal,
      onFinalize,
    }),
    [onFinalize, resumeId, state],
  );

  const versionMenu = (
    <ResumeVersionMenu
      state={state}
      selectedVersion={selectedVersion}
      onSelect={setSelectedVersion}
    />
  );

  const currentActions = (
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
  );

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* 当前工作稿常驻（切到定稿版本时只隐藏，保留未保存编辑与滚动状态）。 */}
      <div className={cn("min-h-0 flex-1", selectedVersion !== null && "hidden")}>
        <ResumeEditorCard
          className="rounded-none shadow-none"
          target={currentTarget}
          emptyText="简历还是空的：在左边对话里上传旧简历、或直接描述你的经历，Agent 整理写入后就能在这里看到排版效果。"
          headerLeading={versionMenu}
          headerActions={currentActions}
          finalize={finalizeAction}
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

      {selectedVersion !== null && versionTarget !== null && (
        <div className="min-h-0 flex-1">
          <ResumeEditorCard
            key={`finalized-${selectedVersion}-${resumeId ?? ""}`}
            className="rounded-none shadow-none"
            target={versionTarget}
            readOnly
            readOnlyLabel={`定稿 v${selectedVersion} · 只读`}
            emptyText="这个定稿版本内容为空。"
            headerLeading={versionMenu}
          />
        </div>
      )}

      <ModelGateDialog
        open={gateOpen}
        onClose={() => setGateOpen(false)}
        onOpenSettings={host.onOpenModelSettings}
      />
      <ScorecardDialog target={report} onClose={() => setReport(null)} />
    </div>
  );
}

/**
 * 编辑预览左边的版本下拉：当前稿（可编辑）+ 全部定稿版本（最新在前）。
 * 当前稿条目同时显示定稿状态：未定稿 / 已定稿 vN / 有未定稿修改。
 */
function ResumeVersionMenu({
  state,
  selectedVersion,
  onSelect,
}: {
  state: ResumeListState | null;
  selectedVersion: number | null;
  onSelect: (version: number | null) => void;
}) {
  const versions = state?.versions ?? [];
  const latest = versions.at(-1) ?? null;
  const currentStatus =
    state === null
      ? ""
      : versions.length === 0
        ? "未定稿"
        : state.modifiedSinceFinal
          ? "有未定稿修改"
          : `已定稿 v${latest?.version ?? ""}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 max-w-36 justify-between gap-1 px-1.5 font-normal"
          aria-label="切换简历版本"
          disabled={state === null}
        >
          <span className="truncate">
            {selectedVersion === null ? "当前稿" : `定稿 v${selectedVersion}`}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">简历版本</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onSelect(null)}>
          <span className="truncate">当前稿</span>
          <span
            className={cn(
              "text-[11px]",
              state?.modifiedSinceFinal === true
                ? "text-[var(--status-warn)]"
                : "text-muted-foreground",
            )}
          >
            {currentStatus}
          </span>
          <Check
            className={cn(
              "ml-auto size-4",
              selectedVersion === null ? "opacity-100" : "opacity-0",
            )}
          />
        </DropdownMenuItem>
        {versions.length > 0 && <DropdownMenuSeparator />}
        {versions.length > 0 && (
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            定稿版本
          </DropdownMenuLabel>
        )}
        {[...versions].reverse().map((version) => {
          const active = selectedVersion === version.version;
          return (
            <DropdownMenuItem
              key={version.version}
              onSelect={() => onSelect(version.version)}
            >
              <span className="truncate">v{version.version}</span>
              {version.version === latest?.version && (
                <span className="rounded-full bg-foreground/[0.06] px-1.5 text-[10px] text-muted-foreground">
                  最新
                </span>
              )}
              <span className="text-[11px] text-muted-foreground">
                {formatTime(version.finalizedAt)}
              </span>
              <Check
                className={cn("ml-auto size-4", active ? "opacity-100" : "opacity-0")}
              />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
