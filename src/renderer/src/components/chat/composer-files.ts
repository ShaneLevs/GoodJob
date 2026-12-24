import {
  MAX_UPLOAD_BYTES,
  UPLOAD_FILE_LIMIT_HINT,
  UPLOAD_FORMAT_HINT,
  isImageUploadName,
  isSupportedUploadName,
  type PastedUploadFile,
  type SelectedSkillMeta,
  type UploadedFileMeta,
} from "@shared/types";

/** 剪贴板里的常见类型 → 扩展名；粘贴来的截图常常没有文件名。 */
const PASTE_EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

/**
 * 粘贴文件的落盘名：有扩展名就原样用，没有的（截图 / 复制自网页的图片）
 * 按 MIME 补一个；都判断不出来时原样返回，交给白名单拒掉并提示。
 */
export function pastedFileName(file: File): string {
  const name = file.name.trim();
  if (name !== "" && /\.[A-Za-z0-9]+$/.test(name)) return name;
  const ext = PASTE_EXTENSION_BY_MIME[file.type] ?? null;
  if (ext === null) return name;
  return name === "" ? `粘贴文件-${Date.now()}.${ext}` : `${name}.${ext}`;
}

/**
 * 主输入框与排队消息编辑器共用：把粘贴进来的文件按同一套额度 / 白名单 / 大小上限
 * 校验并读成字节，准备交给 main 的 uploads/ 落盘。
 */
export async function collectPastedFiles(
  files: File[],
  remainingSlots: number,
): Promise<{ accepted: PastedUploadFile[]; problems: string[] }> {
  const accepted: PastedUploadFile[] = [];
  const rejected: string[] = [];
  // 一次粘进来一堆：只收剩余额度内的前几个，其余明确告知被忽略。
  const room = files.slice(0, remainingSlots);
  const overflow = files.length - room.length;
  for (const file of room) {
    const name = pastedFileName(file);
    if (!isSupportedUploadName(name)) {
      rejected.push(name === "" ? "（未命名文件）" : name);
      continue;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      rejected.push(`${name}（超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB）`);
      continue;
    }
    try {
      accepted.push({ name, bytes: new Uint8Array(await file.arrayBuffer()) });
    } catch {
      rejected.push(name);
    }
  }

  const problems: string[] = [];
  if (overflow > 0) {
    problems.push(`${UPLOAD_FILE_LIMIT_HINT}，已忽略 ${overflow} 个。`);
  }
  if (rejected.length > 0) {
    problems.push(`已跳过 ${rejected.join("、")}：只收 ${UPLOAD_FORMAT_HINT}。`);
  }
  return { accepted, problems };
}

/**
 * 真正提交时的消息正文：手打正文优先；只有附件 / Skill 时沿用主输入框的
 * 固定提示语，避免模型收到一条空文本消息。
 */
export function submittedMessageText(
  draft: string,
  uploads: UploadedFileMeta[],
  skills: SelectedSkillMeta[],
): string {
  if (draft.trim() !== "") return draft.trim();
  if (uploads.length > 0) {
    const imageOnly = uploads.every((file) => isImageUploadName(file.fileName));
    return `${imageOnly ? "我上传了图片" : "我上传了文件"} ${uploads
      .map((file) => `「${file.fileName}」`)
      .join("、")}，请查看。`;
  }
  if (skills.length > 0) return "请按选中的 Skill 处理。";
  return "";
}
