"use client";

/**
 * 三档思考强度滑块（流动星空填充 + 随拖速变化的果冻形变 + 松手柔和吸附）。
 *
 * 来源：LeiBox「模型思考强度滑块」reasoning-effort-slider
 * （https://leibox.pantoria.cn/ai/components/reasoning-effort-slider，
 *  原实现为 Deep Agent Composer 的 EffortSlider / ModelThinkingSelector，按
 *  LeiBox 来源声明要求保留出处）。
 *
 * 本文件是改写而非原样接入：去掉 Shadow DOM / 固定舞台 / Tailwind 3 编译样式，
 * 底座改用项目已有的 radix-ui Slider 原语，颜色走 globals.css 的 token（浅深色
 * 自动跟随），补间动画用本地 rAF 小引擎替代 gsap，不新增依赖。
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Slider as SliderPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

export interface EffortStop<T extends string = string> {
  value: T;
  label: string;
}

interface ReasoningEffortSliderProps<T extends string> {
  stops: Array<EffortStop<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

type Ease = (progress: number) => number;

const power1Out: Ease = (progress) => 1 - (1 - progress) * (1 - progress);
const power2Out: Ease = (progress) => {
  const rest = 1 - progress;
  return 1 - rest * rest * rest;
};

/** 吸附曲线：从原组件抄来的弹簧采样表，分段线性插值。 */
const SPRING: Array<[number, number]> = [
  [0, 0],
  [0.02, 0.015],
  [0.04, 0.0532],
  [0.06, 0.1065],
  [0.08, 0.1686],
  [0.1, 0.2351],
  [0.13, 0.3363],
  [0.16, 0.4332],
  [0.2, 0.5495],
  [0.24, 0.648],
  [0.28, 0.7287],
  [0.33, 0.807],
  [0.38, 0.8646],
  [0.44, 0.9128],
  [0.5, 0.9447],
  [0.57, 0.968],
  [0.65, 0.9834],
  [0.74, 0.9924],
  [0.85, 0.9975],
  [1, 1],
];

function glideEase(progress: number): number {
  const end = SPRING.findIndex(([x]) => x >= progress);
  if (end <= 0) return end === 0 ? 0 : 1;
  const from = SPRING[end - 1];
  const to = SPRING[end];
  if (from === undefined || to === undefined) return 1;
  const [x0, y0] = from;
  const [x1, y1] = to;
  return y0 + ((y1 - y0) * (progress - x0)) / (x1 - x0);
}

function springEase(stiffness: number, damping: number, duration: number): Ease {
  const decay = damping / 2;
  const frequency = Math.sqrt(stiffness - decay * decay);
  return (progress) => {
    if (progress === 0 || progress === 1) return progress;
    const time = progress * duration;
    return (
      1 -
      Math.exp(-decay * time) *
        (Math.cos(frequency * time) + (decay / frequency) * Math.sin(frequency * time))
    );
  };
}

/** 果冻回弹（release / 拖动松手后归位）。 */
const returnEase = springEase(400, 23, 0.72);

/** 星空画布：和原组件一致的 64 颗星、7 条波带、暗角遮罩。 */
function createEffortField(canvas: HTMLCanvasElement, getRatio: () => number) {
  const ctx = canvas.getContext("2d");
  let width = 0;
  let height = 0;
  let phase = 0;
  const stars = Array.from({ length: 64 }, (_, index) => ({
    x: ((index * 0.61803398875) % 1 + 1) % 1,
    y: ((index * 0.754877666) % 1 + 1) % 1,
    size: 0.35 + ((index % 5) * 0.13),
    speed: 0.3 + ((index % 7) * 0.1),
  }));

  const resize = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const draw = (deltaTime: number, motionBoost = 1) => {
    if (!ctx || width <= 0 || height <= 0) return;
    const ratio = getRatio();
    phase += deltaTime * (0.16 + ratio * 0.85) * Math.max(1, motionBoost);
    const hue = 210 + ratio * ratio * 63;
    const fill = 32 + (width - 32) * ratio;

    ctx.clearRect(0, 0, width, height);

    const base = ctx.createLinearGradient(0, 0, Math.max(fill, 32), 0);
    base.addColorStop(0, "#30343a");
    base.addColorStop(0.28, `hsl(${hue - 12} 38% 47%)`);
    base.addColorStop(0.65, `hsl(${hue} 79% 70%)`);
    base.addColorStop(1, `hsl(${hue + 5} 88% 70%)`);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.globalCompositeOperation = "screen";
    for (let band = 0; band < 7; band++) {
      ctx.beginPath();
      for (let x = 0; x <= width + 4; x += 4) {
        const y =
          height * (0.12 + band * 0.15) +
          Math.sin(x * 0.034 + phase + band * 1.8) * 5 +
          Math.sin(x * 0.079 - phase * 0.6 + band) * 2 -
          x * 0.035;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = 2 + ((band % 3) * 2);
      ctx.strokeStyle = `hsla(${hue + band * 2} 90% 87% / ${0.06 + ratio * 0.025})`;
      ctx.stroke();
    }

    const glowX = fill * (0.6 + Math.sin(phase * 0.7) * 0.12);
    const glow = ctx.createRadialGradient(glowX, height * 0.7, 0, glowX, height * 0.7, 46);
    glow.addColorStop(0, `hsla(${hue - 12} 100% 88% / .35)`);
    glow.addColorStop(1, `hsla(${hue} 100% 80% / 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    for (const [index, star] of stars.entries()) {
      const x = ((((star.x + phase * star.speed * 0.08) % 1) + 1) % 1) * width;
      const y =
        ((((star.y - phase * star.speed * 0.04) % 1) + 1) % 1) * height;
      const fade = Math.min(1, x / 55);
      const twinkle = 0.45 + Math.sin(phase * 2 + index * 1.9) * 0.25;
      ctx.fillStyle = `rgba(255,255,255,${fade * twinkle * (0.4 + ratio * 0.6)})`;
      ctx.beginPath();
      ctx.ellipse(x, y, star.size * (1 + ratio * 0.5), star.size * 0.65, -0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const shade = ctx.createLinearGradient(0, 0, Math.max(fill, 32), 0);
    shade.addColorStop(0, "rgba(36,39,44,.8)");
    shade.addColorStop(0.45, "rgba(36,39,44,0)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
  };

  const observer = new ResizeObserver(() => {
    resize();
    draw(0);
  });
  observer.observe(canvas);
  resize();

  return {
    draw,
    dispose: () => observer.disconnect(),
  };
}

interface MotionState {
  ratio: number;
  press: number;
  body: number;
  lean: number;
  boost: number;
}

interface Tween {
  keys: Array<keyof MotionState>;
  from: Partial<Record<keyof MotionState, number>>;
  to: Partial<Record<keyof MotionState, number>>;
  duration: number;
  delay: number;
  elapsed: number;
  ease: Ease;
  started: boolean;
}

/**
 * 滑块动效控制器：状态（ratio / press / 果冻形变 / 星场加速）逐帧写入行内样式，
 * 用一个 rAF 循环同时推进补间与星空绘制（替代原组件的 gsap 依赖）。
 */
function createEffortMotion(
  root: HTMLElement,
  canvas: HTMLCanvasElement,
  thumb: HTMLElement,
  fill: HTMLElement,
  initialRatio: number,
  initialReducedMotion: boolean,
) {
  const state: MotionState = { ratio: initialRatio, press: 1, body: 0, lean: 0, boost: 1 };
  let targetRatio = initialRatio;
  let reduced = initialReducedMotion;
  let disposed = false;
  let raf = 0;
  let lastTime = 0;

  const tweens = new Set<Tween>();
  let positionTween: Tween | undefined;
  let pressTween: Tween | undefined;
  let boostTween: Tween | undefined;
  let shapeTweens: Tween[] = [];

  const field = createEffortField(canvas, () => state.ratio);

  const paint = () => {
    if (disposed) return;
    const { ratio, press, body, lean } = state;
    root.style.setProperty("--effort-hue", String(210 + ratio * ratio * 63));
    fill.style.clipPath = `inset(0 calc((100% - 32px) * (1 - ${ratio})) 0 0 round 999px)`;
    thumb.style.left = `calc((100% - 32px) * ${ratio} + 3px)`;
    thumb.style.borderRadius = `${50 + lean * 32}% ${50 - lean * 24}% ${50 - lean * 24}% ${
      50 + lean * 32
    }% / 50%`;
    thumb.style.scale = String(press);
    thumb.style.transform = `translateX(${-lean * 9}px) skewX(${-lean * 12}deg) scale(${
      1 + body
    }, ${1 - body * 0.3})`;
    if (reduced) field.draw(0);
  };

  const killTween = (tween?: Tween) => {
    if (tween) tweens.delete(tween);
  };

  const to = (
    vars: Partial<MotionState>,
    options: { duration: number; ease?: Ease; delay?: number },
  ): Tween => {
    const keys = Object.keys(vars) as Array<keyof MotionState>;
    const tween: Tween = {
      keys,
      from: {},
      to: vars,
      duration: reduced ? 0 : options.duration,
      delay: reduced ? 0 : (options.delay ?? 0),
      elapsed: 0,
      ease: options.ease ?? power1Out,
      started: false,
    };
    if (tween.duration <= 0 && tween.delay <= 0) {
      for (const key of keys) {
        const value = vars[key];
        if (value !== undefined) state[key] = value;
      }
      paint();
      return tween;
    }
    tweens.add(tween);
    return tween;
  };

  const advance = (delta: number) => {
    let touched = false;
    for (const tween of [...tweens]) {
      let step = delta;
      if (tween.delay > 0) {
        const used = Math.min(step, tween.delay);
        tween.delay -= used;
        step -= used;
        if (tween.delay > 0) continue;
      }
      if (!tween.started) {
        tween.started = true;
        for (const key of tween.keys) tween.from[key] = state[key];
      }
      tween.elapsed += step;
      const progress = tween.duration <= 0 ? 1 : Math.min(1, tween.elapsed / tween.duration);
      const eased = tween.ease(progress);
      for (const key of tween.keys) {
        const from = tween.from[key] ?? 0;
        const toValue = tween.to[key] ?? 0;
        state[key] = from + (toValue - from) * eased;
      }
      touched = true;
      if (progress >= 1) tweens.delete(tween);
    }
    if (touched) paint();
  };

  const loop = (now: number) => {
    raf = 0;
    if (disposed || reduced) return;
    const delta = lastTime === 0 ? 0 : Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    advance(delta);
    if (!document.hidden) field.draw(delta, state.boost);
    if (!disposed && !reduced) raf = requestAnimationFrame(loop);
  };

  const ensureLoop = () => {
    if (raf || disposed || reduced) return;
    lastTime = 0;
    raf = requestAnimationFrame(loop);
  };

  const stopTweens = () => {
    tweens.clear();
  };

  const applyImmediate = () => {
    Object.assign(state, { ratio: targetRatio, press: 1, body: 0, lean: 0, boost: 1 });
  };

  paint();
  if (reduced) field.draw(0);
  else ensureLoop();

  return {
    moveTo(ratio: number, immediate: boolean) {
      targetRatio = Math.max(0, Math.min(1, ratio));
      killTween(positionTween);
      positionTween = to(
        { ratio: targetRatio },
        { duration: immediate ? 0 : 0.5, ease: glideEase },
      );
      ensureLoop();
    },
    press() {
      killTween(pressTween);
      pressTween = to({ press: 0.96 }, { duration: 0.08, ease: power1Out });
      ensureLoop();
    },
    drag(velocity: number) {
      if (reduced || disposed) return;
      const speed = Math.min(3.5, Math.abs(velocity));
      const deformation = Math.min(0.46, 0.045 + speed * 0.17);
      const lean = Math.sign(velocity) * deformation;
      for (const tween of shapeTweens) killTween(tween);
      shapeTweens = [
        to({ body: deformation, lean }, { duration: 0.09, ease: power2Out }),
        // 形变 90ms 后停 70ms 再用弹簧归位（对齐原实现 `">0.07"` 的时序）。
        to({ body: 0, lean: 0 }, { duration: 0.72, ease: returnEase, delay: 0.16 }),
      ];
      killTween(boostTween);
      boostTween = to(
        { boost: 1 + Math.min(2.2, 0.55 + speed * 0.6) },
        { duration: 0.12, ease: power1Out },
      );
      ensureLoop();
    },
    release() {
      killTween(pressTween);
      for (const tween of shapeTweens) killTween(tween);
      killTween(boostTween);
      pressTween = to({ press: 1 }, { duration: 0.32, ease: power2Out });
      shapeTweens = [to({ body: 0, lean: 0 }, { duration: 0.72, ease: returnEase })];
      boostTween = to({ boost: 1 }, { duration: 0.7, ease: power2Out });
      ensureLoop();
    },
    setReducedMotion(next: boolean) {
      if (next === reduced) return;
      reduced = next;
      stopTweens();
      applyImmediate();
      if (reduced) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        lastTime = 0;
        paint();
        field.draw(0);
      } else {
        paint();
        ensureLoop();
      }
    },
    dispose() {
      disposed = true;
      stopTweens();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      field.dispose();
    },
  };
}

interface GestureState {
  id: number;
  startX: number;
  lastX: number;
  time: number;
  moved: boolean;
}

export function ReasoningEffortSlider<T extends string>({
  stops,
  value,
  onChange,
  ariaLabel,
  disabled,
  className,
}: ReasoningEffortSliderProps<T>) {
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const active = Math.max(
    0,
    stops.findIndex((stop) => stop.value === value),
  );
  const max = Math.max(0, stops.length - 1);
  const [preview, setPreview] = useState(active);
  const [dragging, setDragging] = useState(false);
  const previewRef = useRef(active);
  const draggingRef = useRef(false);
  const gesture = useRef<GestureState | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof createEffortMotion> | null>(null);

  const selected = Math.min(max, Math.max(0, Math.round(preview)));
  const ratio = max ? preview / max : 0;

  const updatePreview = (next: number) => {
    previewRef.current = Math.max(0, Math.min(max, next));
    setPreview(previewRef.current);
  };

  const commit = (next: number) => {
    const index = Math.max(0, Math.min(max, Math.round(next)));
    updatePreview(index);
    const stop = stops[index];
    if (stop && stop.value !== value) onChange(stop.value);
  };

  const cancel = () => {
    draggingRef.current = false;
    gesture.current = null;
    setDragging(false);
    updatePreview(active);
    motion.current?.release();
  };

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!draggingRef.current) {
      previewRef.current = active;
      setPreview(active);
    }
  }, [active]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const thumb = thumbRef.current;
    const fill = fillRef.current;
    if (!root || !canvas || !thumb || !fill) return;
    const controller = createEffortMotion(root, canvas, thumb, fill, ratio, reducedMotion);
    motion.current = controller;
    return () => {
      controller.dispose();
      motion.current = null;
    };
    // 只在挂载时创建控制器，后续更新走下面的 moveTo / setReducedMotion。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    motion.current?.moveTo(ratio, dragging);
  }, [ratio, dragging]);

  useLayoutEffect(() => {
    motion.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  return (
    <div
      ref={rootRef}
      className={cn(
        "group/effort min-w-0 data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      data-dragging={dragging || undefined}
      data-maximum={selected === max || undefined}
      data-disabled={disabled || undefined}
    >
      <SliderPrimitive.Root
        min={0}
        max={Math.max(1, max)}
        step={0.001}
        value={[preview]}
        disabled={disabled || max === 0}
        className="relative flex h-[30px] w-full cursor-grab touch-none items-center select-none group-data-[dragging]/effort:cursor-grabbing has-[:focus-visible]:rounded-full has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foreground/60"
        onValueChange={([next]) => {
          if (typeof next === "number") updatePreview(next);
        }}
        onValueCommit={([next]) => {
          if (typeof next === "number") commit(next);
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) event.preventDefault();
        }}
        onPointerDownCapture={(event) => {
          if (disabled || max === 0 || !event.isPrimary || event.button !== 0) return;
          gesture.current = {
            id: event.pointerId,
            startX: event.clientX,
            lastX: event.clientX,
            time: event.timeStamp,
            moved: false,
          };
          motion.current?.press();
        }}
        onPointerMoveCapture={(event) => {
          const current = gesture.current;
          if (!current || event.pointerId !== current.id) return;
          if (!current.moved && Math.abs(event.clientX - current.startX) < 4) return;
          current.moved = true;
          draggingRef.current = true;
          setDragging(true);
          const velocity =
            (event.clientX - current.lastX) / Math.max(8, event.timeStamp - current.time);
          motion.current?.drag(velocity);
          current.lastX = event.clientX;
          current.time = event.timeStamp;
        }}
        onPointerUpCapture={(event) => {
          if (event.pointerId !== gesture.current?.id) return;
          gesture.current = null;
          draggingRef.current = false;
          setDragging(false);
          updatePreview(Math.round(previewRef.current));
          motion.current?.release();
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={() => {
          if (gesture.current) cancel();
        }}
        onKeyDownCapture={(event) => {
          let next = selected;
          if (["ArrowRight", "ArrowUp", "PageUp"].includes(event.key)) next++;
          else if (["ArrowLeft", "ArrowDown", "PageDown"].includes(event.key)) next--;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = max;
          else return;
          event.preventDefault();
          event.stopPropagation();
          if (!disabled) commit(next);
        }}
      >
        <SliderPrimitive.Track className="relative h-[30px] w-full grow overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--foreground)_10%,var(--background))]">
          <SliderPrimitive.Range className="sr-only" />
          <div ref={fillRef} aria-hidden="true" className="pointer-events-none absolute inset-0">
            <canvas ref={canvasRef} className="block h-full w-full" />
          </div>
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-y-0 right-4 left-4 flex items-center justify-between transition-opacity duration-300 motion-reduce:transition-none",
              selected === max && "opacity-0",
            )}
          >
            {stops.map((stop) => (
              <span key={stop.value} className="size-1 rounded-full bg-foreground/30" />
            ))}
          </div>
          <span
            ref={thumbRef}
            data-effort-thumb=""
            aria-hidden="true"
            className="pointer-events-none absolute top-0.5 size-[26px] border border-foreground/10 bg-[#fafafa] shadow-[0_1px_3px_#0002] transition-[border-color,box-shadow] duration-[180ms] will-change-transform group-hover/effort:border-foreground/20 group-data-[dragging]/effort:shadow-[0_2px_5px_#0003] group-data-[dragging]/effort:transition-none motion-reduce:transition-none"
          />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          aria-label={ariaLabel}
          aria-valuetext={stops[selected]?.label}
          className="block h-[30px] w-8 bg-transparent outline-none"
        />
      </SliderPrimitive.Root>
      <div className="mt-1.5 grid grid-cols-3 items-center text-[11px]">
        {stops.map((stop, index) => (
          <button
            key={stop.value}
            type="button"
            disabled={disabled}
            aria-pressed={index === selected}
            className={cn(
              "min-w-8 justify-self-center rounded px-0.5 py-[3px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:pointer-events-none first:justify-self-start last:justify-self-end",
              index === selected &&
                "font-semibold text-[hsl(var(--effort-hue)_75%_43%)] hover:text-[hsl(var(--effort-hue)_75%_43%)] dark:text-[hsl(var(--effort-hue)_75%_70%)] dark:hover:text-[hsl(var(--effort-hue)_75%_70%)]",
            )}
            onClick={() => commit(index)}
          >
            {stop.label}
          </button>
        ))}
      </div>
    </div>
  );
}
