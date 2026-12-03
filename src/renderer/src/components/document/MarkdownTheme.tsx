import { createContext, useContext, useMemo, type ReactNode } from "react";

import { DEFAULT_MARKDOWN_THEME_ID } from "@shared/types";

/*
 * 当前 Markdown 主题（文档模板 id）。设置页改完由 App 更新 Context，
 * 所有 DocumentPreview 立即换主题；PDF 导出由 main 读同一份偏好补 templateId。
 * previewDark 是「深色模式下预览也用深色纸面」的开关（外观设置），导出路由
 * 不挂这个 Provider，所以导出始终走模板的浅色样式。
 */
interface MarkdownThemeValue {
  themeId: string;
  previewDark: boolean;
}

const MarkdownThemeContext = createContext<MarkdownThemeValue>({
  themeId: DEFAULT_MARKDOWN_THEME_ID,
  previewDark: false,
});

export function MarkdownThemeProvider({
  themeId,
  previewDark = false,
  children,
}: {
  themeId: string;
  previewDark?: boolean;
  children: ReactNode;
}) {
  // App 会因为任务角标 / 会话状态频繁重渲染；值只在主题或开关变化时换新对象。
  const value = useMemo(() => ({ themeId, previewDark }), [themeId, previewDark]);
  return <MarkdownThemeContext.Provider value={value}>{children}</MarkdownThemeContext.Provider>;
}

export function useMarkdownTheme(): string {
  return useContext(MarkdownThemeContext).themeId;
}

/** 文档预览是否用深色纸面（外观设置 + 当前是否深色界面，由 App 算好）。 */
export function useMarkdownPreviewDark(): boolean {
  return useContext(MarkdownThemeContext).previewDark;
}
