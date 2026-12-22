import { useLayoutEffect } from "react";

import type { ThemeColor } from "@shared/types";
import { CUSTOM_THEME_VAR_NAMES, customThemeColorVars } from "@shared/theme-color";

interface ThemeApplierProps {
  dark: boolean;
  /** 界面字号（px）。globals.css 里的 `--text-*` 刻度都以它为基准。 */
  fontSize: number;
  /** 主题色。`neutral` 不写 `data-color`，直接用 globals.css 的默认中性值。 */
  colorTheme: ThemeColor;
  /** 自定义主题色（`#RRGGBB`），仅 `colorTheme === "custom"` 时写进 CSS 变量。 */
  customColor: string;
}

/**
 * 主题的唯一真值源是 `<html>` 上的 `.dark` class、`data-color` 属性、
 * 自定义主题色的 CSS 变量与 `--font-base` 变量。
 *
 * 内置主题色由 globals.css 的 `html[data-color="..."]` 规则覆盖；自定义色
 * 不能用有限枚举写 CSS 规则，所以这里把 primary / sidebar-primary 及成对前景色
 * 写到 `<html>` 的行内样式上（切回内置主题色时会清掉）。
 */
export function ThemeApplier({ dark, fontSize, colorTheme, customColor }: ThemeApplierProps) {
  // layout effect：首帧就是正确颜色，不会先闪一下浅色 / 默认色。
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    if (colorTheme === "neutral" || colorTheme === "custom") {
      delete root.dataset.color;
    } else {
      root.dataset.color = colorTheme;
    }

    for (const name of CUSTOM_THEME_VAR_NAMES) root.style.removeProperty(name);
    if (colorTheme === "custom") {
      const vars = customThemeColorVars(customColor, dark);
      for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    }

    root.style.setProperty("--font-base", `${fontSize}px`);
  }, [dark, fontSize, colorTheme, customColor]);

  return null;
}
