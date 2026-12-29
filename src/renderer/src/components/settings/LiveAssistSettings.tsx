import { useEffect, useState } from "react";

import { CircleAlert, CircleCheck, Ear, Keyboard, Square } from "lucide-react";

import type { LiveAssistState, VoiceSettings } from "@shared/types";
import {
  DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
  DEFAULT_LIVE_ASSIST_SHORTCUT,
} from "@shared/types";
import {
  formatLiveAssistShortcut,
  sameLiveAssistShortcut,
  shortcutFromKeyEvent,
} from "@shared/live-assist";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn, ipcErrorMessage } from "@/lib/utils";

/**
 * 设置 → Agent 设置 → 提词器。
 *
 * 配置项：总开关（默认关闭，存 `preferences.json` 的 `liveAssist.enabled`）与两个全局快捷键
 * （录音开关 `liveAssist.shortcut`、悬浮窗显隐 `liveAssist.overlayShortcut`），
 * 以及当前语音识别（ASR）是否就绪的提示；系统音频采集与检索都在 main。
 */
export function LiveAssistSettings() {
  const [state, setState] = useState<LiveAssistState | null>(null);
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [recordingKind, setRecordingKind] = useState<"record" | "overlay" | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.liveAssist
      .getState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch((cause: unknown) => {
        if (alive) setNotice({ tone: "error", message: ipcErrorMessage(cause) });
      });
    void window.goodjob.voice
      .getSettings()
      .then((next) => {
        if (alive) setVoice(next);
      })
      .catch(() => undefined);
    const off = window.goodjob.liveAssist.onState((next) => {
      setState(next);
      if (next.error !== null && next.error !== "") {
        setNotice({ tone: "error", message: next.error });
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const platform = window.goodjob.app.platform;
  const shortcut = state?.shortcut ?? DEFAULT_LIVE_ASSIST_SHORTCUT;
  const shortcutLabel = formatLiveAssistShortcut(shortcut, platform);
  const overlayShortcut = state?.overlayShortcut ?? DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT;
  const overlayShortcutLabel = formatLiveAssistShortcut(overlayShortcut, platform);
  const enabled = state?.enabled === true;
  const phase = state?.phase ?? "idle";
  const listening = phase === "listening";
  const busyPhase = phase === "starting" || phase === "stopping";

  useEffect(() => {
    if (recordingKind === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const modifierOnly =
        event.key === "Meta" || event.key === "Control" || event.key === "Alt" || event.key === "Shift";
      if (modifierOnly) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        setRecordingKind(null);
        return;
      }
      const candidate = shortcutFromKeyEvent(event, platform);
      if (candidate === null) {
        setNotice({
          tone: "error",
          message: "这个组合不可用：至少需要一个修饰键（⌘ / ⌃ / ⌥ / ⇧）加字母、数字、空格或方向键，F1–F24 可以单独使用。",
        });
        return;
      }
      void saveShortcut(recordingKind, candidate);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const saveShortcut = async (
    kind: "record" | "overlay",
    accelerator: string,
  ): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      const next =
        kind === "record"
          ? await window.goodjob.liveAssist.saveShortcut(accelerator)
          : await window.goodjob.liveAssist.saveOverlayShortcut(accelerator);
      setState(next);
      setRecordingKind(null);
      const saved = kind === "record" ? next.shortcut : next.overlayShortcut;
      setNotice({
        tone: "ok",
        message: `${kind === "record" ? "录音" : "窗口显隐"}快捷键已保存：${formatLiveAssistShortcut(saved, platform)}`,
      });
    } catch (cause) {
      setNotice({ tone: "error", message: ipcErrorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (next: boolean): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      const updated = await window.goodjob.liveAssist.setEnabled(next);
      setState(updated);
      if (!next) setRecordingKind(null);
      setNotice({
        tone: "ok",
        message: next
          ? `提词器已开启：按 ${formatLiveAssistShortcut(updated.shortcut, platform)} 开始 / 暂停录音，按 ${formatLiveAssistShortcut(updated.overlayShortcut, platform)} 显示 / 隐藏窗口。`
          : "提词器已关闭：快捷键已注销，悬浮窗已隐藏。",
      });
    } catch (cause) {
      setNotice({ tone: "error", message: ipcErrorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const toggleCapture = (): void => {
    setNotice(null);
    if (phase === "idle") {
      void window.goodjob.liveAssist.start().then(setState).catch((cause: unknown) => {
        setNotice({ tone: "error", message: ipcErrorMessage(cause) });
      });
    } else if (phase === "listening") {
      void window.goodjob.liveAssist.stop().then(setState).catch(() => undefined);
    }
  };

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold tracking-tight">提词器</h1>
        {!enabled ? (
          <Badge variant="outline">未开启</Badge>
        ) : state?.shortcutActive && state?.overlayShortcutActive ? (
          <Badge variant="secondary" className="gap-1">
            <CircleCheck className="size-3.5" />
            快捷键可用
          </Badge>
        ) : (
          <Badge
            variant="outline"
            className={cn(
              (state?.shortcutActive === false || state?.overlayShortcutActive === false) &&
                "border-destructive/40 text-destructive",
            )}
          >
            快捷键未生效
          </Badge>
        )}
      </div>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        在线面试时，抓取整个系统的输出声音（只含面试官），流式转成文字并自动在「面试语料库」里匹配最相关的回答，
        显示在一个置顶悬浮窗里。音频只在内存里流转，不写磁盘；按一下录音快捷键开始提词，再按一下暂停，暂停时会自动检索当前问题。
        窗口显隐快捷键只负责显示 / 隐藏悬浮窗，隐藏后后台录音与检索仍在继续；只有点「停止运行提词器」或关闭总开关才会结束运行。
        总开关打开后，「面试语料库」页头会出现「提词器」按钮，运行中会变成「停止运行提词器」。
      </p>

      <div className="mt-6 flex w-full flex-col gap-5">
        <section className="rounded-xl border border-border/70 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">启用提词器</div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                默认关闭。打开后才会注册全局快捷键，并在「面试语料库」页显示入口；关闭时立刻停止采集、注销快捷键并隐藏悬浮窗。
              </p>
            </div>
            <Switch
              checked={enabled}
              disabled={state === null || busy}
              onCheckedChange={(next) => void toggleEnabled(next)}
              aria-label="启用提词器"
              data-testid="live-assist-enabled"
            />
          </div>
        </section>

        {(
          [
            {
              kind: "record" as const,
              title: "录音快捷键",
              description:
                "按一下开始录音提词，再按一下暂停并搜题；只管录音开关，不控制悬浮窗显隐。焦点在会议软件里也能生效。默认不建议用裸空格（全局拦截后会吞掉所有应用里的空格键）。",
              value: shortcut,
              label: shortcutLabel,
              fallback: DEFAULT_LIVE_ASSIST_SHORTCUT,
              testId: "live-assist-shortcut",
            },
            {
              kind: "overlay" as const,
              title: "窗口显隐快捷键",
              description:
                "切换悬浮窗显示 / 隐藏。隐藏只是暂时收起窗口，后台录音与检索照常运行；需要结束请点语料库页的「停止运行提词器」。",
              value: overlayShortcut,
              label: overlayShortcutLabel,
              fallback: DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
              testId: "live-assist-overlay-shortcut",
            },
          ]
        ).map((item) => {
          const recording = recordingKind === item.kind;
          const otherShortcut = item.kind === "record" ? overlayShortcut : shortcut;
          // 另一项正占着默认组合（例如两个键互换过），点「恢复默认」会撞键。
          const resetBlocked = sameLiveAssistShortcut(item.fallback, otherShortcut, platform);
          return (
            <section key={item.kind} className="rounded-xl border border-border/70 p-4">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <Keyboard className="size-4 text-muted-foreground" />
                {item.title}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {item.description}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <kbd
                  className={cn(
                    "inline-flex h-8 min-w-24 items-center justify-center rounded-lg border border-border bg-muted/50 px-3 text-sm",
                    recording && "border-primary ring-3 ring-ring/30",
                  )}
                  data-testid={item.testId}
                >
                  {recording ? "请按下新组合…" : item.label}
                </kbd>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !enabled}
                  onClick={() => {
                    setNotice(null);
                    setRecordingKind((prev) => (prev === item.kind ? null : item.kind));
                  }}
                >
                  {recording ? "取消录制" : "修改快捷键"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || !enabled || item.value === item.fallback || resetBlocked}
                  title={resetBlocked ? "另一个快捷键正在使用这个组合，先把另一项改掉" : undefined}
                  onClick={() => void saveShortcut(item.kind, item.fallback)}
                >
                  恢复默认
                </Button>
              </div>
              {recording && (
                <p className="mt-2 text-xs text-muted-foreground">
                  直接按下想用的组合（按 Esc 取消）。需要至少一个修饰键；F1–F24 可以单独设置。
                </p>
              )}
            </section>
          );
        })}

        <section className="rounded-xl border border-border/70 p-4">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Ear className="size-4 text-muted-foreground" />
            听力来源与语音识别
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            采集 macOS 整个系统的输出声音（需要「音频录制」权限），识别使用 设置 → 语音模型 里的语音识别（ASR）配置。
          </p>
          {voice !== null && !voice.ready.asr && (
            <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>语音识别（ASR）还没配置好：先去「语音模型」选好供应商、模型和 API Key，否则启动提词会提示未配置。</span>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-border/70 p-4">
          <div className="text-sm font-medium">试一下</div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            打开悬浮窗后，播放任意有声音的视频或会议音频，按录音快捷键开始提词；再按一次暂停并自动检索。
            也可以从「面试语料库」页头点「提词器」进入运行态（同时显示悬浮窗并开始录音）。
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!enabled}
              onClick={() => window.goodjob.liveAssist.showOverlay()}
            >
              <Ear />
              打开悬浮窗
            </Button>
            <Button
              type="button"
              size="sm"
              variant={listening ? "default" : "outline"}
              disabled={!enabled || busyPhase || busy}
              onClick={toggleCapture}
            >
              {busyPhase ? "请稍候…" : listening ? (
                <>
                  <Square />
                  暂停提词
                </>
              ) : (
                <>
                  <Ear />
                  开始提词
                </>
              )}
            </Button>
            <span className="text-xs text-muted-foreground">
              {listening ? "正在采集系统音频" : phase === "idle" ? "未在采集（快捷键也可开关）" : "正在切换状态"}
            </span>
          </div>
        </section>

        {notice !== null && (
          <div
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
              notice.tone === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "border-destructive/30 bg-destructive/10 text-destructive",
            )}
          >
            {notice.tone === "ok" ? (
              <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span>{notice.message}</span>
          </div>
        )}
      </div>
    </div>
  );
}
