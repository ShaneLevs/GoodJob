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
}

/** pdf:export 的回执：用户取消返回 null。 */
export interface PdfExportResult {
  savedTo: string;
}

/** 岗位表导出格式（P6 §9）：JSON 是完整快照，CSV / XLSX 只给表格里能看的那几列。 */
export type JobExportFormat = "json" | "csv" | "xlsx";

/** jobs:export 的回执：用户取消返回 null。 */
export interface JobExportResult {
  savedTo: string;
  format: JobExportFormat;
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
