import { defaultComponents, Streamdown, type Components } from "streamdown";

import { cn } from "@/lib/utils";

import { Favicon } from "@/components/shared/Favicon";

import "streamdown/styles.css";

interface AssistantMarkdownProps {
  children: string;
  /** 还在流式输出时开启增量解析，未闭合的代码块/加粗也能正常显示。 */
  streaming?: boolean;
  className?: string;
}

/**
 * 链接前补站点图标：流式渲染的链接与文档预览口径一致
 * （图标由 main 的 `goodjob-favicon://` 提供，取不到时是默认地球）。
 * 其余样式与行为沿用 Streamdown 自带的 `<a>`，只在前面插一个 `<img>`。
 */
const MarkdownLink = defaultComponents.a;

const components: Components = {
  a: ({ href, children, ...rest }) => (
    <MarkdownLink {...rest} href={href}>
      <Favicon href={href} className="mr-1 inline-block size-3.5 align-[-2px]" />
      {children}
    </MarkdownLink>
  ),
};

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
