import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

/** 几何舞台边长（px）；圆点坐标与模糊半径都按这个舞台写，再等比缩到 `size`。 */
const STAGE = 28;

/**
 * B1「focus」：四颗 6px 圆点占正方形四角，焦点顺时针轮转。
 * 负延迟把四颗相同的 4s 动画错成首尾相接的一圈（-3s → -2s → -1s → 0）。
 */
const CORNERS = [
  { ox: -4.5, oy: -4.5, delay: "0s" },
  { ox: 4.5, oy: -4.5, delay: "-3s" },
  { ox: 4.5, oy: 4.5, delay: "-2s" },
  { ox: -4.5, oy: 4.5, delay: "-1s" },
] as const;

interface ThinkingOrbProps {
  /** 渲染边长（px）。 */
  size?: number;
  className?: string;
}

/**
 * Agent 流式生成态的 thinking orb（B1）。
 * 纯 DOM + CSS：颜色跟 `currentColor`，深浅主题沿用所在文字的前景色，不额外开 CSS 文件。
 */
export function ThinkingOrb({ size = 20, className }: ThinkingOrbProps) {
  return (
    <span
      data-slot="thinking-orb"
      aria-hidden="true"
      className={cn("relative block shrink-0 overflow-hidden", className)}
      style={{ width: size, height: size }}
    >
      <span
        className="absolute left-0 top-0 block size-7 origin-top-left"
        style={{ transform: `scale(${size / STAGE})` }}
      >
        {CORNERS.map(({ ox, oy, delay }, index) => (
          <span
            key={delay}
            data-slot="thinking-orb-dot"
            className={cn(
              "absolute left-1/2 top-1/2 -ml-[3px] -mt-[3px] size-[6px] rounded-full bg-current",
              "animate-[orb-focus_4s_cubic-bezier(0.22,1,0.36,1)_infinite_both]",
              // 静止帧（减弱动效 / 动画未跑起来时）与原始降级一致：第一颗实心，其余虚化。
              index === 0
                ? "opacity-5 blur-[2px] motion-reduce:opacity-100 motion-reduce:blur-[0px]"
                : "opacity-5 blur-[2px] motion-reduce:opacity-30 motion-reduce:blur-[1.4px]",
              "motion-reduce:animate-none motion-reduce:[transform:none]",
            )}
            style={
              {
                animationDelay: delay,
                "--orb-ox": `${ox}px`,
                "--orb-oy": `${oy}px`,
              } as CSSProperties
            }
          />
        ))}
      </span>
    </span>
  );
}
