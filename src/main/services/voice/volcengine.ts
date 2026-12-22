import { randomUUID } from "node:crypto";
import { WebSocket } from "node:http";

import type { ResolvedVoiceModel } from "../../stores/voice";
import {
  VOLC_TTS_FINAL_CLOSED,
  VoiceCancelled,
  VoiceError,
  buildVolcAsrAppend,
  buildVolcAsrClose,
  buildVolcAsrCreate,
  buildVolcAsrUrl,
  buildVolcTtsClose,
  buildVolcTtsInit,
  buildVolcTtsInterrupt,
  buildVolcTtsText,
  buildVolcTtsUrl,
  chunkText,
  parseVolcAsrEvent,
  parseVolcTtsEvent,
} from "./protocol";

/*
 * 火山引擎（豆包语音）的 WebSocket 会话封装。
 *
 * 这里只管「连上 → 发事件 → 收事件」，音频设备 I/O 留在 `index.ts`：合成得到的
 * PCM 通过回调交给 AOQ 外部音频流播放，识别的 PCM 由 AOQ 采集帧回调推给会话。
 * Node 24 自带 WHATWG WebSocket（`node:http` 的同一实现），用非标准 `headers`
 * 初始化项传 `X-Api-Key`，不额外引入 `ws` 依赖。
 */

type Socket = InstanceType<typeof WebSocket>;

const OPEN_TIMEOUT_MS = 15_000;
/** 16k / 单声道 / 16-bit 的 20ms 音频 = 640 字节。 */
const ASR_CHUNK_BYTES = 640;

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

/** 一条最小的 JSON 文本帧 WebSocket：连接、收发、错误统一翻成 `VoiceError`。 */
class VolcSocket {
  private readonly socket: Socket;
  private readonly messages: ((raw: string) => void)[] = [];
  private readonly closes: ((code: number, reason: string) => void)[] = [];
  private readonly errors: ((error: VoiceError) => void)[] = [];
  private opened = false;
  private closed = false;

  constructor(url: string, headers: Record<string, string>) {
    this.socket = new WebSocket(url, { headers });
    this.socket.addEventListener("message", (event) => {
      const raw = readMessageText(event.data);
      if (raw === null) return;
      for (const handler of this.messages) handler(raw);
    });
    this.socket.addEventListener("close", (event) => {
      this.closed = true;
      for (const handler of this.closes) handler(event.code, event.reason);
    });
    this.socket.addEventListener("error", (event) => {
      const error = socketError(event);
      for (const handler of this.errors) handler(error);
    });
  }

  open(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    if (this.opened) return Promise.resolve();
    if (this.closed) {
      return Promise.reject(
        new VoiceError("voice_connect_failed", "火山引擎语音连接已经断开，请重试。"),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new VoiceError("voice_connect_failed", "连接火山引擎语音服务超时（15 秒）。"));
        this.close();
      }, timeoutMs);
      const onOpen = (): void => {
        cleanup();
        this.opened = true;
        resolve();
      };
      const onError = (event: unknown): void => {
        cleanup();
        reject(socketError(event));
      };
      const onClose = (): void => {
        cleanup();
        reject(new VoiceError("voice_connect_failed", "火山引擎语音服务在握手阶段关闭了连接。"));
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        this.socket.removeEventListener("open", onOpen);
        this.socket.removeEventListener("error", onError);
        this.socket.removeEventListener("close", onClose);
      };
      this.socket.addEventListener("open", onOpen);
      this.socket.addEventListener("error", onError);
      this.socket.addEventListener("close", onClose);
    });
  }

  send(event: unknown): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) {
      throw new VoiceError("voice_connect_failed", "火山引擎语音连接还没有就绪。");
    }
    this.socket.send(JSON.stringify(event));
  }

  sendRaw(data: string): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(data);
  }

  onMessage(handler: (raw: string) => void): void {
    this.messages.push(handler);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closes.push(handler);
  }

  onError(handler: (error: VoiceError) => void): void {
    this.errors.push(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      // 已经断开：忽略。
    }
  }
}

function readMessageText(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return null;
}

function socketError(event: unknown): VoiceError {
  const detail =
    typeof (event as { error?: unknown }).error === "object" &&
    (event as { error?: unknown }).error !== null
      ? ((event as { error: Error }).error.message ?? "")
      : typeof (event as { message?: unknown }).message === "string"
        ? (event as { message: string }).message
        : "";
  const message = detail.trim() === "" ? "网络连接失败" : detail.trim();
  if (/\b(401|403)\b|unauthor/i.test(message)) {
    return new VoiceError(
      "voice_auth_failed",
      "火山引擎拒绝了这组 API Key：去控制台确认 Key 属于语音服务，并且已经开通豆包语音模型。",
    );
  }
  return new VoiceError(
    "voice_connect_failed",
    `连不上火山引擎语音服务（${message}）：检查网络、API Key 与语音模型开通情况。`,
  );
}

// —— 语音合成 ——

export interface VolcTtsCallbacks {
  /** 一段 PCM（24kHz / 单声道 / 16-bit）音频。 */
  onAudio: (pcm: Uint8Array) => void;
  /** 连接或会话失败（用于把状态推到界面）。 */
  onFailure: (error: VoiceError) => void;
}

export class VolcTtsSession {
  private readonly socket: VolcSocket;
  private readonly ready = deferred<void>();
  private readonly final = deferred<void>();
  private readonly callbacks: VolcTtsCallbacks;
  private finished = false;
  private closedByUser = false;

  constructor(target: ResolvedVoiceModel, callbacks: VolcTtsCallbacks) {
    this.callbacks = callbacks;
    this.socket = new VolcSocket(buildVolcTtsUrl(target.endpoint, target.voice), {
      "X-Api-Key": target.apiKey,
      "X-Request-Id": randomUUID(),
    });
    this.socket.onMessage((raw) => this.handle(raw));
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.finished) return;
      const detail =
        reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `火山引擎语音合成断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.finished) return;
      this.fail(error);
    });
  }

  connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    return this.socket.open(timeoutMs);
  }

  /** 发送 init 并等服务端 ready。 */
  async start(model: string, timeoutMs: number, speed?: number): Promise<void> {
    this.socket.send(buildVolcTtsInit(model, speed));
    await withTimeout(
      this.ready.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "火山引擎语音合成迟迟没有就绪（等 ready 超时）。"),
    );
  }

  sendText(text: string): void {
    for (const chunk of chunkText(text)) {
      if (chunk === "") continue;
      this.socket.send(buildVolcTtsText(chunk));
    }
  }

  /** 发送 close，等 `final(reason=CLOSED)` 表示所有音频已返回。 */
  async finish(timeoutMs: number): Promise<void> {
    this.socket.send(buildVolcTtsClose());
    await withTimeout(
      this.final.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等火山引擎语音合成结束超时。"),
    );
  }

  /** 用户点停止：打断 + 关连接；在途 await 以 VoiceCancelled 收尾。 */
  interrupt(): void {
    this.closedByUser = true;
    try {
      this.socket.send(buildVolcTtsInterrupt());
    } catch {
      // 已经断开：忽略。
    }
    this.socket.close();
    this.ready.reject(new VoiceCancelled());
    this.final.reject(new VoiceCancelled());
  }

  close(): void {
    this.closedByUser = true;
    this.socket.close();
  }

  private handle(raw: string): void {
    const event = parseVolcTtsEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "ready":
        this.ready.resolve();
        return;
      case "audio": {
        if (event.audio === "") return;
        const pcm = Buffer.from(event.audio, "base64");
        if (pcm.length === 0) return;
        this.callbacks.onAudio(pcm);
        return;
      }
      case "final":
        if (event.reason === VOLC_TTS_FINAL_CLOSED || event.isFinal) {
          this.finished = true;
          this.final.resolve();
        }
        return;
      case "error":
        this.fail(
          new VoiceError("voice_task_failed", `火山引擎语音合成失败（${event.code}）：${event.message}`),
        );
        return;
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.finished || this.closedByUser) return;
    this.ready.reject(error);
    this.final.reject(error);
    this.callbacks.onFailure(error);
  }
}

// —— 语音识别 ——

export interface VolcAsrCallbacks {
  onPartial: (itemId: string, text: string) => void;
  onCompleted: (itemId: string, text: string) => void;
  onFailure: (error: VoiceError) => void;
}

export class VolcAsrSession {
  private readonly socket: VolcSocket;
  private readonly created = deferred<void>();
  private readonly closed = deferred<void>();
  private readonly callbacks: VolcAsrCallbacks;
  private started = false;
  private finished = false;
  private closedByUser = false;
  /** 聚合到 20ms（16k / 单声道 / 16-bit = 640 字节）再发，避免每秒 100 个小包。 */
  private pending = new Uint8Array(0);

  constructor(target: ResolvedVoiceModel, callbacks: VolcAsrCallbacks) {
    this.callbacks = callbacks;
    this.socket = new VolcSocket(buildVolcAsrUrl(target.endpoint), {
      "X-Api-Key": target.apiKey,
    });
    this.socket.onMessage((raw) => this.handle(raw));
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.finished) return;
      const detail = reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `火山引擎语音识别断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.finished) return;
      this.fail(error);
    });
  }

  connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    return this.socket.open(timeoutMs);
  }

  /** 发送 session.create 并等 session.created；之后才能上传音频。 */
  async start(model: string, timeoutMs: number): Promise<void> {
    this.socket.send(buildVolcAsrCreate({ model, eventId: randomUUID() }));
    await withTimeout(
      this.created.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "火山引擎语音识别会话没有创建成功（等 session.created 超时）。"),
    );
    this.started = true;
  }

  append(pcm: Uint8Array): void {
    if (!this.started || this.finished) return;
    const merged = new Uint8Array(this.pending.byteLength + pcm.byteLength);
    merged.set(this.pending, 0);
    merged.set(pcm, this.pending.byteLength);
    let offset = 0;
    while (merged.byteLength - offset >= ASR_CHUNK_BYTES) {
      this.sendPcm(merged.subarray(offset, offset + ASR_CHUNK_BYTES));
      offset += ASR_CHUNK_BYTES;
    }
    this.pending = merged.slice(offset);
  }

  /** 停止上传音频，发 session.close，等 session.closed 收尾。 */
  async finish(timeoutMs: number): Promise<void> {
    this.started = false;
    // 最后不足 20ms 的尾巴也要发出去，否则会吞掉最后一个字。
    if (this.pending.byteLength > 0) {
      this.sendPcm(this.pending);
      this.pending = new Uint8Array(0);
    }
    this.socket.send(buildVolcAsrClose(randomUUID()));
    await withTimeout(
      this.closed.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等火山引擎语音识别收尾超时。"),
    );
    this.finished = true;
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
    this.created.reject(new VoiceCancelled());
    this.closed.reject(new VoiceCancelled());
  }

  private sendPcm(pcm: Uint8Array): void {
    try {
      this.socket.send(
        buildVolcAsrAppend(Buffer.from(pcm).toString("base64"), randomUUID()),
      );
    } catch {
      // 已经断开：下一轮会显式报错，这里不重复刷状态。
    }
  }

  private handle(raw: string): void {
    const event = parseVolcAsrEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "session.created":
        this.created.resolve();
        return;
      case "partial":
        this.callbacks.onPartial(event.itemId, event.text);
        return;
      case "completed":
        this.callbacks.onCompleted(event.itemId, event.text);
        return;
      case "session.closed":
        this.finished = true;
        this.closed.resolve();
        return;
      case "session.failed":
        this.fail(
          new VoiceError(
            "voice_task_failed",
            `火山引擎语音识别失败（${event.code}）：${event.message}`,
          ),
        );
        return;
      case "error":
        // 文档：error 表示本次请求被拒绝，会话仍可继续；真正致命的是 session.failed。
        return;
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.finished || this.closedByUser) return;
    this.created.reject(error);
    this.closed.reject(error);
    this.callbacks.onFailure(error);
  }
}
