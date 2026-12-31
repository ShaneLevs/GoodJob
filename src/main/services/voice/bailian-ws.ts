import { randomUUID } from "node:crypto";

import type { ResolvedVoiceModel } from "../../stores/voice";
import { GOODJOB_USER_AGENT } from "../../user-agent";
import {
  SentenceAccumulator,
  VoiceCancelled,
  VoiceError,
  buildBailianWsUrl,
  buildContinueTask,
  buildFinishTask,
  buildRunTask,
  chunkText,
  parseServerEvent,
  type TranscriptUpdate,
} from "./protocol";
import { VoiceSocket } from "./ws";

/*
 * 百炼官方 WebSocket 语音接口的会话封装（`/api-ws/v1/inference`）。
 *
 * 百炼的 qwen-audio-4 系列（`qwen-audio-4-tts`、`qwen-audio-4-asr-streaming`）只提供
 * WebSocket 接入，AOQ（`/api/v1/webrtc/inference`）不支持；qwen-audio-3.x 仍走 AOQ。
 * 协议事件（run-task / continue-task / finish-task、result-generated / task-finished）
 * 与 AOQ 共用 `protocol.ts` 里的构造与解析；区别只在传输：
 * - TTS：文本事件走 WS，合成音频是二进制帧（PCM 24k 单声道），由回调交给 AOQ 外部流播放；
 * - ASR：WS 二进制帧上传 PCM 16k 单声道，识别结果是 WS 文本事件。
 */

const OPEN_TIMEOUT_MS = 15_000;
/** 16k / 单声道 / 16-bit 的 20ms 音频 = 640 字节。 */
const ASR_CHUNK_BYTES = 640;
const BAILIAN_AUTH_HINT =
  "去百炼控制台确认 Key 属于当前业务空间，并且已经开通对应语音模型。";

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
  // 会话被中止时即使没人 await 也不产生 unhandled rejection。
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, error: VoiceError): Promise<T> {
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

function openSocket(target: ResolvedVoiceModel): VoiceSocket {
  return new VoiceSocket({
    url: buildBailianWsUrl(target.endpoint),
    headers: {
      Authorization: `Bearer ${target.apiKey}`,
      "user-agent": GOODJOB_USER_AGENT,
    },
    service: "百炼",
    authHint: BAILIAN_AUTH_HINT,
  });
}

// —— 语音合成 ——

export interface BailianWsTtsCallbacks {
  /** 一段 PCM（24kHz / 单声道 / 16-bit）音频。 */
  onAudio: (pcm: Uint8Array) => void;
  /** 连接或会话失败（用于把状态推到界面）。 */
  onFailure: (error: VoiceError) => void;
}

export class BailianWsTtsSession {
  private readonly socket: VoiceSocket;
  private readonly ready = deferred<void>();
  private readonly finished = deferred<void>();
  private readonly callbacks: BailianWsTtsCallbacks;
  private readonly model: string;
  private readonly voice: string;
  private taskId = "";
  private done = false;
  private closedByUser = false;

  constructor(
    target: ResolvedVoiceModel,
    callbacks: BailianWsTtsCallbacks,
    socket?: VoiceSocket,
  ) {
    this.callbacks = callbacks;
    this.model = target.model;
    this.voice = target.voice;
    this.socket = socket ?? openSocket(target);
    this.socket.onMessage((message) => {
      if (message.kind === "binary") {
        if (message.data.byteLength > 0) this.callbacks.onAudio(message.data);
        return;
      }
      this.handle(message.text);
    });
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.done) return;
      const detail =
        reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `百炼语音合成断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.done) return;
      this.fail(error);
    });
  }

  connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    return this.socket.open(timeoutMs);
  }

  /** 发送 run-task 并等 task-started。 */
  async start(timeoutMs: number, speed?: number): Promise<void> {
    this.taskId = randomUUID();
    this.socket.sendJson(
      buildRunTask({
        taskId: this.taskId,
        kind: "tts",
        model: this.model,
        voice: this.voice,
        speed,
      }),
    );
    await withTimeout(
      this.ready.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "百炼语音合成迟迟没有启动（等 task-started 超时）。"),
    );
  }

  sendText(text: string): void {
    for (const chunk of chunkText(text)) {
      if (chunk === "") continue;
      this.socket.sendJson(buildContinueTask(this.taskId, chunk));
    }
  }

  /** 发送 finish-task，等 task-finished（服务端把剩余音频发完才回）。 */
  async finish(timeoutMs: number): Promise<void> {
    this.socket.sendJson(buildFinishTask(this.taskId));
    await withTimeout(
      this.finished.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等百炼语音合成结束超时。"),
    );
  }

  /** 用户点停止：关连接；在途 await 以 VoiceCancelled 收尾。 */
  interrupt(): void {
    this.closedByUser = true;
    this.socket.close();
    this.ready.reject(new VoiceCancelled());
    this.finished.reject(new VoiceCancelled());
  }

  close(): void {
    this.closedByUser = true;
    this.socket.close();
  }

  private handle(raw: string): void {
    const event = parseServerEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "task-started":
        this.ready.resolve();
        return;
      case "task-finished":
        this.done = true;
        this.finished.resolve();
        return;
      case "task-failed":
        this.fail(
          new VoiceError("voice_task_failed", `百炼语音合成失败（${event.code}）：${event.message}`),
        );
        return;
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.done || this.closedByUser) return;
    this.ready.reject(error);
    this.finished.reject(error);
    this.callbacks.onFailure(error);
  }
}

// —— 语音识别 ——

export interface BailianWsAsrCallbacks {
  onUpdate: (update: TranscriptUpdate) => void;
  onFailure: (error: VoiceError) => void;
}

export class BailianWsAsrSession {
  private readonly socket: VoiceSocket;
  private readonly started = deferred<void>();
  private readonly finished = deferred<void>();
  private readonly callbacks: BailianWsAsrCallbacks;
  private readonly model: string;
  private readonly accumulator = new SentenceAccumulator();
  private taskId = "";
  private ready = false;
  private done = false;
  private closedByUser = false;
  /** 聚合到 20ms（16k / 单声道 / 16-bit = 640 字节）再发，避免每秒 100 个小包。 */
  private pending = new Uint8Array(0);

  constructor(
    target: ResolvedVoiceModel,
    callbacks: BailianWsAsrCallbacks,
    socket?: VoiceSocket,
  ) {
    this.callbacks = callbacks;
    this.model = target.model;
    this.socket = socket ?? openSocket(target);
    this.socket.onMessage((message) => {
      if (message.kind === "text") this.handle(message.text);
    });
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.done) return;
      const detail =
        reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `百炼语音识别断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.done) return;
      this.fail(error);
    });
  }

  connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    return this.socket.open(timeoutMs);
  }

  /** 发送 run-task 并等 task-started；之后才能上传音频。 */
  async start(timeoutMs: number): Promise<void> {
    this.taskId = randomUUID();
    this.accumulator.reset();
    this.socket.sendJson(buildRunTask({ taskId: this.taskId, kind: "asr", model: this.model }));
    await withTimeout(
      this.started.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "百炼语音识别没有启动任务（等 task-started 超时）。"),
    );
    this.ready = true;
  }

  append(pcm: Uint8Array): void {
    if (!this.ready || this.done) return;
    const merged = new Uint8Array(this.pending.byteLength + pcm.byteLength);
    merged.set(this.pending, 0);
    merged.set(pcm, this.pending.byteLength);
    let offset = 0;
    while (merged.byteLength - offset >= ASR_CHUNK_BYTES) {
      this.socket.sendBinary(merged.subarray(offset, offset + ASR_CHUNK_BYTES));
      offset += ASR_CHUNK_BYTES;
    }
    this.pending = merged.slice(offset);
  }

  /** 停止上传，发 finish-task，等 task-finished 收尾。 */
  async finish(timeoutMs: number): Promise<void> {
    this.ready = false;
    // 最后不足 20ms 的尾巴也要发出去，否则会吞掉最后一个字。
    if (this.pending.byteLength > 0) {
      this.socket.sendBinary(this.pending);
      this.pending = new Uint8Array(0);
    }
    this.socket.sendJson(buildFinishTask(this.taskId));
    await withTimeout(
      this.finished.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等百炼语音识别收尾超时。"),
    );
    this.done = true;
  }

  get transcript(): string {
    return this.accumulator.transcript;
  }

  finalizeAll(): void {
    this.accumulator.finalizeAll();
  }

  close(): void {
    this.closedByUser = true;
    this.socket.close();
  }

  /** 用户中止 / 切面试：立即断开，在途 await 以 VoiceCancelled 收尾。 */
  abort(): void {
    this.closedByUser = true;
    this.pending = new Uint8Array(0);
    this.socket.close();
    this.started.reject(new VoiceCancelled());
    this.finished.reject(new VoiceCancelled());
  }

  private handle(raw: string): void {
    const event = parseServerEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "task-started":
        this.started.resolve();
        return;
      case "task-finished":
        this.done = true;
        this.finished.resolve();
        return;
      case "task-failed":
        this.fail(
          new VoiceError("voice_task_failed", `百炼语音识别失败（${event.code}）：${event.message}`),
        );
        return;
      case "result-generated": {
        if (event.sentence === null) return;
        const update = this.accumulator.apply(event.sentence);
        if (update.heartbeat) return;
        this.callbacks.onUpdate(update);
        return;
      }
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.done || this.closedByUser) return;
    this.started.reject(error);
    this.finished.reject(error);
    this.callbacks.onFailure(error);
  }
}
