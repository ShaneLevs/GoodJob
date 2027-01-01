import { useEffect, useState } from "react";

import { Code2, FileText, Mail, MousePointerClick, Send, ShieldQuestion } from "lucide-react";

import type { SkillRunPreview } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { cn } from "@/lib/utils";

import { toolLabel } from "./ToolTrace";
import { rec, str, viewOf, type ApprovalView } from "./approval-view";

/**
 * 工具审批卡片（AI Elements 的 confirmation）：等待批准的工具调用**不进思维链**，
 * 而是单独一张 Item 卡片——批准 / 拒绝要一眼看见、一次点按完成，不能被「已工作 X 秒」
 * 这类折叠收进去。
 *
 * 批准之后这里就消失（part 变成 approval-responded，重新变成一条工具行）。
 */

function SkillRunPreviewBody({ input }: { input: unknown }) {
  const [preview, setPreview] = useState<SkillRunPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const name = str(rec(input).name);
  const script = str(rec(input).script);
  const argsKey = JSON.stringify(rec(input).args ?? []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setPreview(null);
    const args = JSON.parse(argsKey) as string[];
    window.goodjob.skills
      .previewRun({ name, script, args })
      .then((result) => {
        if (!alive) return;
        setPreview(result);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [name, script, argsKey]);

  const purpose = str(rec(input).purpose);

  return (
    <div className="mt-1.5 flex w-full flex-col gap-2 text-xs">
      {purpose !== "" && <div className="text-foreground/85">用途说明：{purpose}</div>}
      {loading && <div className="text-muted-foreground">正在解析脚本路径与源码…</div>}
      {error !== null && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-destructive">
          无法解析要运行的脚本：{error}
        </div>
      )}
      {preview !== null && (
        <>
          <div className="space-y-0.5">
            <div className="text-muted-foreground">
              Skill：<span className="font-medium text-foreground">{preview.skillName}</span>
              （脚本 {preview.script}）
            </div>
            <div className="break-all text-muted-foreground">
              工作目录：<span className="font-mono text-foreground/85">{preview.cwd}</span>
            </div>
          </div>
          <div>
            <div className="mb-1 text-muted-foreground">实际执行命令（参数逐项传入，不经 shell 展开）：</div>
            <pre className="max-h-28 overflow-auto rounded-md bg-muted/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground">
              {preview.commandLine}
            </pre>
          </div>
          {preview.args.length > 0 && (
            <div>
              <div className="mb-1 text-muted-foreground">传递的参数（{preview.args.length} 个）：</div>
              <ul className="space-y-0.5 rounded-md bg-muted/50 px-2.5 py-1.5 font-mono text-[11px]">
                {preview.args.map((arg, index) => (
                  <li key={index} className="break-all text-foreground/90">
                    [{index + 1}] {arg === "" ? "（空字符串）" : arg}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <div className="mb-1 text-muted-foreground">脚本源码预览：</div>
            <pre className="max-h-56 overflow-auto rounded-md border border-border/60 bg-background/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre text-foreground/90">
              {preview.scriptPreview}
            </pre>
            {preview.scriptTruncated && (
              <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                源码较长只展示了开头部分，实际运行会执行完整脚本。
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function iconOf(toolName: string) {
  if (toolName === "ego_run" || toolName === "skill_run") return <Code2 />;
  if (toolName === "local_file_read" || toolName === "local_file_list") return <FileText />;
  if (toolName === "browser_act") return <MousePointerClick />;
  if (toolName === "browser_submit") return <Send />;
  if (toolName === "notify") return <Mail />;
  return <ShieldQuestion />;
}

/**
 * 提交额度提示（P6-A）：只在提交类审批卡片上拉一次。失败就静默——额度是
 * 辅助信息，拿不到不该挡住审批按钮。
 */
function useSubmitQuota(enabled: boolean): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void window.goodjob.agent
      .getGuardStatus()
      .then((status) => {
        if (!alive) return;
        const host = status.currentHost;
        const site = host === null ? undefined : status.today.find((item) => item.host === host);
        const used = site?.submissions ?? 0;
        const limit = status.rules.dailyLimitPerSite;
        if (status.lock !== null) {
          setText(`护栏已锁定：${status.lock.reason}（${status.lock.until} 解锁）`);
          return;
        }
        setText(
          site === undefined || host === null
            ? `今天这个站还没有提交（上限 ${limit} 次）`
            : `今天「${host}」第 ${used + 1}/${limit} 单`,
        );
      })
      .catch(() => {
        if (alive) setText(null);
      });
    return () => {
      alive = false;
    };
  }, [enabled]);
  return enabled ? text : null;
}

export function ApprovalCard({
  toolName,
  input,
  requestReason,
  onRespond,
  onAlwaysAllow,
  className,
}: {
  toolName: string;
  input: unknown;
  requestReason?: string;
  /** approved=true 才继续执行；父级负责在批准浏览器写动作时把面板打开。 */
  onRespond: (approved: boolean) => void;
  /**
   * 「永久允许」：批准这次，并打开「永久允许浏览器操作」。
   * 只有浏览器类动作（脚本 / 页面写操作 / 提交）给这个按钮，外发邮件没有。
   */
  onAlwaysAllow?: () => void;
  className?: string;
}) {
  const view: ApprovalView = viewOf(toolName, input, requestReason, toolLabel);
  // 提交类审批显示今日额度：用户批准前就知道这是这个站的第几单（P6-A）。
  const quota = useSubmitQuota(toolName === "browser_submit");

  return (
    <Item
      variant="outline"
      size="sm"
      className={cn("items-start border-border/70 bg-muted/30", className)}
    >
      <ItemMedia variant="icon" className="mt-0.5 text-muted-foreground">
        {iconOf(toolName)}
      </ItemMedia>
      <ItemContent className={cn(view.skillRun === true && "min-w-0 basis-full")}>
        <ItemTitle>{view.title}</ItemTitle>
        {view.detail !== "" && (
          <ItemDescription className="text-foreground/80">{view.detail}</ItemDescription>
        )}
        {view.skillRun === true && <SkillRunPreviewBody input={input} />}
        <ItemDescription className="mt-1 text-xs text-muted-foreground">{view.reason}</ItemDescription>
        {quota !== null && (
          <ItemDescription className="text-xs text-muted-foreground">{quota}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions className={cn(view.skillRun === true && "w-full justify-end")}>
        {view.browser && onAlwaysAllow !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-muted-foreground"
            title="批准这一类浏览器操作，以后不再逐次确认（可在 设置 → 浏览器 关闭）"
            onClick={onAlwaysAllow}
          >
            永久允许
          </Button>
        )}
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onRespond(false)}>
          拒绝
        </Button>
        <Button size="sm" className="h-7 text-xs" onClick={() => onRespond(true)}>
          批准
        </Button>
      </ItemActions>
    </Item>
  );
}
