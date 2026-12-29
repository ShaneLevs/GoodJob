import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { app } from "electron";

import type { LiveAssistState } from "@shared/types";
import { createIdleLiveAssistState } from "@shared/types";
import { normalizeLiveAssistShortcut } from "@shared/live-assist";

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
import { spawnAudioHelper, type AudioHelper } from "./helper";
import { searchCorpus } from "./matcher";
import { QuestionTracker } from "./question";

const TRANSCRIPT_TAIL_CHARS = 600;
const QUESTION_POLL_MS = 200;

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
  private registeredShortcut: string | null = null;

  constructor(deps: LiveAssistServiceDeps) {
    this.deps = deps;
    this.state = createIdleLiveAssistState(
      deps.preferences.liveAssist.shortcut,
      deps.preferences.liveAssist.enabled,
    );
  }

  /** 应用启动时调用：只有用户手动打开后才能按 preferences 里保存的快捷键注册全局快捷键。 */
  init(): LiveAssistState {
    const { shortcut, enabled } = this.deps.preferences.liveAssist;
    if (enabled) this.applyShortcutRegistration(shortcut);
    else this.unregisterRegisteredShortcut();
    this.edit({
      enabled,
      shortcut,
      shortcutActive: enabled && this.registeredShortcut === shortcut,
    });
    return this.getState();
  }

  /** 设置页开关：默认关闭；打开才注册快捷键，关闭时立刻停采集、注销快捷键、隐藏悬浮窗。 */
  setEnabled(raw: boolean): LiveAssistState {
    const enabled = raw === true;
    if (enabled === this.state.enabled) return this.getState();
    const saved = this.deps.preferences.saveLiveAssist({ enabled });
    if (enabled) {
      this.applyShortcutRegistration(saved.shortcut);
      this.edit({
        enabled: true,
        shortcut: saved.shortcut,
        shortcutActive: this.registeredShortcut === saved.shortcut,
        error: null,
      });
      log("live-assist", "enabled", {});
      return this.getState();
    }
    this.token += 1;
    this.cleanupCapture();
    this.unregisterRegisteredShortcut();
    this.deps.hideOverlay();
    this.edit({
      enabled: false,
      ...this.idleReset(),
      phase: "idle",
      shortcut: saved.shortcut,
      shortcutActive: false,
    });
    log("live-assist", "disabled", {});
    return this.getState();
  }

  getState(): LiveAssistState {
    return { ...this.state, matches: this.state.matches.map((match) => ({ ...match })) };
  }

  /** 语料库页 / 设置页按钮：打开悬浮答案窗（与采集开关相互独立；功能未开启时不打开）。 */
  showOverlay(): void {
    if (!this.state.enabled) return;
    this.deps.showOverlay();
  }

  /** 悬浮窗右上角关闭按钮：只隐藏，不停止采集。 */
  hideOverlay(): void {
    this.deps.hideOverlay();
  }

  /** 悬浮窗右下角拖拽调整大小。 */
  resizeOverlay(width: number, height: number): void {
    this.deps.resizeOverlay?.(width, height);
  }

  // —— 快捷键 ——

  private unregisterRegisteredShortcut(): void {
    if (this.registeredShortcut === null) return;
    try {
      this.deps.unregisterShortcut(this.registeredShortcut);
    } catch {
      // 已经注销：忽略。
    }
    this.registeredShortcut = null;
  }

  private applyShortcutRegistration(accelerator: string): void {
    this.unregisterRegisteredShortcut();
    let ok = false;
    try {
      ok = this.deps.registerShortcut(accelerator, () => {
        void this.toggle();
      });
    } catch (cause) {
      log("live-assist", "shortcut-register-failed", {
        level: "warn",
        accelerator,
        error: cause instanceof Error ? cause.message : String(cause),
      });
      ok = false;
    }
    if (ok) this.registeredShortcut = accelerator;
  }

  saveShortcut(raw: string): LiveAssistState {
    const normalized = normalizeLiveAssistShortcut(raw);
    if (normalized === null) {
      throw new Error("快捷键无效：至少需要一个修饰键（⌘ / ⌃ / ⌥ / ⇧）加一个按键；F1–F24 可以单独使用。");
    }
    if (!this.state.enabled) {
      this.deps.preferences.saveLiveAssist({ shortcut: normalized });
      this.edit({ shortcut: normalized, shortcutActive: false });
      return this.getState();
    }
    const previous = this.registeredShortcut;
    this.unregisterRegisteredShortcut();
    let ok = false;
    try {
      ok = this.deps.registerShortcut(normalized, () => {
        void this.toggle();
      });
    } catch {
      ok = false;
    }
    if (!ok) {
      if (previous !== null) {
        try {
          const restored = this.deps.registerShortcut(previous, () => {
            void this.toggle();
          });
          if (restored) this.registeredShortcut = previous;
        } catch {
          // ignore
        }
      }
      throw new Error(`快捷键 ${normalized} 注册失败（可能被其他应用占用），换一个组合试试。`);
    }
    this.registeredShortcut = normalized;
    this.deps.preferences.saveLiveAssist({ shortcut: normalized });
    this.edit({ shortcut: normalized, shortcutActive: true });
    return this.getState();
  }

  // —— 启停 ——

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

      if (target.provider === "bailian") {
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
    this.unregisterRegisteredShortcut();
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
    this.state = { ...this.state, ...patch, updatedAt: Date.now() };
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
