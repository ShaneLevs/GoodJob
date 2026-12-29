/**
 * 实时听题（系统音频 → 流式识别 → 语料库匹配 → 悬浮答案窗）。
 *
 * 状态本身只在 main 内存里，不落盘；唯一持久化的是快捷键偏好
 * （`preferences.json` 的 `liveAssist.shortcut`）。
 */

export type LiveAssistPhase = "idle" | "starting" | "listening" | "stopping";

export interface LiveAssistMatch {
  itemId: string;
  /** 语料库里的原始问题（可能与面试官原话不同）。 */
  question: string;
  answer: string;
  tags: string[];
  /** 本地检索得分（排序用，越大越相关）。 */
  score: number;
}

export interface LiveAssistState {
  phase: LiveAssistPhase;
  /** 当前快捷键（Electron accelerator，如 `Alt+Space`）与是否注册成功。 */
  shortcut: string;
  shortcutActive: boolean;
  /** 已定稿的识别文本（当前会话，最多保留最近一段）。 */
  transcript: string;
  /** 正在识别、还没定稿的尾巴。 */
  interim: string;
  /** 最近识别出的问题（面试官原话）。 */
  question: string | null;
  detectedAt: number | null;
  matches: LiveAssistMatch[];
  selectedIndex: number;
  error: string | null;
  updatedAt: number;
}

/** `preferences.json` 的 `liveAssist` 段：这台机器上的快捷键偏好。 */
export interface LiveAssistPreferences {
  /** Electron accelerator；默认 `Alt+Space`（macOS 上是 ⌥Space）。 */
  shortcut: string;
}

export const DEFAULT_LIVE_ASSIST_SHORTCUT = "Alt+Space";

export function createIdleLiveAssistState(
  shortcut: string = DEFAULT_LIVE_ASSIST_SHORTCUT,
): LiveAssistState {
  return {
    phase: "idle",
    shortcut,
    shortcutActive: false,
    transcript: "",
    interim: "",
    question: null,
    detectedAt: null,
    matches: [],
    selectedIndex: 0,
    error: null,
    updatedAt: Date.now(),
  };
}
