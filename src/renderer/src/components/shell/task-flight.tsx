import { useEffect, useRef, useState } from "react";

import { Sparkles } from "lucide-react";

/**
 * 「任务起飞」动画：从触发按钮飞一只幽灵到顶栏的「任务」角标。
 *
 * 为什么不用 Context：终点只有顶栏那一枚按钮，飞行纯属视觉反馈、不携带任何状态。
 * 用模块级登记 + 命令式调用，调用方不必被 Provider 包一层，组件树也不会为了一个
 * 动画多出一层包裹。
 */

const FLIGHT_MS = 620;
const PULSE_MS = 320;
/** 连点很多次时最多同时飞几只，避免糊一屏。 */
const MAX_FLIGHTS = 4;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Flight {
  id: number;
  from: Box;
  to: Box;
  label: string;
}

type FlightListener = (flight: Flight) => void;

const listeners = new Set<FlightListener>();
let badge: HTMLButtonElement | null = null;
let sequence = 0;

/** 顶栏「任务」按钮登记落点；卸载时传 null。 */
export function registerTaskBadge(element: HTMLButtonElement | null): void {
  badge = element;
}

/** 角标轻跳一下：幽灵落地时的确认反馈。不改布局，动画结束自动还原。 */
function pulseBadge(): void {
  badge?.animate(
    [{ transform: "scale(1)" }, { transform: "scale(1.18)" }, { transform: "scale(1)" }],
    { duration: PULSE_MS, easing: "ease-out" },
  );
}

/**
 * 从 `source` 飞一只带 `label` 的幽灵到「任务」角标。
 *
 * 角标还没挂载、或用户要求减少动效时只脉冲不飞：反馈仍在，但不做长距离位移。
 */
export function flyToTasks(source: HTMLElement | Box, label: string): void {
  const target = badge;
  if (target === null) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    pulseBadge();
    return;
  }
  if (listeners.size === 0) {
    pulseBadge();
    return;
  }
  sequence += 1;
  const from = source instanceof HTMLElement ? source.getBoundingClientRect() : source;
  const flight: Flight = {
    id: sequence,
    from: { left: from.left, top: from.top, width: from.width, height: from.height },
    to: target.getBoundingClientRect(),
    label,
  };
  for (const listener of listeners) listener(flight);
}

/** 渲染层：在应用根部挂一次，负责画幽灵并在落地时脉冲角标。 */
export function TaskFlightLayer() {
  const [flights, setFlights] = useState<Flight[]>([]);

  useEffect(() => {
    const listener: FlightListener = (flight) => {
      setFlights((prev) => [...prev.slice(-(MAX_FLIGHTS - 1)), flight]);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 z-[70] overflow-hidden" aria-hidden>
      {flights.map((flight) => (
        <Ghost
          key={flight.id}
          flight={flight}
          onArrive={() => {
            pulseBadge();
            setFlights((prev) => prev.filter((item) => item.id !== flight.id));
          }}
        />
      ))}
    </div>
  );
}

function Ghost({ flight, onArrive }: { flight: Flight; onArrive: () => void }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  // 回调放进 ref：父组件每次 render 都会换一个新函数，直接进依赖会让动画重启动。
  const onArriveRef = useRef(onArrive);

  const startX = flight.from.left + flight.from.width / 2;
  const startY = flight.from.top + flight.from.height / 2;

  useEffect(() => {
    onArriveRef.current = onArrive;
  }, [onArrive]);

  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const dx = flight.to.left + flight.to.width / 2 - startX;
    const dy = flight.to.top + flight.to.height / 2 - startY;
    const animation = node.animate(
      [
        { transform: "translate(-50%, -50%) translate(0px, 0px) scale(1)", opacity: 1 },
        {
          // 中途先向上抬一点再落点：纯直线看着像掉帧，弧线更像「飞过去」。
          transform: `translate(-50%, -50%) translate(${dx * 0.42}px, ${dy * 0.42 - 56}px) scale(0.9)`,
          opacity: 0.95,
          offset: 0.5,
        },
        { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(0.4)`, opacity: 0 },
      ],
      { duration: FLIGHT_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    animation.onfinish = () => onArriveRef.current();
    return () => animation.cancel();
  }, [flight, startX, startY]);

  return (
    <span
      ref={ref}
      style={{ left: startX, top: startY }}
      className="absolute inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-xl border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-md"
    >
      <Sparkles className="size-3 text-muted-foreground" />
      {flight.label}
    </span>
  );
}
