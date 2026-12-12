import type { ExportRequest } from "@shared/types";

import { renderPdfBytes } from "../pdf-export";

/**
 * 任意 Markdown → A4 PDF，复用界面的导出路由（`#export` 隐藏窗口 + printToPDF）。
 *
 * 这个模块依赖 Electron，只能在 main 进程里调用；`services/export/index.ts`
 * 之外的纯函数（target / csv / xlsx / docx）可以脱离 Electron 单测。
 */
export async function buildPdf(request: ExportRequest): Promise<Buffer> {
  return renderPdfBytes({
    markdown: request.content ?? "",
    fileName: request.fileName,
    imageUrls: request.imageUrls,
  });
}
