import { randomUUID } from "node:crypto";

import type { ResolvedVoiceModel } from "../../stores/voice";
import { AaiAsrAccumulator, AaiAsrSession } from "../voice/assemblyai";
import { BailianWsAsrSession } from "../voice/bailian-ws";
import {
  SentenceAccumulator,
  VoiceCancelled,
  VoiceError,
  buildCredentialRequest,
  buildFinishTask,
  buildRunTask,
  credentialHttpError,
  parseCredentialResponse,
  parseServerEvent,
  usesBailianWebSocket,
  VolcAsrAccumulator,
} from "../voice/protocol";
import { loadAoqSdk, type AoqSdk } from "../voice/sdk";
import { VolcAsrSession } from "../voice/volcengine";

/*
 * 提词器的流式 ASR 适配层：把 16k / 单声道 / s16le 的 PCM 喂给当前配置的
 * 语音识别供应商，输出累计的「定稿 / 临时」文本。
 *
 * - 火山引擎 / AssemblyAI：直接复用 `voice/` 里已经验证过的官方 WebSocket 会话，
 *   音频源从 AOQ 麦克风换成系统音频 helper 的 stdout。
 * - 阿里云百炼 3.x（AOQ）：走 AOQ 引擎的外部音频流（PCM）发布到 ASR 任务轨；与语音面试的
 *   AOQ 引擎是同一个 native 单例，调用方在启动前需要保证语音面试没在跑。
 * - 阿里云百炼 4.x（官方 WebSocket，`/api-ws/v1/inference`）：直接走 WS 上行 PCM，
 *   不碰 AOQ 引擎（helper 的 stdout 就是 16k 单声道 PCM）。
 */

export interface LiveAsrUpdate {
  interim: string;
  transcript: string;
  final: boolean;
}

export interface LiveAsrCallbacks {
  onUpdate: (update: LiveAsrUpdate) => void;
  onFailure: (error: Error) => void;
}

export interface LiveAsrSession {
  start(): Promise<void>;
  append(pcm: Uint8Array): void;
  stop(): Promise<void>;
  abort(): void;
}

const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 8_000;
const ASR_RATE = 16_000;
const ASR_CHANNELS = 1;

// 带模型启动的火山 / AssemblyAI 会话包装（把 target 留在闭包里）。
class VolcLiveAsrWithTarget implements LiveAsrSession {
  private readonly session: VolcAsrSession;
  private readonly accumulator = new VolcAsrAccumulator();
  private readonly target: ResolvedVoiceModel;
  private readonly callbacks: LiveAsrCallbacks;

  constructor(target: ResolvedVoiceModel, callbacks: LiveAsrCallbacks) {
    this.target = target;
    this.callbacks = callbacks;
    this.session = new VolcAsrSession(target, {
      onPartial: (itemId, text) => this.emit(this.accumulator.partial(itemId, text)),
      onCompleted: (itemId, text) =>
        this.emit(this.accumulator.completed(itemId, text)),
      onFailure: (error) => this.callbacks.onFailure(error),
    });
  }

  private emit(update: { interim: string; transcript: string; final: boolean; heartbeat?: boolean }): void {
    if (update.heartbeat) return;
    this.callbacks.onUpdate({
      interim: update.interim,
      transcript: update.transcript,
      final: update.final,
    });
  }

  async start(): Promise<void> {
    await this.session.connect(START_TIMEOUT_MS);
    await this.session.start(this.target.model, START_TIMEOUT_MS);
  }

  append(pcm: Uint8Array): void {
    this.session.append(pcm);
  }

  async stop(): Promise<void> {
    await this.session.finish(STOP_TIMEOUT_MS);
  }

  abort(): void {
    this.session.abort();
  }
}

class AaiLiveAsr implements LiveAsrSession {
  private readonly session: AaiAsrSession;
  private readonly accumulator = new AaiAsrAccumulator();
  private readonly callbacks: LiveAsrCallbacks;

  constructor(target: ResolvedVoiceModel, callbacks: LiveAsrCallbacks) {
    this.callbacks = callbacks;
    this.session = new AaiAsrSession(target, {
      onTurn: (turnOrder, text, endOfTurn) => {
        const update = this.accumulator.apply(turnOrder, text, endOfTurn);
        this.callbacks.onUpdate({
          interim: update.interim,
          transcript: update.transcript,
          final: update.final,
        });
      },
      onFailure: (error) => this.callbacks.onFailure(error),
    });
  }

  async start(): Promise<void> {
    await this.session.connect(STOP_TIMEOUT_MS + 7000);
  }

  append(pcm: Uint8Array): void {
    this.session.append(pcm);
  }

  async stop(): Promise<void> {
    await this.session.finish(STOP_TIMEOUT_MS);
  }

  abort(): void {
    this.session.abort();
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, error: Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(error), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });
}

/**
 * 百炼实时识别：AOQ 引擎 + 外部音频流（PCM 16k 单声道）。
 *
 * 与语音面试里的百炼 ASR 共用同一套凭证 / 事件协议，只是音频源不是麦克风采集，
 * 而是通过 `addAudioExternalStream` 把 helper 的 PCM 推到发布轨（publish 方向）。
 */
class BailianLiveAsr implements LiveAsrSession {
  private readonly target: ResolvedVoiceModel;
  private readonly callbacks: LiveAsrCallbacks;
  private readonly sdk: AoqSdk;
  private readonly workDir: string;
  private readonly accumulator = new SentenceAccumulator();
  private readonly streamId = `goodjob-live-asr-${randomUUID()}`;
  private readonly connected = deferred<void>();
  private readonly started = deferred<void>();
  private readonly finished = deferred<void>();
  private readonly queue: Uint8Array[] = [];
  private engine: ReturnType<AoqSdk["createAoqClientEngine"]> | null = null;
  private taskId = "";
  private ready = false;
  private sequence = 0;
  private pumping = false;
  private closed = false;
  private pending = new Uint8Array(0);

  constructor(
    target: ResolvedVoiceModel,
    callbacks: LiveAsrCallbacks,
    options: { workDir: string; sdk?: () => AoqSdk },
  ) {
    this.target = target;
    this.callbacks = callbacks;
    this.workDir = options.workDir;
    this.sdk = (options.sdk ?? loadAoqSdk)();
  }

  async start(): Promise<void> {
    const credential = await this.fetchCredential();
    const sdk = this.sdk;
    const engine = sdk.createAoqClientEngine();
    this.engine = engine;
    try {
      const created = engine.createEngine({ workDir: this.workDir, enableDumpAudio: false });
      if (created !== 0) {
        throw new VoiceError("voice_sdk_unavailable", `语音引擎初始化失败（错误码 ${created}）。`);
      }
      engine.on("onConnectionStatusChange", (status: number) => {
        if (status === sdk.AoqConnectionStatus.AoqConnectionStatusConnected) {
          this.connected.resolve();
        } else if (
          status === sdk.AoqConnectionStatus.AoqConnectionStatusFailed ||
          status === sdk.AoqConnectionStatus.AoqConnectionStatusDisconnected
        ) {
          const error = new VoiceError(
            "voice_connect_failed",
            "语音连接被断开：检查网络后重试。",
          );
          this.connected.reject(error);
          if (this.ready && !this.closed) this.callbacks.onFailure(error);
        }
      });
      engine.on("onDataMsg", (data: Uint8Array) => this.onDataMsg(data));
      engine.on("onError", (code: number, message: string) => {
        this.fail(
          new VoiceError("voice_task_failed", `语音引擎错误 ${code}：${message || "未知错误"}`),
        );
      });

      const audio = sdk.AoqTrackType.AoqTrackTypeAudio;
      const data = sdk.AoqTrackType.AoqTrackTypeData;

      const encoder = engine.setAudioEncoderConfig({
        trackType: audio,
        codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioPCM,
        sampleRate: ASR_RATE,
        channel: ASR_CHANNELS,
        bitrate: 24_000,
      });
      if (encoder !== 0) {
        throw new VoiceError("voice_task_failed", `音频编码器初始化失败（错误码 ${encoder}）。`);
      }

      const capture = engine.startAudioCapture({
        channel: ASR_CHANNELS,
        isExternal: true,
      });
      if (capture !== 0) {
        throw new VoiceError("voice_task_failed", `外部音频采集初始化失败（错误码 ${capture}）。`);
      }

      const added = engine.addAudioExternalStream({
        streamId: this.streamId,
        trackType: audio,
        codecType: sdk.AoqEncoderType.AoqEncoderTypeAudioPCM,
        channels: ASR_CHANNELS,
        sampleRate: ASR_RATE,
        playoutVolume: 0,
        publishVolume: 100,
        maxBufferDuration: 120_000,
        enable3A: false,
      });
      if (added !== 0) {
        throw new VoiceError("voice_task_failed", `外部音频流初始化失败（错误码 ${added}）。`);
      }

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
      await withTimeout(
        this.connected.promise,
        START_TIMEOUT_MS,
        new VoiceError("voice_connect_failed", "连接百炼语音网关超时（15 秒）。"),
      );
      engine.enableSendMediaStream(audio, false);
      this.taskId = randomUUID();
      this.accumulator.reset();
      const sent = engine.sendDataMsg(
        JSON.stringify(buildRunTask({ taskId: this.taskId, kind: "asr", model: this.target.model })),
      );
      if (sent !== 0) {
        throw new VoiceError("voice_task_failed", `发送语音任务事件失败（错误码 ${sent}）。`);
      }
      await withTimeout(
        this.started.promise,
        START_TIMEOUT_MS,
        new VoiceError("voice_timeout", "语音服务没有启动任务（等 task-started 超时）。"),
      );
      engine.enableSendMediaStream(audio, true);
      this.ready = true;
      this.pump();
    } catch (cause) {
      this.abort();
      throw cause;
    }
  }

  private async fetchCredential(): Promise<ReturnType<typeof parseCredentialResponse>> {
    const request = buildCredentialRequest({
      endpoint: this.target.endpoint,
      model: this.target.model,
      apiKey: this.target.apiKey,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), START_TIMEOUT_MS);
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
      throw new VoiceError("voice_auth_failed", `连不上百炼语音网关（${this.target.endpoint}）：${detail}`);
    } finally {
      clearTimeout(timer);
    }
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

  append(pcm: Uint8Array): void {
    if (!this.ready || this.closed) return;
    const merged = new Uint8Array(this.pending.byteLength + pcm.byteLength);
    merged.set(this.pending, 0);
    merged.set(pcm, this.pending.byteLength);
    let offset = 0;
    // 按 20ms（640 字节）切块，和语音面试里的百炼 / 火山上行节奏保持一致。
    while (merged.byteLength - offset >= 640) {
      this.queue.push(merged.slice(offset, offset + 640));
      offset += 640;
    }
    this.pending = merged.slice(offset);
    this.pump();
  }

  private pump(): void {
    if (this.pumping || this.closed) return;
    const engine = this.engine;
    if (engine === null) return;
    this.pumping = true;
    const tick = (): void => {
      if (this.closed || this.engine === null) {
        this.pumping = false;
        this.queue.length = 0;
        return;
      }
      while (this.queue.length > 0) {
        const pcm = this.queue[0];
        if (pcm === undefined) break;
        let code = -1;
        try {
          code = this.engine.pushAudioExternalStreamData(
            {
              streamId: this.streamId,
              numOfSamples: Math.floor(pcm.byteLength / 2),
              bytesPerSample: 2,
              numOfChannels: ASR_CHANNELS,
              samplesPerSec: ASR_RATE,
              pushSequence: this.sequence,
            },
            pcm,
          );
        } catch {
          code = -1;
        }
        if (code === 110) {
          setTimeout(tick, 20);
          return;
        }
        this.queue.shift();
        if (code === 0) this.sequence += 1;
      }
      this.pumping = false;
    };
    tick();
  }

  private onDataMsg(data: Uint8Array): void {
    const event = parseServerEvent(data);
    if (event === null) return;
    switch (event.type) {
      case "task-started":
        if (event.taskId === "" || event.taskId === this.taskId) this.started.resolve();
        return;
      case "task-finished":
        this.finished.resolve();
        return;
      case "task-failed":
        this.fail(
          new VoiceError("voice_task_failed", `语音任务失败（${event.code}）：${event.message}`),
        );
        return;
      case "result-generated": {
        if (event.sentence === null) return;
        const update = this.accumulator.apply(event.sentence);
        if (update.heartbeat) return;
        this.callbacks.onUpdate({
          interim: update.interim,
          transcript: update.transcript,
          final: update.final,
        });
        return;
      }
      default:
        return;
    }
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    if (this.pending.byteLength > 0 && this.queue.length >= 0) {
      this.queue.push(this.pending);
      this.pending = new Uint8Array(0);
      this.pump();
    }
    try {
      const engine = this.engine;
      if (engine !== null && this.taskId !== "") {
        try {
          engine.sendDataMsg(JSON.stringify(buildFinishTask(this.taskId)));
        } catch {
          // 连接已断：直接清理。
        }
        await withTimeout(
          this.finished.promise,
          STOP_TIMEOUT_MS,
          new VoiceError("voice_timeout", "等百炼语音识别收尾超时。"),
        ).catch(() => undefined);
      }
    } finally {
      this.teardown();
    }
  }

  abort(): void {
    if (this.closed) return;
    this.connected.reject(new VoiceCancelled());
    this.started.reject(new VoiceCancelled());
    this.finished.reject(new VoiceCancelled());
    this.teardown();
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.connected.reject(error);
    this.started.reject(error);
    this.callbacks.onFailure(error);
  }

  private teardown(): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.queue.length = 0;
    const engine = this.engine;
    this.engine = null;
    if (engine === null) return;
    const sdk = this.sdk;
    try {
      engine.enableSendMediaStream(sdk.AoqTrackType.AoqTrackTypeAudio, false);
    } catch {
      // ignore
    }
    try {
      engine.stopAudioCapture();
    } catch {
      // ignore
    }
    try {
      engine.clearAudioExternalStreamBuffer(this.streamId, 0);
      engine.removeAudioExternalStream(this.streamId);
    } catch {
      // ignore
    }
    try {
      engine.disconnect();
    } catch {
      // ignore
    }
    try {
      engine.destroy();
    } catch {
      // ignore
    }
  }
}

/** 百炼官方 WebSocket 识别（qwen-audio-4-asr-streaming）：不依赖 AOQ 引擎。 */
class BailianWsLiveAsr implements LiveAsrSession {
  private readonly session: BailianWsAsrSession;
  private readonly callbacks: LiveAsrCallbacks;

  constructor(target: ResolvedVoiceModel, callbacks: LiveAsrCallbacks) {
    this.callbacks = callbacks;
    this.session = new BailianWsAsrSession(target, {
      onUpdate: (update) => {
        this.callbacks.onUpdate({
          interim: update.interim,
          transcript: update.transcript,
          final: update.final,
        });
      },
      onFailure: (error) => this.callbacks.onFailure(error),
    });
  }

  async start(): Promise<void> {
    await this.session.connect(START_TIMEOUT_MS);
    await this.session.start(START_TIMEOUT_MS);
  }

  append(pcm: Uint8Array): void {
    this.session.append(pcm);
  }

  async stop(): Promise<void> {
    await this.session.finish(STOP_TIMEOUT_MS);
  }

  abort(): void {
    this.session.abort();
  }
}

export interface CreateLiveAsrOptions {
  /** 百炼 AOQ 引擎的临时工作目录。 */
  workDir: string;
  /** 百炼 SDK 加载器（冒烟脚本可注入假引擎）。 */
  sdk?: () => AoqSdk;
  /** 百炼官方 WS 会话构造器（冒烟脚本注入假 socket；生产走真实 WebSocket）。 */
  bailianWsAsr?: (
    target: ResolvedVoiceModel,
    callbacks: LiveAsrCallbacks,
  ) => LiveAsrSession;
}

export function createLiveAsr(
  target: ResolvedVoiceModel,
  callbacks: LiveAsrCallbacks,
  options: CreateLiveAsrOptions,
): LiveAsrSession {
  if (target.provider === "volcengine") {
    return new VolcLiveAsrWithTarget(target, callbacks);
  }
  if (target.provider === "assemblyai") {
    return new AaiLiveAsr(target, callbacks);
  }
  if (usesBailianWebSocket(target.model)) {
    if (options.bailianWsAsr !== undefined) return options.bailianWsAsr(target, callbacks);
    return new BailianWsLiveAsr(target, callbacks);
  }
  return new BailianLiveAsr(target, callbacks, {
    workDir: options.workDir,
    ...(options.sdk === undefined ? {} : { sdk: options.sdk }),
  });
}

