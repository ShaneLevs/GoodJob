import fs from "node:fs";

import {
  defaultResumePdfSettings,
  normalizeResumePdfSettings,
  type ResumePdfSettings,
} from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";

/**
 * 简历 PDF 导出排版（`<workspace>/resume-pdf.json`，0600）。
 *
 * 跟着工作空间走：同一台机器上不同求职方向可能用不同版式，切工作空间应该各记各的。
 * 文件缺失 / 损坏一律回落到当前模板的默认值，不迁移、不主动写盘。
 *
 * `customized = false` 的记录只当作「跟随主题」：读取时整份换成 `templateId` 的默认值。
 * 用户改过任何参数（`save` 传入的记录）就固定下来，换主题不再变——「恢复默认」会再
 * 写回一份未自定义记录。
 */
export class ResumePdfStore {
  private workspace: WorkspacePaths;
  private doc: ResumePdfSettings | null;

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
    this.doc = this.read();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.doc = this.read();
  }

  /** 当前生效的设置：没自定义过就跟随模板默认值。 */
  get(templateId?: string): ResumePdfSettings {
    if (this.doc === null) return defaultResumePdfSettings(templateId);
    if (!this.doc.customized) return defaultResumePdfSettings(templateId);
    return normalizeResumePdfSettings(this.doc, templateId);
  }

  /** 保存一份设置（渲染层每次改动都会整份交回）。 */
  save(settings: ResumePdfSettings, templateId?: string): ResumePdfSettings {
    const clean = normalizeResumePdfSettings(settings, templateId);
    writeJsonFile(this.workspace.resumePdf, clean);
    this.doc = clean;
    return clean.customized ? clean : defaultResumePdfSettings(templateId);
  }

  private read(): ResumePdfSettings | null {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.workspace.resumePdf, "utf8"));
      return normalizeResumePdfSettings(raw);
    } catch {
      return null;
    }
  }
}
