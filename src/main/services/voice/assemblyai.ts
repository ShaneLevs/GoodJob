import { WebSocket } from "node:http";

import type { ResolvedVoiceModel } from "../../stores/voice";
import { VoiceCancelled, VoiceError } from "./protocol";

/*
 * AssemblyAI 实时语音（STT / TTS）的 WebSocket 会话封装。
 *
 * 两条协议都是「纯 JSON 文本帧 + 音频」：
 * - 实时识别：wss://streaming.assemblyai.com/v3/ws（JSON Realtime 事件：Begin / Turn /
 *   Termination / Error），上行音频用二进制帧（16k 单声道 16-bit PCM）。
 * - 语音合成：wss://tts.us.assemblyai.com/v1/ws（Generate / Flush / Terminate；
 *   服务端回 Begin / Audio(Base64 PCM) / FlushDone / Termination / Error）。
 *
 * 鉴权统一放 Authorization 请求头（原始 API Key，不加 Bearer）。音频设备 I/O 仍由
 * index.ts 复用 AOQ 引擎：TTS 推外部音频流播放，ASR 从采集帧观察者取 PCM。
 */

type Socket = InstanceType<typeof WebSocket>;

const OPEN_TIMEOUT_MS = 15_000;
/** 16k / 单声道 / 16-bit 的 50ms 音频 = 1600 字节（文档推荐 50-100ms 一包）。 */
const ASR_CHUNK_BYTES = 1600;
/** 不足 20ms 的尾包补静音到 20ms 再发（协议要求每包 20-1000ms）。 */
const ASR_MIN_CHUNK_BYTES = 640;

export const AAI_AUDIO = {
  ttsSampleRate: 24000,
  asrSampleRate: 16000,
  channels: 1,
} as const;

export function buildAaiAsrUrl(model: string): string {
  const id = model.trim();
  if (id === "") throw new VoiceError("voice_not_configured", "语音识别模型还没有填模型名称。");
  const params = new URLSearchParams({
    speech_model: id,
    encoding: "pcm_s16le",
    sample_rate: String(AAI_AUDIO.asrSampleRate),
    mode: "balanced",
  });
  return `wss://streaming.assemblyai.com/v3/ws?${params.toString()}`;
}

export function buildAaiTtsUrl(voiceId: string, model: string): string {
  const voice = voiceId.trim();
  const id = model.trim();
  if (id === "") throw new VoiceError("voice_not_configured", "语音合成模型还没有填模型名称。");
  const params = new URLSearchParams({
    model_id: id,
    sample_rate: String(AAI_AUDIO.ttsSampleRate),
    encoding: "pcm_s16le",
    word_boundaries: "false",
  });
  // 不传 language：留空时服务端按音色本身的录制语言朗读；中文默认音色即中文。
  if (voice !== "") params.set("voice_id", voice);
  return `wss://tts.us.assemblyai.com/v1/ws?${params.toString()}`;
}

// —— 事件解析 ——

export interface AaiAsrTurnEvent {
  type: "turn";
  turnOrder: number;
  transcript: string;
  endOfTurn: boolean;
}

export type AaiAsrEvent =
  | { type: "begin"; sessionId: string }
  | { type: "speech-started" }
  | AaiAsrTurnEvent
  | { type: "termination" }
  | { type: "heartbeat" }
  | { type: "error"; code: string; message: string }
  | { type: "unknown"; event: string };

export function parseAaiAsrEvent(raw: string): AaiAsrEvent | null {
  const parsed = readJsonObject(raw);
  if (parsed === null) return null;
  const event = str(parsed.type);
  switch (event) {
    case "Begin":
      return { type: "begin", sessionId: str(parsed.id) };
    case "SpeechStarted":
      return { type: "speech-started" };
    case "Turn":
      return {
        type: "turn",
        turnOrder: Number(parsed.turn_order),
        transcript: str(parsed.transcript),
        endOfTurn: parsed.end_of_turn === true,
      };
    case "Termination":
      return { type: "termination" };
    case "Heartbeat":
      return { type: "heartbeat" };
    case "Error":
      return {
        type: "error",
        code: String(parsed.error_code ?? ""),
        message: str(parsed.error) || str(parsed.message),
      };
    default:
      return { type: "unknown", event };
  }
}

export interface AaiTtsBeginEvent {
  type: "begin";
  sessionId: string;
}

export type AaiTtsEvent =
  | AaiTtsBeginEvent
  | { type: "audio"; audio: string; flushId: number }
  | { type: "flush-done"; flushId: number; audioDurationMs: number }
  | { type: "cancelled" }
  | { type: "termination" }
  | { type: "error"; code: string; message: string; errorType: string }
  | { type: "unknown"; event: string };

export function parseAaiTtsEvent(raw: string): AaiTtsEvent | null {
  const parsed = readJsonObject(raw);
  if (parsed === null) return null;
  const event = str(parsed.type);
  switch (event) {
    case "Begin":
      return { type: "begin", sessionId: str(parsed.id) };
    case "Audio":
      return { type: "audio", audio: str(parsed.audio), flushId: Number(parsed.flush_id) };
    case "FlushDone":
      return {
        type: "flush-done",
        flushId: Number(parsed.flush_id),
        audioDurationMs: Number(parsed.audio_duration_ms),
      };
    case "Cancelled":
      return { type: "cancelled" };
    case "Termination":
      return { type: "termination" };
    case "Error":
      return {
        type: "error",
        code: String(parsed.error_code ?? ""),
        message: str(parsed.error) || str(parsed.message),
        errorType: str(parsed.error_type),
      };
    default:
      return { type: "unknown", event };
  }
}

// —— 识别结果聚合 ——

export interface AaiTranscriptUpdate {
  interim: string;
  transcript: string;
  final: boolean;
}

/**
 * AssemblyAI 按 `turn_order` 输出每一句：同一句的 partial 覆盖前一次文本，
 * `end_of_turn=true` 定稿；最终文本按句序拼接。事件本身已经带完整句子，不需要
 * 像百炼那样按 sentence_id 拼中间态。
 */
export class AaiAsrAccumulator {
  private readonly turns = new Map<number, { text: string; final: boolean }>();

  apply(turnOrder: number, text: string, endOfTurn: boolean): AaiTranscriptUpdate {
    const id = Number.isFinite(turnOrder) ? Math.round(turnOrder) : 0;
    const existing = this.turns.get(id);
    // 已定稿的句子不再被后续事件改写。
    if (existing?.final === true) return this.snapshot(false);
    this.turns.set(id, { text: text.trim(), final: endOfTurn });
    return this.snapshot(endOfTurn);
  }

  get transcript(): string {
    return this.snapshot(false).transcript;
  }

  finalizeAll(): void {
    for (const [id, turn] of this.turns) {
      if (!turn.final) this.turns.set(id, { ...turn, final: true });
    }
  }

  reset(): void {
    this.turns.clear();
  }

  private snapshot(final: boolean): AaiTranscriptUpdate {
    const ordered = [...this.turns.entries()].sort((a, b) => a[0] - b[0]);
    const all: string[] = [];
    const finals: string[] = [];
    for (const [, turn] of ordered) {
      if (turn.text === "") continue;
      all.push(turn.text);
      if (turn.final) finals.push(turn.text);
    }
    return { interim: joinParts(all), transcript: joinParts(finals), final };
  }
}

/** 按句拼接：英文句间补空格，中文直接相连。 */
function joinParts(parts: string[]): string {
  let out = "";
  for (const part of parts) {
    if (part === "") continue;
    if (out === "") {
      out = part;
      continue;
    }
    const last = out[out.length - 1] ?? "";
    const first = part[0] ?? "";
    const needsSpace =
      !/\s/.test(last) && /[A-Za-z0-9]/.test(first) && !/[\u3000-\u9fff]/.test(last);
    out += needsSpace ? ` ${part}` : part;
  }
  return out;
}

// —— WebSocket 会话 ——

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

class AaiSocket {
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
        new VoiceError("voice_connect_failed", "AssemblyAI 语音连接已经断开，请重试。"),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new VoiceError("voice_connect_failed", "连接 AssemblyAI 语音服务超时（15 秒）。"));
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
        reject(new VoiceError("voice_connect_failed", "AssemblyAI 语音服务在握手阶段关闭了连接。"));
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

  sendJson(event: unknown): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) {
      throw new VoiceError("voice_connect_failed", "AssemblyAI 语音连接还没有就绪。");
    }
    this.socket.send(JSON.stringify(event));
  }

  sendBinary(data: Uint8Array): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(data);
    } catch {
      // 连接刚断开时忽略：由 close / error 回调统一收尾。
    }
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
      "AssemblyAI 拒绝了这组 API Key：去控制台确认 Key 属于当前账号。",
    );
  }
  return new VoiceError(
    "voice_connect_failed",
    `连不上 AssemblyAI 语音服务（${message}）：检查网络与 API Key。`,
  );
}

function aaiServerError(code: string, message: string, label: string): VoiceError {
  const detail = message.trim() === "" ? `${label}失败。` : message.trim();
  if (code === "1008" || code === "401" || code === "403") {
    return new VoiceError(
      "voice_auth_failed",
      `AssemblyAI 拒绝了这组 API Key：${detail}去设置里检查语音模型。`,
    );
  }
  return new VoiceError("voice_task_failed", `AssemblyAI ${label}失败（${code}）：${detail}`);
}

// —— 语音识别（实时流式）——

export interface AaiAsrCallbacks {
  onTurn: (turnOrder: number, text: string, endOfTurn: boolean) => void;
  onFailure: (error: VoiceError) => void;
}

export class AaiAsrSession {
  private readonly socket: AaiSocket;
  private readonly began = deferred<void>();
  private readonly terminated = deferred<void>();
  private readonly callbacks: AaiAsrCallbacks;
  private started = false;
  private finished = false;
  private closedByUser = false;
  private pending = new Uint8Array(0);

  constructor(target: ResolvedVoiceModel, callbacks: AaiAsrCallbacks) {
    this.callbacks = callbacks;
    this.socket = new AaiSocket(buildAaiAsrUrl(target.model), {
      Authorization: target.apiKey,
    });
    this.socket.onMessage((raw) => this.handle(raw));
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.finished) return;
      const detail =
        reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `AssemblyAI 语音识别断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.finished) return;
      this.fail(error);
    });
  }

  /** 建立连接并等 Begin：之后才能上传音频。 */
  async connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    await this.socket.open(timeoutMs);
    await withTimeout(
      this.began.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "AssemblyAI 语音识别会话没有就绪（等 Begin 超时）。"),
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
      this.socket.sendBinary(merged.subarray(offset, offset + ASR_CHUNK_BYTES));
      offset += ASR_CHUNK_BYTES;
    }
    this.pending = merged.slice(offset);
  }

  /** 停止上传，发送 Terminate 并等 Termination（最后半句随它一起回来）。 */
  async finish(timeoutMs: number): Promise<void> {
    this.started = false;
    if (this.pending.byteLength > 0) {
      let tail = this.pending;
      if (tail.byteLength < ASR_MIN_CHUNK_BYTES) {
        const padded = new Uint8Array(ASR_MIN_CHUNK_BYTES);
        padded.set(tail, 0);
        tail = padded;
      }
      this.socket.sendBinary(tail);
      this.pending = new Uint8Array(0);
    }
    this.socket.sendJson({ type: "Terminate" });
    await withTimeout(
      this.terminated.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等 AssemblyAI 语音识别收尾超时。"),
    );
    this.finished = true;
  }

  close(): void {
    this.closedByUser = true;
    this.socket.close();
  }

  abort(): void {
    this.closedByUser = true;
    this.pending = new Uint8Array(0);
    this.socket.close();
    this.began.reject(new VoiceCancelled());
    this.terminated.reject(new VoiceCancelled());
  }

  private handle(raw: string): void {
    const event = parseAaiAsrEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "begin":
        this.began.resolve();
        return;
      case "turn":
        this.callbacks.onTurn(event.turnOrder, event.transcript, event.endOfTurn);
        return;
      case "termination":
        this.finished = true;
        this.terminated.resolve();
        return;
      case "error":
        this.fail(aaiServerError(event.code, event.message, "语音识别"));
        return;
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.finished || this.closedByUser) return;
    this.began.reject(error);
    this.terminated.reject(error);
    this.callbacks.onFailure(error);
  }
}

// —— 语音合成（流式）——

export interface AaiTtsCallbacks {
  /** 一段 PCM（24kHz / 单声道 / 16-bit little-endian）。 */
  onAudio: (pcm: Uint8Array) => void;
  onFailure: (error: VoiceError) => void;
}

export class AaiTtsSession {
  private readonly socket: AaiSocket;
  private readonly began = deferred<void>();
  private readonly flushed = deferred<void>();
  private readonly terminated = deferred<void>();
  private readonly callbacks: AaiTtsCallbacks;
  private finished = false;
  private closedByUser = false;

  constructor(target: ResolvedVoiceModel, callbacks: AaiTtsCallbacks) {
    this.callbacks = callbacks;
    this.socket = new AaiSocket(buildAaiTtsUrl(target.voice, target.model), {
      Authorization: target.apiKey,
    });
    this.socket.onMessage((raw) => this.handle(raw));
    this.socket.onClose((code, reason) => {
      if (this.closedByUser || this.finished) return;
      const detail =
        reason.trim() === "" ? `连接已关闭（${code === 0 ? "未知" : code}）` : reason.trim();
      this.fail(new VoiceError("voice_connect_failed", `AssemblyAI 语音合成断开：${detail}`));
    });
    this.socket.onError((error) => {
      if (this.closedByUser || this.finished) return;
      this.fail(error);
    });
  }

  /** 建连并等 Begin（服务端此时已经校验 Key、模型、音色）。 */
  async connect(timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    await this.socket.open(timeoutMs);
    await withTimeout(
      this.began.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "AssemblyAI 语音合成会话没有就绪（等 Begin 超时）。"),
    );
  }

  /** 发送整段文本 → Flush → 等 FlushDone → Terminate → 等 Termination。 */
  async speak(text: string, timeoutMs: number): Promise<void> {
    for (const chunk of splitGenerateText(text)) {
      if (chunk === "") continue;
      this.socket.sendJson({ type: "Generate", text: chunk });
    }
    this.socket.sendJson({ type: "Flush" });
    await withTimeout(
      this.flushed.promise,
      timeoutMs,
      new VoiceError("voice_timeout", "等 AssemblyAI 语音合成结束超时。"),
    );
    this.socket.sendJson({ type: "Terminate" });
    await withTimeout(
      this.terminated.promise,
      10_000,
      new VoiceError("voice_timeout", "等 AssemblyAI 语音合成收尾超时。"),
    );
    this.finished = true;
  }

  interrupt(): void {
    this.closedByUser = true;
    try {
      this.socket.sendJson({ type: "Cancel" });
    } catch {
      // 已经断开：忽略。
    }
    this.socket.close();
    this.began.reject(new VoiceCancelled());
    this.flushed.reject(new VoiceCancelled());
    this.terminated.reject(new VoiceCancelled());
  }

  close(): void {
    this.closedByUser = true;
    this.socket.close();
  }

  private handle(raw: string): void {
    const event = parseAaiTtsEvent(raw);
    if (event === null) return;
    switch (event.type) {
      case "begin":
        this.began.resolve();
        return;
      case "audio": {
        if (event.audio === "") return;
        const pcm = Buffer.from(event.audio, "base64");
        if (pcm.length === 0) return;
        this.callbacks.onAudio(pcm);
        return;
      }
      case "flush-done":
        this.flushed.resolve();
        return;
      case "termination":
        this.finished = true;
        this.terminated.resolve();
        return;
      case "error":
        this.fail(aaiServerError(event.code, event.message, "语音合成"));
        return;
      default:
        return;
    }
  }

  private fail(error: VoiceError): void {
    if (this.finished || this.closedByUser) return;
    this.began.reject(error);
    this.flushed.reject(error);
    this.terminated.reject(error);
    this.callbacks.onFailure(error);
  }
}

/**
 * Generate 单帧最多 2000 字符，连续 Generate 的文本按原样拼接（不补分隔符）。
 * 在句末标点 / 空格处切，并在英文单词边界补回空格；中文直接相连。
 */
function splitGenerateText(text: string, maxChars = 1900): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized === "") return [];
  if (normalized.length <= maxChars) return [normalized];
  const chunks: string[] = [];
  let rest = normalized;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    let cut = Math.max(
      window.lastIndexOf("。"),
      window.lastIndexOf("！"),
      window.lastIndexOf("？"),
      window.lastIndexOf("；"),
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
      window.lastIndexOf("; "),
      window.lastIndexOf(" "),
    );
    if (cut < Math.floor(maxChars * 0.5)) cut = maxChars - 1;
    else if (cut < window.length - 1) cut += 1;
    let piece = rest.slice(0, cut).trim();
    const next = rest.slice(cut).trimStart();
    if (piece !== "" && next !== "" && /^[A-Za-z0-9]/.test(next)) piece += " ";
    if (piece !== "") chunks.push(piece);
    rest = next;
  }
  if (rest !== "") chunks.push(rest);
  return chunks;
}

function readJsonObject(raw: string): Record<string, unknown> | null {
  if (raw.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
