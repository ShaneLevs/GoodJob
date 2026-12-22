/**
 * 自定义主题色的归一化与前景对比色推导。
 *
 * main 侧（preferences 校验）与渲染层（ThemeApplier 写入 CSS 变量）共用；
 * 零依赖，不碰 DOM。
 */

/** 切换到「自定义」时的默认颜色（与内置蓝色接近，保证首帧就是可用配色）。 */
export const DEFAULT_CUSTOM_COLOR = "#2563EB";

/**
 * 归一化为 `#RRGGBB`（大写）：
 * - 接受大小写与可选 `#`；
 * - `#RGB` 缩写展开为 `#RRGGBB`；
 * - 其它格式（alpha / 颜色名 / 非法字符）返回 null，由调用方回落默认值。
 */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/^#/, "");
  let hex = raw;
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    hex = raw
      .split("")
      .map((char) => char + char)
      .join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return `#${hex.toUpperCase()}`;
}

function parseRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function channelToLinear(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseRgb(hex);
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

const LIGHT_SURFACE = "#FFFFFF";
const DARK_SURFACE = "#171717";
const DARK_FOREGROUND = "#000000";
const DARK_FOREGROUND_LUMINANCE = relativeLuminance(DARK_FOREGROUND);
/** 强调色作为文字 / 图标颜色时，与所在界面底色的目标对比度（WCAG AA 正文）。 */
const MIN_ACCENT_CONTRAST = 4.5;

/** 两个颜色的 WCAG 对比度（1–21）。 */
export function contrastRatio(a: string, b: string): number {
  const colorA = normalizeHexColor(a);
  const colorB = normalizeHexColor(b);
  if (colorA === null || colorB === null) return 1;
  const lumA = relativeLuminance(colorA);
  const lumB = relativeLuminance(colorB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixToward(color: string, target: [number, number, number], amount: number): string {
  const [r, g, b] = parseRgb(color);
  const mix = (from: number, to: number): number => Math.round(from + (to - from) * amount);
  const hex = (channel: number): string => channel.toString(16).padStart(2, "0").toUpperCase();
  return `#${hex(mix(r, target[0]))}${hex(mix(g, target[1]))}${hex(mix(b, target[2]))}`;
}

/**
 * 把自定义颜色校正到能在界面上「当强调文字」读清：
 * - 浅色主题：与白底对比度至少 4.5，太浅就往黑里混合；
 * - 深色主题：与深色卡片底对比度至少 4.5，太深就往白里混合。
 * 已经达标的颜色原样保留（用户精确选中的色值不动）。
 */
function ensureAccentContrast(
  color: string,
  surface: string,
  target: [number, number, number],
): string {
  if (contrastRatio(color, surface) >= MIN_ACCENT_CONTRAST) return color;
  let low = 0;
  let high = 1;
  let best = mixToward(color, target, 1);
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2;
    const candidate = mixToward(color, target, mid);
    if (contrastRatio(candidate, surface) >= MIN_ACCENT_CONTRAST) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

/** 在自定义主题色上选对比度更高的前景文字（纯白或纯黑，保证任意底色至少 4.5:1）。 */
export function readableOnColor(value: string): string {
  const color = normalizeHexColor(value) ?? DEFAULT_CUSTOM_COLOR;
  const luminance = relativeLuminance(color);
  const contrastWithLight = (1 + 0.05) / (luminance + 0.05);
  const contrastWithDark = (luminance + 0.05) / (DARK_FOREGROUND_LUMINANCE + 0.05);
  return contrastWithLight >= contrastWithDark ? "#FFFFFF" : DARK_FOREGROUND;
}

/** 自定义主题色需要覆盖的 CSS 变量（与 globals.css 里内置主题色的覆盖面一致）。 */
export const CUSTOM_THEME_VAR_NAMES = [
  "--primary",
  "--primary-foreground",
  "--sidebar-primary",
  "--sidebar-primary-foreground",
] as const;

export type CustomThemeVars = Record<(typeof CUSTOM_THEME_VAR_NAMES)[number], string>;

export function customThemeColorVars(value: unknown, dark = false): CustomThemeVars {
  const base = normalizeHexColor(value) ?? DEFAULT_CUSTOM_COLOR;
  // 强调色既要能当按钮底色，也要能当文字 / 图标颜色。按当前深浅主题的底色
  // 先校正到可读，再给按钮等实底元素挑对比度更高的前景字色（白 / 近黑）。
  const accent = dark
    ? ensureAccentContrast(base, DARK_SURFACE, [255, 255, 255])
    : ensureAccentContrast(base, LIGHT_SURFACE, [0, 0, 0]);
  const foreground = readableOnColor(accent);
  return {
    "--primary": accent,
    "--primary-foreground": foreground,
    "--sidebar-primary": accent,
    "--sidebar-primary-foreground": foreground,
  };
}
