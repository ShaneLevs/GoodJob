import { SignalOrb, type SignalOrbState } from "@/components/shared/SignalOrb";
import type { VoicePhase } from "@shared/types";

import { cn } from "@/lib/utils";

/**
 * 语音面试状态行的 Signal Orb：颜色直接绑主题变量 `--primary`（设置里的主题色 /
 * 深浅色切换会自动跟随），省略 highlight 时由组件从主题色向白色推导高光。
 * 阶段映射：
 * - speaking（面试官 TTS 正在朗读）
 * - listening（聆听 / 识别中）
 * - thinking（面试官 Agent 正在回复，或语音服务正在连接）
 * - idle（就绪 / 等待，无处理）
 */
export function voiceOrbState(phase: VoicePhase, busy: boolean): SignalOrbState {
  if (phase === "speaking") return "speaking";
  if (phase === "listening" || phase === "recognizing") return "listening";
  if (phase === "connecting" || busy) return "thinking";
  return "idle";
}

export function VoiceOrbStatus({
  phase,
  busy,
  level,
  size = 36,
  className,
}: {
  phase: VoicePhase;
  busy: boolean;
  /** 实时音频电平 getter；只在真正采集 / 播放的阶段生效，其余回退内置节奏。 */
  level?: () => number | null;
  /** 渲染边长（px）。 */
  size?: number;
  className?: string;
}) {
  const state = voiceOrbState(phase, busy);
  const live = phase === "listening" || phase === "speaking";
  return (
    <span
      data-slot="voice-orb-status"
      data-state={state}
      aria-hidden="true"
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
    >
      <SignalOrb
        state={state}
        size={size}
        color="var(--primary)"
        level={live ? level : undefined}
        className="rounded-full"
      />
    </span>
  );
}
