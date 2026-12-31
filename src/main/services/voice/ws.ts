import { WebSocket } from "node:http";

import { VoiceError } from "./protocol";

/*
 * 官方 WebSocket 语音接口的最小封装（火山引擎 / 百炼共用）。
 *
 * Node 24 自带 WHATWG WebSocket（`node:http` 的同一实现）：非标准 `headers`
 * 初始化项用来传鉴权头，不额外引入 `ws` 依赖。只处理连接、收发（JSON 文本 +
 * 二进制音频）和错误归一化；具体协议在 `volcengine.ts` / `bailian-ws.ts`。
 */

export interface VoiceSocketOptions {
  url: string;
  headers: Record<string, string>;
  /** 错误文案里的服务名，例如「火山引擎」「百炼」。 */
  service: string;
  /** 握手失败时给的鉴权提示（可选，拼进错误里）。 */
  authHint?: string;
}

export type VoiceSocketMessage =
  | { kind: "text"; text: string }
  | { kind: "binary"; data: Uint8Array };

export class VoiceSocket {
  private readonly options: VoiceSocketOptions;
  private readonly socket: InstanceType<typeof WebSocket>;
  private readonly messageHandlers: ((message: VoiceSocketMessage) => void)[] = [];
  private readonly closeHandlers: ((code: number, reason: string) => void)[] = [];
  private readonly errorHandlers: ((error: VoiceError) => void)[] = [];
  private opened = false;
  private closed = false;

  constructor(options: VoiceSocketOptions) {
    this.options = options;
    this.socket = new WebSocket(options.url, { headers: options.headers });
    // 服务端音频是二进制帧：统一按 ArrayBuffer 收，再包成 Uint8Array。
    this.socket.binaryType = "arraybuffer";
    this.socket.addEventListener("message", (event) => {
      const message = readMessage(event.data);
      if (message === null) return;
      for (const handler of this.messageHandlers) handler(message);
    });
    this.socket.addEventListener("close", (event) => {
      this.closed = true;
      for (const handler of this.closeHandlers) handler(event.code, event.reason);
    });
    this.socket.addEventListener("error", (event) => {
      const error = this.socketError(event);
      for (const handler of this.errorHandlers) handler(error);
    });
  }

  open(timeoutMs: number): Promise<void> {
    if (this.opened) return Promise.resolve();
    if (this.closed) {
      return Promise.reject(
        new VoiceError(
          "voice_connect_failed",
          `${this.options.service}语音连接已经断开，请重试。`,
        ),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new VoiceError(
            "voice_connect_failed",
            `连接${this.options.service}语音服务超时（${Math.round(timeoutMs / 1000)} 秒）。`,
          ),
        );
        this.close();
      }, timeoutMs);
      const onOpen = (): void => {
        cleanup();
        this.opened = true;
        resolve();
      };
      const onError = (event: unknown): void => {
        cleanup();
        reject(this.socketError(event));
      };
      const onClose = (): void => {
        cleanup();
        reject(
          new VoiceError(
            "voice_connect_failed",
            `${this.options.service}语音服务在握手阶段关闭了连接。`,
          ),
        );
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

  sendText(text: string): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) {
      throw new VoiceError(
        "voice_connect_failed",
        `${this.options.service}语音连接还没有就绪。`,
      );
    }
    this.socket.send(text);
  }

  sendJson(event: unknown): void {
    this.sendText(JSON.stringify(event));
  }

  sendBinary(data: Uint8Array): void {
    if (!this.opened || this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(data);
  }

  onMessage(handler: (message: VoiceSocketMessage) => void): void {
    this.messageHandlers.push(handler);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closeHandlers.push(handler);
  }

  onError(handler: (error: VoiceError) => void): void {
    this.errorHandlers.push(handler);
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

  private socketError(event: unknown): VoiceError {
    const detail = socketErrorMessage(event);
    const service = this.options.service;
    if (/\b(401|403)\b|unauthor/i.test(detail)) {
      return new VoiceError(
        "voice_auth_failed",
        `${service}拒绝了这组 API Key${this.options.authHint === undefined ? "" : `：${this.options.authHint}`}`,
      );
    }
    return new VoiceError(
      "voice_connect_failed",
      `连不上${service}语音服务（${detail}）：检查网络、API Key 与接入配置。`,
    );
  }
}

function readMessage(data: unknown): VoiceSocketMessage | null {
  if (typeof data === "string") return { kind: "text", text: data };
  if (data instanceof ArrayBuffer) return { kind: "binary", data: new Uint8Array(data) };
  if (ArrayBuffer.isView(data)) {
    return { kind: "binary", data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  }
  if (Buffer.isBuffer(data)) {
    return { kind: "binary", data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  }
  return null;
}

function socketErrorMessage(event: unknown): string {
  const detail =
    typeof (event as { error?: unknown }).error === "object" &&
    (event as { error?: unknown }).error !== null
      ? ((event as { error: Error }).error.message ?? "")
      : typeof (event as { message?: unknown }).message === "string"
        ? (event as { message: string }).message
        : "";
  const message = detail.trim();
  return message === "" ? "网络连接失败" : message;
}
