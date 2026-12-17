import { CircleAlert, LoaderCircle, Mic, Volume2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { useVoiceInterview } from "./use-voice-interview";

const CONFIG_ERRORS = new Set([
  "voice_not_configured",
  "voice_sdk_unavailable",
  "voice_auth_failed",
]);

/**
 * 语音面试的内嵌状态行：住在 Composer 同一个输入卡片里，不再单独占一张卡。
 * 聆听 / 识别中的实时转写由 Composer 直接画在输入框主区域；这里只留状态、操作与 notice。
 */
export function VoiceInterviewBar({
  voice,
  busy,
  hasDraft,
  onOpenSettings,
}: {
  voice: ReturnType<typeof useVoiceInterview>;
  /** 聊天正在等面试官回复 / 生成：不提供可点的「开始回答」。 */
  busy: boolean;
  /** 输入框已有草稿：朗读结束仍不自动开麦（草稿优先），手动点「继续说」可接着往后说。 */
  hasDraft: boolean;
  onOpenSettings: () => void;
}) {
  const { state, notice } = voice;
  const phase = state.phase;
  const capturing = phase === "listening" || phase === "recognizing";

  const tone =
    phase === "error"
      ? "border-destructive/25 bg-destructive/5"
      : capturing
        ? "border-primary/25 bg-primary/[0.07]"
        : "border-border/50 bg-muted/25";

  return (
    <div className={cn("w-full rounded-t-2xl border-b px-3 py-2 text-xs", tone)}>
      <div className="flex items-center gap-2">
        <StatusIcon phase={phase} />
        <p
          className={cn(
            "min-w-0 flex-1 truncate font-medium",
            phase === "error"
              ? "text-destructive"
              : capturing
                ? "text-primary"
                : "text-foreground/80",
          )}
        >
          {phase === "idle" && busy ? "等待面试官回复…" : statusTitle(phase)}
        </p>

        <div className="flex shrink-0 items-center gap-1.5">
          {phase === "idle" && !busy && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5"
              onClick={voice.startListening}
              title={
                hasDraft
                  ? "把接下来要说的话接在输入框草稿后面继续回答（中间空一行）"
                  : "打开麦克风，用语音回答这一轮"
              }
            >
              <Mic />
              {hasDraft ? "继续说" : "开始回答"}
            </Button>
          )}
          {phase === "speaking" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2.5"
              onClick={voice.stopSpeaking}
            >
              跳过朗读
            </Button>
          )}
          {phase === "connecting" && (
            <span className="text-[11px] text-muted-foreground">约 1–3 秒</span>
          )}
          {phase === "error" && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5"
                onClick={voice.startListening}
                title={hasDraft ? "把语音识别接在输入框草稿后面，中间空一行" : undefined}
              >
                {hasDraft ? "继续说" : "重试"}
              </Button>
              {(state.errorCode === null || CONFIG_ERRORS.has(state.errorCode)) && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2.5"
                  onClick={onOpenSettings}
                >
                  去设置
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {phase === "idle" && !busy && (
        <p className="mt-0.5 pl-6 text-[11px] leading-relaxed text-muted-foreground">
          {hasDraft
            ? "点「继续说」会把后面的语音接在输入框草稿后面，中间空一行。"
            : "面试官的提问会自动朗读；也可以直接在输入框里打字。"}
        </p>
      )}
      {phase === "error" && state.error !== null && (
        <p className="mt-1 pl-6 text-[11px] leading-relaxed break-words text-destructive">
          {state.error}
        </p>
      )}
      {notice !== null && phase !== "error" && (
        <p className="mt-1 border-t border-border/50 pt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}

function StatusIcon({ phase }: { phase: ReturnType<typeof useVoiceInterview>["state"]["phase"] }) {
  if (phase === "connecting" || phase === "recognizing") {
    return <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" />;
  }
  if (phase === "error") {
    return <CircleAlert className="size-4 shrink-0 text-destructive" />;
  }
  if (phase === "speaking") {
    return <Volume2 className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (phase === "listening") {
    return <Mic className="size-4 shrink-0 animate-pulse text-primary" />;
  }
  return <Mic className="size-4 shrink-0 text-muted-foreground" />;
}

function statusTitle(phase: ReturnType<typeof useVoiceInterview>["state"]["phase"]): string {
  switch (phase) {
    case "connecting":
      return "正在连接语音服务…";
    case "speaking":
      return "面试官正在说话";
    case "listening":
      return "正在聆听你的回答";
    case "recognizing":
      return "正在识别最后一句…";
    case "error":
      return "语音这一步没成功";
    default:
      return "语音面试已就绪";
  }
}
