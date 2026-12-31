import {
  defaultRemarkPlugins,
  Streamdown,
  type Components,
  type StreamdownProps,
} from "streamdown";

import { remarkRecordIds } from "@/lib/record-id";
import { cn } from "@/lib/utils";

import { MarkdownAnchor } from "./RecordNavigation";

import "streamdown/styles.css";

interface AssistantMarkdownProps {
  children: string;
  /** 还在流式输出时开启增量解析，未闭合的代码块/加粗也能正常显示。 */
  streaming?: boolean;
  className?: string;
}

const LINK_SAFETY = { enabled: false };

const components: Components = {
  a: MarkdownAnchor,
};

/**
 * Streamdown 默认的 remark 插件（GFM 等）保留，再追加记录 ID 识别插件：
 * 回复正文里的 `ci_xxx` / `iv_xxx` / `todo_xxx` 等会被渲染成可点击的内部跳转。
 */
const REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  remarkRecordIds,
] as unknown as NonNullable<StreamdownProps["remarkPlugins"]>;

/**
 * AI 回复的 AssistantMarkdown 渲染。
 *
 * Streamdown 是 AI Elements 选定的渲染器：它为流式场景做了增量解析，
 * 代码块、表格、链接都有默认样式与复制按钮，不需要我们再包一层。
 */
export function AssistantMarkdown({ children, streaming = false, className }: AssistantMarkdownProps) {
  return (
    <Streamdown
      mode={streaming ? "streaming" : "static"}
      parseIncompleteMarkdown={streaming}
      linkSafety={LINK_SAFETY}
      remarkPlugins={REMARK_PLUGINS}
      components={components}
      className={cn(
        "markdown text-sm leading-relaxed [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className,
      )}
    >
      {children}
    </Streamdown>
  );
}
