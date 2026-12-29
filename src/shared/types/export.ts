/** 简历 PDF 的纸张。尺寸见 `RESUME_PDF_PAPERS`。 */
export type ResumePdfPaper = "A4" | "Letter" | "B5" | "A5";

/** 四边页边距（mm）。 */
export interface ResumePdfMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * 简历 PDF 的排版设置。跟着工作空间存（`<workspace>/resume-pdf.json`，0600）。
 *
 * `customized = false` 表示用户还没动过任何参数：读取时整份用当前模板的默认值，
 * 换主题自然跟着变；动过任何一项就把整份固定下来（`customized = true`），
 * 「恢复默认」再清掉标记。
 */
export interface ResumePdfSettings {
  customized: boolean;
  /** 正文字号（px）。标题用 em，跟随这个基准。 */
  fontSize: number;
  /** 正文行高（无单位倍数）。 */
  lineHeight: number;
  /** 块级间距基准（px）：段落 / 列表等按主题既有比例用 calc() 缩放。 */
  blockGap: number;
  /** 字体族；null = 模板自带字体栈（Lexend + 系统中文字体）。 */
  fontFamily: string | null;
  margins: ResumePdfMargins;
  paper: ResumePdfPaper;
}

/** 参数范围（渲染层控件与 main 归一化共用）。 */
export const RESUME_PDF_RANGES = {
  fontSize: { min: 12, max: 16, step: 0.5 },
  lineHeight: { min: 1.2, max: 1.8, step: 0.05 },
  blockGap: { min: 0, max: 12, step: 1 },
  marginMm: { min: 1, max: 30, step: 1 },
} as const;

/** 纸张尺寸（mm）。顺序即界面下拉顺序，A4 在最前。 */
export const RESUME_PDF_PAPERS: readonly {
  id: ResumePdfPaper;
  label: string;
  widthMm: number;
  heightMm: number;
}[] = [
  { id: "A4", label: "A4（210 × 297 mm）", widthMm: 210, heightMm: 297 },
  { id: "Letter", label: "Letter（216 × 279 mm）", widthMm: 215.9, heightMm: 279.4 },
  { id: "B5", label: "B5（176 × 250 mm）", widthMm: 176, heightMm: 250 },
  { id: "A5", label: "A5（148 × 210 mm）", widthMm: 148, heightMm: 210 },
];

/** 主题默认字号 / 行高 / 段间距；与四套模板 CSS 里的默认值一致。 */
export const RESUME_PDF_THEME_DEFAULTS: Record<
  string,
  { fontSize: number; lineHeight: number; blockGap: number }
> = {
  mint: { fontSize: 14, lineHeight: 1.6, blockGap: 4 },
  graphite: { fontSize: 14, lineHeight: 1.68, blockGap: 5 },
  navy: { fontSize: 14, lineHeight: 1.64, blockGap: 5 },
  brick: { fontSize: 14, lineHeight: 1.62, blockGap: 4 },
  plum: { fontSize: 14, lineHeight: 1.66, blockGap: 5 },
  ink: { fontSize: 14, lineHeight: 1.58, blockGap: 4 },
};

/** 默认页边距（mm）：与 0.3.9 的 0.39in 对齐（换算时保留两位小数）。 */
export const RESUME_PDF_DEFAULT_MARGIN_MM = 10;

export function resumePdfThemeDefaults(templateId?: string): {
  fontSize: number;
  lineHeight: number;
  blockGap: number;
} {
  return RESUME_PDF_THEME_DEFAULTS[templateId ?? ""] ?? RESUME_PDF_THEME_DEFAULTS.mint!;
}

/** 某套模板的默认排版（恢复默认 / 没自定义过时使用）。 */
export function defaultResumePdfSettings(templateId?: string): ResumePdfSettings {
  const theme = resumePdfThemeDefaults(templateId);
  return {
    customized: false,
    fontSize: theme.fontSize,
    lineHeight: theme.lineHeight,
    blockGap: theme.blockGap,
    fontFamily: null,
    margins: {
      top: RESUME_PDF_DEFAULT_MARGIN_MM,
      right: RESUME_PDF_DEFAULT_MARGIN_MM,
      bottom: RESUME_PDF_DEFAULT_MARGIN_MM,
      left: RESUME_PDF_DEFAULT_MARGIN_MM,
    },
    paper: "A4",
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeMargin(value: unknown, fallback: number): number {
  return clampNumber(
    value,
    RESUME_PDF_RANGES.marginMm.min,
    RESUME_PDF_RANGES.marginMm.max,
    fallback,
  );
}

export function isResumePdfPaper(value: unknown): value is ResumePdfPaper {
  return RESUME_PDF_PAPERS.some((paper) => paper.id === value);
}

/**
 * 收敛成一份合法设置（main 读写文件与 IPC 的边界都过这里）。
 * 缺失 / 非法字段回落到 `templateId` 的主题默认值。
 */
export function normalizeResumePdfSettings(
  raw: unknown,
  templateId?: string,
): ResumePdfSettings {
  const defaults = defaultResumePdfSettings(templateId);
  const record =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const marginsRaw =
    typeof record.margins === "object" && record.margins !== null
      ? (record.margins as Record<string, unknown>)
      : {};
  return {
    customized: record.customized === true,
    fontSize: clampNumber(
      record.fontSize,
      RESUME_PDF_RANGES.fontSize.min,
      RESUME_PDF_RANGES.fontSize.max,
      defaults.fontSize,
    ),
    lineHeight: clampNumber(
      record.lineHeight,
      RESUME_PDF_RANGES.lineHeight.min,
      RESUME_PDF_RANGES.lineHeight.max,
      defaults.lineHeight,
    ),
    blockGap: clampNumber(
      record.blockGap,
      RESUME_PDF_RANGES.blockGap.min,
      RESUME_PDF_RANGES.blockGap.max,
      defaults.blockGap,
    ),
    fontFamily:
      typeof record.fontFamily === "string" && record.fontFamily.trim() !== ""
        ? record.fontFamily.trim()
        : null,
    margins: {
      top: normalizeMargin(marginsRaw.top, defaults.margins.top),
      right: normalizeMargin(marginsRaw.right, defaults.margins.right),
      bottom: normalizeMargin(marginsRaw.bottom, defaults.margins.bottom),
      left: normalizeMargin(marginsRaw.left, defaults.margins.left),
    },
    paper: isResumePdfPaper(record.paper) ? record.paper : defaults.paper,
  };
}

/** 纸张尺寸；未知值回落到 A4。 */
export function resumePdfPaperSize(paper: ResumePdfPaper): {
  id: ResumePdfPaper;
  widthMm: number;
  heightMm: number;
} {
  return RESUME_PDF_PAPERS.find((item) => item.id === paper) ?? RESUME_PDF_PAPERS[0]!;
}

/**
 * 页边距 → printToPDF 的英寸值。
 * 保留两位小数：10mm 因此精确落在 0.39in，与 0.3.9 的默认页边距一致。
 */
export function resumePdfMarginsInches(settings: ResumePdfSettings): ResumePdfMargins {
  const toInches = (mm: number): number =>
    Math.round((mm / 25.4) * 100) / 100;
  return {
    top: toInches(settings.margins.top),
    right: toInches(settings.margins.right),
    bottom: toInches(settings.margins.bottom),
    left: toInches(settings.margins.left),
  };
}

/** 交给 #export 路由的解析结果：设置 + 纸张物理尺寸（mm）。 */
export interface PdfRenderLayout {
  settings: ResumePdfSettings;
  paperWidthMm: number;
  paperHeightMm: number;
}

/** 预览回执：PDF 字节 + 页数（页数 = 成品 PDF 的真实页数）。 */
export interface PdfPreviewResult {
  pages: number;
  data: Uint8Array;
}

/** 「压到一页」回执：fitted=false 时 settings 是用户原来的设置。 */
export interface PdfFitResult {
  settings: ResumePdfSettings;
  pages: number;
  fitted: boolean;
}

/** 把 payload 解析成渲染路由要的版式（main 与测试共用）。 */
export function resolvePdfRenderLayout(
  settings: ResumePdfSettings,
  templateId?: string,
): PdfRenderLayout {
  const normalized = normalizeResumePdfSettings(settings, templateId);
  const paper = resumePdfPaperSize(normalized.paper);
  return {
    settings: normalized,
    paperWidthMm: paper.widthMm,
    paperHeightMm: paper.heightMm,
  };
}

/** pdf:export 的入参。 */
export interface PdfExportPayload {
  /** 要排版的 Markdown 源文。 */
  markdown: string;
  /** 文档模板 id（渲染层 components/document/templates 登记过的），缺省用默认模板。 */
  templateId?: string;
  /** 保存对话框预填的文件名（不含扩展名）。 */
  fileName?: string;
  /**
   * 正文里 upload/ 图片路径 → data URL。由渲染层扫描当前 Markdown、经 main 读成小图后
   * 随导出请求一起送进来，导出窗不需要再访问文件系统；图片位置由 Markdown 决定。
   */
  imageUrls?: Record<string, string>;
  /** 排版设置；不传时 main 用当前工作空间记住的那份。 */
  layout?: ResumePdfSettings;
}

/** pdf:export 的回执：用户取消返回 null。 */
export interface PdfExportResult {
  savedTo: string;
}

/** jobs:export 的回执：用户取消返回 null。 */
export interface JobExportResult {
  savedTo: string;
  /** 导出的岗位条数。 */
  count: number;
}

/* —— Agent 导出（任意内容 → 指定文件夹）——

 * 写权限模型：**模型只认「授权目录 + 子路径 + 文件名」**，永远拿不到任意绝对路径。
 * 授权目录由用户在设置里用系统选目录对话框挑出来，存在 `~/.goodjob/exports.json`
 * （0600）。main 侧对每一条导出做四重校验：
 *   folderKey 必须已授权 → subdir 分段白名单 → realpath 不越界 → 后缀由格式决定。
 */

/** 导出格式。成品后缀由格式决定，模型给了别的后缀也强制改回。 */
export type ExportFormat = "pdf" | "docx" | "xlsx" | "csv" | "md" | "json";

/** 各格式的成品后缀（唯一事实来源；工具层与导出服务共用）。 */
export const EXPORT_FORMAT_EXTENSIONS: Record<ExportFormat, string> = {
  pdf: "pdf",
  docx: "docx",
  xlsx: "xlsx",
  csv: "csv",
  md: "md",
  json: "json",
};

/** 一个被用户授权过的导出根目录。 */
export interface ExportFolder {
  /** 稳定短键，模型只认它，不认路径。 */
  key: string;
  /** 给人看的名字，默认取目录名。 */
  label: string;
  /** 用户用系统对话框选出来的绝对路径。 */
  path: string;
}

/** `~/.goodjob/exports.json` 的公开形态（没有密钥，路径本身可以给渲染层）。 */
export interface ExportSettings {
  folders: ExportFolder[];
  /** 缺省导出目录；null 表示还没设置（第一次导出前必须选一个）。 */
  defaultKey: string | null;
}

/** 表格列：key 对应行对象里的字段，label 是表头。 */
export interface ExportColumn {
  key: string;
  label: string;
  /** 列宽（字符数）；不传按内容估。 */
  width?: number;
}

/** 导出一份内容时的入参（内容可以为空，只要 source 给了解析来源）。 */
export interface ExportRequest {
  format: ExportFormat;
  /** 成品文件名，不含扩展名。 */
  fileName: string;
  /** 文档标题（PDF / Word 的首行；表格不用）。 */
  title?: string;
  /** Markdown 源文（pdf / docx / md）。 */
  content?: string;
  /** 表格行（xlsx / csv / json）。值的类型原样保留。 */
  rows?: Record<string, string | number | null>[];
  /** 表格列；不传时从第一行的 key 推。 */
  columns?: ExportColumn[];
  /**
   * 正文里 `upload/xxx.png` → data URL。仅 PDF 用（导出路由不能读文件系统），
   * 由工具层从工作空间读好后传进来。
   */
  imageUrls?: Record<string, string>;
}

/** 导出成品回执。 */
export interface ExportOutput {
  /** 成品绝对路径（在授权目录内）。 */
  savedTo: string;
  format: ExportFormat;
  fileName: string;
  bytes: number;
}

/** 单份成品的大小上限：超过就拒绝，别把主进程写爆。 */
export const EXPORT_MAX_BYTES = 50 * 1024 * 1024;
/** Markdown / 文本内容的字符上限。 */
export const EXPORT_MAX_CONTENT_CHARS = 500_000;
/** 表格行数上限。 */
export const EXPORT_MAX_ROWS = 50_000;
/** 最多授权几个导出目录。 */
export const EXPORT_MAX_FOLDERS = 12;
