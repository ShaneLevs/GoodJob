import { useEffect, useState, type ReactNode } from "react";

import { Check, Copy } from "lucide-react";

import type { MessageMeta as MessageMetaData } from "@shared/types";

import { MessageFooter } from "@/components/ui/ai-elements/message";
import { Button } from "@/components/ui/button";
import { formatClock, formatClockTitle } from "@/lib/format";
import { pickStreamingPhrase } from "@/lib/streaming-phrases";
import { cn } from "@/lib/utils";
import { ThinkingOrb } from "./ThinkingOrb";

export type MessageOutcome = NonNullable<MessageMetaData["outcome"]>;

/** 终态后缀：正常完成不加字，只显示时刻。 */
const OUTCOME_TEXT: Record<MessageOutcome, string> = {
  completed: "",
  stopped: "已停止",
  failed: "出错",
};

interface MessageMetaProps {
  /** 用户消息的元信息随悬停显现；助手消息常驻。 */
  role: "user" | "assistant";
  /** 用户消息是发送时刻，助手消息是本轮结束时刻；UTC ISO，缺失时显示 `—`。 */
  at?: string;
  /** 助手消息的终态；用户消息不传。 */
  outcome?: MessageOutcome;
  /** 这一轮还在流式生成：只显示「生成中」，不给复制按钮。 */
  streaming?: boolean;
  /** 复制内容：用户消息是输入正文，助手消息是 Markdown 原文。 */
  text: string;
  /** 同一行左侧的附加信息（助手消息的「耗时」）。 */
  extra?: ReactNode;
  className?: string;
}

/**
 * 一条消息底部的时间 + 复制层（用户态与助手态共用，避免两份实现漂移）。
 *
 * 用户态用 opacity 隐藏而不是 `hidden`：`hidden` 会把复制按钮一起移出 Tab 序列。
 * 触屏这类没有悬停的设备（`pointer: coarse`）给一个常驻的淡版本，保证不悬停也能复制。
 */
export function MessageMeta({
  role,
  at,
  outcome,
  streaming = false,
  text,
  extra,
  className,
}: MessageMetaProps) {
  if (streaming) {
    return <StreamingMeta role={role} className={className} />;
  }

  const clock = formatClock(at);
  const title = formatClockTitle(at) ?? undefined;
  const suffix = outcome === undefined ? "" : OUTCOME_TEXT[outcome];
  const label = clock === null ? "—" : suffix === "" ? clock : `${clock} · ${suffix}`;
  // data-state 供走查 / 调试读：用户消息有发送时刻就是 sent，助手消息用终态。
  const state =
    clock === null ? "unknown" : role === "user" ? "sent" : (outcome ?? "completed");

  return (
    <MessageFooter
      data-slot="message-meta"
      data-role={role}
      data-state={state}
      className={cn(
        "gap-1 px-0",
        role === "user" &&
          "opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-60",
        className,
      )}
    >
      {extra}
      <span
        data-slot="message-time"
        title={title}
        className="text-xs tabular-nums text-muted-foreground"
      >
        {label}
      </span>
      {text !== "" && <CopyButton text={text} />}
    </MessageFooter>
  );
}

/** 流式生成态：固定「生成中」，右侧随机短语每 5 秒切换一次并带淡入上移动画。 */
function StreamingMeta({ role, className }: { role: "user" | "assistant"; className?: string }) {
  return (
    <MessageFooter
      data-slot="message-meta"
      data-role={role}
      data-state="streaming"
      className={cn("gap-1 px-0", className)}
    >
      <StreamingStatus />
    </MessageFooter>
  );
}

/**
 * 流式状态条（ThinkingOrb + 「生成中」+ 随机短语）：助手消息页脚和首字节之前的
 * 占位共用同一套渲染，发送后立刻有状态提示，不会在「正在思考…」阶段缺席。
 */
export function StreamingStatus({
  extra,
  className,
}: {
  /** 同一行右侧的附加信息（等待占位的秒数 / 超长提示）。 */
  extra?: ReactNode;
  className?: string;
}) {
  const [phrase, setPhrase] = useState(() => pickStreamingPhrase());

  useEffect(() => {
    const interval = setInterval(() => {
      setPhrase((previous) => pickStreamingPhrase(previous));
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  return (
    <span
      data-slot="streaming-status"
      className={cn("flex min-w-0 items-center gap-1", className)}
    >
      <ThinkingOrb size={16} />
      <span className="shrink-0 text-xs text-muted-foreground">生成中</span>
      <span aria-hidden className="shrink-0 text-xs text-muted-foreground/40">
        ｜
      </span>
      <span
        key={phrase}
        data-slot="streaming-phrase"
        aria-live="off"
        className="min-w-0 truncate text-xs text-muted-foreground/80 animate-in fade-in-0 slide-in-from-bottom-1 duration-300 ease-out motion-reduce:animate-none"
      >
        {phrase}
      </span>
      {extra}
    </span>
  );
}

/** 复制一条消息的原文，成功后图标换成对勾两秒，并给读屏器播报。 */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timeout);
  }, [copied]);

  return (
    <>
      <Button
        data-slot="message-copy"
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground"
        aria-label={copied ? "已复制" : "复制消息"}
        onClick={() => {
          const clipboard = navigator.clipboard;
          if (clipboard === undefined) return;
          void clipboard
            .writeText(text)
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? "已复制到剪贴板" : ""}
      </span>
    </>
  );
}
