import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";

/*
 * 系统音频 helper（`resources/bin/system-audio-tap`）的子进程封装。
 *
 * 契约见 `native/system-audio/main.swift`：stdout 是 16k / s16le / 单声道 PCM，
 * stderr 每行一条 JSON，`{"event":"started"}` 表示采集真正跑起来了。
 */

export interface AudioHelperHandlers {
  onPcm: (chunk: Uint8Array) => void;
  /** 采集开始后进程意外退出（正常 stop() 不会触发）。 */
  onExit: (info: { code: number | null; signal: string | null; reason: string }) => void;
}

export interface AudioHelper {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  /** 同步强杀（应用退出 / dispose 时用）。 */
  kill: () => void;
}

const START_TIMEOUT_MS = 4000;
const STOP_GRACE_MS = 1200;

export function spawnAudioHelper(binaryPath: string, handlers: AudioHelperHandlers): AudioHelper {
  let child: ChildProcess | null = null;
  let started = false;
  let stopping = false;
  let exited = false;
  let fatal: string | null = null;
  let exitResolve: (() => void) | null = null;
  let startResolve: (() => void) | null = null;
  let startReject: ((error: Error) => void) | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStartTimer = (): void => {
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
  };

  const failStart = (message: string): void => {
    if (started) return;
    clearStartTimer();
    startReject?.(new Error(message));
    startReject = null;
    startResolve = null;
  };

  return {
    start(): Promise<void> {
      if (!fs.existsSync(binaryPath)) {
        return Promise.reject(
          new Error(
            `缺少系统音频采集组件（${binaryPath}）：开发时先运行 scripts/build-system-audio.sh 编译 helper。`,
          ),
        );
      }
      return new Promise<void>((resolve, reject) => {
        startResolve = resolve;
        startReject = reject;
        startTimer = setTimeout(() => {
          failStart("系统音频采集启动超时（4 秒）：检查「音频录制」权限后再试。");
          try {
            child?.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, START_TIMEOUT_MS);

        try {
          child = spawn(binaryPath, [], { stdio: ["ignore", "pipe", "pipe"] });
        } catch (cause) {
          failStart(cause instanceof Error ? cause.message : String(cause));
          return;
        }

        let stderrBuffer = "";
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
          stderrBuffer += chunk;
          const lines = stderrBuffer.split("\n");
          stderrBuffer = lines.pop() ?? "";
          for (const raw of lines) {
            const line = raw.trim();
            if (line === "") continue;
            let event: Record<string, unknown> | null = null;
            try {
              const parsed: unknown = JSON.parse(line);
              if (typeof parsed === "object" && parsed !== null) {
                event = parsed as Record<string, unknown>;
              }
            } catch {
              // 非 JSON 行只在日志里留个底，不影响契约。
            }
            if (event === null) {
              continue;
            }
            const name = typeof event.event === "string" ? event.event : "";
            if (name === "started") {
              started = true;
              clearStartTimer();
              startResolve?.();
              startResolve = null;
              startReject = null;
              continue;
            }
            if (name === "fatal") {
              const message =
                typeof event.message === "string" && event.message.trim() !== ""
                  ? event.message.trim()
                  : "系统音频采集启动失败。";
              const detail =
                typeof event.status === "number"
                  ? `（错误码 ${event.status}${typeof event.fourCC === "string" ? ` / ${event.fourCC}` : ""}）`
                  : "";
              fatal = `${message}${detail}`;
              failStart(fatal);
            }
          }
        });

        child.stdout?.on("data", (chunk: Buffer) => {
          if (!started || stopping) return;
          if (chunk.byteLength > 0) handlers.onPcm(chunk);
        });

        child.on("error", (error) => {
          fatal = fatal ?? `系统音频采集进程无法启动：${error.message}`;
          failStart(fatal);
        });

        child.on("exit", (code, signal) => {
          exited = true;
          clearStartTimer();
          startReject?.(new Error(fatal ?? `系统音频采集进程提前退出（code=${code ?? "null"}）。`));
          startReject = null;
          startResolve = null;
          if (started && !stopping) {
            handlers.onExit({
              code,
              signal,
              reason: fatal ?? `系统音频采集进程意外退出（code=${code ?? "null"}）。`,
            });
          }
          exitResolve?.();
          exitResolve = null;
        });
      });
    },

    async stop(): Promise<void> {
      stopping = true;
      const proc = child;
      if (proc === null || exited) return;
      const exitedPromise = new Promise<void>((resolve) => {
        exitResolve = resolve;
      });
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, STOP_GRACE_MS);
      await exitedPromise;
      clearTimeout(timer);
    },

    kill(): void {
      stopping = true;
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
    },
  };
}
