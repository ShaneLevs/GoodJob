/**
 * 提词器快捷键的纯函数层（主进程校验 / 渲染层按键录制 / smoke 直接跑）。
 *
 * 存的是 Electron accelerator 字符串（如 `Alt+Space`、`CommandOrControl+Shift+K`）。
 * 默认不允许裸键（除了 F1–F24）：全局快捷键是系统级拦截，裸 Space 会把所有应用里
 * 打字的空格都吞掉。
 */

const KEY_TOKENS = new Map<string, string>([
  ["space", "Space"],
  [" ", "Space"],
  ["spacebar", "Space"],
  ["enter", "Enter"],
  ["return", "Enter"],
  ["tab", "Tab"],
  ["escape", "Escape"],
  ["esc", "Escape"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["insert", "Insert"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
  ["up", "Up"],
  ["arrowup", "Up"],
  ["down", "Down"],
  ["arrowdown", "Down"],
  ["left", "Left"],
  ["arrowleft", "Left"],
  ["right", "Right"],
  ["arrowright", "Right"],
]);

const MODIFIER_ORDER = ["CommandOrControl", "Command", "Control", "Alt", "Shift"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

function normalizeModifier(token: string): Modifier | null {
  switch (token.toLowerCase()) {
    case "commandorcontrol":
    case "cmdorctrl":
      return "CommandOrControl";
    case "command":
    case "cmd":
    case "meta":
    case "super":
      return "Command";
    case "control":
    case "ctrl":
      return "Control";
    case "alt":
    case "option":
    case "altgr":
      return "Alt";
    case "shift":
      return "Shift";
    default:
      return null;
  }
}

function normalizeKey(token: string): string | null {
  const raw = token.trim();
  if (raw === "") return null;
  const lower = raw.toLowerCase();
  const mapped = KEY_TOKENS.get(lower);
  if (mapped !== undefined) return mapped;
  if (/^[a-z]$/i.test(raw)) return raw.toUpperCase();
  if (/^[0-9]$/.test(raw)) return raw;
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  return null;
}

/** 把用户输入 / 旧数据归一化成合法 accelerator；无效返回 null。 */
export function normalizeLiveAssistShortcut(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parts = trimmed
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) return null;
  const key = normalizeKey(parts[parts.length - 1] ?? "");
  if (key === null) return null;
  const modifiers = new Set<Modifier>();
  for (const part of parts.slice(0, -1)) {
    const modifier = normalizeModifier(part);
    if (modifier === null) return null;
    modifiers.add(modifier);
  }
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (modifiers.size === 0 && !isFunctionKey) return null;
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  return [...ordered, key].join("+");
}

/**
 * 两个 accelerator 在当前平台是否指向同一组合键。
 * `CommandOrControl` 在 macOS 是 Command、其它平台是 Control：别名撞车时
 * Electron 的 globalShortcut 会当成同一个快捷键，去重必须先按平台折算。
 */
export function sameLiveAssistShortcut(a: string, b: string, platform: string): boolean {
  return platformShortcutKey(a, platform) === platformShortcutKey(b, platform);
}

function platformShortcutKey(accelerator: string, platform: string): string {
  const isMac = platform === "darwin";
  const parts = accelerator.split("+").filter((part) => part !== "");
  const key = parts.pop() ?? "";
  const modifiers = new Set<string>();
  for (const part of parts) {
    if (part === "CommandOrControl") modifiers.add(isMac ? "Command" : "Control");
    else modifiers.add(part);
  }
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

/** 展示用文案：macOS 用符号（⌥ Space），其它平台用 Ctrl / Alt 字样。 */
export function formatLiveAssistShortcut(accelerator: string, platform: string): string {
  const parts = accelerator.split("+").filter((part) => part !== "");
  if (parts.length === 0) return "";
  const isMac = platform === "darwin";
  const key = parts[parts.length - 1] ?? "";
  const modifiers = parts.slice(0, -1).map((modifier) => {
    if (isMac) {
      switch (modifier) {
        case "CommandOrControl":
        case "Command":
          return "⌘";
        case "Control":
          return "⌃";
        case "Alt":
          return "⌥";
        case "Shift":
          return "⇧";
        default:
          return modifier;
      }
    }
    switch (modifier) {
      case "CommandOrControl":
        return "Ctrl";
      case "Command":
        return "Win";
      case "Control":
        return "Ctrl";
      case "Alt":
        return "Alt";
      case "Shift":
        return "Shift";
      default:
        return modifier;
    }
  });
  const keyLabel =
    key === "Space" ? "Space" : key === "Enter" ? "Enter" : key === "Escape" ? "Esc" : key;
  return isMac ? [...modifiers, keyLabel].join("") : [...modifiers, keyLabel].join("+");
}

export interface KeyEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * 渲染层按键录制：把一次 keydown 折算成 accelerator；只按修饰键 / 缺修饰键返回 null。
 * macOS 上 ⌘ 记成 CommandOrControl，Windows 上 Ctrl 记成 CommandOrControl；
 * 其它修饰键保持当前平台物理键。
 */
export function shortcutFromKeyEvent(event: KeyEventLike, platform: string): string | null {
  const primary = platform === "darwin" ? event.metaKey : event.ctrlKey;
  const modifiers: Modifier[] = [];
  if (primary) modifiers.push("CommandOrControl");
  if (platform === "darwin" && event.ctrlKey) modifiers.push("Control");
  if (platform !== "darwin" && event.metaKey) modifiers.push("Command");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");

  const rawKey = event.key;
  if (rawKey === "Meta" || rawKey === "Control" || rawKey === "Alt" || rawKey === "Shift") {
    return null;
  }
  let key: string | null = null;
  if (rawKey === " " || event.code === "Space") key = "Space";
  else if (/^[a-zA-Z]$/.test(rawKey)) key = rawKey.toUpperCase();
  else if (/^[0-9]$/.test(rawKey)) key = rawKey;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(rawKey)) key = rawKey.toUpperCase();
  else {
    const mapped = KEY_TOKENS.get(rawKey.toLowerCase());
    if (mapped !== undefined && mapped !== "Space") key = mapped;
  }
  if (key === null) return null;
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (modifiers.length === 0 && !isFunctionKey) return null;
  // 修饰键顺序与 normalize 一致。
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.includes(modifier));
  return normalizeLiveAssistShortcut([...ordered, key].join("+"));
}
