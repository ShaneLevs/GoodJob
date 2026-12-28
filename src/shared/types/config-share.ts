import type { ModelsConfig } from "./models";
import type { VoiceSettings } from "./voice";

/**
 * 配置分享（设置 → 配置分享）：导出 / 导入模型与语音配置的一串文本。
 *
 * 字符串里含有明文 API Key（只做了简单编码，不是安全保护），任何拿到它的人都能
 * 直接导入使用；界面必须明确提示。导入侧不覆盖本地已有供应商，只新增。
 */
export interface ConfigShareSummary {
  /** 新增的模型供应商数量。 */
  providers: number;
  /** 新增的模型数量。 */
  models: number;
  /** 是否导入了语音配置。 */
  voice: boolean;
  /** 导入的 API Key 数量（模型 + 语音）。 */
  keys: number;
}

export interface ConfigShareImportResult {
  models: ModelsConfig;
  voice: VoiceSettings;
  summary: ConfigShareSummary;
}
