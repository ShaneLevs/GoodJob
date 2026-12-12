import { useEffect, useState } from "react";

import { Code2, Mail, MousePointerClick, Send, ShieldQuestion } from "lucide-react";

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

/**
 * 工具审批卡片（AI Elements 的 confirmation）：等待批准的工具调用**不进思维链**，
 * 而是单独一张 Item 卡片——批准 / 拒绝要一眼看见、一次点按完成，不能被「已工作 X 秒」
 * 这类折叠收进去。
 *
 * 批准之后这里就消失（part 变成 approval-responded，重新变成一条工具行）。
 */

function clamp(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function rec(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function values(value: unknown): string {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").join(" / ") : "";
}

/** 浏览器写动作 → 一句人话（“点击 @e12”比一段 JSON 有用得多）。 */
function describeAct(input: unknown): string {
  const action = rec(input);
  const ref = str(action.ref);
  switch (str(action.kind)) {
    case "click":
      return `点击元素 ${ref}${action.newTab === true ? "（在新标签打开链接）" : ""}`;
    case "dblclick":
      return `双击元素 ${ref}`;
    case "fill":
      return `把「${clamp(str(action.text), 60)}」填进 ${ref}`;
    case "type":
      return `在 ${ref} 里输入「${clamp(str(action.text), 60)}」`;
    case "press":
      return `按键 ${str(action.key)}`;
    case "hover":
      return `把鼠标移到 ${ref} 上`;
    case "focus":
      return `聚焦到 ${ref}`;
    case "check":
      return `勾选 ${ref}`;
    case "uncheck":
      return `取消勾选 ${ref}`;
    case "select":
      return `在 ${ref} 里选择「${values(action.values)}」`;
    case "keyboard":
      return `键盘动作 ${str(action.op)}${str(action.text) === "" ? "" : `「${clamp(str(action.text), 40)}」`}`;
    case "mouse":
      return `鼠标动作 ${str(action.op)}`;
    case "find":
      return `按 ${str(action.strategy)} 定位「${str(action.value)}」并 ${str(action.action)}`;
    default:
      return "在页面上执行一个操作";
  }
}

interface ApprovalView {
  title: string;
  detail: string;
  reason: string;
  browser: boolean;
}

function viewOf(toolName: string, input: unknown, requestReason: string | undefined): ApprovalView {
  const data = rec(input);
  const fallbackReason = requestReason ?? "这个动作在等你批准后才会执行。";

  switch (toolName) {
    case "browser_act":
      return {
        title: "要操作这个页面吗？",
        detail: describeAct(input),
        reason: "批准后对应浏览器窗口会显示操作页面，你能看见它点的位置。",
        browser: true,
      };
    case "browser_submit": {
      const summary = str(data.summary);
      return {
        title: "要提交这个表单吗？",
        detail: summary === "" ? "提交当前页面" : clamp(summary, 200),
        reason: "提交是对外动作（可能已投出简历 / 发出消息），批准后能看到对应浏览器页面。",
        browser: true,
      };
    }
    case "ego_run": {
      const purpose = str(data.purpose);
      const code = str(data.code);
      return {
        title: "要在 EGO LITE 里执行这段脚本吗？",
        detail: [purpose === "" ? "" : clamp(purpose, 120), clamp(code, 360)]
          .filter((part) => part !== "")
          .join("\n"),
        reason:
          "脚本会在 EGO LITE 的 Node 运行时里执行，可以打开页面、点击、填写与提交；确认它只做你要求的事。",
        browser: true,
      };
    }
    case "notify":
      return {
        title: "要发送这封邮件吗？",
        detail: clamp(str(data.summary), 200),
        reason: "会发到你配置的邮箱，发出后不可撤回。",
        browser: false,
      };
    default:
      return {
        title: `要运行「${toolLabel(toolName)}」吗？`,
        detail: "",
        reason: fallbackReason,
        browser: false,
      };
  }
}

function iconOf(toolName: string) {
  if (toolName === "ego_run") return <Code2 />;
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
  const view = viewOf(toolName, input, requestReason);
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
      <ItemContent>
        <ItemTitle>{view.title}</ItemTitle>
        {view.detail !== "" && (
          <ItemDescription className="text-foreground/80">{view.detail}</ItemDescription>
        )}
        <ItemDescription className="text-xs text-muted-foreground">{view.reason}</ItemDescription>
        {quota !== null && (
          <ItemDescription className="text-xs text-muted-foreground">{quota}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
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
