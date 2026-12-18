import { Monitor, Moon, Sun } from "lucide-react";

import type {
  AppearanceSettings as AppearanceSettingsValue,
  ThemeColor,
  ThemeMode,
} from "@shared/types";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

interface AppearanceSettingsProps {
  appearance: AppearanceSettingsValue;
  onChange: (patch: Partial<AppearanceSettingsValue>) => void;
}

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
  { value: "system", label: "跟随系统", icon: <Monitor /> },
  { value: "light", label: "浅色", icon: <Sun /> },
  { value: "dark", label: "深色", icon: <Moon /> },
];

/**
 * 主题色选项。色块写的是各主题 light 模式下的 primary 值；全部来自 shadcn 官方主题
 * （registry/themes.ts 的 neutral / blue / green / orange / red / rose / violet），
 * neutral 是默认黑白配色，界面文案里叫「默认」。深色模式下 primary 会更深或更亮一档，
 * 但色块本身保持"就是一坨那个颜色"，便于辨认。
 */
const COLOR_OPTIONS: { value: ThemeColor; label: string; swatch: string }[] = [
  {
    value: "neutral",
    label: "默认",
    swatch: "bg-[oklch(0.205_0_0)] dark:bg-[oklch(0.922_0_0)]",
  },
  { value: "blue", label: "蓝色", swatch: "bg-[oklch(0.488_0.243_264.376)]" },
  { value: "green", label: "绿色", swatch: "bg-[oklch(0.527_0.154_150.069)]" },
  { value: "orange", label: "橙色", swatch: "bg-[oklch(0.553_0.195_38.402)]" },
  { value: "red", label: "红色", swatch: "bg-[oklch(0.505_0.213_27.518)]" },
  { value: "rose", label: "玫红", swatch: "bg-[oklch(0.514_0.222_16.935)]" },
  { value: "violet", label: "紫色", swatch: "bg-[oklch(0.491_0.27_292.581)]" },
];

const FONT_SIZE_MIN = 10;
const FONT_SIZE_MAX = 18;

export function AppearanceSettings({ appearance, onChange }: AppearanceSettingsProps) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <h1 className="text-lg font-semibold tracking-tight">外观</h1>
      <p className="mt-1 text-sm text-muted-foreground">设置应用主题和界面文字大小。</p>

      <div className="mt-6 divide-y rounded-xl border">
        <div className="flex items-center justify-between gap-6 p-4">
          <div className="min-w-0">
            <Label className="text-sm font-medium">界面主题</Label>
            <p className="mt-1 text-xs text-muted-foreground">
              选择浅色、深色或跟随系统主题。
            </p>
          </div>
          <Select
            value={appearance.themeMode}
            onValueChange={(value) => onChange({ themeMode: value as ThemeMode })}
          >
            <SelectTrigger className="w-44" aria-label="界面主题">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {THEME_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <span className="flex items-center gap-2 text-sm">
                    {option.icon}
                    {option.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-6 p-4">
          <div className="min-w-0">
            <Label className="text-sm font-medium">主题色</Label>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              只换按钮、开关、复选框、进度条与链接的强调色，背景和文字保持中性灰。
              浅色和深色各自有一套取值。
            </p>
          </div>
          <Select
            value={appearance.colorTheme}
            onValueChange={(value) => onChange({ colorTheme: value as ThemeColor })}
          >
            <SelectTrigger className="w-44" aria-label="主题色">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COLOR_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <span className="flex items-center gap-2 text-sm">
                    <span className={cn("size-3 rounded-full", option.swatch)} aria-hidden />
                    {option.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-6 p-4">
          <div className="min-w-0">
            <Label className="text-sm font-medium">Markdown 预览跟随深色</Label>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              界面处于深色模式时，简历、JD、话术、调研快照等预览改用深色纸面；
              PDF 导出仍按简历主题的浅色样式排版。
            </p>
          </div>
          <Switch
            checked={appearance.markdownPreviewDark}
            aria-label="Markdown 预览跟随深色"
            onCheckedChange={(checked) => onChange({ markdownPreviewDark: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-6 p-4">
          <div className="min-w-0">
            <Label className="text-sm font-medium">关闭窗口时留在后台</Label>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              开着时点窗口关闭按钮只会把窗口收进托盘（macOS 是菜单栏），
              正在跑的对话与后台任务不会中断。真正退出用托盘菜单里的「退出 GoodJob」。
            </p>
          </div>
          <Switch
            checked={appearance.closeToTray}
            aria-label="关闭窗口时留在后台"
            onCheckedChange={(checked) => onChange({ closeToTray: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-6 p-4">
          <div className="min-w-0">
            <Label htmlFor="font-size" className="text-sm font-medium">
              界面字号
            </Label>
            <p className="mt-1 text-xs text-muted-foreground">
              调整应用界面的文字大小（{FONT_SIZE_MIN}–{FONT_SIZE_MAX}px），图标与布局尺寸不变。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Input
              id="font-size"
              type="number"
              min={FONT_SIZE_MIN}
              max={FONT_SIZE_MAX}
              value={appearance.fontSize}
              className="w-20 text-right"
              onChange={(event) => {
                const value = Number(event.target.value);
                if (!Number.isFinite(value)) return;
                onChange({
                  fontSize: Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(value))),
                });
              }}
            />
            <span className="text-xs text-muted-foreground">px</span>
          </div>
        </div>
      </div>
    </div>
  );
}
