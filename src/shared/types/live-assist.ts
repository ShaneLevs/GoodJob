/**
 * 提词器（系统音频 → 流式识别 → 语料库匹配 → 悬浮答案窗）。
 *
 * 状态本身只在 main 内存里，不落盘；持久化的是偏好
 * （`preferences.json` 的 `liveAssist.enabled`、录音快捷键 `shortcut` 与
 * 悬浮窗显隐快捷键 `overlayShortcut`）。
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
  /** 功能开关：默认关闭，必须在设置里手动打开后才会注册快捷键 / 启动采集 / 打开悬浮窗。 */
  enabled: boolean;
  /** 运行态：录音进行中或悬浮窗可见。隐藏悬浮窗不等于停止运行。 */
  running: boolean;
  /** 悬浮窗当前是否可见（隐藏只是暂时收起，后台录音 / 检索继续）。 */
  overlayVisible: boolean;
  phase: LiveAssistPhase;
  /** 录音快捷键（Electron accelerator，如 `Alt+Space`）与是否注册成功。 */
  shortcut: string;
  shortcutActive: boolean;
  /** 悬浮窗显隐快捷键与是否注册成功。 */
  overlayShortcut: string;
  overlayShortcutActive: boolean;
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

/** `preferences.json` 的 `liveAssist` 段：这台机器上的提词器偏好。 */
export interface LiveAssistPreferences {
  /** 功能开关：默认 `false`，需要在设置里手动打开。 */
  enabled: boolean;
  /** 录音开关快捷键；默认 `Alt+Space`（macOS 上是 ⌥Space）。 */
  shortcut: string;
  /** 悬浮窗显隐快捷键；默认 `Alt+Shift+Space`（macOS 上是 ⌥⇧Space）。 */
  overlayShortcut: string;
}

export const DEFAULT_LIVE_ASSIST_SHORTCUT = "Alt+Space";
export const DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT = "Alt+Shift+Space";

export function createIdleLiveAssistState(
  shortcut: string = DEFAULT_LIVE_ASSIST_SHORTCUT,
  overlayShortcut: string = DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
  enabled = false,
): LiveAssistState {
  return {
    enabled,
    running: false,
    overlayVisible: false,
    phase: "idle",
    shortcut,
    shortcutActive: false,
    overlayShortcut,
    overlayShortcutActive: false,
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
