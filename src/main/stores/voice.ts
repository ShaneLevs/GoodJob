import fs from "node:fs";

import { safeStorage } from "electron";

import type {
  VoiceAsrSettings,
  VoiceModelDraft,
  VoiceMicrophoneAccess,
  VoiceModelConfig,
  VoiceProvider,
  VoiceSettings,
  VoiceSettingsDraft,
  VoiceTtsSettings,
} from "@shared/types";
import { VOICE_SPEED } from "@shared/types";

import {
  ASSEMBLYAI_DEFAULT_ASR_MODEL,
  ASSEMBLYAI_DEFAULT_TTS_MODEL,
  ASSEMBLYAI_DEFAULT_TTS_VOICE,
  VOLCENGINE_DEFAULT_ASR_MODEL,
  VOLCENGINE_DEFAULT_TTS_MODEL,
  VOLCENGINE_DEFAULT_VOICE,
} from "../services/voice/catalog";
import { writeJsonFile, type RootPaths } from "../workspace/paths";
import {
  MAX_LABEL_CHARS,
  MAX_SECRET_CHARS,
  MAX_URL_CHARS,
  type SharedVoice,
  type SharedVoiceModel,
} from "../services/config-bundle";

const VERSION = 1;

/**
 * 百炼 AOQ 的默认接入域名（北京地域的试用域名）。
 *
 * 注意：AOQ 的 `/api/v1/webrtc/inference` 只在 `*.maas.aliyuncs.com` 上有接入点，
 * 公共的 `dashscope.aliyuncs.com` 对这条路径返回 404。正式业务空间换成
 * `{WorkspaceId}.cn-beijing.maas.aliyuncs.com`（或其他地域对应域名）。
 */
const DEFAULT_ENDPOINT = "trial.cn-beijing.maas.aliyuncs.com";
const DEFAULT_TTS_MODEL = "qwen-audio-3.0-tts-flash";
const DEFAULT_TTS_VOICE = "longanlingxi";
const DEFAULT_ASR_MODEL = "qwen-audio-3.1-asr-flash-streaming";

const PROVIDERS: readonly VoiceProvider[] = ["bailian", "volcengine", "assemblyai"];

/** 一份语音配置的落盘形态：Key 密文单独存，公开结构里只有 hasApiKey。 */
interface StoredVoiceModel extends VoiceModelConfig {
  voice: string;
  /** TTS 语速倍率；ASR 恒为 1。 */
  speed: number;
  apiKeyEncrypted: string | null;
  /** 每个供应商各自的 Key：来回切换供应商时不必重填。 */
  keys: Partial<Record<VoiceProvider, string | null>>;
}

interface StoredVoice {
  version: number;
  tts: StoredVoiceModel;
  asr: StoredVoiceModel;
}

/** 解析后的语音配置（Key 明文只在 main 里出现，不进日志、不回渲染层）。 */
export interface ResolvedVoiceModel extends VoiceModelConfig {
  voice: string;
  speed: number;
  apiKey: string;
}

export interface SdkStatus {
  version: string | null;
  error: string | null;
}

/**
 * 语音模型的设置存储：`~/.goodjob/voice.json`（0600）。
 *
 * 和 ModelsStore 同一套结算规则：`apiKey` 省略表示保持原值，`null` / 空串表示清除，
 * 有值就重新加密。端点只做去协议头 / 去尾斜杠，不替用户改成本地域——写错了下次
 * 调用会以百炼的鉴权错误显式暴露，而不是悄悄连到另一个域名。
 *
 * 供应商（百炼 / 火山引擎）按 TTS、ASR 各自独立；切换供应商时回到该供应商的默认
 * 模型 / 音色，并把两边的 Key 分开保存。
 */
export class VoiceSettingsStore {
  private readonly root: RootPaths;
  private readonly sdkStatus: () => SdkStatus;
  private readonly micAccess: () => VoiceMicrophoneAccess;
  private doc: StoredVoice;
  /** 延迟到保存 Key 时才探测，避免打开设置或启动时无谓访问 macOS 钥匙串。 */
  private keyStorageAvailable: boolean | null = null;

  constructor(
    root: RootPaths,
    sdkStatus: () => SdkStatus = () => ({ version: null, error: null }),
    micAccess: () => VoiceMicrophoneAccess = () => "unknown",
  ) {
    this.root = root;
    this.sdkStatus = sdkStatus;
    this.micAccess = micAccess;
    this.doc = this.read();
  }

  /** 连续写入串行化：并发解密遇到密钥轮换时只写一次盘。 */
  private writeChain: Promise<void> = Promise.resolve();
  private persist(): Promise<void> {
    this.writeChain = this.writeChain.then(() => {
      writeJsonFile(this.root.voice, this.doc);
    });
    return this.writeChain;
  }

  private async checkKeyStorage(): Promise<boolean> {
    this.keyStorageAvailable = await safeStorage.isAsyncEncryptionAvailable();
    return this.keyStorageAvailable;
  }

  async toPublic(): Promise<VoiceSettings> {
    const sdk = this.sdkStatus();
    const tts = toTtsPublic(this.doc.tts);
    const asr = toAsrPublic(this.doc.asr);
    const ttsReady = isReady(this.doc.tts);
    const asrReady = isReady(this.doc.asr);
    return {
      version: this.doc.version,
      tts,
      asr,
      canStoreKey: this.keyStorageAvailable !== false,
      ready: { tts: ttsReady, asr: asrReady, interview: ttsReady && asrReady },
      microphone: this.micAccess(),
      sdkVersion: sdk.version,
      sdkError: sdk.error,
    };
  }

  /**
   * 导出分享用语音配置（含明文 API Key）。TTS / ASR 都没配 Key 时返回 null，
   * 这样调用方可以省掉 voice 段，导入时也不会把对方的语音配置清掉。
   */
  async exportConfig(): Promise<SharedVoice | null> {
    const ttsKey =
      this.doc.tts.apiKeyEncrypted === null
        ? null
        : await this.decrypt(this.doc.tts.apiKeyEncrypted);
    const asrKey =
      this.doc.asr.apiKeyEncrypted === null
        ? null
        : await this.decrypt(this.doc.asr.apiKeyEncrypted);
    if (ttsKey === null && asrKey === null) return null;
    return {
      tts: {
        provider: this.doc.tts.provider,
        endpoint: this.doc.tts.endpoint,
        model: this.doc.tts.model,
        voice: this.doc.tts.voice,
        speed: this.doc.tts.speed,
        apiKey: ttsKey,
      },
      asr: {
        provider: this.doc.asr.provider,
        endpoint: this.doc.asr.endpoint,
        model: this.doc.asr.model,
        voice: "",
        speed: VOICE_SPEED.default,
        apiKey: asrKey,
      },
    };
  }

  /** 导入分享配置：整份替换 TTS / ASR 当前配置，Key 用本机 safeStorage 重新加密落盘。 */
  async importConfig(bundle: SharedVoice): Promise<{ keys: number }> {
    if (!isVoiceBundle(bundle)) throw new Error("配置里的语音数据不合法。");
    const tts = await this.importModel("tts", bundle.tts);
    const asr = await this.importModel("asr", bundle.asr);
    this.doc = { version: VERSION, tts, asr };
    await this.persist();
    return {
      keys: [tts, asr].filter((item) => item.apiKeyEncrypted !== null).length,
    };
  }

  private async importModel(
    kind: "tts" | "asr",
    input: SharedVoiceModel,
  ): Promise<StoredVoiceModel> {
    const provider = requireProvider(input.provider, kind);
    const fallback = defaultModel(kind, provider);
    const rawKey =
      typeof input.apiKey === "string" && input.apiKey.trim() !== "" ? input.apiKey.trim() : null;
    if (rawKey !== null && rawKey.length > MAX_SECRET_CHARS) {
      throw new Error("语音 API Key 过长。");
    }
    const endpoint = provider === "bailian" ? normalizeImportedEndpoint(input.endpoint) : "";
    const model = normalizeImportedLabel(input.model, fallback.model);
    const voice = kind === "tts" ? normalizeImportedLabel(input.voice, fallback.voice) : "";
    const speed =
      kind === "tts" && provider !== "assemblyai"
        ? normalizeSpeed(input.speed, fallback.speed)
        : VOICE_SPEED.default;
    const encrypted = rawKey === null ? null : await this.encrypt(rawKey);
    return {
      provider,
      endpoint,
      model,
      voice,
      speed,
      apiKeyEncrypted: encrypted,
      keys: {
        bailian: provider === "bailian" ? encrypted : null,
        volcengine: provider === "volcengine" ? encrypted : null,
        assemblyai: provider === "assemblyai" ? encrypted : null,
      },
    };
  }

  /** 某一类当前选择的供应商（设置页读模型 / 音色清单前用）。 */
  providerFor(kind: "tts" | "asr"): VoiceProvider {
    return this.doc[kind].provider;
  }

  async save(draft: VoiceSettingsDraft): Promise<VoiceSettings> {
    this.doc = {
      version: VERSION,
      tts: await this.nextModel("tts", this.doc.tts, draft.tts),
      asr: await this.nextModel("asr", this.doc.asr, draft.asr),
    };
    await this.persist();
    return this.toPublic();
  }

  /** 解析出可用的 TTS 配置；没配 Key 时返回 null（调用方给「未配置语音模型」）。 */
  async resolveTts(): Promise<ResolvedVoiceModel | null> {
    return await this.resolve(this.doc.tts);
  }

  async resolveAsr(): Promise<ResolvedVoiceModel | null> {
    return await this.resolve(this.doc.asr);
  }

  private async resolve(model: StoredVoiceModel): Promise<ResolvedVoiceModel | null> {
    if (model.model === "" || model.apiKeyEncrypted === null) return null;
    // 只有百炼需要用户填接入域名；火山引擎与 AssemblyAI 的地址由协议固定。
    if (model.provider === "bailian" && model.endpoint === "") return null;
    const apiKey = await this.decrypt(model.apiKeyEncrypted);
    if (apiKey === null) return null;
    return {
      provider: model.provider,
      endpoint: model.endpoint,
      model: model.model,
      voice: model.voice,
      speed: model.speed,
      apiKey,
    };
  }

  private async nextModel(
    kind: "tts" | "asr",
    current: StoredVoiceModel,
    draft: VoiceModelDraft | undefined,
  ): Promise<StoredVoiceModel> {
    if (draft === undefined) return current;
    const provider = draft.provider === undefined ? current.provider : normalizeProvider(draft.provider);
    const switching = provider !== current.provider;
    const fallback = defaultModel(kind, provider);
    const keys: Partial<Record<VoiceProvider, string | null>> = { ...current.keys };
    // 切走前先把当前供应商的 Key 归档，切回来还能继续用。
    keys[current.provider] = current.apiKeyEncrypted;

    const next: StoredVoiceModel = {
      provider,
      endpoint: switching
        ? fallback.endpoint
        : draft.endpoint === undefined
          ? current.endpoint
          : normalizeEndpoint(draft.endpoint),
      model: switching
        ? fallback.model
        : draft.model === undefined
          ? current.model
          : normalizeText(draft.model),
      voice:
        kind === "tts"
          ? switching
            ? fallback.voice
            : resolveVoice(draft.voice, current.voice)
          : "",
      speed:
        kind === "tts"
          ? provider === "assemblyai"
            ? VOICE_SPEED.default
            : switching
              ? fallback.speed
              : normalizeSpeed(draft.speed, current.speed)
          : VOICE_SPEED.default,
      apiKeyEncrypted: keys[provider] ?? null,
      keys,
    };

    if (draft.apiKey !== undefined) {
      const encrypted = await this.nextKey(draft.apiKey, next.apiKeyEncrypted);
      next.apiKeyEncrypted = encrypted;
      keys[provider] = encrypted;
    }
    return next;
  }

  private async nextKey(
    patch: string | null | undefined,
    previous: string | null,
  ): Promise<string | null> {
    if (patch === undefined) return previous;
    if (patch === null || patch.trim() === "") return null;
    return await this.encrypt(patch.trim());
  }

  private async encrypt(value: string): Promise<string> {
    if (!(await this.checkKeyStorage())) {
      throw new Error("当前系统无法访问钥匙串，语音 API Key 不会被保存。");
    }
    return (await safeStorage.encryptStringAsync(value)).toString("base64");
  }

  private async decrypt(encrypted: string): Promise<string | null> {
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(encrypted, "base64"),
      );
      if (shouldReEncrypt) {
        const refreshed = (await safeStorage.encryptStringAsync(result)).toString("base64");
        if (this.doc.tts.apiKeyEncrypted === encrypted) {
          this.doc.tts.apiKeyEncrypted = refreshed;
          this.doc.tts.keys[this.doc.tts.provider] = refreshed;
          await this.persist();
        } else if (this.doc.asr.apiKeyEncrypted === encrypted) {
          this.doc.asr.apiKeyEncrypted = refreshed;
          this.doc.asr.keys[this.doc.asr.provider] = refreshed;
          await this.persist();
        }
      }
      return result;
    } catch {
      // 钥匙串被重置 / 换了机器：按「没有 Key」处理，让用户重新填。
      return null;
    }
  }

  private read(): StoredVoice {
    try {
      const raw = fs.readFileSync(this.root.voice, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const record = isRecord(parsed) ? parsed : {};
      return {
        version: VERSION,
        tts: readModel(record.tts, "tts"),
        asr: readModel(record.asr, "asr"),
      };
    } catch {
      return {
        version: VERSION,
        tts: defaultModel("tts", "bailian"),
        asr: defaultModel("asr", "bailian"),
      };
    }
  }
}

function defaultModel(kind: "tts" | "asr", provider: VoiceProvider): StoredVoiceModel {
  if (provider === "volcengine") {
    return {
      provider,
      // 火山引擎的域名由协议固定，设置页不展示接入域名。
      endpoint: "",
      model: kind === "tts" ? VOLCENGINE_DEFAULT_TTS_MODEL : VOLCENGINE_DEFAULT_ASR_MODEL,
      voice: kind === "tts" ? VOLCENGINE_DEFAULT_VOICE : "",
      speed: VOICE_SPEED.default,
      apiKeyEncrypted: null,
      keys: { bailian: null, volcengine: null, assemblyai: null },
    };
  }
  if (provider === "assemblyai") {
    return {
      provider,
      // AssemblyAI 的实时 STT / TTS 域名固定，不需要用户填接入域名。
      endpoint: "",
      model:
        kind === "tts" ? ASSEMBLYAI_DEFAULT_TTS_MODEL : ASSEMBLYAI_DEFAULT_ASR_MODEL,
      voice: kind === "tts" ? ASSEMBLYAI_DEFAULT_TTS_VOICE : "",
      // AssemblyAI Streaming TTS 没有语速参数。
      speed: VOICE_SPEED.default,
      apiKeyEncrypted: null,
      keys: { bailian: null, volcengine: null, assemblyai: null },
    };
  }
  return {
    provider: "bailian",
    endpoint: DEFAULT_ENDPOINT,
    model: kind === "tts" ? DEFAULT_TTS_MODEL : DEFAULT_ASR_MODEL,
    voice: kind === "tts" ? DEFAULT_TTS_VOICE : "",
    speed: VOICE_SPEED.default,
    apiKeyEncrypted: null,
    keys: { bailian: null, volcengine: null, assemblyai: null },
  };
}

function readModel(input: unknown, kind: "tts" | "asr"): StoredVoiceModel {
  if (!isRecord(input)) return defaultModel(kind, "bailian");
  const provider = normalizeProvider(input.provider);
  const fallback = defaultModel(kind, provider);
  const voice =
    kind !== "tts"
      ? ""
      : typeof input.voice === "string" && input.voice.trim() !== ""
        ? input.voice.trim()
        : fallback.voice;
  const encrypted =
    typeof input.apiKeyEncrypted === "string" && input.apiKeyEncrypted !== ""
      ? input.apiKeyEncrypted
      : null;
  const keys = readKeys(input.keys, provider, encrypted);
  const speechSpeed =
    kind === "tts" && provider !== "assemblyai"
      ? normalizeSpeed(input.speed, fallback.speed)
      : VOICE_SPEED.default;
  return {
    provider,
    endpoint:
      provider === "bailian"
        ? typeof input.endpoint === "string"
          ? normalizeEndpoint(input.endpoint)
          : fallback.endpoint
        : "",
    model: typeof input.model === "string" ? normalizeText(input.model) : fallback.model,
    voice,
    speed: speechSpeed,
    apiKeyEncrypted: keys[provider] ?? null,
    keys,
  };
}

/** 旧文件的 Key 只有 `apiKeyEncrypted`，读的时候归到当前供应商名下。 */
function readKeys(
  input: unknown,
  provider: VoiceProvider,
  encrypted: string | null,
): Partial<Record<VoiceProvider, string | null>> {
  const keys: Partial<Record<VoiceProvider, string | null>> = {
    bailian: null,
    volcengine: null,
    assemblyai: null,
  };
  if (isRecord(input)) {
    for (const item of PROVIDERS) {
      const value = input[item];
      if (typeof value === "string" && value !== "") keys[item] = value;
    }
  }
  if (encrypted !== null && (keys[provider] === undefined || keys[provider] === null)) {
    keys[provider] = encrypted;
  }
  return keys;
}

function isReady(model: StoredVoiceModel): boolean {
  if (model.model === "" || model.apiKeyEncrypted === null) return false;
  return model.provider === "bailian" ? model.endpoint !== "" : true;
}

function toTtsPublic(model: StoredVoiceModel): VoiceTtsSettings {
  return {
    provider: model.provider,
    endpoint: model.endpoint,
    model: model.model,
    voice: model.voice,
    speed: model.speed,
    hasApiKey: model.apiKeyEncrypted !== null,
  };
}

/** ASR 没有音色，公开结构里也不带这个字段（免得设置页误以为可以填）。 */
function toAsrPublic(model: StoredVoiceModel): VoiceAsrSettings {
  return {
    provider: model.provider,
    endpoint: model.endpoint,
    model: model.model,
    hasApiKey: model.apiKeyEncrypted !== null,
  };
}

function normalizeProvider(input: unknown): VoiceProvider {
  if (input === "volcengine") return "volcengine";
  if (input === "assemblyai") return "assemblyai";
  return "bailian";
}

/** 只存域名：用户把 `https://...` 整段贴进来也能用。 */
function normalizeEndpoint(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

function normalizeText(value: string): string {
  return value.trim();
}

function resolveVoice(patch: string | undefined, current: string): string {
  if (patch === undefined) return current;
  const voice = patch.trim();
  return voice === "" ? current : voice;
}

/** 语速倍率按统一范围夹到 0.5–2.0，保留两位小数。 */
function normalizeSpeed(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(VOICE_SPEED.max, Math.max(VOICE_SPEED.min, value));
  return Math.round(clamped * 100) / 100;
}

/** 给冒烟脚本用的默认值（不在公开结构里暴露，只用来对齐断言）。 */
export const VOICE_DEFAULTS = {
  endpoint: DEFAULT_ENDPOINT,
  ttsModel: DEFAULT_TTS_MODEL,
  ttsVoice: DEFAULT_TTS_VOICE,
  ttsSpeed: VOICE_SPEED.default,
  asrModel: DEFAULT_ASR_MODEL,
  volcengine: {
    ttsModel: VOLCENGINE_DEFAULT_TTS_MODEL,
    ttsVoice: VOLCENGINE_DEFAULT_VOICE,
    ttsSpeed: VOICE_SPEED.default,
    asrModel: VOLCENGINE_DEFAULT_ASR_MODEL,
  },
  assemblyai: {
    ttsModel: ASSEMBLYAI_DEFAULT_TTS_MODEL,
    ttsVoice: ASSEMBLYAI_DEFAULT_TTS_VOICE,
    ttsSpeed: VOICE_SPEED.default,
    asrModel: ASSEMBLYAI_DEFAULT_ASR_MODEL,
  },
} as const;


function isVoiceBundle(value: unknown): value is SharedVoice {
  return isRecord(value) && isRecord(value.tts) && isRecord(value.asr);
}

function requireProvider(input: unknown, kind: "tts" | "asr"): VoiceProvider {
  if (input === "bailian" || input === "volcengine" || input === "assemblyai") return input;
  throw new Error(`${kind === "tts" ? "语音合成" : "语音识别"}的供应商不认识。`);
}

function normalizeImportedEndpoint(value: unknown): string {
  const endpoint = typeof value === "string" ? normalizeEndpoint(value) : "";
  if (endpoint === "") throw new Error("语音配置缺少接入域名。");
  if (endpoint.length > MAX_URL_CHARS || !/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(endpoint)) {
    throw new Error(`语音接入域名不合法：${endpoint.slice(0, 60)}`);
  }
  return endpoint;
}

function normalizeImportedLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim().slice(0, MAX_LABEL_CHARS);
  return text === "" ? fallback : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
