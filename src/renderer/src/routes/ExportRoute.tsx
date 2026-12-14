import { useEffect, useState } from "react";

import type { PdfRenderLayout } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { DEFAULT_TEMPLATE_ID } from "@/components/document/templates";

declare global {
  interface Window {
    /** PDF 导出路由的调用约定；由 main 的 executeJavaScript 调（见 src/main/pdf-export.ts）。 */
    __goodjobRenderExport?: (
      markdown: string,
      templateId: string | null,
      imageUrls: Record<string, string> | null,
      layout: PdfRenderLayout | null,
    ) => Promise<void>;
  }
}

/**
 * PDF 导出路由（渲染层，契约见 src/main/pdf-export.ts 文件头）：
 * main 起隐藏窗口加载 `#export`，调用 window.__goodjobRenderExport(markdown,
 * templateId, imageUrls, layout) 排版（就是 DocumentPreview + 模板 CSS），
 * layout 来自用户导出的排版设置（字号 / 行高 / 段间距 / 字体 / 纸张）：
 * 与预览弹层同一套 CSS 变量，并按纸张注入 `@page` 尺寸。
 * 等两帧 paint、字体与图片就绪后 resolve，main 再 printToPDF。
 * 这个路由不挂 App、不碰 window.goodjob（导出窗口故意不给 preload）。
 */
export function ExportRoute() {
  const [markdown, setMarkdown] = useState("");
  const [templateId, setTemplateId] = useState<string>(DEFAULT_TEMPLATE_ID);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [layout, setLayout] = useState<PdfRenderLayout | null>(null);

  useEffect(() => {
    const render = async (
      source: string,
      template: string | null,
      images: Record<string, string> | null,
      nextLayout: PdfRenderLayout | null,
    ): Promise<void> => {
      setMarkdown(source);
      setTemplateId(template ?? DEFAULT_TEMPLATE_ID);
      setImageUrls(images ?? {});
      setLayout(nextLayout);
      // 两次 rAF 保证 React 提交并 paint 后再放行；随后等字体与图片就绪（打印要量版面）。
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      await document.fonts.ready;
      await Promise.all(
        Array.from(document.images).map((image) => image.decode().catch(() => undefined)),
      );
      // 字体置换 / 图片解码也可能发生在下一帧，再等一次 paint 才让 printToPDF 抓版面。
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    };
    window.__goodjobRenderExport = render;
    return () => {
      delete window.__goodjobRenderExport;
    };
  }, []);

  return (
    <div className="h-full">
      <DocumentPreview
        markdown={markdown}
        templateId={templateId}
        imageUrls={imageUrls}
        emptyText="（空文档）"
        layout={layout?.settings}
      />
      {layout !== null && (
        /* 模板 CSS 里的 @page 是 A4 默认；这里按用户选择的纸张覆盖，且在模板样式之后。 */
        <style>{`@page { size: ${layout.paperWidthMm}mm ${layout.paperHeightMm}mm; }`}</style>
      )}
    </div>
  );
}
