import { useEffect, useState } from "react";

import { Ear, LoaderCircle } from "lucide-react";

import type { LiveAssistState } from "@shared/types";
import { DEFAULT_LIVE_ASSIST_SHORTCUT } from "@shared/types";
import { formatLiveAssistShortcut } from "@shared/live-assist";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 面试语料库页头的「提词器」开关：与悬浮窗共用 main 的同一份状态。 */
export function LiveAssistControl() {
  const [state, setState] = useState<LiveAssistState | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.liveAssist
      .getState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => undefined);
    const off = window.goodjob.liveAssist.onState((next) => setState(next));
    return () => {
      alive = false;
      off();
    };
  }, []);

  // 提词器默认关闭：总开关在 设置 → 提词器，未开启时页头不显示入口。
  if (state === null || !state.enabled) return null;

  const phase = state.phase;
  const listening = phase === "listening";
  const busy = phase === "starting" || phase === "stopping";
  const shortcut = state.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT;
  const shortcutLabel = formatLiveAssistShortcut(shortcut, window.goodjob.app.platform);
  const error = state.error;

  const openOverlay = (): void => {
    window.goodjob.liveAssist.showOverlay();
  };

  return (
    <div className="flex min-w-0 items-center gap-2">
      {error !== null && error !== "" && (
        <span
          className="hidden max-w-64 truncate text-xs text-destructive md:inline"
          title={error}
          data-testid="live-assist-error"
        >
          {error}
        </span>
      )}
      {busy && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {phase === "starting" ? "启动中" : "暂停中"}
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
        variant="outline"
        onClick={openOverlay}
        data-testid="live-assist-toggle"
        title={`打开提词器悬浮窗（采集由快捷键 ${shortcutLabel} 开启 / 暂停）`}
      >
        <Ear />
        提词器
      </Button>
      <kbd
        className={cn(
          "hidden shrink-0 rounded-md border border-border/80 bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-flex",
          !state.shortcutActive && "border-destructive/40 text-destructive",
        )}
        title={state.shortcutActive ? "可以用全局快捷键启停" : "快捷键注册失败：去 设置 → 提词器 换一个组合"}
      >
        {shortcutLabel}
      </kbd>
    </div>
  );
}
