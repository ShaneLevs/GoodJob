import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { app } from "electron";

import type { LiveAssistState } from "@shared/types";
import { createIdleLiveAssistState } from "@shared/types";
import {
  normalizeLiveAssistShortcut,
  sameLiveAssistShortcut,
} from "@shared/live-assist";

import { log } from "../../logging/service";
import type { PreferencesStore } from "../../stores/preferences";
import type { VoiceSettingsStore } from "../../stores/voice";
import type { CorpusStore } from "../../stores/corpus";
import type { ResolvedVoiceModel } from "../../stores/voice";
import type { VoiceService } from "../voice";
import {
  createLiveAsr,
  type LiveAsrCallbacks,
  type LiveAsrSession,
  type LiveAsrUpdate,
} from "./asr";
import { usesBailianWebSocket } from "../voice/protocol";
import { spawnAudioHelper, type AudioHelper } from "./helper";
import { searchCorpus } from "./matcher";
import { QuestionTracker } from "./question";

const TRANSCRIPT_TAIL_CHARS = 600;
const QUESTION_POLL_MS = 200;

type ShortcutKind = "record" | "overlay";

export interface LiveAssistServiceDeps {
  preferences: PreferencesStore;
  voiceSettings: VoiceSettingsStore;
  /** 语音面试服务：百炼外部音频流会复用同一个 AOQ 引擎，启动前需要确认它空闲。 */
  voice: Pick<VoiceService, "getState" | "dispose">;
  /** 当前活动工作空间的语料库（切换工作空间后自动指向新空间）。 */
  corpus: () => CorpusStore;
  /** 百炼 AOQ 引擎的临时工作目录。 */
  workDir: () => string;
  /** 系统音频 helper 绝对路径。 */
  helperPath: string;
  emit: (state: LiveAssistState) => void;
  showOverlay: () => void;
  hideOverlay: () => void;
  resizeOverlay?: (width: number, height: number) => void;
  registerShortcut: (accelerator: string, handler: () => void) => boolean;
  unregisterShortcut: (accelerator: string) => void;
  /** 冒烟测试注入。 */
  createAsr?: (target: ResolvedVoiceModel, callbacks: LiveAsrCallbacks) => LiveAsrSession;
  createHelper?: (
    handlers: Parameters<typeof spawnAudioHelper>[1],
  ) => AudioHelper;
}

function humanError(cause: unknown): string {
  if (cause instanceof Error) {
    const raw = cause.message.trim();
    if (raw !== "") return raw;
  }
  return "提词器启动失败，请重试。";
}

function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(-max);
}

/**
 * 提词器服务：快捷键开关 → spawn 系统音频 helper → 流式 ASR → 问题切分 →
 * 语料库本地检索 → 悬浮窗展示。状态只活在内存，不写任何文件；
 * 功能开关（默认关闭）存 `preferences.json` 的 `liveAssist.enabled`，关闭时不注册
 * 全局快捷键、不允许启动采集、不打开悬浮窗。
 */
export class LiveAssistService {
  private readonly deps: LiveAssistServiceDeps;
  private state: LiveAssistState;
  private token = 0;
  private helper: AudioHelper | null = null;
  private asr: LiveAsrSession | null = null;
  private pendingPcm: Uint8Array[] = [];
  private ready = false;
  private readonly tracker = new QuestionTracker();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly registeredShortcuts: Record<ShortcutKind, string | null> = {
    record: null,
    overlay: null,
  };

  constructor(deps: LiveAssistServiceDeps) {
    this.deps = deps;
    this.state = createIdleLiveAssistState(
      deps.preferences.liveAssist.shortcut,
      deps.preferences.liveAssist.overlayShortcut,
      deps.preferences.liveAssist.enabled,
    );
  }

  /** 应用启动时调用：只有用户手动打开后才能按 preferences 里保存的两个快捷键注册全局快捷键。 */
  init(): LiveAssistState {
    const { shortcut, overlayShortcut, enabled } = this.deps.preferences.liveAssist;
    if (enabled) {
      this.applyShortcutRegistration("record", shortcut);
      this.applyShortcutRegistration("overlay", overlayShortcut);
    } else {
      this.clearShortcut("record");
      this.clearShortcut("overlay");
    }
    this.edit({
      enabled,
      shortcut,
      overlayShortcut,
      shortcutActive: enabled && this.registeredShortcuts.record === shortcut,
      overlayShortcutActive: enabled && this.registeredShortcuts.overlay === overlayShortcut,
    });
    return this.getState();
  }

  /** 设置页开关：默认关闭；打开才注册快捷键，关闭时立刻停采集、注销快捷键、隐藏悬浮窗。 */
  setEnabled(raw: boolean): LiveAssistState {
    const enabled = raw === true;
    if (enabled === this.state.enabled) return this.getState();
    const saved = this.deps.preferences.saveLiveAssist({ enabled });
    if (enabled) {
      this.applyShortcutRegistration("record", saved.shortcut);
      this.applyShortcutRegistration("overlay", saved.overlayShortcut);
      this.edit({
        enabled: true,
        shortcut: saved.shortcut,
        overlayShortcut: saved.overlayShortcut,
        shortcutActive: this.registeredShortcuts.record === saved.shortcut,
        overlayShortcutActive: this.registeredShortcuts.overlay === saved.overlayShortcut,
        error: null,
      });
      log("live-assist", "enabled", {});
      return this.getState();
    }
    this.token += 1;
    this.cleanupCapture();
    this.clearShortcut("record");
    this.clearShortcut("overlay");
    this.deps.hideOverlay();
    this.edit({
      enabled: false,
      ...this.idleReset(),
      phase: "idle",
      running: false,
      overlayVisible: false,
      shortcut: saved.shortcut,
      overlayShortcut: saved.overlayShortcut,
      shortcutActive: false,
      overlayShortcutActive: false,
    });
    log("live-assist", "disabled", {});
    return this.getState();
  }

  getState(): LiveAssistState {
    return { ...this.state, matches: this.state.matches.map((match) => ({ ...match })) };
  }

  /** 语料库页 / 设置页按钮 / 快捷键：显示悬浮答案窗（功能未开启时不打开）。 */
  showOverlay(): void {
    if (!this.state.enabled) return;
    this.deps.showOverlay();
    this.edit({ overlayVisible: true });
  }

  /** 悬浮窗右上角关闭按钮 / 显隐快捷键 / 停止运行：隐藏窗口，不停止采集。 */
  hideOverlay(): void {
    this.deps.hideOverlay();
    this.edit({ overlayVisible: false });
  }

  /** 显隐快捷键：切换悬浮窗显隐；隐藏不等于停止运行，后台录音 / 检索照常继续。 */
  toggleOverlay(): LiveAssistState {
    if (!this.state.enabled) return this.getState();
    if (this.state.overlayVisible) this.hideOverlay();
    else this.showOverlay();
    return this.getState();
  }

  /** 悬浮窗右下角拖拽调整大小。 */
  resizeOverlay(width: number, height: number): void {
    this.deps.resizeOverlay?.(width, height);
  }

  // —— 快捷键 ——

  private clearShortcut(kind: ShortcutKind): void {
    const current = this.registeredShortcuts[kind];
    if (current === null) return;
    try {
      this.deps.unregisterShortcut(current);
    } catch {
      // 已经注销：忽略。
    }
    this.registeredShortcuts[kind] = null;
  }

  private shortcutHandler(kind: ShortcutKind): () => void {
    return kind === "record"
      ? () => {
          void this.toggle();
        }
      : () => {
          this.toggleOverlay();
        };
  }

  private applyShortcutRegistration(kind: ShortcutKind, accelerator: string): boolean {
    this.clearShortcut(kind);
    let ok = false;
    try {
      ok = this.deps.registerShortcut(accelerator, this.shortcutHandler(kind));
    } catch (cause) {
      log("live-assist", "shortcut-register-failed", {
        level: "warn",
        kind,
        accelerator,
        error: cause instanceof Error ? cause.message : String(cause),
      });
      ok = false;
    }
    if (ok) this.registeredShortcuts[kind] = accelerator;
    return ok;
  }

  private saveShortcutFor(kind: ShortcutKind, raw: string): LiveAssistState {
    const normalized = normalizeLiveAssistShortcut(raw);
    if (normalized === null) {
      throw new Error("快捷键无效：至少需要一个修饰键（⌘ / ⌃ / ⌥ / ⇧）加一个按键；F1–F24 可以单独使用。");
    }
    const other =
      kind === "record" ? this.state.overlayShortcut : this.state.shortcut;
    if (sameLiveAssistShortcut(normalized, other, process.platform)) {
      throw new Error("录音快捷键和窗口显隐快捷键不能相同，换一个组合试试。");
    }
    if (!this.state.enabled) {
      this.deps.preferences.saveLiveAssist(
        kind === "record" ? { shortcut: normalized } : { overlayShortcut: normalized },
      );
      this.edit(
        kind === "record"
          ? { shortcut: normalized, shortcutActive: false }
          : { overlayShortcut: normalized, overlayShortcutActive: false },
      );
      return this.getState();
    }
    const previous = this.registeredShortcuts[kind];
    this.clearShortcut(kind);
    let ok = false;
    try {
      ok = this.deps.registerShortcut(normalized, this.shortcutHandler(kind));
    } catch {
      ok = false;
    }
    if (!ok) {
      if (previous !== null) {
        try {
          const restored = this.deps.registerShortcut(previous, this.shortcutHandler(kind));
          if (restored) this.registeredShortcuts[kind] = previous;
        } catch {
          // ignore
        }
      }
      throw new Error(`快捷键 ${normalized} 注册失败（可能被其他应用占用），换一个组合试试。`);
    }
    this.registeredShortcuts[kind] = normalized;
    this.deps.preferences.saveLiveAssist(
      kind === "record" ? { shortcut: normalized } : { overlayShortcut: normalized },
    );
    this.edit(
      kind === "record"
        ? { shortcut: normalized, shortcutActive: true }
        : { overlayShortcut: normalized, overlayShortcutActive: true },
    );
    return this.getState();
  }

  /** 保存录音（开始 / 暂停）快捷键。 */
  saveShortcut(raw: string): LiveAssistState {
    return this.saveShortcutFor("record", raw);
  }

  /** 保存悬浮窗显隐快捷键。 */
  saveOverlayShortcut(raw: string): LiveAssistState {
    return this.saveShortcutFor("overlay", raw);
  }

  // —— 启停 ——

  /** 语料库页「提词器」按钮：进入运行态（显示悬浮窗并开始录音）。 */
  async startRunning(): Promise<LiveAssistState> {
    if (!this.state.enabled) {
      this.edit({ error: "提词器还没开启：去 设置 → Agent 设置 → 提词器 打开开关。" });
      return this.getState();
    }
    this.showOverlay();
    return this.start();
  }

  /** 语料库页「停止运行提词器」按钮：手动关闭运行态（停止录音并隐藏悬浮窗）。 */
  stopRunning(): LiveAssistState {
    this.token += 1;
    this.cleanupCapture();
    this.deps.hideOverlay();
    this.edit({
      ...this.idleReset(),
      phase: "idle",
      overlayVisible: false,
      running: false,
    });
    log("live-assist", "stopped-running", {});
    return this.getState();
  }

  async start(): Promise<LiveAssistState> {
    if (!this.state.enabled) {
      this.edit({ error: "提词器还没开启：去 设置 → Agent 设置 → 提词器 打开开关。" });
      return this.getState();
    }
    if (this.state.phase !== "idle") return this.getState();
    const token = ++this.token;
    this.tracker.reset();
    this.edit({
      phase: "starting",
      transcript: "",
      interim: "",
      question: null,
      detectedAt: null,
      matches: [],
      selectedIndex: 0,
      error: null,
    });

    const callbacks: LiveAsrCallbacks = {
      onUpdate: (update) => this.onAsrUpdate(token, update),
      onFailure: (error) => this.onAsrFailure(token, error),
    };

    try {
      const target = await this.deps.voiceSettings.resolveAsr();
      if (target === null) {
        throw new Error(
          "还没有配置语音识别（ASR）：去 设置 → Agent 设置 → 语音模型 选好供应商、模型与 API Key 再试。",
        );
      }
      if (token !== this.token) return this.getState();

      if (target.provider === "bailian" && !usesBailianWebSocket(target.model)) {
        const voicePhase = this.deps.voice.getState().phase;
        if (voicePhase !== "idle") {
          throw new Error("模拟面试的语音会话正在进行：先结束或停止语音面试，再用提词器。");
        }
        this.deps.voice.dispose();
      }

      const asr =
        this.deps.createAsr?.(target, callbacks) ??
        createLiveAsr(target, callbacks, { workDir: this.deps.workDir() });
      this.asr = asr;

      const helper =
        this.deps.createHelper?.({
          onPcm: (chunk) => this.onPcm(token, chunk),
          onExit: (info) => this.onHelperExit(token, info.reason),
        }) ?? spawnAudioHelper(this.deps.helperPath, {
          onPcm: (chunk) => this.onPcm(token, chunk),
          onExit: (info) => this.onHelperExit(token, info.reason),
        });
      this.helper = helper;
      this.ready = false;
      this.pendingPcm = [];

      await Promise.all([asr.start(), helper.start()]);
      if (token !== this.token) {
        // 启动过程中被取消了：清理掉刚起来的两端。
        helper.kill();
        asr.abort();
        return this.getState();
      }
      this.ready = true;
      const buffered = this.pendingPcm;
      this.pendingPcm = [];
      for (const chunk of buffered) {
        try {
          asr.append(chunk);
        } catch {
          // ignore
        }
      }
      this.startPolling();
      this.edit({ phase: "listening" });
      log("live-assist", "started", { provider: target.provider, model: target.model });
    } catch (cause) {
      if (token !== this.token) return this.getState();
      this.cleanupCapture();
      const message = humanError(cause);
      this.edit({ phase: "idle", error: message });
      log("live-assist", "start-failed", { level: "warn", error: message });
    }
    return this.getState();
  }

  async stop(): Promise<LiveAssistState> {
    if (this.state.phase === "idle" || this.state.phase === "stopping") {
      return this.getState();
    }
    if (this.state.phase === "starting") {
      // 还在启动（连 ASR / 起 helper）：直接作废这次启动；悬浮窗保持用户自己控制。
      this.token += 1;
      this.cleanupCapture();
      this.edit({ ...this.idleReset(), phase: "idle" });
      return this.getState();
    }
    this.edit({ phase: "stopping" });
    // stopRunning / setEnabled(false) / dispose 会 +1 token 并清掉状态；收尾阶段必须校验，
    // 否则旧的 stop() 回来会把新会话的 phase 踩回 idle（或把已清空的问题填回来）。
    const token = this.token;
    const helper = this.helper;
    const asr = this.asr;
    this.stopPolling();
    this.helper = null;
    this.asr = null;
    this.ready = false;
    if (helper !== null) {
      try {
        await helper.stop();
      } catch {
        helper.kill();
      }
    }
    if (asr !== null) {
      try {
        // finish 会把最后半句一起定稿，onAsrUpdate 在 stopping 阶段继续收进 tracker。
        await asr.stop();
      } catch {
        asr.abort();
      }
    }
    // 收尾期间用户点了「停止运行」或直接重新开始：这次 stop 的结果已作废。
    if (token !== this.token) return this.getState();
    // 暂停即搜题：不等自动静默判定，直接把当前缓冲 / 临时文本尾巴拿去检索。
    const candidate = this.tracker.takeNow();
    if (candidate !== null && candidate.trim() !== "") {
      this.applyQuestion(candidate.trim());
    }
    this.edit({ phase: "idle", interim: "", error: null });
    log("live-assist", "paused", { matched: candidate !== null });
    return this.getState();
  }

  async toggle(): Promise<LiveAssistState> {
    if (!this.state.enabled) return this.getState();
    if (this.state.phase === "idle") return this.start();
    if (this.state.phase === "listening") return this.stop();
    return this.getState();
  }

  selectMatch(index: number): LiveAssistState {
    if (!Number.isInteger(index)) return this.getState();
    if (index < 0 || index >= this.state.matches.length) return this.getState();
    if (index === this.state.selectedIndex) return this.getState();
    this.edit({ selectedIndex: index });
    return this.getState();
  }

  /** 应用退出：强杀 helper、注销快捷键、收回悬浮窗（同步，不等待）。 */
  dispose(): void {
    this.token += 1;
    this.stopPolling();
    const helper = this.helper;
    const asr = this.asr;
    this.helper = null;
    this.asr = null;
    this.ready = false;
    helper?.kill();
    asr?.abort();
    this.clearShortcut("record");
    this.clearShortcut("overlay");
    this.deps.hideOverlay();
  }

  // —— 内部事件 ——

  private idleReset(): Partial<LiveAssistState> {
    return {
      transcript: "",
      interim: "",
      question: null,
      detectedAt: null,
      matches: [],
      selectedIndex: 0,
      error: null,
    };
  }

  private onPcm(token: number, chunk: Uint8Array): void {
    if (token !== this.token) return;
    if (this.state.phase !== "listening" && this.state.phase !== "starting") return;
    if (!this.ready) {
      this.pendingPcm.push(chunk);
      return;
    }
    try {
      this.asr?.append(chunk);
    } catch {
      // 上游会在 onFailure 统一报错。
    }
  }

  private onAsrUpdate(token: number, update: LiveAsrUpdate): void {
    if (token !== this.token) return;
    if (this.state.phase !== "listening" && this.state.phase !== "stopping") return;
    this.tracker.observe(update.transcript, update.interim, Date.now());
    this.edit({
      transcript: tail(update.transcript, TRANSCRIPT_TAIL_CHARS),
      interim: tail(update.interim, TRANSCRIPT_TAIL_CHARS),
    });
  }

  private onAsrFailure(token: number, error: Error): void {
    if (token !== this.token) return;
    if (this.state.phase !== "listening" && this.state.phase !== "starting") return;
    this.token += 1;
    this.cleanupCapture();
    const message =
      error.message.trim() === "" ? "语音识别失败，请检查语音模型设置。" : error.message;
    this.edit({ phase: "idle", error: message });
    log("live-assist", "asr-failed", { level: "warn", error: message });
  }

  private onHelperExit(token: number, reason: string): void {
    if (token !== this.token) return;
    if (this.state.phase !== "listening") return;
    this.token += 1;
    this.cleanupCapture();
    this.edit({ phase: "idle", error: reason });
    log("live-assist", "helper-exited", { level: "warn", error: reason });
  }

  private cleanupCapture(): void {
    this.stopPolling();
    const helper = this.helper;
    const asr = this.asr;
    this.helper = null;
    this.asr = null;
    this.ready = false;
    this.pendingPcm = [];
    helper?.kill();
    asr?.abort();
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => this.checkQuestion(), QUESTION_POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private checkQuestion(): void {
    if (this.state.phase !== "listening") return;
    const question = this.tracker.poll(Date.now());
    if (question === null) return;
    this.applyQuestion(question);
  }

  private applyQuestion(question: string): void {
    const now = Date.now();
    const matches = searchCorpus(this.deps.corpus().list(), question, 3);
    this.edit({
      question,
      detectedAt: now,
      matches,
      selectedIndex: 0,
    });
    log("live-assist", "question-matched", {
      question: question.slice(0, 120),
      matches: matches.length,
    });
  }

  private edit(patch: Partial<LiveAssistState>): void {
    const next = { ...this.state, ...patch, updatedAt: Date.now() };
    next.running = next.phase !== "idle" || next.overlayVisible;
    this.state = next;
    this.deps.emit(this.getState());
  }

  /** 开发模式从仓库根找 helper；打包后从 app 的 Resources/bin 找。 */
  static defaultHelperPath(): string {
    if (app.isPackaged) {
      return path.join(process.resourcesPath, "bin", "system-audio-tap");
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(process.cwd(), "resources", "bin", "system-audio-tap"),
      // 编译产物在 out/main/，往回到仓库根找。
      path.resolve(here, "../../../resources", "bin", "system-audio-tap"),
    ];
    return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
  }
}
