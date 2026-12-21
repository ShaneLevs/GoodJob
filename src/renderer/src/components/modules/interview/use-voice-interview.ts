import { useCallback, useEffect, useRef, useState } from "react";

import type { ChatStatus, UIMessage } from "ai";

import type { ReasoningEffort, UploadedFileMeta, VoiceState } from "@shared/types";
import { createIdleVoiceState } from "@shared/types";

import { ipcErrorMessage } from "@/lib/utils";

/**
 * 语音面试的渲染层编排：只负责「什么时候朗读 / 什么时候开麦」和把定稿文本
 * 交回 `useChat`，音频通路全在 main。
 *
 * 一轮的节奏：
 * 面试官回复完成（status = ready）→ speak（朗读）→ 播放排空后自动 startListening
 * → 用户点「完成回答」→ stopListening 拿到定稿文本 → chat.send 走原来的
 * `interview:<id>` 会话与轮次工具。
 *
 * 只在这场面试的模式是 voice 且还没结束时启用；停用 / 卸载 / 结束都会 stopAll，
 * 保证麦克风与 AOQ 连接不残留。
 */
export function useVoiceInterview({
  enabled,
  interviewRunning,
  pageActive,
  messages,
  status,
  send,
  canAutoListen,
}: {
  enabled: boolean;
  interviewRunning: boolean;
  /** 这个模块页当前是否可见（切模块只加 invisible，不会卸载）。 */
  pageActive: boolean;
  messages: UIMessage[];
  status: ChatStatus;
  send: (text: string, uploads: UploadedFileMeta[], effort?: ReasoningEffort) => void;
  /** 朗读结束后是否能自动开麦：输入框里已有手打草稿时返回 false，草稿优先。 */
  canAutoListen?: () => boolean;
}): {
  state: VoiceState;
  notice: string | null;
  /** 最近一次失败是「语音模型没配好」：状态条上要直接给「去设置」。 */
  needsSettings: boolean;
  /**
   * 实时音频电平 getter（0–1；null = 当前还没收到真实电平，让状态球用内置节奏）。
   * 用 getter 让 Signal Orb 每帧直接读取，不因电平推送触发 React 重渲染。
   */
  level: () => number | null;
  startListening: () => void;
  /** 完成回答；baseDraft 是聆听前输入框已有的草稿，会与识别文本空行拼接。 */
  finishAnswer: (baseDraft?: string, onSent?: () => void) => void;
  stopSpeaking: () => void;
  stopAll: () => void;
  /** 用户点进输入框或直接打字：立刻停麦，把实时转写原样留给输入框当草稿。 */
  takeOver: () => void;
} {
  const [state, setState] = useState<VoiceState>(createIdleVoiceState);
  const [notice, setNotice] = useState<string | null>(null);
  const [needsSettings, setNeedsSettings] = useState(false);
  /** 实时电平：null 表示还没收到真实电平（回退到状态球内置节奏）。 */
  const levelRef = useRef<number | null>(null);
  const phaseRef = useRef<VoiceState["phase"]>("idle");
  phaseRef.current = state.phase;

  const aliveRef = useRef(true);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const runningRef = useRef(interviewRunning);
  runningRef.current = interviewRunning;
  const pageActiveRef = useRef(pageActive);
  pageActiveRef.current = pageActive;
  /**
   * 已经朗读过的助手消息 id（同一条只读一次）。初值取挂载时最后一条助手消息：
   * 切回一场进行中的面试时，不把历史里最后那段提问再念一遍。
   */
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const spokenRef = useRef<string | null>(lastAssistant?.id ?? null);
  /** 每次 stopAll / 卸载递增：作废在途的「朗读完自动开麦」。 */
  const generationRef = useRef(0);
  const sendRef = useRef(send);
  sendRef.current = send;
  const canAutoListenRef = useRef(canAutoListen);
  canAutoListenRef.current = canAutoListen;
  const statusRef = useRef(status);
  statusRef.current = status;
  /** 收尾请求在途：挡住重复点「完成回答」导致同一段话发两次。 */
  const finishingRef = useRef(false);
  /** 接管打字后忽略在途的聆听 / 收尾转写事件，直到主进程推回 idle。 */
  const ignoreCaptureEventsRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    const unsubscribe = window.goodjob.voice.onState((next) => {
      if (!aliveRef.current) return;
      if (next.phase !== phaseRef.current) levelRef.current = null;
      if (ignoreCaptureEventsRef.current) {
        if (next.phase === "listening" || next.phase === "recognizing") return;
        ignoreCaptureEventsRef.current = false;
      }
      setState(next);
    });
    const unsubscribeLevel = window.goodjob.voice.onLevel((next) => {
      if (!aliveRef.current) return;
      levelRef.current =
        typeof next === "number" && Number.isFinite(next) ? Math.max(0, Math.min(1, next)) : 0;
    });
    void window.goodjob.voice.getState().then((snapshot) => {
      if (aliveRef.current) setState(snapshot);
    });
    return () => {
      aliveRef.current = false;
      unsubscribe();
      unsubscribeLevel();
    };
  }, []);

  const stopAll = useCallback((): void => {
    generationRef.current += 1;
    finishingRef.current = false;
    ignoreCaptureEventsRef.current = false;
    levelRef.current = null;
    void window.goodjob.voice.stop();
  }, []);

  // 结束面试 / 关掉这场面试 / 从语音切到别的会话：立刻释放麦克风与连接。
  useEffect(() => {
    if (enabled && interviewRunning && pageActive) return;
    stopAll();
    if (!enabled) setState(createIdleVoiceState());
  }, [enabled, interviewRunning, pageActive, stopAll]);

  // 挂载即语音面试：卸载时收尾（切面试、切模块都会走这里）。
  useEffect(
    () => () => {
      generationRef.current += 1;
      void window.goodjob.voice.stop();
    },
    [],
  );

  // 用户直接打字发了一条：别让麦克风继续录（这一轮以打字为准）。
  useEffect(() => {
    if (!enabled) return;
    if (status !== "submitted" && status !== "streaming") return;
    if (state.phase === "listening" || state.phase === "recognizing" || state.phase === "speaking") {
      generationRef.current += 1;
      finishingRef.current = false;
      void window.goodjob.voice.stop();
    }
  }, [enabled, status, state.phase]);

  useEffect(() => {
    if (!enabled || !interviewRunning || !pageActive) return;
    if (status !== "ready") return;
    // 用户已经先开了麦（例如上一轮还没说完就点了「开始回答」）：别再抢语音通道。
    if (phaseRef.current === "listening" || phaseRef.current === "recognizing") return;
    if (lastAssistant === undefined || lastAssistant.id === spokenRef.current) return;
    const text = assistantText(lastAssistant);
    if (text === "") return;
    spokenRef.current = lastAssistant.id;

    const generation = generationRef.current;
    const alive = (): boolean => aliveRef.current && generation === generationRef.current;

    void (async () => {
      setNotice(null);
      try {
        await window.goodjob.voice.speak(text);
      } catch (cause) {
        if (!alive()) return;
        // 错误本身已经由 main 推成 voice:state；这里只补一句「可以打字继续」。
        const message = ipcErrorMessage(cause);
        setNotice(message);
        setNeedsSettings(isConfigMessage(message));
        return;
      }
      if (!alive() || !enabledRef.current || !runningRef.current || !pageActiveRef.current) {
        return;
      }
      // 草稿优先 / 等回复中：不自动开麦，绝不把手打内容或下一轮等待覆盖成语音转写。
      if (statusRef.current !== "ready") return;
      if (canAutoListenRef.current?.() === false) return;
      try {
        finishingRef.current = false;
        await window.goodjob.voice.startListening();
      } catch (cause) {
        if (!alive()) return;
        const message = ipcErrorMessage(cause);
        setNotice(message);
        setNeedsSettings(isConfigMessage(message));
      }
    })();
    // 只在「新的一条助手消息 + 本轮已结束」时触发一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, interviewRunning, pageActive, status, lastAssistant?.id]);

  const startListening = useCallback((): void => {
    generationRef.current += 1;
    finishingRef.current = false;
    ignoreCaptureEventsRef.current = false;
    levelRef.current = null;
    setNotice(null);
    setNeedsSettings(false);
    void window.goodjob.voice.startListening().catch((cause: unknown) => {
      if (!aliveRef.current) return;
      const message = ipcErrorMessage(cause);
      setNotice(message);
      setNeedsSettings(isConfigMessage(message));
    });
  }, []);

  const finishAnswer = useCallback((baseDraft = "", onSent?: () => void): void => {
    if (finishingRef.current || phaseRef.current === "recognizing") return;
    finishingRef.current = true;
    const generation = generationRef.current;
    setNotice(null);
    void window.goodjob.voice
      .stopListening()
      .then((result) => {
        // 识别期间切走了页面 / 面试已结束 / 用户已接管打字：这一轮作废，不要把文本发进会话。
        if (
          !aliveRef.current ||
          !pageActiveRef.current ||
          !runningRef.current ||
          generation !== generationRef.current
        ) {
          return;
        }
        finishingRef.current = false;
        const spoken = result.text.trim();
        if (spoken === "") {
          setNotice(
            baseDraft.trim() === ""
              ? "这次没有听清：再点「开始回答」说一次，或直接在输入框里打字。"
              : "这次没有听清：输入框里的草稿还在，可以再点「继续说」，或直接改字发送。",
          );
          return;
        }
        sendRef.current(appendSpokenText(baseDraft, spoken), []);
        onSent?.();
      })
      .catch((cause: unknown) => {
        if (!aliveRef.current || generation !== generationRef.current) return;
        finishingRef.current = false;
        setNotice(ipcErrorMessage(cause));
      });
  }, []);

  const stopSpeaking = useCallback((): void => {
    generationRef.current += 1;
    window.goodjob.voice.stopSpeaking();
    setNotice("已跳过朗读，点「开始回答」继续，或直接在输入框里打字。");
  }, []);

  const takeOver = useCallback((): void => {
    // 立刻作废在途的识别 / 完成回答结果，乐观回到 idle，并让主进程释放麦克风。
    generationRef.current += 1;
    finishingRef.current = false;
    ignoreCaptureEventsRef.current = true;
    levelRef.current = null;
    setNotice(null);
    setNeedsSettings(false);
    setState(createIdleVoiceState());
    void window.goodjob.voice.stop();
  }, []);

  const getLevel = useCallback((): number | null => levelRef.current, []);

  return {
    state,
    notice,
    needsSettings,
    level: getLevel,
    startListening,
    finishAnswer,
    stopSpeaking,
    stopAll,
    takeOver,
  };
}

/**
 * 把新识别的语音文本接在已有草稿后面：草稿非空时中间空一行（`\n\n`），
 * 避免两份回答直接粘在一起；没有新文本时草稿原样保留。
 */
export function appendSpokenText(existing: string, spoken: string): string {
  if (spoken.trim() === "") return existing;
  const base = existing.trimEnd();
  if (base.trim() === "") return spoken;
  return `${base}\n\n${spoken.trimStart()}`;
}

/** 「还没有配置 / 去设置」这类错误才配「去设置」按钮；网络 / 超时错误给「重试」。 */
function isConfigMessage(message: string): boolean {
  return message.includes("还没有配置") || message.includes("语音模型");
}

/**
 * 助手消息里「这一轮的答复」：取最后一个工具 / 思考块之后的连续文本，
 * 与 ChatPanel 把最后一段正文当答案的规则一致（前面那些「我先读一下材料」
 * 不该被念出来）。
 */
export function assistantText(message: UIMessage): string {
  let answer: string[] = [];
  let current: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text") {
      current.push(part.text);
    } else if (current.length > 0) {
      answer = current;
      current = [];
    }
  }
  if (current.length > 0) answer = current;
  return answer.join("\n").trim();
}
