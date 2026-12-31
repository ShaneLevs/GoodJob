import fs from "node:fs";
import { randomUUID } from "node:crypto";

import { systemPreferences } from "electron";

import type { VoiceListenResult, VoiceMicrophoneAccess, VoiceState } from "@shared/types";
import { VOICE_SPEED, createIdleVoiceState } from "@shared/types";

import type { ResolvedVoiceModel, SdkStatus, VoiceSettingsStore } from "../../stores/voice";
import { VoiceCancelled, VoiceError, asVoiceError } from "./protocol";
import {
  SentenceAccumulator,
  VOLC_AUDIO,
  VolcAsrAccumulator,
  VOICE_AUDIO,
  buildContinueTask,
  buildCredentialRequest,
  buildFinishTask,
  buildRunTask,
  chunkText,
  credentialHttpError,
  isVoiceActive,
  parseCredentialResponse,
  parseServerEvent,
  reduceVoiceState,
  toSpeechText,
  usesBailianWebSocket,
} from "./protocol";
import {
  AAI_AUDIO,
  AaiAsrAccumulator,
  AaiAsrSession,
  AaiTtsSession,
} from "./assemblyai";
import { BailianWsAsrSession, BailianWsTtsSession } from "./bailian-ws";
import { loadAoqSdk, type AoqEngine, type AoqSdk } from "./sdk";
import { PcmTimeStretcher } from "./pcm-stretch";
import { VolcAsrSession, VolcTtsSession } from "./volcengine";

/*
 * 语音服务（main）：把「朗读 / 聆听」编成对外的两步动作。
 *
 * - 百炼：换凭证 → AOQ 建连 → 发任务事件 → 收识别/播放。
 * - 火山引擎 / AssemblyAI：官方 WebSocket，音频设备仍复用 AOQ：
 *   TTS 通过外部音频流播放，ASR 通过采集帧观察者取 PCM。
 *
 * 两条链路互斥使用同一个 AOQ 引擎：一轮问答先朗读（播放），再聆听（采集）。
 * 麦克风只在「聆听」阶段真正打开，不会在朗读时把扬声器声音录回去。
 *
 * 这里只做编排；协议构造 / 解析在 `protocol.ts`（可被冒烟脚本直接驱动），
 * WebSocket 会话在 `volcengine.ts`。
 */

/** 一次任务事件等待的超时（毫秒）。 */
const TIMEOUTS = {
  connect: 15000,
  taskStarted: 15000,
  ttsFinished: 90000,
  asrFinished: 12000,
  credential: 15000,
} as const;

/** 没有帧回调时按字数估算播放时长（中文口语约 300ms/字，留宽裕些）。 */
const PLAYBACK_FALLBACK_MS_PER_CHAR = 300;
const PLAYBACK_FALLBACK_MARGIN_MS = 1000;
/** 百炼按字数估算排空上限用的宽松系数（实际结束仍以播放帧为准）。 */
const PLAYBACK_GUARD_PER_CHAR_MS = 500;
const PLAYBACK_GUARD_MIN_MS = 20000;
const PLAYBACK_GUARD_MARGIN_MS = 5000;
/** 只防挂死的最终兜底，不作为正常朗读上限。 */
const PLAYBACK_GUARD_MAX_MS = 10 * 60_000;
/** 真实音频转成自动静音后再等一小段，确认不是缓冲抖动造成的空隙。 */
const PLAYBACK_TAIL_MS = 250;
/** 实时音频电平推给渲染层的节流间隔（ms）。 */
const LEVEL_EMIT_MS = 50;

/**
 * 播放排空的兜底上限：按实际音频时长（毫秒）留出余量。
 * 短音频最小 20 秒；最长 10 分钟只为防挂死，不作为正常朗读上限。
 */
export function playbackGuardMs(audioMs: number): number {
  const actual = Number.isFinite(audioMs) ? Math.max(0, audioMs) : 0;
  const guard = Math.max(PLAYBACK_GUARD_MIN_MS, actual + PLAYBACK_GUARD_MARGIN_MS);
  return Math.min(PLAYBACK_GUARD_MAX_MS, guard);
}

interface VoiceServiceDeps {
  settings: VoiceSettingsStore;
  /** 百炼官方 WS 会话构造器（冒烟脚本注入假 socket；生产走真实 WebSocket）。 */
  bailianWs?: {
    tts: (
      target: ResolvedVoiceModel,
      callbacks: { onAudio: (pcm: Uint8Array) => void; onFailure: (error: VoiceError) => void },
    ) => BailianWsTtsSession;
    asr: (
      target: ResolvedVoiceModel,
      callbacks: {
        onUpdate: (update: {
          interim: string;
          transcript: string;
          final: boolean;
          heartbeat: boolean;
        }) => void;
        onFailure: (error: VoiceError) => void;
      },
    ) => BailianWsAsrSession;
  };
  /** 引擎工作目录（日志 / 临时文件），随工作空间 cache 走。 */
  workDir: () => string;
  /** 状态推给渲染层（main → 窗口）。 */
  emit: (state: VoiceState) => void;
  /** 实时音频电平（0–1）推给渲染层；不参与状态快照。 */
  emitLevel?: (level: number) => void;
  /** 原生 SDK 加载器（冒烟脚本注入假引擎；生产走 loadAoqSdk）。 */
  sdk?: () => AoqSdk;
  /** 麦克风权限读取 / 申请（冒烟脚本可注入；生产走 systemPreferences）。 */
  micAccess?: () => VoiceMicrophoneAccess;
  requestMic?: () => Promise<boolean>;
  /** 等系统授权框的超时（默认 60s；冒烟脚本可调小）。 */
  micTimeoutMs?: number;
}

type TaskEventName = "task-started" | "task-finished";

interface TaskWaiter {
  event: TaskEventName;
  /** 只认当前任务的 task_id：上一条连接迟到的 task-finished 不能收掉新任务。 */
  taskId: string;
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class VoiceService {
  private readonly deps: VoiceServiceDeps;
  private state: VoiceState = createIdleVoiceState();
  private engine: AoqEngine | null = null;
  /** 事件只挂一次：`createAoqClientEngine()` 是 JS 单例，destroy 后包装器还活着。 */
  private listenerEngine: AoqEngine | null = null;
  private sdkCache: SdkStatus | null = null;
  private currentKind: "tts" | "asr" | null = null;
  private capturing = false;
  /** 采集是否真的进了 RecordStarted：没进说明系统权限还没答复，原生 destroy 会卡住。 */
  private captureStarted = false;
  private accumulator = new SentenceAccumulator();
  /** 当前任务的 task_id（finish-task 要用）。 */
  private taskId: string | null = null;
  private taskWaiters: TaskWaiter[] = [];
  private connectWaiter:
    | {
        resolve: () => void;
        reject: (error: unknown) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | null = null;
  /** 等 disconnect 真正落地，避免紧接着的 connect 和上一次断开抢状态。 */
  private disconnectWaiter: (() => void) | null = null;
  /** 每次 speak / listen 递增；stopAll 也递增，抵消在途操作。 */
  private token = 0;
  /**
   * 播放帧统计（判断 TTS 音频什么时候真的放完）。
   * `samples` 只算真实音频；引擎在没有音频时仍会持续回调 `autoGenMute` 静音帧，
   * 所以不能用「播放时长 ≥ 音频时长」判断排空，要看真实音频是否已经转静音。
   */
  private playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };
  /** 帧回调是否真的开启成功：开启后一帧都没有 = 网关没给音频，不能假装成功。 */
  private frameObserverReady = false;
  /** 当前帧观察者观察的是播放还是采集（两条链路复用同一个回调开关）。 */
  private observerSource: "playback" | "capture" | null = null;
  /** 实时电平节流状态。 */
  private levelAt = 0;
  private levelValue = 0;

  /** 火山引擎 / AssemblyAI / 百炼官方 WS 的 TTS 外部播放流（同一个 AOQ 播放器）。 */
  private volcTts: VolcTtsSession | null = null;
  private assemblyTts: AaiTtsSession | null = null;
  private bailianWsTts: BailianWsTtsSession | null = null;
  private volcAsr: VolcAsrSession | null = null;
  private assemblyAsr: AaiAsrSession | null = null;
  private bailianWsAsr: BailianWsAsrSession | null = null;
  /** 正在收尾（等 session.closed / Termination）时挡住重复的 stopListening。 */
  private volcStopping = false;
  private assemblyStopping = false;
  private readonly volcAsrAccumulator = new VolcAsrAccumulator();
  private readonly assemblyAsrAccumulator = new AaiAsrAccumulator();
  private volcAudio = {
    streamId: "",
    receivedBytes: 0,
    pushedBytes: 0,
    sequence: 0,
    queue: [] as Uint8Array[],
    pumping: false,
  };

  private readonly sdkLoader: () => AoqSdk;
  private readonly micAccess: () => VoiceMicrophoneAccess;
  private readonly requestMic: () => Promise<boolean>;

  constructor(deps: VoiceServiceDeps) {
    this.deps = deps;
    this.sdkLoader = deps.sdk ?? loadAoqSdk;
    this.micAccess = deps.micAccess ?? readMicrophoneAccess;
    this.requestMic = deps.requestMic ?? requestMicrophoneAccess;
  }

  /** 当前麦克风授权状态（设置页展示；采集前也会用它做预检）。 */
  microphoneAccess(): VoiceMicrophoneAccess {
    return this.micAccess();
  }

  /** 显式请求麦克风权限（macOS 会弹系统授权框）；返回最终是否可用。 */
  async requestMicrophoneAccess(): Promise<boolean> {
    if (this.micAccess() === "granted") return true;
    return this.requestMic();
  }

  getState(): VoiceState {
    return { ...this.state };
  }

  sdkStatus(): SdkStatus {
    if (this.sdkCache !== null) return this.sdkCache;
    try {
      const version = this.sdkLoader().createAoqClientEngine().getVersion();
      this.sdkCache = { version: version === "" ? null : version, error: null };
    } catch (cause) {
      this.sdkCache = {
        version: null,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }
    return this.sdkCache;
  }

  /** 设置页「试听」：用已存 TTS 配置读一句。 */
  async preview(text: string): Promise<void> {
    await this.speak(text);
  }

  /** 朗读一段文本（面试官这一轮回复）。 */
  async speak(text: string): Promise<void> {
    // 只念人话：Markdown 的星号 / 井号 / 链接地址不进 TTS。
    const trimmed = toSpeechText(text);
    if (trimmed === "") return;
    if (isVoiceActive(this.state)) {
      throw new VoiceError("voice_busy", "语音通道还在用：等这一轮结束，或先点停止。");
    }
    const target = await this.deps.settings.resolveTts();
    if (target === null) throw notConfigured("语音合成（TTS）");

    const token = ++this.token;
    this.setPhase("connecting");
    try {
      if (target.provider === "volcengine") {
        await this.runSpeakVolc(target, trimmed, token);
      } else if (target.provider === "assemblyai") {
        await this.runSpeakAssembly(target, trimmed, token);
      } else if (usesBailianWebSocket(target.model)) {
        await this.runSpeakBailianWs(target, trimmed, token);
      } else {
        await this.runSpeak(target, trimmed, token);
      }
      this.check(token);
      this.setPhase("idle");
    } catch (cause) {
      if (cause instanceof VoiceCancelled) return;
      const error = asVoiceError(cause);
      if (token === this.token) this.setError(error);
      throw error;
    } finally {
      if (token === this.token) await this.teardown(false);
    }
  }

  /** 中断朗读：停播放 + 断连，相位回 idle。 */
  stopSpeaking(): void {
    this.token += 1;
    if (this.volcTts !== null) {
      const session = this.volcTts;
      this.volcTts = null;
      session.interrupt();
      this.stopVolcAudio();
    }
    if (this.assemblyTts !== null) {
      const session = this.assemblyTts;
      this.assemblyTts = null;
      session.interrupt();
      this.stopVolcAudio();
    }
    if (this.bailianWsTts !== null) {
      const session = this.bailianWsTts;
      this.bailianWsTts = null;
      session.interrupt();
      this.stopVolcAudio();
    }
    const engine = this.engine;
    if (engine !== null) {
      try {
        engine.interruptAudioPlayer(this.sdk().AoqTrackType.AoqTrackTypeAudio, 0);
      } catch {
        // 已断开时 interrupt 会失败：忽略，teardown 仍会收尾。
      }
    }
    void this.teardown(false);
    this.setPhase("idle");
  }

  /** 打开麦克风，开始一轮流式识别。 */
  async startListening(): Promise<void> {
    if (this.state.phase === "listening") return;
    if (isVoiceActive(this.state) || this.state.phase === "connecting") {
      throw new VoiceError("voice_busy", "语音通道还在用：等这一轮结束，或先点停止。");
    }
    const target = await this.deps.settings.resolveAsr();
    if (target === null) throw notConfigured("语音识别（ASR）");

    const token = ++this.token;
    this.setPhase("connecting");
    try {
      // 先过系统权限：没授权时直接给可操作的提示，不要等原生采集失败再猜。
      // 放在 connecting 之后：授权框等待期间界面能显示「等待授权」。
      await this.ensureMicrophoneAccess();
      this.check(token);
      if (target.provider === "volcengine") {
        await this.runListenVolc(target, token);
      } else if (target.provider === "assemblyai") {
        await this.runListenAssembly(target, token);
      } else if (usesBailianWebSocket(target.model)) {
        await this.runListenBailianWs(target, token);
      } else {
        await this.runListen(target, token);
      }
      this.check(token);
      this.setPhase("listening");
    } catch (cause) {
      if (cause instanceof VoiceCancelled) return;
      const error = asVoiceError(cause, "voice_task_failed");
      if (token === this.token) this.setError(error);
      await this.teardown(false);
      throw error;
    }
  }

  /** 结束这一轮聆听：等最后一批识别结果回来，返回定稿文本。 */
  async stopListening(): Promise<VoiceListenResult> {
    if (this.assemblyAsr !== null) {
      return await this.stopAssemblyListening();
    }
    if (this.volcAsr !== null) {
      return await this.stopVolcListening();
    }
    if (this.bailianWsAsr !== null) {
      return await this.stopBailianWsListening();
    }
    if (this.currentKind !== "asr") {
      return { text: this.accumulator.transcript };
    }
    const token = ++this.token;
    this.setPhase("recognizing");
    const engine = this.engine;
    if (engine !== null) {
      try {
        engine.enableSendMediaStream(this.sdk().AoqTrackType.AoqTrackTypeAudio, false);
      } catch {
        // 采集可能已经停了：继续走 finish-task。
      }
    }
    try {
      if (engine !== null && this.taskId !== null) {
        this.send(buildFinishTask(this.taskId));
        await this.waitTask("task-finished", TIMEOUTS.asrFinished, this.taskId);
      }
    } catch (cause) {
      const error = asVoiceError(cause, "voice_timeout");
      const text = this.accumulator.transcript.trim();
      if (text === "") {
        this.setError(error);
        await this.teardown(false);
        throw error;
      }
      // 已有定稿文本：超时也把它交出去，别让用户白说一遍。
    } finally {
      if (token === this.token) {
        this.taskId = null;
        await this.teardown(false);
      }
    }
    // 用户可能在句子中途点「完成回答」：没等到 sentence_end 的半句也要算数。
    this.accumulator.finalizeAll();
    const text = this.accumulator.transcript.trim();
    this.accumulator.reset();
    if (token === this.token) {
      this.state = { ...this.state, interim: "", transcript: "" };
      this.setPhase("idle");
    }
    return { text };
  }

  /** 停采集 / 停朗读 / 断开连接 / 销毁引擎（切面试、结束面试、关窗）。 */
  async stopAll(): Promise<void> {
    this.token += 1;
    this.taskId = null;
    this.accumulator.reset();
    this.closeSessions();
    this.volcAsrAccumulator.reset();
    this.assemblyAsrAccumulator.reset();
    this.resetAudioLevel();
    await this.teardown(true);
    this.state = createIdleVoiceState();
    this.publish();
  }

  /**
   * 退出应用时同步收尾（before-quit 不能等异步）。
   *
   * 这里**不调 destroy()**：麦克风权限没答复时采集会停在 RecordStarting，原生 destroy
   * 会一直阻塞主线程，把退出流程卡死（实测）。进程即将退出，停采集 + 断连已经足够
   * 释放设备，剩下交给操作系统回收。
   */
  dispose(): void {
    this.token += 1;
    this.taskId = null;
    this.closeSessions();
    const engine = this.engine;
    if (engine !== null) {
      // 采集卡在 RecordStarting（权限未答复）时 destroy 会阻塞主线程；这时保留引擎，
      // 窗口重新打开后复用同一条原生实例，不再调一次 createEngine。
      const stuckCapture = this.capturing && !this.captureStarted;
      try {
        engine.enableSendMediaStream(this.sdk().AoqTrackType.AoqTrackTypeAudio, false);
      } catch {
        // ignore
      }
      try {
        engine.stopAudioCapture();
      } catch {
        // ignore
      }
      try {
        engine.stopAudioPlayer();
      } catch {
        // ignore
      }
      try {
        engine.disconnect();
      } catch {
        // ignore
      }
      this.capturing = false;
      this.captureStarted = false;
      if (!stuckCapture) {
        // 退出流程不再等原生 destroy 的异步收尾；这里调用是安全的（采集正常）。
        try {
          engine.destroy();
        } catch {
          // ignore
        }
        this.engine = null;
        this.observerSource = null;
        this.frameObserverReady = false;
      }
    }
    this.currentKind = null;
    this.accumulator.reset();
    this.volcAsrAccumulator.reset();
    this.assemblyAsrAccumulator.reset();
    this.resetAudioLevel();
    this.state = createIdleVoiceState();
    this.publish();
    this.rejectAll(new VoiceError("voice_task_failed", "语音会话已结束。"));
  }

  // —— 编排 ——

  private async runSpeak(
    target: ResolvedVoiceModel,
    text: string,
    token: number,
  ): Promise<void> {
    const { engine, sdk } = this.ensureEngine();
    this.enableObserver("playback");
    const audio = sdk.AoqTrackType.AoqTrackTypeAudio;
    const data = sdk.AoqTrackType.AoqTrackTypeData;

    // 先换凭证：Key / 域名不对时不必去动音频设备。
    const credential = await this.fetchCredential(target, token);
    this.check(token);

    const decoder = engine.setAudioDecoderConfig({
      trackType: audio,
      codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioOpus,
      sampleRate: VOICE_AUDIO.ttsSampleRate,
      channel: VOICE_AUDIO.channels,
    });
    if (decoder !== 0) {
      throw new VoiceError("voice_task_failed", `音频解码器初始化失败（错误码 ${decoder}）。`);
    }
    const player = engine.startAudioPlayer({ channel: VOICE_AUDIO.channels });
    if (player !== 0) {
      throw new VoiceError("voice_task_failed", `音频播放器启动失败（错误码 ${player}）。`);
    }
    this.playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };

    this.currentKind = "tts";
    this.accumulator.reset();
    const connectCode = engine.connect({
      token: credential.token,
      sid: credential.sid,
      certFingerprint: credential.certFingerprint,
      workspaceIdHash: credential.workspaceIdHash,
      relayEndpoints: credential.relayEndpoints,
      publishTracks: [{ trackType: data }],
      subscribeTracks: [{ trackType: audio }, { trackType: data }],
    });
    if (connectCode !== 0) {
      throw new VoiceError("voice_connect_failed", `语音连接失败（错误码 ${connectCode}）。`);
    }
    await this.waitConnected(token);

    const taskId = randomUUID();
    this.taskId = taskId;
    this.send(
      buildRunTask({
        taskId,
        kind: "tts",
        model: target.model,
        voice: target.voice,
        speed: target.speed,
      }),
    );
    await this.waitTask("task-started", TIMEOUTS.taskStarted, taskId);
    this.setPhase("speaking", truncate(text));
    for (const chunk of chunkText(text)) {
      this.send(buildContinueTask(taskId, chunk));
    }
    this.send(buildFinishTask(taskId));
    await this.waitTask("task-finished", TIMEOUTS.ttsFinished, taskId);
    this.taskId = null;
    // 任务结束却一帧音频都没有：网关/模型没真正合成，不能当成功返回。
    if (this.frameObserverReady && this.playout.samples === 0) {
      await sleep(900);
      this.check(token);
      if (this.playout.samples === 0) {
        throw new VoiceError(
          "voice_task_failed",
          "语音服务没有返回音频数据：确认 TTS 模型与音色匹配，或换一个音色再试。",
        );
      }
    }
    await this.drainPlayback(text.length, token);
  }

  private async ensureMicrophoneAccess(): Promise<void> {
    const access = this.micAccess();
    if (access === "granted" || access === "unknown") return;
    if (access === "not-determined") {
      // 系统授权框可能被晾着：等太久就收尾，别让界面永远停在「等待授权」。
      const granted = await withTimeout(this.requestMic(), this.deps.micTimeoutMs ?? 60000);
      if (!granted) {
        throw new VoiceError(
          "voice_microphone_failed",
          microphoneHint("没有获得麦克风权限（或等待授权超时）"),
        );
      }
      return;
    }
    throw new VoiceError("voice_microphone_failed", microphoneHint("麦克风权限被拒绝"));
  }

  private async runListen(target: ResolvedVoiceModel, token: number): Promise<void> {
    const { engine, sdk } = this.ensureEngine();
    const audio = sdk.AoqTrackType.AoqTrackTypeAudio;
    const data = sdk.AoqTrackType.AoqTrackTypeData;

    // 先换凭证：没配好 / Key 无效时不要先打开麦克风。
    const credential = await this.fetchCredential(target, token);
    this.check(token);

    const encoder = engine.setAudioEncoderConfig({
      trackType: audio,
      codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioOpus,
      sampleRate: VOICE_AUDIO.asrSampleRate,
      channel: VOICE_AUDIO.channels,
      bitrate: VOICE_AUDIO.opusBitrate,
    });
    if (encoder !== 0) {
      throw new VoiceError("voice_task_failed", `音频编码器初始化失败（错误码 ${encoder}）。`);
    }

    // 舞台球体要跟着说话动：观察采集帧算实时电平；失败不影响识别主链路。
    this.enableObserver("capture");
    this.captureStarted = false;
    const capture = engine.startAudioCapture({
      channel: VOICE_AUDIO.channels,
      isExternal: false,
    });
    if (capture !== 0) {
      throw new VoiceError(
        "voice_microphone_failed",
        `麦克风启动失败（错误码 ${capture}）：检查系统麦克风权限后重试。`,
      );
    }
    this.capturing = true;
    // 收到 task-started 之前不上行音频（文档要求）。
    engine.enableSendMediaStream(audio, false);

    const connectCode = engine.connect({
      token: credential.token,
      sid: credential.sid,
      certFingerprint: credential.certFingerprint,
      workspaceIdHash: credential.workspaceIdHash,
      relayEndpoints: credential.relayEndpoints,
      publishTracks: [{ trackType: audio }, { trackType: data }],
      subscribeTracks: [{ trackType: data }],
    });
    if (connectCode !== 0) {
      throw new VoiceError("voice_connect_failed", `语音连接失败（错误码 ${connectCode}）。`);
    }
    await this.waitConnected(token);

    const taskId = randomUUID();
    this.currentKind = "asr";
    this.accumulator.reset();
    this.taskId = taskId;
    this.send(buildRunTask({ taskId, kind: "asr", model: target.model }));
    await this.waitTask("task-started", TIMEOUTS.taskStarted, taskId);
    engine.enableSendMediaStream(audio, true);
  }

  // —— AssemblyAI 编排 ——

  /**
   * AssemblyAI 合成：WebSocket 收 Base64 PCM，经 AOQ 外部音频流播放。
   * 与火山引擎共用同一个外部播放流和排空逻辑，只是协议帧不同。
   *
   * AssemblyAI Streaming TTS 没有语速参数：语速倍率在这里对收到的 PCM 流做
   * WSOLA 变速（保持音高）后再推给播放器；倍率 1.0 时完全直通。
   */
  private async runSpeakAssembly(
    target: ResolvedVoiceModel,
    text: string,
    token: number,
  ): Promise<void> {
    const { engine, sdk } = this.ensureEngine();
    this.enableObserver("playback");
    const streamId = `aai-tts-${randomUUID()}`;
    this.playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };
    this.volcAudio = {
      streamId,
      receivedBytes: 0,
      pushedBytes: 0,
      sequence: 0,
      queue: [],
      pumping: false,
    };

    const stretcher =
      Math.abs(target.speed - VOICE_SPEED.default) > 0.001
        ? new PcmTimeStretcher({ speed: target.speed, sampleRate: AAI_AUDIO.ttsSampleRate })
        : null;
    const session = new AaiTtsSession(target, {
      onAudio: (pcm) => {
        const audio = stretcher === null ? pcm : stretcher.push(pcm);
        if (audio.byteLength > 0) this.pushVolcAudio(audio);
      },
      onFailure: (error) => this.fail(error),
    });
    this.assemblyTts = session;

    let playerStarted = false;
    let streamAdded = false;
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);

      const player = engine.startAudioPlayer({
        channel: AAI_AUDIO.channels,
        isExternal: true,
      });
      if (player !== 0) {
        throw new VoiceError("voice_task_failed", `音频播放器启动失败（错误码 ${player}）。`);
      }
      playerStarted = true;

      const added = engine.addAudioExternalStream({
        streamId,
        trackType: sdk.AoqTrackType.AoqTrackTypeAudio,
        codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioPCM,
        channels: AAI_AUDIO.channels,
        sampleRate: AAI_AUDIO.ttsSampleRate,
        playoutVolume: 100,
        publishVolume: 0,
        maxBufferDuration: 120_000,
        enable3A: false,
      });
      if (added !== 0) {
        throw new VoiceError("voice_task_failed", `外部音频流初始化失败（错误码 ${added}）。`);
      }
      streamAdded = true;

      this.setPhase("speaking", truncate(text));
      await session.speak(text, TIMEOUTS.ttsFinished);
      this.check(token);
      if (stretcher !== null) {
        const tail = stretcher.flush();
        if (tail.byteLength > 0) this.pushVolcAudio(tail);
      }
      if (this.volcAudio.receivedBytes === 0) {
        throw new VoiceError(
          "voice_task_failed",
          "语音服务没有返回音频数据：确认合成模型与音色匹配，或换一个音色再试。",
        );
      }
      await this.drainVolcPlayback(token);
    } finally {
      if (this.assemblyTts === session) this.assemblyTts = null;
      session.close();
      this.stopVolcAudio(streamId, streamAdded, playerStarted);
    }
  }

  /** AssemblyAI 识别：AOQ 采集帧 → 16k PCM 二进制帧上行，服务端回临时 / 定稿 Turn。 */
  private async runListenAssembly(target: ResolvedVoiceModel, token: number): Promise<void> {
    const { engine } = this.ensureEngine();
    const session = new AaiAsrSession(target, {
      onTurn: (turnOrder, text, endOfTurn) =>
        this.onAssemblyTranscript(turnOrder, text, endOfTurn),
      onFailure: (error) => this.fail(error),
    });
    this.assemblyAsr = session;
    this.assemblyAsrAccumulator.reset();
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);

      if (!this.enableObserver("capture")) {
        throw new VoiceError(
          "voice_task_failed",
          "录音帧初始化失败：检查系统麦克风权限后重试。",
        );
      }
      this.captureStarted = false;
      const capture = engine.startAudioCapture({
        channel: AAI_AUDIO.channels,
        isExternal: false,
      });
      if (capture !== 0) {
        throw new VoiceError(
          "voice_microphone_failed",
          `麦克风启动失败（错误码 ${capture}）：检查系统麦克风权限后重试。`,
        );
      }
      this.capturing = true;
      this.currentKind = "asr";
    } catch (cause) {
      if (this.assemblyAsr === session) this.assemblyAsr = null;
      session.abort();
      throw cause;
    }
  }

  private onAssemblyTranscript(turnOrder: number, text: string, endOfTurn: boolean): void {
    if (this.assemblyAsr === null) return;
    const update = this.assemblyAsrAccumulator.apply(turnOrder, text, endOfTurn);
    this.state = reduceVoiceState(this.state, {
      type: "transcript",
      interim: update.interim,
      transcript: update.transcript,
    });
    this.publish();
  }

  // —— 火山引擎编排 ——

  /**
   * 火山引擎合成：WebSocket 收 Base64 PCM，经 AOQ 外部音频流播放。
   * AOQ 只负责设备输出，不建立它自己的连接（所以不会和百炼的凭证流程混在一起）。
   */
  private async runSpeakVolc(
    target: ResolvedVoiceModel,
    text: string,
    token: number,
  ): Promise<void> {
    const { engine, sdk } = this.ensureEngine();
    this.enableObserver("playback");
    const streamId = `volc-tts-${randomUUID()}`;
    this.playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };
    this.volcAudio = {
      streamId,
      receivedBytes: 0,
      pushedBytes: 0,
      sequence: 0,
      queue: [],
      pumping: false,
    };

    const session = new VolcTtsSession(target, {
      onAudio: (pcm) => this.pushVolcAudio(pcm),
      onFailure: (error) => this.fail(error),
    });
    this.volcTts = session;

    let playerStarted = false;
    let streamAdded = false;
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);

      const player = engine.startAudioPlayer({
        channel: VOLC_AUDIO.channels,
        isExternal: true,
      });
      if (player !== 0) {
        throw new VoiceError("voice_task_failed", `音频播放器启动失败（错误码 ${player}）。`);
      }
      playerStarted = true;

      const added = engine.addAudioExternalStream({
        streamId,
        trackType: sdk.AoqTrackType.AoqTrackTypeAudio,
        codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioPCM,
        channels: VOLC_AUDIO.channels,
        sampleRate: VOLC_AUDIO.ttsSampleRate,
        playoutVolume: 100,
        publishVolume: 0,
        maxBufferDuration: 120_000,
        enable3A: false,
      });
      if (added !== 0) {
        throw new VoiceError("voice_task_failed", `外部音频流初始化失败（错误码 ${added}）。`);
      }
      streamAdded = true;

      await session.start(target.model, TIMEOUTS.taskStarted, target.speed);
      this.check(token);
      this.setPhase("speaking", truncate(text));
      session.sendText(text);
      await session.finish(TIMEOUTS.ttsFinished);
      this.check(token);
      if (this.volcAudio.receivedBytes === 0) {
        throw new VoiceError(
          "voice_task_failed",
          "语音服务没有返回音频数据：确认合成模型与音色匹配，或换一个音色再试。",
        );
      }
      await this.drainVolcPlayback(token);
    } finally {
      if (this.volcTts === session) this.volcTts = null;
      session.close();
      this.stopVolcAudio(streamId, streamAdded, playerStarted);
    }
  }

  /** 火山引擎识别：AOQ 采集帧 → Base64 PCM 上行，服务端回临时 / 定稿文本。 */
  private async runListenVolc(target: ResolvedVoiceModel, token: number): Promise<void> {
    const { engine } = this.ensureEngine();
    const session = new VolcAsrSession(target, {
      onPartial: (itemId, text) => this.onVolcTranscript(itemId, text, false),
      onCompleted: (itemId, text) => this.onVolcTranscript(itemId, text, true),
      onFailure: (error) => this.fail(error),
    });
    this.volcAsr = session;
    this.volcAsrAccumulator.reset();
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);
      // 先建会话；收到 session.created 后才可以上传音频。
      await session.start(target.model, TIMEOUTS.taskStarted);
      this.check(token);

      if (!this.enableObserver("capture")) {
        throw new VoiceError(
          "voice_task_failed",
          "录音帧初始化失败：检查系统麦克风权限后重试。",
        );
      }
      this.captureStarted = false;
      const capture = engine.startAudioCapture({
        channel: VOLC_AUDIO.channels,
        isExternal: false,
      });
      if (capture !== 0) {
        throw new VoiceError(
          "voice_microphone_failed",
          `麦克风启动失败（错误码 ${capture}）：检查系统麦克风权限后重试。`,
        );
      }
      this.capturing = true;
      this.currentKind = "asr";
    } catch (cause) {
      if (this.volcAsr === session) this.volcAsr = null;
      session.abort();
      throw cause;
    }
  }

  private onVolcTranscript(itemId: string, text: string, final: boolean): void {
    if (this.volcAsr === null) return;
    const update = final
      ? this.volcAsrAccumulator.completed(itemId, text)
      : this.volcAsrAccumulator.partial(itemId, text);
    if (update.heartbeat) return;
    this.state = reduceVoiceState(this.state, {
      type: "transcript",
      interim: update.interim,
      transcript: update.transcript,
    });
    this.publish();
  }

  // —— 百炼官方 WebSocket 编排（qwen-audio-4 系列） ——

  /**
   * 百炼 qwen-audio-4-tts：官方 WS（`/api-ws/v1/inference`）发 run-task / continue-task，
   * 二进制帧收 PCM 24k，经 AOQ 外部音频流播放；与火山引擎 / AssemblyAI 共用播放排空逻辑。
   */
  private async runSpeakBailianWs(
    target: ResolvedVoiceModel,
    text: string,
    token: number,
  ): Promise<void> {
    const { engine, sdk } = this.ensureEngine();
    this.enableObserver("playback");
    const streamId = `bailian-ws-tts-${randomUUID()}`;
    this.playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };
    this.volcAudio = {
      streamId,
      receivedBytes: 0,
      pushedBytes: 0,
      sequence: 0,
      queue: [],
      pumping: false,
    };

    const ttsCallbacks = {
      onAudio: (pcm: Uint8Array) => this.pushVolcAudio(pcm),
      onFailure: (error: VoiceError) => this.fail(error),
    };
    const session =
      this.deps.bailianWs?.tts(target, ttsCallbacks) ??
      new BailianWsTtsSession(target, ttsCallbacks);
    this.bailianWsTts = session;

    let playerStarted = false;
    let streamAdded = false;
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);

      const player = engine.startAudioPlayer({
        channel: VOLC_AUDIO.channels,
        isExternal: true,
      });
      if (player !== 0) {
        throw new VoiceError("voice_task_failed", `音频播放器启动失败（错误码 ${player}）。`);
      }
      playerStarted = true;

      const added = engine.addAudioExternalStream({
        streamId,
        trackType: sdk.AoqTrackType.AoqTrackTypeAudio,
        codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioPCM,
        channels: VOLC_AUDIO.channels,
        sampleRate: VOLC_AUDIO.ttsSampleRate,
        playoutVolume: 100,
        publishVolume: 0,
        maxBufferDuration: 120_000,
        enable3A: false,
      });
      if (added !== 0) {
        throw new VoiceError("voice_task_failed", `外部音频流初始化失败（错误码 ${added}）。`);
      }
      streamAdded = true;

      await session.start(TIMEOUTS.taskStarted, target.speed);
      this.check(token);
      this.setPhase("speaking", truncate(text));
      session.sendText(text);
      await session.finish(TIMEOUTS.ttsFinished);
      this.check(token);
      if (this.volcAudio.receivedBytes === 0) {
        throw new VoiceError(
          "voice_task_failed",
          "语音服务没有返回音频数据：确认合成模型与音色匹配，或换一个音色再试。",
        );
      }
      await this.drainVolcPlayback(token);
    } finally {
      if (this.bailianWsTts === session) this.bailianWsTts = null;
      session.close();
      this.stopVolcAudio(streamId, streamAdded, playerStarted);
    }
  }

  /**
   * 百炼 qwen-audio-4-asr-streaming：官方 WS 发 run-task，二进制帧上行 PCM 16k，
   * 文本事件收识别结果；AOQ 只用来采麦克风帧（与火山引擎 / AssemblyAI 同一条路）。
   */
  private async runListenBailianWs(target: ResolvedVoiceModel, token: number): Promise<void> {
    const { engine } = this.ensureEngine();
    const asrCallbacks = {
      onUpdate: (update: {
        interim: string;
        transcript: string;
        final: boolean;
        heartbeat: boolean;
      }) => this.onBailianWsTranscript(update),
      onFailure: (error: VoiceError) => this.fail(error),
    };
    const session =
      this.deps.bailianWs?.asr(target, asrCallbacks) ??
      new BailianWsAsrSession(target, asrCallbacks);
    this.bailianWsAsr = session;
    try {
      await session.connect(TIMEOUTS.connect);
      this.check(token);
      await session.start(TIMEOUTS.taskStarted);
      this.check(token);

      if (!this.enableObserver("capture")) {
        throw new VoiceError(
          "voice_task_failed",
          "录音帧初始化失败：检查系统麦克风权限后重试。",
        );
      }
      this.captureStarted = false;
      const capture = engine.startAudioCapture({
        channel: VOLC_AUDIO.channels,
        isExternal: false,
      });
      if (capture !== 0) {
        throw new VoiceError(
          "voice_microphone_failed",
          `麦克风启动失败（错误码 ${capture}）：检查系统麦克风权限后重试。`,
        );
      }
      this.capturing = true;
      this.currentKind = "asr";
    } catch (cause) {
      if (this.bailianWsAsr === session) this.bailianWsAsr = null;
      session.abort();
      throw cause;
    }
  }

  private onBailianWsTranscript(update: {
    interim: string;
    transcript: string;
    final: boolean;
    heartbeat: boolean;
  }): void {
    if (this.bailianWsAsr === null || update.heartbeat) return;
    this.state = reduceVoiceState(this.state, {
      type: "transcript",
      interim: update.interim,
      transcript: update.transcript,
    });
    this.publish();
  }

  private async stopBailianWsListening(): Promise<VoiceListenResult> {
    const session = this.bailianWsAsr;
    if (session === null) {
      return { text: "" };
    }
    const token = ++this.token;
    this.setPhase("recognizing");
    this.stopCapture();
    try {
      await session.finish(TIMEOUTS.asrFinished);
    } catch (cause) {
      if (!(cause instanceof VoiceCancelled)) {
        const error = asVoiceError(cause, "voice_timeout");
        const text = session.transcript.trim();
        if (text === "") {
          this.setError(error);
          await this.teardown(false);
          throw error;
        }
        // 已有定稿文本：超时也交出去，别让用户白说一遍。
      }
    } finally {
      if (this.bailianWsAsr === session) this.bailianWsAsr = null;
      session.close();
      await this.teardown(false);
    }
    // 用户可能在句子中途点「完成回答」：没等到 sentence_end 的半句也要算数。
    session.finalizeAll();
    const text = session.transcript.trim();
    if (token === this.token) {
      this.state = { ...this.state, interim: "", transcript: "" };
      this.setPhase("idle");
    }
    return { text };
  }

  private onCapturedAudioFrame(frame: {
    buffer?: Uint8Array;
    bytesPerSample?: number;
    numOfChannels?: number;
    samplesPerSec?: number;
  }): void {
    if (this.capturing && this.state.phase === "listening") {
      const level = frameAudioLevel(frame);
      if (level !== null) this.emitAudioLevel(level);
    }
    if (this.volcAsr === null && this.assemblyAsr === null && this.bailianWsAsr === null) return;
    const pcm = frameToPcm16(frame);
    if (pcm === null || pcm.length === 0) return;
    if (this.volcAsr !== null) this.volcAsr.append(pcm);
    if (this.assemblyAsr !== null) this.assemblyAsr.append(pcm);
    if (this.bailianWsAsr !== null) this.bailianWsAsr.append(pcm);
  }

  /** 节流推送音频电平（约 20Hz）；没有订阅者 / 没有 emitLevel 时直接跳过。 */
  private emitAudioLevel(level: number): void {
    const emit = this.deps.emitLevel;
    if (emit === undefined) return;
    const now = Date.now();
    if (now - this.levelAt < LEVEL_EMIT_MS) return;
    const next = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
    this.levelAt = now;
    if (Math.abs(next - this.levelValue) < 0.005) return;
    this.levelValue = next;
    emit(next);
  }

  private resetAudioLevel(): void {
    this.levelAt = 0;
    this.levelValue = 0;
    this.deps.emitLevel?.(0);
  }

  private pushVolcAudio(pcm: Uint8Array): void {
    const engine = this.engine;
    const state = this.volcAudio;
    if (engine === null || state.streamId === "") return;
    state.receivedBytes += pcm.byteLength;
    state.queue.push(pcm);
    this.pumpVolcAudio();
  }

  /**
   * 外部音频流有缓冲上限（120 秒）：返回 110 时等 30ms 再推，不能丢帧。
   * 合成音频通常比播放快，队列能吸收这段差。
   */
  private pumpVolcAudio(): void {
    const state = this.volcAudio;
    if (state.pumping) return;
    state.pumping = true;
    const tick = (): void => {
      const engine = this.engine;
      if (engine === null || this.volcAudio !== state || state.streamId === "") {
        state.pumping = false;
        state.queue = [];
        return;
      }
      while (state.queue.length > 0) {
        const pcm = state.queue[0];
        if (pcm === undefined) break;
        const samples = Math.floor(pcm.byteLength / 2);
        if (samples === 0) {
          state.queue.shift();
          continue;
        }
        let code: number;
        try {
          code = engine.pushAudioExternalStreamData(
            {
              streamId: state.streamId,
              numOfSamples: samples,
              bytesPerSample: 2,
              numOfChannels: VOLC_AUDIO.channels,
              samplesPerSec: VOLC_AUDIO.ttsSampleRate,
              pushSequence: state.sequence,
            },
            pcm,
          );
        } catch {
          code = -1;
        }
        if (code === 110) {
          setTimeout(tick, 30);
          return;
        }
        state.queue.shift();
        if (code === 0) {
          state.sequence += 1;
          state.pushedBytes += pcm.byteLength;
        }
      }
      state.pumping = false;
    };
    tick();
  }

  private stopVolcAudio(
    streamId = this.volcAudio.streamId,
    streamAdded = streamId !== "",
    playerStarted = streamId !== "",
  ): void {
    const engine = this.engine;
    if (engine !== null && streamId !== "") {
      if (playerStarted) {
        try {
          engine.stopAudioPlayer();
        } catch {
          // ignore
        }
      }
      if (streamAdded) {
        try {
          engine.clearAudioExternalStreamBuffer(streamId, 0);
        } catch {
          // ignore
        }
        try {
          engine.removeAudioExternalStream(streamId);
        } catch {
          // ignore
        }
      }
    }
    this.volcAudio = {
      streamId: "",
      receivedBytes: 0,
      pushedBytes: 0,
      sequence: 0,
      queue: [],
      pumping: false,
    };
  }

  private async stopVolcListening(): Promise<VoiceListenResult> {
    const session = this.volcAsr;
    if (session === null || this.volcStopping) {
      return { text: this.volcAsrAccumulator.transcript };
    }
    this.volcStopping = true;
    const token = ++this.token;
    this.setPhase("recognizing");
    this.stopCapture();
    try {
      await session.finish(TIMEOUTS.asrFinished);
    } catch (cause) {
      if (!(cause instanceof VoiceCancelled)) {
        const error = asVoiceError(cause, "voice_timeout");
        const text = this.volcAsrAccumulator.transcript.trim();
        if (text === "") {
          this.setError(error);
          await this.teardown(false);
          throw error;
        }
        // 已有定稿文本：超时也交出去，别让用户白说一遍。
      }
    } finally {
      this.volcStopping = false;
      if (this.volcAsr === session) this.volcAsr = null;
      session.close();
      await this.teardown(false);
    }
    // 用户可能在句子中途点「完成回答」：没等到 completed 的半句也要算数。
    this.volcAsrAccumulator.finalizeAll();
    const text = this.volcAsrAccumulator.transcript.trim();
    this.volcAsrAccumulator.reset();
    if (token === this.token) {
      this.state = { ...this.state, interim: "", transcript: "" };
      this.setPhase("idle");
    }
    return { text };
  }

  private async stopAssemblyListening(): Promise<VoiceListenResult> {
    const session = this.assemblyAsr;
    if (session === null || this.assemblyStopping) {
      return { text: this.assemblyAsrAccumulator.transcript };
    }
    this.assemblyStopping = true;
    const token = ++this.token;
    this.setPhase("recognizing");
    this.stopCapture();
    try {
      await session.finish(TIMEOUTS.asrFinished);
    } catch (cause) {
      if (!(cause instanceof VoiceCancelled)) {
        const error = asVoiceError(cause, "voice_timeout");
        const text = this.assemblyAsrAccumulator.transcript.trim();
        if (text === "") {
          this.setError(error);
          await this.teardown(false);
          throw error;
        }
        // 已有定稿文本：超时也交出去，别让用户白说一遍。
      }
    } finally {
      this.assemblyStopping = false;
      if (this.assemblyAsr === session) this.assemblyAsr = null;
      session.close();
      await this.teardown(false);
    }
    // 用户可能在句子中途点「完成回答」：没等到 end_of_turn 的半句也要算数。
    this.assemblyAsrAccumulator.finalizeAll();
    const text = this.assemblyAsrAccumulator.transcript.trim();
    this.assemblyAsrAccumulator.reset();
    if (token === this.token) {
      this.state = { ...this.state, interim: "", transcript: "" };
      this.setPhase("idle");
    }
    return { text };
  }

  private closeSessions(): void {
    const tts = this.volcTts;
    this.volcTts = null;
    tts?.interrupt();
    const assemblyTts = this.assemblyTts;
    this.assemblyTts = null;
    assemblyTts?.interrupt();
    const bailianTts = this.bailianWsTts;
    this.bailianWsTts = null;
    bailianTts?.interrupt();
    const asr = this.volcAsr;
    this.volcAsr = null;
    this.volcStopping = false;
    asr?.abort();
    const assemblyAsr = this.assemblyAsr;
    this.assemblyAsr = null;
    this.assemblyStopping = false;
    assemblyAsr?.abort();
    const bailianAsr = this.bailianWsAsr;
    this.bailianWsAsr = null;
    bailianAsr?.abort();
    this.stopVolcAudio();
    this.volcAsrAccumulator.reset();
    this.assemblyAsrAccumulator.reset();
  }

  private stopCapture(): void {
    if (!this.capturing) return;
    const engine = this.engine;
    if (engine !== null) {
      try {
        engine.stopAudioCapture();
      } catch {
        // ignore
      }
    }
    this.capturing = false;
    this.captureStarted = false;
    this.currentKind = null;
  }

  private async drainVolcPlayback(token: number): Promise<void> {
    // 先把外部流队列推完（缓冲区满时 pump 会每 30ms 重试），再按总时长等播放排空。
    // 外部缓冲区上限 120 秒，超长音频的剩余 PCM 只能随播放腾出空间再推，按收到的总时长给足等待预算。
    const totalAudioMs = (this.volcAudio.receivedBytes / 2 / VOLC_AUDIO.ttsSampleRate) * 1000;
    const queueGuard = playbackGuardMs(totalAudioMs);
    const queueStart = Date.now();
    while (this.volcAudio.queue.length > 0) {
      this.check(token);
      if (Date.now() - queueStart >= queueGuard) {
        throw new VoiceError("voice_timeout", "语音播放等待超时：音频还没推送到播放器，请重试。");
      }
      await sleep(30);
    }
    const audioMs = (this.volcAudio.pushedBytes / 2 / VOLC_AUDIO.ttsSampleRate) * 1000;
    // 按实际音频总时长留足余量，不再用固定 20 秒或 90 秒上限截断正常朗读。
    const maxWait = playbackGuardMs(audioMs);
    const fallback = Math.min(maxWait, audioMs + 1200);
    const startedAt = Date.now();
    while (true) {
      this.check(token);
      const elapsed = Date.now() - startedAt;
      if (this.frameObserverReady && this.playout.samples > 0) {
        const playedMs =
          this.playout.startedAt === 0 ? 0 : Date.now() - this.playout.startedAt;
        if (this.playout.endedAt > 0) {
          if (Date.now() - this.playout.endedAt >= PLAYBACK_TAIL_MS) return;
        } else if (
          playedMs >= (this.playout.samples / VOLC_AUDIO.ttsSampleRate) * 1000 + 300 &&
          Date.now() - this.playout.lastAudibleAt >= PLAYBACK_TAIL_MS
        ) {
          return;
        }
      } else if (elapsed >= fallback) {
        return;
      }
      if (elapsed >= maxWait) {
        throw new VoiceError("voice_timeout", "语音播放等待超时：音频还没放完，请重试。");
      }
      await sleep(80);
    }
  }

  // —— 引擎与事件 ——

  private ensureEngine(): { engine: AoqEngine; sdk: AoqSdk } {
    const sdk = this.sdkLoader();
    if (this.engine !== null) return { engine: this.engine, sdk };

    const dir = this.deps.workDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const engine = sdk.createAoqClientEngine();
    const code = engine.createEngine({ workDir: dir, enableDumpAudio: false });
    if (code !== 0) {
      throw new VoiceError("voice_sdk_unavailable", `语音引擎初始化失败（错误码 ${code}）。`);
    }

    if (this.listenerEngine !== engine) {
      engine.on("onConnectionStatusChange", (status: number) => this.onConnectionStatus(status));
      engine.on("onDataMsg", (data: Uint8Array) => this.onDataMsg(data));
      engine.on("onError", (code: number, message: string) =>
        this.fail(
          new VoiceError("voice_task_failed", `语音引擎错误 ${code}：${message || "未知错误"}`),
        ),
      );
      engine.on("onAudioDeviceStateChanged", (state: { state: number }) =>
        this.onAudioDeviceState(state),
      );
      engine.on(
        "onCapturedAudioFrame",
        (frame: {
          buffer?: Uint8Array;
          bytesPerSample?: number;
          numOfChannels?: number;
          samplesPerSec?: number;
        }) => this.onCapturedAudioFrame(frame),
      );
      engine.on(
        "onPlaybackAudioFrame",
        (frame: {
          numOfSamples: number;
          autoGenMute?: boolean;
          buffer?: Uint8Array;
          bytesPerSample?: number;
          numOfChannels?: number;
          samplesPerSec?: number;
        }) => {
          if (frame === null || typeof frame !== "object") return;
          if (frame.autoGenMute === true) {
            // 引擎补的静音帧：真实音频放完后会一直回调。记下转静音的时间点即可。
            if (this.playout.sawAudible) this.playout.endedAt ||= Date.now();
            return;
          }
          // 真实音频（或测试桩帧）：有声音就说明还没排空，清掉转静音的时间点。
          this.playout.sawAudible = true;
          this.playout.endedAt = 0;
          this.playout.lastAudibleAt = Date.now();
          if (this.playout.startedAt === 0) this.playout.startedAt = this.playout.lastAudibleAt;
          this.playout.samples += Math.max(0, Number(frame.numOfSamples) || 0);
          if (this.state.phase === "speaking") {
            const level = frameAudioLevel(frame);
            if (level !== null) this.emitAudioLevel(level);
          }
        },
      );
      this.listenerEngine = engine;
    }

    this.engine = engine;
    this.observerSource = null;
    this.frameObserverReady = false;
    return { engine, sdk };
  }

  /** 按需切换帧观察者（同一时刻只能观察一路）；返回是否成功。 */
  private enableObserver(source: "playback" | "capture"): boolean {
    const engine = this.engine;
    if (engine === null) return false;
    if (this.observerSource === source) {
      return source === "playback" ? this.frameObserverReady : true;
    }
    const sdk = this.sdk();
    try {
      // 切换观察源前先关一次，避免原生层保留上一条播放观察配置。
      if (this.observerSource !== null) {
        try {
          engine.setAudioFrameObserver(false);
        } catch {
          // ignore
        }
      }
      const observer = engine.setAudioFrameObserver(true);
      const enabled = engine.enableAudioFrameObserver({
        enabled: true,
        audioSource:
          source === "playback"
            ? sdk.AoqAudioSource.AoqAudioSourcePlayback
            : sdk.AoqAudioSource.AoqAudioSourceCaptured,
        sampleRate:
          source === "playback" ? VOICE_AUDIO.ttsSampleRate : VOLC_AUDIO.captureSampleRate,
        channels: VOICE_AUDIO.channels,
      });
      if (observer === 0 && enabled === 0) {
        this.observerSource = source;
        this.frameObserverReady = source === "playback";
        return true;
      }
    } catch {
      // 帧回调只用于播放排空 / 提取采集 PCM：失败时由调用方决定是否继续。
    }
    this.observerSource = null;
    this.frameObserverReady = false;
    return false;
  }

  private onConnectionStatus(status: number): void {
    const sdk = this.sdk();
    if (status === sdk.AoqConnectionStatus.AoqConnectionStatusConnected) {
      this.settleConnect(null);
      return;
    }
    if (status === sdk.AoqConnectionStatus.AoqConnectionStatusDisconnected) {
      this.disconnectWaiter?.();
    }
    if (
      status === sdk.AoqConnectionStatus.AoqConnectionStatusFailed ||
      status === sdk.AoqConnectionStatus.AoqConnectionStatusDisconnected
    ) {
      if (isVoiceActive(this.state)) {
        this.settleConnect(
          new VoiceError("voice_connect_failed", "语音连接被断开：检查网络后重试。"),
        );
      }
    }
  }

  private onAudioDeviceState(state: { state: number }): void {
    if (!this.capturing || state === null || typeof state !== "object") return;
    const sdk = this.sdk();
    if (state.state === sdk.AoqAudioDeviceStateCode.AoqAudioDeviceRecordStarted) {
      this.captureStarted = true;
      return;
    }
    if (state.state === sdk.AoqAudioDeviceStateCode.AoqAudioDeviceRecordFail) {
      this.fail(
        new VoiceError("voice_microphone_failed", "麦克风采集失败：检查系统麦克风权限后重试。"),
      );
    }
  }

  private onDataMsg(data: Uint8Array): void {
    const event = parseServerEvent(data);
    if (event === null) return;
    switch (event.type) {
      case "task-started":
        this.settleTask("task-started", event.taskId);
        return;
      case "task-finished":
        this.settleTask("task-finished", event.taskId);
        return;
      case "task-failed":
        this.fail(
          new VoiceError(
            "voice_task_failed",
            `语音任务失败（${event.code}）：${event.message}`,
          ),
        );
        return;
      case "result-generated": {
        if (this.currentKind !== "asr" || event.sentence === null) return;
        const update = this.accumulator.apply(event.sentence);
        if (update.heartbeat) return;
        this.state = reduceVoiceState(this.state, {
          type: "transcript",
          interim: update.interim,
          transcript: update.transcript,
        });
        this.publish();
        return;
      }
      default:
        return;
    }
  }

  private sdk(): AoqSdk {
    return this.sdkLoader();
  }

  private async fetchCredential(
    target: ResolvedVoiceModel,
    token: number,
  ): Promise<ReturnType<typeof parseCredentialResponse>> {
    const request = buildCredentialRequest({
      endpoint: target.endpoint,
      model: target.model,
      apiKey: target.apiKey,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUTS.credential);
    let response: Response;
    try {
      response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: controller.signal,
      });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new VoiceError(
        "voice_auth_failed",
        `连不上百炼语音网关（${target.endpoint}）：${detail}`,
      );
    } finally {
      clearTimeout(timer);
    }
    this.check(token);
    const body = await response.text();
    if (!response.ok) throw credentialHttpError(response.status, body);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new VoiceError("voice_auth_failed", "百炼返回的连接凭证不是 JSON。");
    }
    return parseCredentialResponse(parsed);
  }

  private send(event: { header: { action: string }; payload: unknown }): void {
    const engine = this.engine;
    if (engine === null) throw new VoiceError("voice_connect_failed", "语音引擎未初始化。");
    const code = engine.sendDataMsg(JSON.stringify(event));
    if (code !== 0) {
      throw new VoiceError("voice_task_failed", `发送语音任务事件失败（错误码 ${code}）。`);
    }
  }

  private waitConnected(token: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.connectWaiter = null;
        reject(new VoiceError("voice_connect_failed", "连接百炼语音网关超时（15 秒）。"));
      }, TIMEOUTS.connect);
      this.connectWaiter = {
        resolve: () => {
          if (token !== this.token) {
            reject(new VoiceCancelled());
            return;
          }
          resolve();
        },
        reject,
        timer,
      };
    });
  }

  private waitTask(event: TaskEventName, timeoutMs: number, taskId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const waiter: TaskWaiter = {
        event,
        taskId,
        resolve: () => resolve(),
        reject,
        timer: setTimeout(() => {
          this.taskWaiters = this.taskWaiters.filter((item) => item !== waiter);
          reject(
            new VoiceError(
              "voice_timeout",
              event === "task-started"
                ? "语音服务没有启动任务（等 task-started 超时）。"
                : "等语音服务结束任务超时。",
            ),
          );
        }, timeoutMs),
      };
      this.taskWaiters.push(waiter);
    });
  }

  private settleTask(event: TaskEventName, taskId: string): void {
    const index = this.taskWaiters.findIndex(
      (waiter) => waiter.event === event && (taskId === "" || waiter.taskId === taskId),
    );
    if (index < 0) return;
    const [waiter] = this.taskWaiters.splice(index, 1);
    if (waiter === undefined) return;
    clearTimeout(waiter.timer);
    waiter.resolve();
  }

  private settleConnect(error: unknown): void {
    const waiter = this.connectWaiter;
    if (waiter === null) return;
    this.connectWaiter = null;
    clearTimeout(waiter.timer);
    if (error === null) waiter.resolve();
    else waiter.reject(error);
  }

  private fail(error: VoiceError): void {
    this.rejectAll(error);
    if (isVoiceActive(this.state) || this.state.phase === "connecting") {
      this.setError(error);
    }
  }

  private rejectAll(error: unknown): void {
    this.settleConnect(error);
    const waiters = this.taskWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private async drainPlayback(charCount: number, token: number): Promise<void> {
    // 正常结束看播放帧：真实音频转静音（endedAt）或播放时长覆盖实际音频。
    // 下面两个预算只在帧回调不可用 / 异常时兜底，按字数放宽，不再固定 20 秒截断。
    const guard = playbackGuardMs(charCount * PLAYBACK_GUARD_PER_CHAR_MS);
    const fallback = Math.min(
      guard,
      charCount * PLAYBACK_FALLBACK_MS_PER_CHAR + PLAYBACK_FALLBACK_MARGIN_MS,
    );
    const startedAt = Date.now();
    while (true) {
      this.check(token);
      const elapsed = Date.now() - startedAt;
      const audioMs = (this.playout.samples / VOICE_AUDIO.ttsSampleRate) * 1000;
      const playedMs = this.playout.startedAt === 0 ? 0 : Date.now() - this.playout.startedAt;
      if (this.playout.samples > 0) {
        // 引擎会一直回调播放帧：真实音频结束后补的是 autoGenMute 静音帧，
        // 「播放时长 ≥ 音频时长」永远不成立。优先看真实音频是否已经转静音。
        if (this.playout.endedAt > 0) {
          if (Date.now() - this.playout.endedAt >= PLAYBACK_TAIL_MS) return;
        } else if (
          playedMs >= audioMs + 300 &&
          Date.now() - this.playout.lastAudibleAt >= PLAYBACK_TAIL_MS
        ) {
          return;
        }
      } else if (elapsed >= fallback) {
        return;
      }
      if (elapsed >= guard) {
        throw new VoiceError("voice_timeout", "语音播放等待超时：音频还没放完，请重试。");
      }
      await sleep(80);
    }
  }

  private async teardown(destroy: boolean): Promise<void> {
    this.stopVolcAudio();
    const engine = this.engine;
    this.rejectAll(new VoiceCancelled());
    if (engine === null) return;
    // 权限未答复（采集停在 RecordStarting）时原生 destroy 会阻塞主线程；
    // 只停采集 + 断连，保留引擎给下一次使用（连接已经断开，可以重新 connect）。
    const stuckCapture = this.capturing && !this.captureStarted;
    const sdk = this.sdkOrNull();
    if (sdk !== null) {
      try {
        engine.enableSendMediaStream(sdk.AoqTrackType.AoqTrackTypeAudio, false);
      } catch {
        // 已断开：忽略。
      }
    }
    if (this.capturing) {
      try {
        engine.stopAudioCapture();
      } catch {
        // ignore
      }
      this.capturing = false;
    }
    try {
      engine.stopAudioPlayer();
    } catch {
      // ignore
    }
    try {
      engine.disconnect();
    } catch {
      // ignore
    }
    if (!destroy) await this.waitDisconnected(400);
    this.currentKind = null;
    this.captureStarted = false;
    this.playout = { samples: 0, startedAt: 0, endedAt: 0, lastAudibleAt: 0, sawAudible: false };
    if (destroy && !stuckCapture) {
      try {
        engine.destroy();
      } catch {
        // ignore
      }
      this.engine = null;
      this.observerSource = null;
      this.frameObserverReady = false;
    }
  }

  private waitDisconnected(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.disconnectWaiter = null;
        resolve();
      }, timeoutMs);
      this.disconnectWaiter = () => {
        clearTimeout(timer);
        this.disconnectWaiter = null;
        resolve();
      };
    });
  }

  private sdkOrNull(): AoqSdk | null {
    try {
      return this.sdkLoader();
    } catch {
      return null;
    }
  }

  private check(token: number): void {
    if (token !== this.token) throw new VoiceCancelled();
  }

  private setPhase(phase: VoiceState["phase"], speech?: string | null): void {
    const previous = this.state.phase;
    this.state = reduceVoiceState(this.state, { type: "phase", phase, speech });
    if (previous !== phase && (previous === "listening" || previous === "speaking")) {
      this.resetAudioLevel();
    }
    this.publish();
  }

  private setError(error: VoiceError): void {
    this.state = reduceVoiceState(this.state, {
      type: "error",
      code: error.code,
      message: error.message,
    });
    this.publish();
  }

  private publish(): void {
    this.deps.emit({ ...this.state });
  }
}

function withTimeout(promise: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(false);
      });
  });
}

function microphoneHint(headline: string): string {
  const path =
    process.platform === "darwin"
      ? "系统设置 → 隐私与安全性 → 麦克风"
      : "系统设置 → 隐私 → 麦克风";
  return `${headline}：去 ${path} 打开 GoodJob，再回来重试。`;
}

function notConfigured(label: string): VoiceError {
  return new VoiceError(
    "voice_not_configured",
    `还没有配置${label}：去 设置 → Agent 设置 → 语音模型 选好供应商、模型与 API Key。`,
  );
}

/** 音频帧 → 0–1 实时电平（RMS，放大到正常说话能明显驱动舞台球体）。 */
function frameAudioLevel(frame: {
  buffer?: Uint8Array;
  bytesPerSample?: number;
  numOfChannels?: number;
}): number | null {
  const buffer = frame.buffer;
  if (!(buffer instanceof Uint8Array) || buffer.byteLength === 0) return null;
  const samples = readMonoSamples(
    buffer,
    frame.bytesPerSample ?? 2,
    Math.max(1, frame.numOfChannels ?? 1),
  );
  if (samples === null || samples.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i] ?? 0;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (rms <= 1e-6) return 0;
  // 按 dB 映射：-48 dB（安静环境底噪）→ 0，-12 dB（响亮说话）→ 1，
  // 正常说话大约落在 0.4–0.75，球体起伏明显；纯线性 RMS 对普通麦克风太迟钝。
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 48) / 36));
}

/**
 * 帧观察者给的 PCM 统一成火山识别 / AssemblyAI 识别要求的 16kHz / 单声道 / 16-bit little-endian。
 * 观察者配置只是「期望值」，原生层可能仍按设备采样率 / 双声道回调，所以这里按
 * 每帧自带的 `samplesPerSec` / `numOfChannels` 再做一次转换，避免把 48k 当成 16k。
 */
function frameToPcm16(frame: {
  buffer?: Uint8Array;
  bytesPerSample?: number;
  numOfChannels?: number;
  samplesPerSec?: number;
}): Uint8Array | null {
  const buffer = frame.buffer;
  if (!(buffer instanceof Uint8Array) || buffer.byteLength === 0) return null;
  const bytesPerSample = frame.bytesPerSample ?? 2;
  const channels = Math.max(1, frame.numOfChannels ?? 1);
  const sampleRate = Math.max(1, frame.samplesPerSec ?? VOLC_AUDIO.asrSampleRate);

  // 已经是目标格式：直接发，不做无谓拷贝。
  if (bytesPerSample === 2 && channels === 1 && sampleRate === VOLC_AUDIO.asrSampleRate) {
    return buffer;
  }

  let samples = readMonoSamples(buffer, bytesPerSample, channels);
  if (samples === null || samples.length === 0) return null;
  if (sampleRate !== VOLC_AUDIO.asrSampleRate) {
    samples = resampleLinear(samples, sampleRate, VOLC_AUDIO.asrSampleRate);
  }
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, Math.round(clamped * 32767), true);
  }
  return out;
}

/** 16-bit / float32 PCM → 单声道 Float32（-1..1）。 */
function readMonoSamples(
  buffer: Uint8Array,
  bytesPerSample: number,
  channels: number,
): Float32Array | null {
  const bytesPerFrame = bytesPerSample * channels;
  if (bytesPerFrame <= 0) return null;
  const frames = Math.floor(buffer.byteLength / bytesPerFrame);
  if (frames === 0) return null;
  const out = new Float32Array(frames);
  const view = new DataView(buffer.buffer, buffer.byteOffset, frames * bytesPerFrame);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) {
      const offset = i * bytesPerFrame + c * bytesPerSample;
      if (bytesPerSample === 2) {
        sum += view.getInt16(offset, true) / 32768;
      } else if (bytesPerSample === 4) {
        sum += view.getFloat32(offset, true);
      } else {
        return null;
      }
    }
    out[i] = sum / channels;
  }
  return out;
}

/** 线性插值重采样；面试语音只需要可懂，不需要带限滤波。 */
function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to || input.length === 0) return input;
  const length = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(length);
  const ratio = from / to;
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio;
    const index = Math.floor(position);
    const next = Math.min(input.length - 1, index + 1);
    const weight = position - index;
    out[i] = input[index]! * (1 - weight) + input[next]! * weight;
  }
  return out;
}

/** 界面上只显示一句提示，不把整段面试官回复塞进状态里。 */
function truncate(text: string, max = 160): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** 读系统授权状态；平台不支持 / 读取失败时当作 unknown，交给采集本身报错。 */
function readMicrophoneAccess(): VoiceMicrophoneAccess {
  try {
    const status = systemPreferences.getMediaAccessStatus("microphone");
    if (
      status === "granted" ||
      status === "denied" ||
      status === "restricted" ||
      status === "not-determined"
    ) {
      return status;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

async function requestMicrophoneAccess(): Promise<boolean> {
  try {
    return await systemPreferences.askForMediaAccess("microphone");
  } catch {
    // 非 macOS / 不支持该 API：交给原生采集自己去要权限。
    return true;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
