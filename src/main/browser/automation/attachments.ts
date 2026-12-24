import fs from "node:fs";
import path from "node:path";

/**
 * 上传附件的解析（P6-G）：模型只给一个文件名，真正的路径在这里定。
 *
 * 只有两个地方能作为附件来源：
 * 1. 当前对话自己的 `uploads/<key>/`——用户自己传上来的简历 / 图片；
 * 2. 工作空间 `cache/exports/`——`resume_pdf_export` 生成的简历 PDF。
 *
 * 其余一律拒绝。三件事必须同时成立才算合法：
 * - **不带路径**：`file` 只能是单个文件名，`../x`、绝对路径、子目录都在这里被挡；
 * - **realpath 不越界**：解析出的真实文件必须仍在上面两个目录的真实路径之内
 *   （挡软链接）；
 * - **后缀 + 体积**：只认 PDF / PNG / JPG，单文件 ≤ 20MB（BOSS 与多数平台的
 *   上限是 20MB，超过只会白跑一次上传）。
 *
 * 这个模块保持纯净（只用 node:fs / node:path），可以脱离 Electron 单测。
 */

/** 允许作为附件上传的后缀。DOC/DOCX 不做：平台要预览时容易失败，也不可信。 */
const ALLOWED_EXTENSIONS = new Set([".pdf", ".png", ".jpg", ".jpeg"]);

/** 单文件上限：招聘站点普遍是 20MB。 */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

/** 附件可来自的两个目录（工作空间级）。 */
export interface AttachmentDirs {
  /** 唯一上传落点：用户上传的文件。 */
  uploads: string;
  /** 工作空间缓存：简历导出的 PDF 落在这里的 exports/ 子目录。 */
  cache: string;
}

/** 简历 PDF 的导出目录（Agent 生成、紧接着拿去上传）。 */
export function exportsDir(dirs: Pick<AttachmentDirs, "cache">): string {
  return path.join(dirs.cache, "exports");
}

/**
 * 把模型给的 `file` 解析成可上传的绝对路径。失败时抛出带指引的错误——模型
 * 看到这句话应该去 upload_list 看看有什么，或者先 resume_pdf_export。
 */
export function resolveAttachmentFile(dirs: AttachmentDirs, fileName: string): string {
  const name = fileName.trim();
  if (name === "") throw new Error("file 是空的：要上传哪个文件？");
  if (name !== path.basename(name)) {
    throw new Error(
      `file 只能是不带路径的文件名（收到「${fileName}」）。先放进当前对话 uploads/，或用 resume_pdf_export 生成。`,
    );
  }
  const ext = path.extname(name).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `不能上传「${ext === "" ? "无后缀文件" : ext}」：只支持 PDF / PNG / JPG。简历请先导出成 PDF。`,
    );
  }

  const candidates = [path.join(dirs.uploads, name), path.join(exportsDir(dirs), name)];
  const roots = [dirs.uploads, exportsDir(dirs)];
  for (const candidate of candidates) {
    const found = checkCandidate(candidate, roots);
    if (found !== null) return found;
  }
  throw new Error(
    `当前对话的上传目录里没有「${name}」。可用 upload_list 看有什么，或用 resume_pdf_export 先把简历导出成 PDF。`,
  );
}

/**
 * 候选路径校验：必须存在、是普通文件、真实路径仍在该目录内、体积不超限。
 * 不合法就返回 null 让调用方试下一个目录；越界与超限例外——那是要显式报错的。
 */
function checkCandidate(candidate: string, roots: string[]): string | null {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(candidate);
  } catch {
    return null;
  }
  if (!stats.isFile()) return null;

  const real = fs.realpathSync(candidate);
  const inside = roots.some((root) => {
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      return false;
    }
    return real === realRoot || real.startsWith(realRoot + path.sep);
  });
  if (!inside) {
    throw new Error(
      `「${path.basename(candidate)}」的真实路径不在工作空间里（可能是软链接），拒绝上传。`,
    );
  }
  if (stats.size > ATTACHMENT_MAX_BYTES) {
    throw new Error(
      `「${path.basename(candidate)}」有 ${Math.round(stats.size / 1024 / 1024)}MB，超过 20MB 上限，招聘站点会拒收。`,
    );
  }
  return real;
}
