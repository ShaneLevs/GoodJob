import { useCallback, useEffect, useState } from "react";

import {
  Check,
  ChevronsUpDown,
  Gauge,
  Globe,
  LoaderCircle,
  Plus,
  Sparkles,
  TriangleAlert,
} from "lucide-react";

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
 * 「写入 BOSS 直聘在线简历」的指令。
 *
 * 这是**自动发送**的一轮任务（用户已经在前面的确认弹窗里同意），所以指令要自洽：
 * 目标页面、字段口径、编造禁令、登录交回用户、保存前先给摘要、收尾关掉任务空间，一次说清。
 * 平台细节（入口、分区、保存方式）优先按 browser-playbooks.md 执行。
 */
const BOSS_ONLINE_RESUME_PROMPT = `把当前主简历写入 BOSS 直聘的在线简历。

1. 用 EGO LITE 打开 https://www.zhipin.com/ ，进入「我的简历 → 在线简历」。先用 ego_skill 读当前安装版本的指南，按指南用 ego_run 写操作脚本。需要登录、扫码或人机校验时停下交给我操作，不要尝试绕过。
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
    /** 已经和用户确认过的任务：直接发一轮给主 Agent（面板不自己起对话）。 */
    onRunPrompt: (text: string) => void;
  };
}) {
  const [state, setState] = useState<ResumeListState | null>(null);
  const [report, setReport] = useState<ScorecardTarget | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  /** 「写入 BOSS 直聘」的动作前确认：先检查 EGO LITE，确认后才让 Agent 开跑。 */
  const [bossOpen, setBossOpen] = useState(false);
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
          <Button
            variant="ghost"
            size="sm"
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
              setBossOpen(true);
            }}
          >
            <Globe />
            写入 BOSS 直聘
          </Button>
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
      <BossOnlineResumeDialog
        open={bossOpen}
        resumeName={current?.name ?? "主简历"}
        onClose={() => setBossOpen(false)}
        onStart={() => {
          setBossOpen(false);
          host.onRunPrompt(BOSS_ONLINE_RESUME_PROMPT);
        }}
      />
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

/** EGO LITE 的检测结论：还在查 / 可用 / 未安装或探测失败。 */
type EgoProbe =
  | { kind: "checking" }
  | { kind: "ready"; version: string | null }
  | { kind: "missing"; installUrl: string }
  | { kind: "failed"; message: string };

/**
 * 「写入 BOSS 直聘在线简历」的动作前确认。
 *
 * 这里只做两件事：
 * 1. **先查 EGO LITE**——浏览器任务只有这一条执行路径，没装就别让用户白等一轮；
 * 2. **把后果说清**——Agent 会打开真实浏览器、按主简历改在线简历，写操作逐步走审批。
 *
 * 确认后由父级直接发一轮（`host.onRunPrompt`），不经过输入框。
 */
function BossOnlineResumeDialog({
  open,
  resumeName,
  onClose,
  onStart,
}: {
  open: boolean;
  resumeName: string;
  onClose: () => void;
  onStart: () => void;
}) {
  const [probe, setProbe] = useState<EgoProbe>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setProbe({ kind: "checking" });
    // force：用户可能刚装完 EGO LITE 回到这里，读 30s 缓存会给出过期结论。
    void window.goodjob.agent
      .refreshBackendStatus()
      .then((status) => {
        if (!alive) return;
        setProbe(
          status.installed
            ? { kind: "ready", version: status.version }
            : { kind: "missing", installUrl: status.installUrl },
        );
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setProbe({
          kind: "failed",
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => {
      alive = false;
    };
  }, [open, attempt]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>写入 BOSS 直聘在线简历</DialogTitle>
          <DialogDescription>
            用 EGO LITE 打开 BOSS 直聘，把「{resumeName}」的内容逐项填进你的在线简历。
            不会投递任何岗位，也不会改简历的公开状态。
          </DialogDescription>
        </DialogHeader>

        <ul className="grid gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <li>1. 打开 zhipin.com →「我的简历 → 在线简历」，先读页面现有内容。</li>
          <li>2. 把要改的字段列出来给你确认；主简历里没有的信息留空，不编造。</li>
          <li>3. 逐项填写并保存，每次保存前再给一次改动摘要。</li>
          <li>4. 需要登录 / 扫码 / 验证码时，Agent 会把窗口留给你，不尝试绕过。</li>
        </ul>

        {probe.kind === "checking" && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            正在检测 EGO LITE…
          </p>
        )}
        {probe.kind === "ready" && (
          <p className="text-xs text-muted-foreground">
            EGO LITE 已就绪{probe.version === null ? "" : ` · ${probe.version}`}
            。如果还没在里面登录过 BOSS 直聘，任务会先停在登录页交给你。
          </p>
        )}
        {(probe.kind === "missing" || probe.kind === "failed") && (
          <div className="flex items-start gap-1.5 rounded-xl bg-muted/40 p-2.5 text-xs leading-relaxed">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              {probe.kind === "missing"
                ? "没有检测到 EGO LITE。浏览器任务只在 EGO LITE 里执行，装好之后再点一次。"
                : `检测 EGO LITE 失败：${probe.message}`}
              <Button
                variant="link"
                size="sm"
                className="h-auto px-1 py-0 text-xs"
                onClick={() => setAttempt((value) => value + 1)}
              >
                重新检测
              </Button>
            </span>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          {probe.kind === "missing" ? (
            <Button onClick={() => void window.goodjob.app.openExternal(probe.installUrl)}>
              去安装 EGO LITE
            </Button>
          ) : (
            <Button disabled={probe.kind !== "ready"} onClick={onStart}>
              开始写入
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
