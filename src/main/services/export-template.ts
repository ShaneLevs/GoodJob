/**
 * 导出用哪套文档模板（简历主题）的唯一判断入口。
 *
 * 手动导出（`pdf:export` / 预览 / 压页）与 Agent 的 `resume_pdf_export` 都走这里：
 * payload 显式带了 templateId 就用它，否则跟随用户当前的 Markdown 主题。
 * 以前两处各写一遍 `payload.templateId ?? ...`，Agent 那条漏成了默认 mint，
 * 导致「手动排成一页、Agent 导出又按另一套版式」。收成一处避免再漂移。
 */
export function resolveExportTemplateId(
  templateId: string | undefined,
  themeId: string,
): string {
  return templateId ?? themeId;
}
