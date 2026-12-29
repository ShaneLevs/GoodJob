import fs from "node:fs";

import {
  DEFAULT_MARKDOWN_THEME_ID,
  type AppearanceSettings,
  type LiveAssistPreferences,
  type MarkdownSettings,
  DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
  DEFAULT_LIVE_ASSIST_SHORTCUT,
  type OnboardingState,
  type ThemeColor,
  type ThemeMode,
  type UpdatePreferences,
} from "@shared/types";
import { DEFAULT_CUSTOM_COLOR, normalizeHexColor } from "@shared/theme-color";
import {
  normalizeLiveAssistShortcut,
  sameLiveAssistShortcut,
} from "@shared/live-assist";

import { createRootPaths, writeJsonFile, type RootPaths } from "../workspace/paths";

const VERSION = 1;
const THEME_MODES: ThemeMode[] = ["system", "light", "dark"];
/** 主题色白名单：只认这里列出的值，其余一律回落到默认的 neutral。 */
const THEME_COLORS: ThemeColor[] = [
  "neutral",
  "blue",
  "green",
  "orange",
  "red",
  "rose",
  "violet",
  "yellow",
  "teal",
  "indigo",
  "fuchsia",
  "lime",
  "custom",
];
export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 18;

interface PreferencesDoc {
  version: number;
  appearance: AppearanceSettings;
  markdown: MarkdownSettings;
  updates: UpdatePreferences;
  /** 新手引导完成标记：看过一次后不再自动打开。 */
  onboarding: OnboardingState;
  /** 提词器：功能开关（默认关闭）、录音快捷键与悬浮窗显隐快捷键。 */
  liveAssist: LiveAssistPreferences;
}

const DEFAULTS: AppearanceSettings = {
  themeMode: "system",
  colorTheme: "neutral",
  customColor: DEFAULT_CUSTOM_COLOR,
  fontSize: 13,
  markdownPreviewDark: false,
  closeToTray: true,
};
const MARKDOWN_DEFAULTS: MarkdownSettings = { themeId: DEFAULT_MARKDOWN_THEME_ID };
const UPDATE_DEFAULTS: UpdatePreferences = { autoCheck: true, prerelease: false };
const LIVE_ASSIST_DEFAULTS: LiveAssistPreferences = {
  enabled: false,
  shortcut: DEFAULT_LIVE_ASSIST_SHORTCUT,
  overlayShortcut: DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
};
const ONBOARDING_DEFAULTS: OnboardingState = {
  version: VERSION,
  completed: false,
  completedAt: null,
};

/**
 * 机器级偏好（`~/.goodjob/preferences.json`，0600）。
 * 界面主题 / 字号 / 文档预览的 Markdown 主题都是"这个人对这台机器的偏好"，
 * 切工作空间不该跟着变，所以不放进工作空间目录。
 */
export class PreferencesStore {
  readonly root: RootPaths;
  private doc: PreferencesDoc;
  /** 外观写入后的回调：托盘模式开关变化时，主进程据此建 / 拆托盘。 */
  onAppearanceChange: ((appearance: AppearanceSettings) => void) | null = null;

  constructor() {
    this.root = createRootPaths();
    this.doc = this.read();
  }

  get appearance(): AppearanceSettings {
    return this.doc.appearance;
  }

  get markdown(): MarkdownSettings {
    return this.doc.markdown;
  }

  get updates(): UpdatePreferences {
    return this.doc.updates;
  }

  get onboarding(): OnboardingState {
    return this.doc.onboarding;
  }

  get liveAssist(): LiveAssistPreferences {
    return this.doc.liveAssist;
  }

  saveLiveAssist(patch: Partial<LiveAssistPreferences>): LiveAssistPreferences {
    const enabled =
      typeof patch.enabled === "boolean" ? patch.enabled : this.doc.liveAssist.enabled;
    const shortcut =
      normalizeLiveAssistShortcut(patch.shortcut) ?? this.doc.liveAssist.shortcut;
    const overlayShortcut =
      normalizeLiveAssistShortcut(patch.overlayShortcut) ?? this.doc.liveAssist.overlayShortcut;
    this.doc = {
      ...this.doc,
      liveAssist: { enabled, shortcut, overlayShortcut },
    };
    writeJsonFile(this.root.preferences, this.doc);
    return this.doc.liveAssist;
  }

  saveAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
    this.doc = {
      ...this.doc,
      appearance: normalizeAppearance({ ...this.doc.appearance, ...patch }),
    };
    writeJsonFile(this.root.preferences, this.doc);
    this.onAppearanceChange?.(this.doc.appearance);
    return this.doc.appearance;
  }

  saveMarkdown(patch: Partial<MarkdownSettings>): MarkdownSettings {
    this.doc = {
      ...this.doc,
      markdown: normalizeMarkdown({ ...this.doc.markdown, ...patch }),
    };
    writeJsonFile(this.root.preferences, this.doc);
    return this.doc.markdown;
  }

  saveUpdates(patch: Partial<UpdatePreferences>): UpdatePreferences {
    this.doc = {
      ...this.doc,
      updates: normalizeUpdates({ ...this.doc.updates, ...patch }),
    };
    writeJsonFile(this.root.preferences, this.doc);
    return this.doc.updates;
  }

  saveOnboarding(patch: Partial<OnboardingState>): OnboardingState {
    const completed =
      typeof patch.completed === "boolean" ? patch.completed : this.doc.onboarding.completed;
    this.doc = {
      ...this.doc,
      onboarding: {
        version: VERSION,
        completed,
        // 完成时补上时刻；显式改回未完成时清掉它。
        completedAt: completed
          ? (patch.completedAt ?? this.doc.onboarding.completedAt ?? new Date().toISOString())
          : null,
      },
    };
    writeJsonFile(this.root.preferences, this.doc);
    return this.doc.onboarding;
  }

  private read(): PreferencesDoc {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.root.preferences, "utf8"));
      const record = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      const appearance = typeof record.appearance === "object" && record.appearance !== null
        ? (record.appearance as Record<string, unknown>)
        : {};
      const markdown = typeof record.markdown === "object" && record.markdown !== null
        ? (record.markdown as Record<string, unknown>)
        : {};
      const updates = typeof record.updates === "object" && record.updates !== null
        ? (record.updates as Record<string, unknown>)
        : {};
      const onboarding =
        typeof record.onboarding === "object" && record.onboarding !== null
          ? (record.onboarding as Record<string, unknown>)
          : {};
      const liveAssist =
        typeof record.liveAssist === "object" && record.liveAssist !== null
          ? (record.liveAssist as Record<string, unknown>)
          : {};
      return {
        version: VERSION,
        appearance: normalizeAppearance({
          themeMode: appearance.themeMode as ThemeMode | undefined,
          colorTheme: appearance.colorTheme as ThemeColor | undefined,
          customColor:
            typeof appearance.customColor === "string" ? appearance.customColor : undefined,
          fontSize: typeof appearance.fontSize === "number" ? appearance.fontSize : undefined,
          markdownPreviewDark:
            typeof appearance.markdownPreviewDark === "boolean"
              ? appearance.markdownPreviewDark
              : undefined,
          closeToTray:
            typeof appearance.closeToTray === "boolean" ? appearance.closeToTray : undefined,
        }),
        markdown: normalizeMarkdown({
          themeId: typeof markdown.themeId === "string" ? markdown.themeId : undefined,
        }),
        updates: normalizeUpdates({
          autoCheck: typeof updates.autoCheck === "boolean" ? updates.autoCheck : undefined,
          prerelease: typeof updates.prerelease === "boolean" ? updates.prerelease : undefined,
        }),
        onboarding: normalizeOnboarding({
          completed:
            typeof onboarding.completed === "boolean" ? onboarding.completed : undefined,
          completedAt:
            typeof onboarding.completedAt === "string" ? onboarding.completedAt : undefined,
        }),
        liveAssist: normalizeLiveAssist({
          enabled: typeof liveAssist.enabled === "boolean" ? liveAssist.enabled : undefined,
          shortcut: typeof liveAssist.shortcut === "string" ? liveAssist.shortcut : undefined,
          overlayShortcut:
            typeof liveAssist.overlayShortcut === "string" ? liveAssist.overlayShortcut : undefined,
        }),
      };
    } catch {
      return {
        version: VERSION,
        appearance: { ...DEFAULTS },
        markdown: { ...MARKDOWN_DEFAULTS },
        updates: { ...UPDATE_DEFAULTS },
        onboarding: { ...ONBOARDING_DEFAULTS },
        liveAssist: { ...LIVE_ASSIST_DEFAULTS },
      };
    }
  }
}

function normalizeAppearance(input: Partial<AppearanceSettings>): AppearanceSettings {
  const mode = input.themeMode;
  const color = input.colorTheme;
  const size = input.fontSize;
  return {
    themeMode: mode !== undefined && THEME_MODES.includes(mode) ? mode : DEFAULTS.themeMode,
    colorTheme:
      color !== undefined && THEME_COLORS.includes(color) ? color : DEFAULTS.colorTheme,
    customColor: normalizeHexColor(input.customColor) ?? DEFAULT_CUSTOM_COLOR,
    fontSize:
      typeof size === "number" && Number.isFinite(size)
        ? Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(size)))
        : DEFAULTS.fontSize,
    markdownPreviewDark:
      typeof input.markdownPreviewDark === "boolean"
        ? input.markdownPreviewDark
        : DEFAULTS.markdownPreviewDark,
    closeToTray:
      typeof input.closeToTray === "boolean" ? input.closeToTray : DEFAULTS.closeToTray,
  };
}

/**
 * 主题 id 的合法性由渲染层模板注册表兜底（未知 id 回退默认），main 只保证是非空字符串。
 * 这样新增模板只需要渲染层加一份 CSS + 一行登记。
 */
function normalizeMarkdown(input: Partial<MarkdownSettings>): MarkdownSettings {
  const themeId = input.themeId?.trim();
  return {
    themeId: themeId !== undefined && themeId !== "" ? themeId : MARKDOWN_DEFAULTS.themeId,
  };
}

function normalizeUpdates(input: Partial<UpdatePreferences>): UpdatePreferences {
  return {
    autoCheck:
      typeof input.autoCheck === "boolean" ? input.autoCheck : UPDATE_DEFAULTS.autoCheck,
    prerelease:
      typeof input.prerelease === "boolean" ? input.prerelease : UPDATE_DEFAULTS.prerelease,
  };
}

function normalizeLiveAssist(raw: Partial<LiveAssistPreferences>): LiveAssistPreferences {
  const shortcut =
    normalizeLiveAssistShortcut(raw.shortcut) ?? LIVE_ASSIST_DEFAULTS.shortcut;
  let overlayShortcut =
    normalizeLiveAssistShortcut(raw.overlayShortcut) ?? LIVE_ASSIST_DEFAULTS.overlayShortcut;
  // 旧数据 / 手改文件里两个快捷键相同（含 CommandOrControl / Command 别名撞车）：
  // 显隐快捷键回落到另一个默认值。
  if (sameLiveAssistShortcut(overlayShortcut, shortcut, process.platform)) {
    overlayShortcut = sameLiveAssistShortcut(
      shortcut,
      DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT,
      process.platform,
    )
      ? DEFAULT_LIVE_ASSIST_SHORTCUT
      : DEFAULT_LIVE_ASSIST_OVERLAY_SHORTCUT;
  }
  return {
    enabled: raw.enabled === true,
    shortcut,
    overlayShortcut,
  };
}

function normalizeOnboarding(input: Partial<OnboardingState>): OnboardingState {
  const completed = input.completed === true;
  return {
    version: VERSION,
    completed,
    completedAt: completed && typeof input.completedAt === "string" ? input.completedAt : null,
  };
}
