import fs from "node:fs";

import { safeStorage } from "electron";

import type { MapSettings, MapSettingsDraft } from "@shared/types";

import { writeJsonFile, type RootPaths } from "../workspace/paths";

const VERSION = 1;

interface StoredMapSettings {
  version: number;
  /** base64 of `safeStorage.encryptStringAsync(...)`，明文只在 main 解密。 */
  apiKeyEncrypted: string | null;
}

/**
 * 地图服务设置：`~/.goodjob/map.json`（0600）。
 *
 * 只存一个高德 Web 服务 Key；和 ModelsStore / VoiceSettingsStore 同一套纪律：
 * 延迟到保存 Key 时才探测 safeStorage，Key 不回渲染层、不进日志。
 */
export class MapSettingsStore {
  private readonly root: RootPaths;
  private doc: StoredMapSettings;
  /** 延迟到保存 Key 时才探测，避免启动 / 打开设置时访问 macOS 钥匙串。 */
  private keyStorageAvailable: boolean | null = null;

  constructor(root: RootPaths) {
    this.root = root;
    this.doc = this.read();
  }

  private async checkKeyStorage(): Promise<boolean> {
    this.keyStorageAvailable = await safeStorage.isAsyncEncryptionAvailable();
    return this.keyStorageAvailable;
  }

  async toPublic(): Promise<MapSettings> {
    return {
      hasApiKey: this.doc.apiKeyEncrypted !== null,
      canStoreKey: this.keyStorageAvailable !== false,
    };
  }

  async save(draft: MapSettingsDraft): Promise<MapSettings> {
    if (draft.apiKey !== undefined) {
      const next =
        draft.apiKey === null || draft.apiKey.trim() === ""
          ? null
          : await this.encrypt(draft.apiKey.trim());
      this.doc = { version: VERSION, apiKeyEncrypted: next };
      writeJsonFile(this.root.mapSettings, this.doc);
    }
    return this.toPublic();
  }

  /** 主进程调用高德接口前解密；没配 Key 或钥匙串不可用时返回 null。 */
  async resolveKey(): Promise<string | null> {
    const encrypted = this.doc.apiKeyEncrypted;
    if (encrypted === null) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(encrypted, "base64"),
      );
      if (shouldReEncrypt) {
        const refreshed = (await safeStorage.encryptStringAsync(result)).toString("base64");
        this.doc = { version: VERSION, apiKeyEncrypted: refreshed };
        writeJsonFile(this.root.mapSettings, this.doc);
      }
      return result;
    } catch {
      return null;
    }
  }

  private async encrypt(value: string): Promise<string> {
    if (!(await this.checkKeyStorage())) {
      throw new Error("当前系统无法访问钥匙串，地图 API Key 不会被保存。");
    }
    return (await safeStorage.encryptStringAsync(value)).toString("base64");
  }

  private read(): StoredMapSettings {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.root.mapSettings, "utf8"));
      const record =
        typeof parsed === "object" && parsed !== null
          ? (parsed as Record<string, unknown>)
          : {};
      const encrypted =
        typeof record.apiKeyEncrypted === "string" && record.apiKeyEncrypted.trim() !== ""
          ? record.apiKeyEncrypted
          : null;
      return { version: VERSION, apiKeyEncrypted: encrypted };
    } catch {
      return { version: VERSION, apiKeyEncrypted: null };
    }
  }
}
