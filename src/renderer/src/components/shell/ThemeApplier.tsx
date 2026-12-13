import { useLayoutEffect } from "react";

import type { ThemeColor } from "@shared/types";

interface ThemeApplierProps {
  dark: boolean;
  /** 界面字号（px）。globals.css 里的 `--text-*` 刻度都以它为基准。 */
  fontSize: number;
  /** 主题色。`neutral` 不写 `data-color`，直接用 globals.css 的默认中性值。 */
  colorTheme: ThemeColor;
}

/**
 * 主题的唯一真值源是 `<html>` 上的 `.dark` class、`data-color` 属性与 `--font-base` 变量。
 *
 * antd 时代这里要把 design token 逐个映射成 CSS 变量；现在 token 本身就在
 * globals.css 里，组件只认 tailwind 的 `bg-background` / `text-foreground` 这一套，
 * 所以深浅色切换只剩一次 class 开关，主题色只剩一次 data 属性。
 */
export function ThemeApplier({ dark, fontSize, colorTheme }: ThemeApplierProps) {
  // layout effect：首帧就是正确颜色，不会先闪一下浅色 / 默认色。
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    if (colorTheme === "neutral") {
      delete document.documentElement.dataset.color;
    } else {
      document.documentElement.dataset.color = colorTheme;
    }
    document.documentElement.style.setProperty("--font-base", `${fontSize}px`);
  }, [dark, fontSize, colorTheme]);

  return null;
}
