import { useEffect, useState } from "react";

import { Ear, LoaderCircle, Square } from "lucide-react";

import type { LiveAssistState } from "@shared/types";
import {
  DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
  DEFAULT_LIVE_ASSIST_SHORTCUT,
} from "@shared/types";
import { formatLiveAssistShortcut } from "@shared/live-assist";

import { Button } from "@/components/ui/button";
import { cn, ipcErrorMessage } from "@/lib/utils";

/**
 * 面试语料库页头的提词器开关：与悬浮窗 / 设置共用 main 的同一份状态。
 *
 * 总开关（设置 → 提词器）打开后才会显示。未运行时是「提词器」按钮（显示悬浮窗并开始录音），
 * 运行中变成「停止运行提词器」（手动关闭运行态：停止录音并隐藏悬浮窗）。
 */
export function LiveAssistControl() {
  const [state, setState] = useState<LiveAssistState | null>(null);
  const [pending, setPending] = useState<"start" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.liveAssist
      .getState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => undefined);
    const off = window.goodjob.liveAssist.onState((next) => {
      setState(next);
      // main 推了新状态说明 IPC 已恢复，本地 IPC 错误不再显示（main 自己的错误在 state.error）。
      setError(null);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  // 提词器默认关闭：总开关在 设置 → 提词器，未开启时页头不显示入口。
  if (state === null || !state.enabled) return null;

  const running = state.running;
  const phase = state.phase;
  const listening = phase === "listening";
  const transitioning = phase === "starting" || phase === "stopping";
  const shortcut = state.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT;
  const overlayShortcut = state.overlayShortcut ?? DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT;
  const platform = window.goodjob.app.platform;
  const shortcutLabel = formatLiveAssistShortcut(shortcut, platform);
  const overlayShortcutLabel = formatLiveAssistShortcut(overlayShortcut, platform);
  const stateError = state.error !== null && state.error !== "" ? state.error : null;
  const message = error ?? stateError;

  const toggleRunning = (): void => {
    setError(null);
    if (running) {
      setPending("stop");
      void window.goodjob.liveAssist
        .stopRunning()
        .then((next) => setState(next))
        .catch((cause: unknown) => setError(ipcErrorMessage(cause)))
        .finally(() => setPending(null));
      return;
    }
    setPending("start");
    void window.goodjob.liveAssist
      .startRunning()
      .then((next) => setState(next))
      .catch((cause: unknown) => setError(ipcErrorMessage(cause)))
      .finally(() => setPending(null));
  };

  return (
    <div className="flex min-w-0 items-center gap-2">
      {message !== null && (
        <span
          className="hidden max-w-64 truncate text-xs text-destructive md:inline"
          title={message}
          data-testid="live-assist-error"
        >
          {message}
        </span>
      )}
      {(transitioning || pending !== null) && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {pending === "stop" ? "停止中" : phase === "starting" ? "启动中" : "处理中"}
        </span>
      )}
      {listening && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
          <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
          提词中
        </span>
      )}
      <Button
        type="button"
        size="sm"
        variant={running ? "default" : "outline"}
        disabled={pending !== null}
        onClick={toggleRunning}
        data-testid="live-assist-toggle"
        title={
          running
            ? "停止运行提词器：停止录音并隐藏悬浮窗"
            : `显示悬浮窗并开始录音（录音快捷键 ${shortcutLabel}，窗口显隐快捷键 ${overlayShortcutLabel}）`
        }
      >
        {running ? <Square /> : <Ear />}
        {running ? "停止运行提词器" : "提词器"}
      </Button>
      <kbd
        className={cn(
          "hidden shrink-0 rounded-md border border-border/80 bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-flex",
          state.overlayShortcutActive === false && "border-destructive/40 text-destructive",
        )}
        title={
          state.overlayShortcutActive
            ? `显示 / 隐藏悬浮窗：${overlayShortcutLabel}（隐藏后后台录音继续）`
            : "显隐快捷键注册失败：去 设置 → 提词器 换一个组合"
        }
        data-testid="live-assist-overlay-shortcut-hint"
      >
        窗口 {overlayShortcutLabel}
      </kbd>
      <kbd
        className={cn(
          "hidden shrink-0 rounded-md border border-border/80 bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-flex",
          state.shortcutActive === false && "border-destructive/40 text-destructive",
        )}
        title={
          state.shortcutActive
            ? `录音开关：${shortcutLabel}`
            : "录音快捷键注册失败：去 设置 → 提词器 换一个组合"
        }
        data-testid="live-assist-shortcut-hint"
      >
        录音 {shortcutLabel}
      </kbd>
    </div>
  );
}
