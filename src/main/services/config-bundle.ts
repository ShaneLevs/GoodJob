import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type {
  ModelEntry,
  ModelModality,
  ModelSelection,
  ProviderConfig,
  ProviderProtocol,
  VoiceProvider,
} from "@shared/types";

/**
 * 配置分享字符串（设置 → 配置分享）。
 *
 * 把模型供应商（含 API Key）与语音 TTS / ASR（含 API Key）压成一段可直接粘贴的
 * `GJ1.xxx` 字符串。外层用固定常量派生的 AES-256-GCM 只做「不像明文」与完整性
 * 校验（改坏 / 复制不全会报错），**不是安全边界**：任何拿到字符串的人都能导入并
 * 使用里面的 Key。界面必须明确提醒用户。
 *
 * 内层 JSON 用紧凑数组短键，尽量让字符串短；zlib 压缩后再 base64url。
 */

const MAGIC = "GJ1.";
const KEY = createHash("sha256").update("goodjob.config-share.v1").digest();
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_TOKEN_CHARS = 512 * 1024;
const MAX_PLAINTEXT_BYTES = 1024 * 1024;

export const MAX_PROVIDERS = 50;
export const MAX_MODELS_PER_PROVIDER = 200;
export const MAX_SECRET_CHARS = 4096;
export const MAX_LABEL_CHARS = 200;
export const MAX_URL_CHARS = 2048;

export interface SharedProvider extends ProviderConfig {
  apiKey: string | null;
}

export interface SharedModels {
  providers: SharedProvider[];
  defaultModel: ModelSelection | null;
  subagentModel: ModelSelection | null;
  compactionThreshold: number;
  autoFallback: boolean;
}

export interface SharedVoiceModel {
  provider: VoiceProvider;
  endpoint: string;
  model: string;
  voice: string;
  speed: number;
  apiKey: string | null;
}

export interface SharedVoice {
  tts: SharedVoiceModel;
  asr: SharedVoiceModel;
}

export interface ConfigBundle {
  models?: SharedModels;
  voice?: SharedVoice;
}

const PROTOCOLS: ProviderProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

const VOICE_PROVIDERS: VoiceProvider[] = ["bailian", "volcengine", "assemblyai"];

const MODALITY_CODES: Record<ModelModality, string> = {
  text: "t",
  image: "i",
  pdf: "p",
  audio: "a",
  video: "v",
};

const CODE_MODALITIES: Record<string, ModelModality> = {
  t: "text",
  i: "image",
  p: "pdf",
  a: "audio",
  v: "video",
};

type WireSelection = [string, string] | null;
type WireModel = [string, string, 0 | 1, number, number, string, string, number];
type WireProvider = [string, string, number, string, 0 | 1, string | null, WireModel[]];
type WireModels = [WireProvider[], WireSelection, WireSelection, number, 0 | 1];
type WireVoiceModel = [number, string, string, string, number, string | null];
type WireVoice = [WireVoiceModel, WireVoiceModel];
interface WireBundle {
  m?: WireModels;
  v?: WireVoice;
}

function toWire(bundle: ConfigBundle): WireBundle {
  const wire: WireBundle = {};
  if (bundle.models !== undefined) {
    wire.m = [
      bundle.models.providers.map(toWireProvider),
      encodeSelection(bundle.models.defaultModel),
      encodeSelection(bundle.models.subagentModel),
      bundle.models.compactionThreshold,
      bundle.models.autoFallback ? 1 : 0,
    ];
  }
  if (bundle.voice !== undefined) {
    wire.v = [toWireVoiceModel(bundle.voice.tts), toWireVoiceModel(bundle.voice.asr)];
  }
  return wire;
}

function toWireProvider(provider: SharedProvider): WireProvider {
  return [
    provider.id,
    provider.name,
    Math.max(0, PROTOCOLS.indexOf(provider.protocol)),
    provider.baseURL,
    provider.enabled ? 1 : 0,
    provider.apiKey,
    provider.models.map(toWireModel),
  ];
}

function toWireModel(model: ModelEntry): WireModel {
  let flags = 0;
  if (model.vision === true) flags |= 1;
  if (model.reasoning === true) flags |= 2;
  if (model.toolCall === true) flags |= 4;
  if (model.toolCall === false) flags |= 8;
  if (model.structuredOutput === true) flags |= 16;
  return [
    model.id,
    model.name,
    model.enabled ? 1 : 0,
    model.contextWindow,
    model.maxOutputTokens,
    encodeModalities(model.inputModalities),
    encodeModalities(model.outputModalities),
    flags,
  ];
}

function encodeModalities(list: ModelModality[] | undefined): string {
  if (list === undefined) return "";
  let out = "";
  for (const item of list) {
    const code = MODALITY_CODES[item];
    if (code !== undefined && !out.includes(code)) out += code;
  }
  return out;
}

function decodeModalities(input: string): ModelModality[] | undefined {
  if (input === "") return undefined;
  const out: ModelModality[] = [];
  for (const char of input) {
    const modality = CODE_MODALITIES[char];
    if (modality !== undefined && !out.includes(modality)) out.push(modality);
  }
  return out.length === 0 ? undefined : out;
}

function encodeSelection(selection: ModelSelection | null): WireSelection {
  return selection === null ? null : [selection.providerId, selection.modelId];
}

function toWireVoiceModel(model: SharedVoiceModel): WireVoiceModel {
  return [
    Math.max(0, VOICE_PROVIDERS.indexOf(model.provider)),
    model.endpoint,
    model.model,
    model.voice,
    model.speed,
    model.apiKey,
  ];
}

export function encodeConfigBundle(bundle: ConfigBundle): string {
  const json = JSON.stringify(toWire(bundle));
  const compressed = deflateRawSync(Buffer.from(json, "utf8"), { level: 9 });
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", KEY, nonce);
  cipher.setAAD(Buffer.from(MAGIC));
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const body = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url");
  return MAGIC + body;
}

export function decodeConfigBundle(input: string): ConfigBundle {
  if (typeof input !== "string") throw new Error("先粘贴配置分享字符串。");
  const raw = input.replace(/\s+/g, "");
  if (raw === "") throw new Error("先粘贴配置分享字符串。");
  if (!raw.startsWith(MAGIC)) throw new Error("这不是 GoodJob 的配置分享字符串。");
  const body = raw.slice(MAGIC.length);
  if (body === "" || body.length > MAX_TOKEN_CHARS || !/^[A-Za-z0-9_-]+$/.test(body)) {
    throw new Error("配置分享字符串不完整或格式不对，请重新复制完整的一串。");
  }
  let compressed: Buffer;
  try {
    const buffer = Buffer.from(body, "base64url");
    if (buffer.length < NONCE_BYTES + TAG_BYTES + 1) throw new Error("short");
    const nonce = buffer.subarray(0, NONCE_BYTES);
    const tag = buffer.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
    const ciphertext = buffer.subarray(NONCE_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", KEY, nonce);
    decipher.setAAD(Buffer.from(MAGIC));
    decipher.setAuthTag(tag);
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("配置分享字符串不完整或被修改过，请重新复制完整的一串。");
  }
  let parsed: unknown;
  try {
    const json = inflateRawSync(compressed, { maxOutputLength: MAX_PLAINTEXT_BYTES }).toString(
      "utf8",
    );
    parsed = JSON.parse(json);
  } catch {
    throw new Error("配置分享字符串内容无法读取，可能已损坏。");
  }
  try {
    return fromWire(parsed);
  } catch {
    throw new Error("配置分享字符串内容不合法，可能来自不兼容的版本。");
  }
}

function fromWire(input: unknown): ConfigBundle {
  if (!isRecord(input)) throw new Error("bad bundle");
  const bundle: ConfigBundle = {};
  if (input.m !== undefined) bundle.models = readWireModels(input.m);
  if (input.v !== undefined) bundle.voice = readWireVoice(input.v);
  if (bundle.models === undefined && bundle.voice === undefined) throw new Error("empty bundle");
  return bundle;
}

function readWireModels(input: unknown): SharedModels {
  if (!Array.isArray(input) || input.length !== 5) throw new Error("bad models");
  const [providersWire, defaultWire, subWire, thresholdWire, fallbackWire] = input;
  if (!Array.isArray(providersWire) || providersWire.length > MAX_PROVIDERS) {
    throw new Error("bad providers");
  }
  const providers = providersWire.map(readWireProvider);
  if (typeof thresholdWire !== "number" || !Number.isFinite(thresholdWire)) {
    throw new Error("bad threshold");
  }
  if (typeof fallbackWire !== "number") throw new Error("bad fallback");
  return {
    providers,
    defaultModel: readWireSelection(defaultWire),
    subagentModel: readWireSelection(subWire),
    compactionThreshold: thresholdWire,
    autoFallback: fallbackWire === 1,
  };
}

function readWireProvider(input: unknown): SharedProvider {
  if (!Array.isArray(input) || input.length !== 7) throw new Error("bad provider");
  const [id, name, protocolWire, baseURL, enabled, apiKey, modelsWire] = input;
  if (typeof id !== "string" || typeof name !== "string" || typeof baseURL !== "string") {
    throw new Error("bad provider field");
  }
  if (typeof protocolWire !== "number" || !Number.isInteger(protocolWire)) {
    throw new Error("bad protocol");
  }
  const protocol = PROTOCOLS[protocolWire];
  if (protocol === undefined) throw new Error("bad protocol");
  if (enabled !== 0 && enabled !== 1) throw new Error("bad enabled");
  if (apiKey !== null && typeof apiKey !== "string") throw new Error("bad key");
  if (!Array.isArray(modelsWire) || modelsWire.length > MAX_MODELS_PER_PROVIDER) {
    throw new Error("bad models");
  }
  return {
    id,
    name,
    protocol,
    baseURL,
    enabled: enabled === 1,
    apiKey,
    models: modelsWire.map(readWireModel),
  };
}

function readWireModel(input: unknown): ModelEntry {
  if (!Array.isArray(input) || input.length !== 8) throw new Error("bad model");
  const [id, name, enabled, contextWindow, maxOutputTokens, inputWire, outputWire, flagsWire] =
    input;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof inputWire !== "string" ||
    typeof outputWire !== "string" ||
    typeof contextWindow !== "number" ||
    typeof maxOutputTokens !== "number" ||
    typeof flagsWire !== "number"
  ) {
    throw new Error("bad model field");
  }
  if (enabled !== 0 && enabled !== 1) throw new Error("bad model enabled");
  const inputModalities = decodeModalities(inputWire);
  const outputModalities = decodeModalities(outputWire);
  const entry: ModelEntry = {
    id,
    name,
    enabled: enabled === 1,
    contextWindow,
    maxOutputTokens,
    inputModalities,
    outputModalities,
  };
  if ((flagsWire & 1) !== 0) entry.vision = true;
  if ((flagsWire & 2) !== 0) entry.reasoning = true;
  if ((flagsWire & 4) !== 0) entry.toolCall = true;
  else if ((flagsWire & 8) !== 0) entry.toolCall = false;
  if ((flagsWire & 16) !== 0) entry.structuredOutput = true;
  return entry;
}

function readWireSelection(input: unknown): ModelSelection | null {
  if (input === null) return null;
  if (!Array.isArray(input) || input.length !== 2) throw new Error("bad selection");
  const [providerId, modelId] = input;
  if (typeof providerId !== "string" || typeof modelId !== "string") {
    throw new Error("bad selection field");
  }
  return { providerId, modelId };
}

function readWireVoice(input: unknown): SharedVoice {
  if (!Array.isArray(input) || input.length !== 2) throw new Error("bad voice");
  return {
    tts: readWireVoiceModel(input[0]),
    asr: readWireVoiceModel(input[1]),
  };
}

function readWireVoiceModel(input: unknown): SharedVoiceModel {
  if (!Array.isArray(input) || input.length !== 6) throw new Error("bad voice model");
  const [providerWire, endpoint, model, voice, speed, apiKey] = input;
  if (
    typeof providerWire !== "number" ||
    !Number.isInteger(providerWire) ||
    typeof endpoint !== "string" ||
    typeof model !== "string" ||
    typeof voice !== "string" ||
    typeof speed !== "number" ||
    !Number.isFinite(speed)
  ) {
    throw new Error("bad voice field");
  }
  const provider = VOICE_PROVIDERS[providerWire];
  if (provider === undefined) throw new Error("bad voice provider");
  if (apiKey !== null && typeof apiKey !== "string") throw new Error("bad voice key");
  return { provider, endpoint, model, voice, speed, apiKey };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
