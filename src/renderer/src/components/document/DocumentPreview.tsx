import { useMemo, type CSSProperties, type MouseEvent } from "react";

import type { ResumePdfSettings } from "@shared/types";

import { cn } from "@/lib/utils";
import { openExternalLink } from "@/lib/open-external";
import { useMarkdownPreviewDark, useMarkdownTheme } from "@/components/document/MarkdownTheme";
import { extractPhotoDirective, renderMarkdownHtml } from "@/components/document/render";
import { DARK_PREVIEW_CSS, getDocumentTemplate } from "@/components/document/templates";

interface DocumentPreviewProps {
  markdown: string;
  /** 模板 id，缺省用默认模板。 */
  templateId?: string;
  /**
   * 正文里 upload/ 图片路径 → data URL。图片读取在 main，渲染层只替换 src；
   * 图片放在哪由 Markdown / HTML 自己决定，模板 CSS 不再参与定位。
   */
  imageUrls?: Readonly<Record<string, string>>;
  /** 内容为空时纸面位置的提示文案（各使用处自己给，别在这里塞业务话术）。 */
  emptyText?: string;
  /**
   * 简历 PDF 的版式参数。导出弹层 / 导出路由与编辑器预览共用同一套 CSS 变量；
   * 不传时就是模板默认值（0.3.9 的版式）。
   */
  layout?: ResumePdfSettings;
}

/** 版式参数 → 纸面上的 CSS 变量（模板 CSS 里都有同名默认值）。 */
export function documentLayoutStyle(
  layout?: ResumePdfSettings,
): CSSProperties | undefined {
  if (layout === undefined) return undefined;
  const style: CSSProperties & Record<string, string | number> = {
    "--doc-font-size": `${layout.fontSize}px`,
    "--doc-line-height": `${layout.lineHeight}`,
    "--doc-block-gap": `${layout.blockGap}px`,
  };
  if (layout.fontFamily !== null) {
    // 后面接模板自己的字体栈，缺 CJK 字形时按字体栈逐字回退。
    style["--doc-font-family"] =
      `"${layout.fontFamily.replace(/["\\]/g, "")}", var(--doc-font-family-default)`;
  }
  return style;
}

/**
 * 通用的文档预览：Markdown（含我们的特有语法）→ HTML → 模板 CSS 排版的白纸。
 * 纸面默认白底；外观设置打开「Markdown 预览跟随深色」后，深色界面下由
 * dark.css 换一套变量（版式不变，只是深色纸面）。PDF 导出始终用模板的
 * 浅色样式——导出路由不挂 App，不会注入深色覆盖。
 * 模板样式用 <style> 注入且全部 scoped 在纸面 class 下，不进 globals.css；
 * 简历、定制稿、JD 之类的展示都复用这个组件，换外观 = 换模板。
 */
export function DocumentPreview({
  markdown,
  templateId,
  imageUrls,
  emptyText,
  layout,
}: DocumentPreviewProps) {
  const themeId = useMarkdownTheme();
  const previewDark = useMarkdownPreviewDark();
  const template = getDocumentTemplate(templateId ?? themeId);
  // 旧版 `photo:` 指令只从正文里去掉，不再生成照片节点：位置由 Markdown 决定。
  const { markdown: body } = useMemo(() => extractPhotoDirective(markdown), [markdown]);
  const html = useMemo(() => renderMarkdownHtml(body, imageUrls), [body, imageUrls]);

  // 文档正文是 innerHTML 注入的（含原始 HTML 里的 <a>）：用事件委托拦下所有链接点击，
  // 别让渲染层自己导航（会触发 will-navigate 被拦或把整个窗口带走），
  // 网页链接交给系统浏览器打开。
  const handleBodyClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (anchor === null || !event.currentTarget.contains(anchor)) return;
    const href = anchor.getAttribute("href")?.trim();
    if (href === undefined || href === "") return;
    // 页内锚点（#章节）保留默认滚动；其余一律不让应用内导航。
    if (href.startsWith("#")) return;
    event.preventDefault();
    openExternalLink(href);
  };

  if (body.trim() === "") {
    return (
      <div className="flex h-full items-center justify-center bg-muted/40 px-8 text-center text-sm text-muted-foreground">
        {emptyText ?? "暂无内容"}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "h-full overflow-auto print:h-auto print:bg-transparent",
        previewDark ? "bg-muted/25" : "bg-muted/40",
      )}
    >
      {/* 模板 CSS 先注入；深色覆盖在后，靠选择器顺序压过模板里的同名规则。 */}
      <style>{template.css}</style>
      {previewDark && <style>{DARK_PREVIEW_CSS}</style>}
      <div
        className={cn(
          "doc-paper mx-auto min-h-full shadow-sm ring-1 print:min-h-0 print:shadow-none print:ring-0",
          previewDark ? "doc-paper-dark ring-white/10" : "bg-white ring-black/5",
          template.paperClass,
        )}
        style={documentLayoutStyle(layout)}
      >
        <div
          className="doc-body"
          onClick={handleBodyClick}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
