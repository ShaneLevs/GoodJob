import { useCallback, useEffect, useRef, useState } from "react";

import { Check, ChevronLeft, ChevronRight, Copy, LoaderCircle, TriangleAlert, X } from "lucide-react";

import type { AppearanceSettings, LiveAssistState } from "@shared/types";
import {
  DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
  DEFAULT_LIVE_ASSIST_SHORTCUT,
} from "@shared/types";
import { formatLiveAssistShortcut } from "@shared/live-assist";
import { DEFAULT_CUSTOM_COLOR } from "@shared/theme-color";

import { Button } from "@/components/ui/button";
import { ThemeApplier } from "@/components/shell/ThemeApplier";
import { resolveDark } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * 提词器悬浮窗（`#live-assist` 路由）：无边框透明窗口里的一张圆角卡片。
 * 只订阅 main 推来的 `LiveAssistState`，不做任何采集 / 检索逻辑。
 */
export function LiveAssistOverlay() {
  const [state, setState] = useState<LiveAssistState | null>(null);
  const [appearance, setAppearance] = useState<AppearanceSettings>({
    themeMode: "system",
    colorTheme: "neutral",
    customColor: DEFAULT_CUSTOM_COLOR,
    fontSize: 13,
    markdownPreviewDark: false,
    closeToTray: true,
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [copied, setCopied] = useState(false);
  const [resizing, setResizing] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.liveAssist
      .getState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => undefined);
    void window.goodjob.appearance
      .get()
      .then((next) => {
        if (alive) setAppearance(next);
      })
      .catch(() => undefined);
    const off = window.goodjob.liveAssist.onState((next) => {
      setCopied(false);
      setState(next);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);

  const dark = resolveDark(appearance.themeMode, systemDark);
  const platform = window.goodjob.app.platform;

  const phase = state?.phase ?? "starting";
  const listening = phase === "listening";
  const match =
    state !== null && state.matches.length > 0
      ? state.matches[Math.min(state.selectedIndex, state.matches.length - 1)] ?? null
      : null;
  const question = state?.question ?? null;
  const recentText = (state?.interim || state?.transcript || "").trim();

  const chooseMatch = useCallback((index: number): void => {
    scrollRef.current?.scrollTo({ top: 0 });
    void window.goodjob.liveAssist.selectMatch(index).then(setState).catch(() => undefined);
  }, []);

  // 方向键：左右切备选问题，上下滚动参考回答内容（悬浮窗聚焦时生效）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (state === null || state.matches.length <= 1) return;
        event.preventDefault();
        const max = state.matches.length - 1;
        const current = Math.min(Math.max(state.selectedIndex, 0), max);
        const next = event.key === "ArrowLeft" ? current - 1 : current + 1;
        if (next < 0 || next > max || next === current) return;
        chooseMatch(next);
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        scrollRef.current?.scrollBy({
          top: event.key === "ArrowUp" ? -56 : 56,
          behavior: "smooth",
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state, chooseMatch]);

  // 换到新问题时回到答案顶部。
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [question]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const startX = event.screenX;
    const startY = event.screenY;
    const startWidth = window.innerWidth;
    const startHeight = window.innerHeight;
    setResizing(true);
    let frame = 0;
    let pending = { width: startWidth, height: startHeight };
    const flush = (): void => {
      frame = 0;
      window.goodjob.liveAssist.resizeOverlay(pending.width, pending.height);
    };
    const onMove = (move: PointerEvent): void => {
      const width = Math.max(340, Math.round(startWidth + move.screenX - startX));
      const height = Math.max(260, Math.round(startHeight + move.screenY - startY));
      pending = { width, height };
      if (frame === 0) frame = requestAnimationFrame(flush);
    };
    const onUp = (): void => {
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      setResizing(false);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const copyAnswer = (): void => {
    if (match === null || match.answer.trim() === "") return;
    void navigator.clipboard
      .writeText(match.answer)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };

  const phaseLabel =
    phase === "starting"
      ? "正在启动"
      : phase === "listening"
        ? "聆听中"
        : phase === "stopping"
          ? "正在暂停"
          : "已暂停";

  return (
    <div className="h-full w-full">
      <ThemeApplier
        dark={dark}
        fontSize={appearance.fontSize}
        colorTheme={appearance.colorTheme}
        customColor={appearance.customColor}
      />
      <div
        className={cn(
          "relative flex h-full w-full flex-col overflow-hidden rounded-2xl bg-card text-card-foreground",
          resizing && "select-none",
        )}
      >
        <header className="drag flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2.5">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              listening
                ? "animate-pulse bg-emerald-500"
                : phase === "starting" || phase === "stopping"
                  ? "animate-pulse bg-amber-500"
                  : "bg-muted-foreground/40",
            )}
          />
          <span className="text-xs font-medium">提词器</span>
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {phaseLabel}
          </span>
          <span className="ml-auto truncate text-[11px] text-muted-foreground">
            {formatLiveAssistShortcut(
              state?.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT,
              platform,
            )}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="no-drag -mr-1 text-muted-foreground"
            aria-label="隐藏悬浮窗"
            title={`隐藏（不停止录音，后台继续）· ${formatLiveAssistShortcut(
              state?.overlayShortcut ?? DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
              platform,
            )} 可重新显示`}
            onClick={() => window.goodjob.liveAssist.hideOverlay()}
          >
            <X />
          </Button>
        </header>

        <div
          ref={scrollRef}
          data-testid="live-assist-body"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
        >
          {state !== null && state.error !== null && state.error !== "" && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-2.5 text-xs leading-relaxed text-destructive">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{state.error}</span>
            </div>
          )}

          {question !== null && (
            <section className="space-y-1">
              <div className="text-[10px] font-medium tracking-wide text-muted-foreground">
                面试官提问
              </div>
              <p className="text-[13px] leading-relaxed font-medium">{question}</p>
            </section>
          )}

          {question === null && (phase === "starting" || listening) && (
            <section className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-muted-foreground">
                {(phase === "starting" || listening) && <LoaderCircle className="size-3 animate-spin" />}
                {phase === "starting" ? "正在启动系统音频采集与语音识别…" : "正在聆听面试官…"}
              </div>
              {recentText !== "" && (
                <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                  {recentText}
                </p>
              )}
            </section>
          )}

          {match !== null && (
            <section className="rounded-xl border border-border/70 bg-background/70 p-3">
              <div className="mb-1.5 flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-medium tracking-wide text-muted-foreground">
                    语料库匹配
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                    {match.question}
                  </p>
                </div>
                {match.answer.trim() !== "" && (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="shrink-0"
                    aria-label="复制回答"
                    title="复制回答"
                    onClick={copyAnswer}
                  >
                    {copied ? <Check className="text-emerald-600" /> : <Copy />}
                  </Button>
                )}
              </div>
              {match.answer.trim() === "" ? (
                <p className="text-xs text-muted-foreground">这张语料卡片还没有回答。</p>
              ) : (
                <p
                  data-testid="live-assist-answer"
                  className="text-[13px] leading-relaxed whitespace-pre-wrap break-words"
                >
                  {match.answer}
                </p>
              )}
              {match.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {match.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {state !== null && state.matches.length > 1 && (
                <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={state.selectedIndex <= 0}
                    onClick={() => chooseMatch(state.selectedIndex - 1)}
                  >
                    <ChevronLeft />
                    上一条
                  </Button>
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {Math.min(state.selectedIndex, state.matches.length - 1) + 1} /{" "}
                    {state.matches.length}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={state.selectedIndex >= state.matches.length - 1}
                    onClick={() => chooseMatch(state.selectedIndex + 1)}
                  >
                    下一条
                    <ChevronRight />
                  </Button>
                </div>
              )}
            </section>
          )}

          {question !== null && match === null && phase !== "starting" && (
            <div className="rounded-xl border border-dashed border-border/70 p-3 text-xs leading-relaxed text-muted-foreground">
              语料库里没有找到高度相关的回答。可以换一种说法再问，或到「面试语料库」补充这类题目。
            </div>
          )}

          {phase === "idle" && question === null && (state?.error === null || state?.error === undefined) && (
            <div className="rounded-xl border border-dashed border-border/70 p-3 text-xs leading-relaxed text-muted-foreground">
              按 {formatLiveAssistShortcut(state?.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT, platform)}{" "}
              开始提词；暂停时会自动检索当前问题。也可以回到「面试语料库」页继续看。
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 px-3 py-2 pr-6 text-[10px] text-muted-foreground">
          <span className="min-w-0 truncate">
            {listening
              ? `按 ${formatLiveAssistShortcut(state?.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT, platform)} 暂停并搜题`
              : `按 ${formatLiveAssistShortcut(state?.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT, platform)} 开始提词`}
            {" · "}
            {formatLiveAssistShortcut(
              state?.overlayShortcut ?? DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
              platform,
            )}{" "}
            显隐窗口 · ← → 切换 · ↑ ↓ 滚动
          </span>
          <span className="shrink-0">GoodJob</span>
        </footer>
        {/* 右下角拖拽调整大小 */}
        <div
          role="separator"
          aria-label="拖动调整窗口大小"
          title="拖动调整大小"
          data-testid="live-assist-resize"
          onPointerDown={startResize}
          className={cn(
            "absolute right-0 bottom-0 z-20 flex size-6 cursor-nwse-resize touch-none items-end justify-end p-1.5 text-muted-foreground/80 hover:text-foreground",
            resizing && "text-foreground",
          )}
        >
          <svg viewBox="0 0 12 12" className="size-3.5" aria-hidden>
            <path
              d="M11 5L5 11M11 9L9 11"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}
