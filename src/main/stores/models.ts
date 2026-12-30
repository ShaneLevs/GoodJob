import fs from "node:fs";
import { randomUUID } from "node:crypto";

import { safeStorage } from "electron";

import type {
  ActiveModel,
  ModelEntry,
  ModelModality,
  ModelSelection,
  ModelsConfig,
  ModelsDraft,
  ProviderConfig,
  ProviderDraft,
  ProviderProtocol,
} from "@shared/types";
import {
  DEFAULT_COMPACTION_THRESHOLD,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_COMPACTION_THRESHOLD,
  MIN_COMPACTION_THRESHOLD,
} from "@shared/types";

import { writeJsonFile, type RootPaths } from "../workspace/paths";
import {
  MAX_LABEL_CHARS,
  MAX_MODELS_PER_PROVIDER,
  MAX_PROVIDERS,
  MAX_SECRET_CHARS,
  MAX_URL_CHARS,
  type SharedModels,
  type SharedProvider,
} from "../services/config-bundle";

const VERSION = 1;

/** Placeholder sent to keyless OpenAI-compatible servers, which still validate the header. */
const KEYLESS_PLACEHOLDER = "not-needed";

/** Hosts that always need a key; anything else is assumed to be a local/relay endpoint. */
const HOSTS_REQUIRING_KEY = [
  /(^|\.)openai\.com$/i,
  /(^|\.)anthropic\.com$/i,
  /(^|\.)googleapis\.com$/i,
  /(^|\.)deepseek\.com$/i,
  /(^|\.)openrouter\.ai$/i,
];

const PROTOCOLS: ProviderProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

/** A provider plus its key ciphertext — exactly what `models.json` holds. */
interface StoredProvider extends ProviderConfig {
  /** base64 of `safeStorage.encryptStringAsync(...)`, never the plaintext key. */
  apiKeyEncrypted: string | null;
}

interface StoredModels {
  version: number;
  defaultModel: ModelSelection | null;
  /** 子 Agent 的默认模型；null 表示跟随 `defaultModel`。 */
  subagentModel: ModelSelection | null;
  providers: StoredProvider[];
  /** 全局自动压缩阈值（百分比），所有模型共用。 */
  compactionThreshold: number;
  /** 单次调用失败时是否自动切换候选（会话级切换，不写回 defaultModel）。 */
  autoFallback: boolean;
}

/** `resolveChain` 的可选入参：省略 autoFallback 时沿用 `models.json` 的开关。 */
export interface ResolveChainOptions {
  autoFallback?: boolean;
  /** 当前消息带图片：只保留视觉模型。 */
  needsVision?: boolean;
}

/** Everything the chat service needs to build an AI SDK model instance. */
export interface ResolvedModel {
  providerId: string;
  providerName: string;
  protocol: ProviderProtocol;
  baseURL: string;
  apiKey: string;
  missingApiKey: boolean;
  modelId: string;
  modelName: string;
  /** Agent 的对话预算（token）：压缩阈值与保留尾部都从它算。 */
  contextWindow: number;
  /** 单次回复的输出上限，同时从窗口里预留出来。 */
  maxOutputTokens: number;
  /** 推理模型：勾上才把思考等级发给供应商。 */
  reasoning: boolean;
  /** 视觉输入：勾上才把上传的图片交给模型。 */
  vision: boolean;
  /** 全局自动压缩阈值（百分比，10–95）。 */
  compactionThreshold: number;
}

/** 供应商级凭证（设置页「获取模型列表」只要这些，跟具体模型无关）。 */
export interface ResolvedProvider {
  providerId: string;
  providerName: string;
  protocol: ProviderProtocol;
  baseURL: string;
  apiKey: string;
}

/**
 * Persists model providers in `~/.goodjob/models.json` (0600). 一个文件装下全部供应商、
 * 模型和默认选择 —— 设置是全局的，切换工作空间不换这一套。
 */
export class ModelsStore {
  private readonly root: RootPaths;
  private doc: StoredModels;
  /**
   * 只在真正保存 / 解密密钥时探测。启动时 `toPublic()` 不碰 safeStorage：
   * 这个探测会让 macOS 立即请求钥匙串权限，哪怕只是渲染配置里有没有 Key。
   * `null` 表示尚未探测，设置页先按可用处理，保存失败时会明确报错。
   */
  private keyStorageAvailable: boolean | null = null;

  constructor(root: RootPaths) {
    this.root = root;
    this.doc = this.read();
  }

  /** 连续写入串行化：并发解密遇到密钥轮换时只写一次盘。 */
  private writeChain: Promise<void> = Promise.resolve();
  private persist(): Promise<void> {
    this.writeChain = this.writeChain.then(() => {
      writeJsonFile(this.root.models, this.doc);
    });
    return this.writeChain;
  }

  private async checkKeyStorage(): Promise<boolean> {
    this.keyStorageAvailable = await safeStorage.isAsyncEncryptionAvailable();
    return this.keyStorageAvailable;
  }

  async toPublic(): Promise<ModelsConfig> {
    const active = this.pickActive();
    return {
      version: this.doc.version,
      defaultModel: this.doc.defaultModel,
      subagentModel: this.doc.subagentModel,
      providers: this.doc.providers.map((provider) => ({
        ...toProviderConfig(provider),
        hasApiKey: provider.apiKeyEncrypted !== null,
      })),
      activeModel: active === null ? null : this.toActiveModel(active),
      compactionThreshold: this.doc.compactionThreshold,
      autoFallback: this.doc.autoFallback,
      canStoreKey: this.keyStorageAvailable !== false,
    };
  }

  /**
   * 导出分享用配置（含明文 API Key）。没有任何供应商时返回 null，
   * 这样调用方可以把整个 models 段省掉。只在 main 内存里出现，绝不回渲染层。
   */
  async exportConfig(): Promise<SharedModels | null> {
    if (this.doc.providers.length === 0) return null;
    const providers: SharedProvider[] = [];
    for (const provider of this.doc.providers) {
      providers.push({ ...toProviderConfig(provider), apiKey: await this.decrypt(provider) });
    }
    return {
      providers,
      defaultModel: copySelection(this.doc.defaultModel),
      subagentModel: copySelection(this.doc.subagentModel),
      compactionThreshold: this.doc.compactionThreshold,
      autoFallback: this.doc.autoFallback,
    };
  }

  /**
   * 导入分享配置：每次都给导入的供应商生成新 id 并追加到现有列表，
   * 不改动本地已有供应商的端点 / Key（避免构造恶意分享串把本机 Key 引到别的地址）。
   * 默认模型指向导入的供应商时一起切换过去。
   */
  async importConfig(
    bundle: SharedModels,
  ): Promise<{ providers: number; models: number; keys: number }> {
    if (!isRecord(bundle) || !Array.isArray(bundle.providers)) {
      throw new Error("配置里的模型数据不合法。");
    }
    if (bundle.providers.length > MAX_PROVIDERS) {
      throw new Error(`一次最多导入 ${MAX_PROVIDERS} 个模型供应商。`);
    }
    const idMap = new Map<string, string>();
    const imported: StoredProvider[] = [];
    let modelCount = 0;
    let keyCount = 0;

    for (const input of bundle.providers) {
      if (!isRecord(input)) throw new Error("配置里的供应商数据不合法。");
      const oldId = typeof input.id === "string" ? input.id.trim() : "";
      const name = readLabel(input.name, "未命名供应商");
      const protocol = normalizeProtocol(input.protocol);
      const baseURL = validateImportedBaseURL(input.baseURL, name);
      const rawModels = Array.isArray(input.models) ? input.models : [];
      if (rawModels.length > MAX_MODELS_PER_PROVIDER) {
        throw new Error(`供应商「${name}」的模型超过 ${MAX_MODELS_PER_PROVIDER} 个。`);
      }
      const models: ModelEntry[] = [];
      for (const raw of rawModels) {
        if (!isRecord(raw)) throw new Error(`供应商「${name}」的模型数据不合法。`);
        const id = readLabel(raw.id, "");
        if (id === "") throw new Error(`供应商「${name}」有模型缺少 ID。`);
        const entry = normalizeModel({
          id,
          name: readLabel(raw.name, ""),
          enabled: raw.enabled !== false,
          contextWindow:
            typeof raw.contextWindow === "number" ? raw.contextWindow : DEFAULT_CONTEXT_WINDOW,
          maxOutputTokens:
            typeof raw.maxOutputTokens === "number"
              ? raw.maxOutputTokens
              : DEFAULT_MAX_OUTPUT_TOKENS,
          vision: raw.vision === true,
          reasoning: raw.reasoning === true,
          inputModalities: readModelModalities(raw.inputModalities),
          outputModalities: readModelModalities(raw.outputModalities),
          toolCall: typeof raw.toolCall === "boolean" ? raw.toolCall : undefined,
          structuredOutput: raw.structuredOutput === true,
        });
        if (models.some((item) => item.id === entry.id)) continue;
        models.push(entry);
      }

      const rawKey =
        typeof input.apiKey === "string" && input.apiKey.trim() !== ""
          ? input.apiKey.trim()
          : null;
      if (rawKey !== null && rawKey.length > MAX_SECRET_CHARS) {
        throw new Error(`供应商「${name}」的 API Key 过长。`);
      }
      const encrypted = rawKey === null ? null : await this.encrypt(rawKey);
      if (encrypted !== null) keyCount += 1;

      const id = randomUUID();
      if (oldId !== "") idMap.set(oldId, id);
      imported.push({
        id,
        name,
        protocol,
        baseURL,
        enabled: input.enabled !== false,
        models,
        apiKeyEncrypted: encrypted,
      });
      modelCount += models.length;
    }

    const mapSelection = (selection: unknown): ModelSelection | null => {
      if (!isRecord(selection)) return null;
      const oldProviderId =
        typeof selection.providerId === "string" ? selection.providerId : "";
      const modelId = typeof selection.modelId === "string" ? selection.modelId : "";
      const newProviderId = idMap.get(oldProviderId);
      if (newProviderId === undefined) return null;
      const provider = imported.find((item) => item.id === newProviderId);
      return provider?.models.some((item) => item.id === modelId) === true
        ? { providerId: newProviderId, modelId }
        : null;
    };

    const mappedDefault = mapSelection(bundle.defaultModel);
    const mappedSubagent = mapSelection(bundle.subagentModel);

    this.doc = {
      version: VERSION,
      providers: [...this.doc.providers, ...imported],
      defaultModel: mappedDefault ?? this.doc.defaultModel,
      subagentModel:
        bundle.subagentModel === null
          ? null
          : (mappedSubagent ?? this.doc.subagentModel),
      compactionThreshold:
        typeof bundle.compactionThreshold === "number"
          ? normalizeCompactionThreshold(bundle.compactionThreshold)
          : this.doc.compactionThreshold,
      autoFallback:
        typeof bundle.autoFallback === "boolean"
          ? bundle.autoFallback
          : this.doc.autoFallback,
    };
    await this.persist();
    return { providers: imported.length, models: modelCount, keys: keyCount };
  }

  /** 全局自动切换开关（`models.json` 里的值，默认开）。 */
  get autoFallback(): boolean {
    return this.doc.autoFallback;
  }

  /**
   * 当前默认选择：`defaultModel` 仍可用就用它，否则退化成第一个启用模型。
   * 供会话状态在「用户没选过 / 原模型已失效」时确定起点，不包含 Key 校验。
   */
  defaultSelection(): ModelSelection | null {
    const active = this.pickActive();
    return active === null
      ? null
      : { providerId: active.provider.id, modelId: active.model.id };
  }

  /** 只改全局自动压缩阈值；供应商 / Key 原样保留。 */
  async setCompactionThreshold(value: number): Promise<ModelsConfig> {
    this.doc = {
      ...this.doc,
      compactionThreshold: normalizeCompactionThreshold(value),
    };
    await this.persist();
    return this.toPublic();
  }

  async save(draft: ModelsDraft): Promise<ModelsConfig> {
    const existing = new Map(this.doc.providers.map((provider) => [provider.id, provider]));

    const providers = await Promise.all(draft.providers.map(async (provider): Promise<StoredProvider> => {
      const previous = existing.get(provider.id);
      return {
        id: provider.id.trim() === "" ? randomUUID() : provider.id,
        name: provider.name.trim(),
        protocol: normalizeProtocol(provider.protocol),
        baseURL: normalizeBaseURL(provider.baseURL),
        enabled: provider.enabled,
        models: normalizeModels(provider.models),
        apiKeyEncrypted: await this.nextKey(provider, previous ?? null),
      };
    }));

    const ids = new Set(providers.map((provider) => provider.id));
    // 设置页的「默认模型」可以写这两个字段：省略即沿用旧值，指向已删除的
    // 供应商 / 模型时清空，避免把配置写坏。
    const selection =
      draft.defaultModel === undefined ? this.doc.defaultModel : draft.defaultModel;
    const defaultModel =
      selection !== null && selection !== undefined && ids.has(selection.providerId)
        ? settleSelection(selection, providers)
        : null;
    const subSelection =
      draft.subagentModel === undefined ? this.doc.subagentModel : draft.subagentModel;
    const subagentModel =
      subSelection === null || subSelection === undefined
        ? null
        : settleSelection(subSelection, providers);

    this.doc = {
      version: VERSION,
      defaultModel,
      subagentModel,
      providers,
      compactionThreshold:
        draft.compactionThreshold === undefined
          ? this.doc.compactionThreshold
          : normalizeCompactionThreshold(draft.compactionThreshold),
      autoFallback:
        draft.autoFallback === undefined
          ? this.doc.autoFallback
          : draft.autoFallback !== false,
    };
    await this.persist();
    return this.toPublic();
  }

  /**
   * 对话侧模型选择器（以及设置页的「对话默认」）写入默认模型：只改 `defaultModel`，
   * 供应商清单和 Key 原样保留。指向不存在的供应商 / 未启用的模型时不做任何修改，
   * 避免把配置写坏。
   */
  async selectDefault(selection: ModelSelection | null): Promise<ModelsConfig> {
    if (!this.selectable(selection)) return this.toPublic();
    this.doc = { ...this.doc, defaultModel: copySelection(selection) };
    await this.persist();
    return this.toPublic();
  }

  /**
   * 设置页的「子 Agent 默认模型」：只改 `subagentModel`（null = 跟随对话默认）。
   * 派发的子任务与后台任务（TaskManager）都用它作模型起点。
   * 校验口径与 `selectDefault` 一致：只能选启用供应商下启用的模型。
   */
  async selectSubagentDefault(selection: ModelSelection | null): Promise<ModelsConfig> {
    if (!this.selectable(selection)) return this.toPublic();
    this.doc = { ...this.doc, subagentModel: copySelection(selection) };
    await this.persist();
    return this.toPublic();
  }

  /** 选择是否可落盘：null（自动 / 跟随）永远合法；否则要求供应商与模型都启用。 */
  private selectable(selection: ModelSelection | null): boolean {
    if (selection === null) return true;
    const provider = this.doc.providers.find(
      (item) => item.id === selection.providerId && item.enabled,
    );
    return provider?.models.some((item) => item.id === selection.modelId && item.enabled) === true;
  }

  /** Resolves the model a chat message should go to, or `null` when unconfigured. */
  async resolveActive(): Promise<ResolvedModel | null> {
    const active = this.pickActive();
    if (active === null) return null;
    return this.toResolved(active.provider, active.model);
  }

  /**
   * 展开一次调用的候选链：起点优先，其余按设置页的嵌套顺序（供应商数组顺序，
   * 供应商内模型数组顺序）拍平。停用 / 缺 Key / 非视觉（带图时）的候选跳过；
   * `toolCall` 未填按可用处理，只有显式 false 才排除。
   *
   * `autoFallback === false` 时只返回起点一个候选——其余逻辑（起点回退、过滤）
   * 不变，这样关掉开关时行为与旧版一致。
   */
  async resolveChain(
    start: ModelSelection | null,
    options: ResolveChainOptions = {},
  ): Promise<ResolvedModel[]> {
    const autoFallback = options.autoFallback ?? this.doc.autoFallback;
    const needsVision = options.needsVision === true;

    const first = await this.resolveStart(start, needsVision);
    if (first === null) return [];
    if (!autoFallback) return [first];

    const chain: ResolvedModel[] = [first];
    const seen = new Set<string>([selectionKey(first)]);

    for (const provider of this.doc.providers) {
      if (!provider.enabled) continue;
      for (const model of provider.models) {
        if (!model.enabled) continue;
        const key = `${provider.id}\u0000${model.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const target = await this.resolveUsable(provider, model, needsVision);
        if (target !== null) chain.push(target);
      }
    }
    return chain;
  }

  /**
   * 子 Agent 与后台任务的候选链：起点是「子 Agent 默认模型」，没配或已失效时沿用
   * `resolveChain` 的回退顺序（对话默认 → 第一个可用模型）。
   * 子 Agent 的自动切换不写回任何会话状态（见 workflow.ts）；后台任务只取链首单候选。
   */
  async resolveSubagentChain(options: ResolveChainOptions = {}): Promise<ResolvedModel[]> {
    return this.resolveChain(this.doc.subagentModel, options);
  }

  /**
   * 指定供应商 + 模型（设置页「测试连接」用）。**不看 enabled**：
   * 停用只是不让对话选它，用户照样可以试探它通不通。
   */
  async resolveModel(providerId: string, modelId: string): Promise<ResolvedModel | null> {
    const provider = this.doc.providers.find((item) => item.id === providerId);
    const model = provider?.models.find((item) => item.id === modelId);
    if (provider === undefined || model === undefined) return null;
    return this.toResolved(provider, model);
  }

  /** 供应商级凭证（设置页「获取模型列表」用；Key 只在 main 解密，不回流渲染层）。 */
  async resolveProvider(providerId: string): Promise<ResolvedProvider | null> {
    const provider = this.doc.providers.find((item) => item.id === providerId);
    if (provider === undefined) return null;
    return {
      providerId: provider.id,
      providerName: provider.name,
      protocol: provider.protocol,
      baseURL: provider.baseURL,
      apiKey: (await this.decrypt(provider)) ?? KEYLESS_PLACEHOLDER,
    };
  }

  private async toResolved(provider: StoredProvider, model: ModelEntry): Promise<ResolvedModel> {
    const apiKey = await this.decrypt(provider);
    const missingApiKey = apiKey === null && requiresApiKey(provider.baseURL);

    return {
      providerId: provider.id,
      providerName: provider.name,
      protocol: provider.protocol,
      baseURL: provider.baseURL,
      apiKey: apiKey ?? KEYLESS_PLACEHOLDER,
      missingApiKey,
      modelId: model.id,
      modelName: normalizeModelName(model),
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      reasoning: model.reasoning === true,
      vision: model.vision === true,
      compactionThreshold: this.doc.compactionThreshold,
    };
  }

  /**
   * 起点：会话里的生效模型 → `defaultModel` → 第一个启用模型。
   * 前一级被删除 / 停用 / 缺 Key / 能力不满足时自动落到下一级，
   * 不让会话卡在已失效的模型上。
   */
  private async resolveStart(
    start: ModelSelection | null,
    needsVision: boolean,
  ): Promise<ResolvedModel | null> {
    for (const selection of [start, this.doc.defaultModel]) {
      const pair = this.lookupSelection(selection);
      if (pair === null) continue;
      const target = await this.resolveUsable(pair.provider, pair.model, needsVision);
      if (target !== null) return target;
    }

    for (const provider of this.doc.providers) {
      if (!provider.enabled) continue;
      for (const model of provider.models) {
        if (!model.enabled) continue;
        const target = await this.resolveUsable(provider, model, needsVision);
        if (target !== null) return target;
      }
    }
    return null;
  }

  /** 候选是否可用：启停、显式能力、视觉输入与 Key 都在这里一次判掉。 */
  private async resolveUsable(
    provider: StoredProvider,
    model: ModelEntry,
    needsVision: boolean,
  ): Promise<ResolvedModel | null> {
    if (!provider.enabled || !model.enabled) return null;
    // 未填能力时按可用处理：只有用户显式关掉 toolCall 才排除。
    if (model.toolCall === false) return null;
    if (needsVision && model.vision !== true) return null;
    const target = await this.toResolved(provider, model);
    return target.missingApiKey ? null : target;
  }

  private lookupSelection(
    selection: ModelSelection | null,
  ): { provider: StoredProvider; model: ModelEntry } | null {
    if (selection === null) return null;
    const provider = this.doc.providers.find((item) => item.id === selection.providerId);
    const model = provider?.models.find((item) => item.id === selection.modelId);
    return provider === undefined || model === undefined ? null : { provider, model };
  }

  /**
   * Default selection first, then the first enabled model of the first enabled
   * provider: a user who adds a provider but never picks a default still chats.
   */
  private pickActive(): { provider: StoredProvider; model: ModelEntry } | null {
    const enabled = this.doc.providers.filter((provider) => provider.enabled);
    if (enabled.length === 0) return null;

    const selection = this.doc.defaultModel;
    if (selection !== null) {
      const provider = enabled.find((item) => item.id === selection.providerId);
      const model = provider?.models.find(
        (item) => item.id === selection.modelId && item.enabled,
      );
      if (provider !== undefined && model !== undefined) return { provider, model };
    }

    for (const provider of enabled) {
      const model = provider.models.find((item) => item.enabled);
      if (model !== undefined) return { provider, model };
    }
    return null;
  }

  private toActiveModel({
    provider,
    model,
  }: {
    provider: StoredProvider;
    model: ModelEntry;
  }): ActiveModel {
    return {
      providerId: provider.id,
      providerName: provider.name,
      modelId: model.id,
      name: normalizeModelName(model),
      ready: provider.apiKeyEncrypted !== null || !requiresApiKey(provider.baseURL),
      reasoning: model.reasoning === true,
      vision: model.vision === true,
    };
  }

  private async nextKey(
    draft: ProviderDraft,
    previous: StoredProvider | null,
  ): Promise<string | null> {
    const patch = draft.apiKey;
    if (patch === undefined) return previous?.apiKeyEncrypted ?? null;
    if (patch === null || patch.trim() === "") return null;
    return await this.encrypt(patch.trim());
  }

  private async encrypt(value: string): Promise<string> {
    if (!(await this.checkKeyStorage())) {
      throw new Error("当前系统无法访问钥匙串，API Key 不会被保存。");
    }
    return (await safeStorage.encryptStringAsync(value)).toString("base64");
  }

  private async decrypt(provider: StoredProvider): Promise<string | null> {
    if (provider.apiKeyEncrypted === null) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(provider.apiKeyEncrypted, "base64"),
      );
      if (shouldReEncrypt) {
        provider.apiKeyEncrypted = (
          await safeStorage.encryptStringAsync(result)
        ).toString("base64");
        await this.persist();
      }
      return result;
    } catch {
      // Keychain was reset / another machine: treat as "no key" instead of crashing.
      return null;
    }
  }

  private read(): StoredModels {
    try {
      const raw = fs.readFileSync(this.root.models, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const record = isRecord(parsed) ? parsed : {};

      const providers = Array.isArray(record.providers)
        ? record.providers.map(readProvider).filter((item): item is StoredProvider => item !== null)
        : [];

      const defaultModel = readSelection(record.defaultModel);
      return {
        version: VERSION,
        defaultModel,
        subagentModel: readSelection(record.subagentModel),
        providers,
        compactionThreshold: normalizeCompactionThreshold(record.compactionThreshold),
        autoFallback: record.autoFallback !== false,
      };
    } catch {
      return {
        version: VERSION,
        defaultModel: null,
        subagentModel: null,
        providers: [],
        compactionThreshold: DEFAULT_COMPACTION_THRESHOLD,
        autoFallback: true,
      };
    }
  }
}

function selectionKey(target: Pick<ResolvedModel, "providerId" | "modelId">): string {
  return `${target.providerId}\u0000${target.modelId}`;
}

function toProviderConfig(provider: StoredProvider): ProviderConfig {
  return {
    id: provider.id,
    name: provider.name,
    protocol: provider.protocol,
    baseURL: provider.baseURL,
    enabled: provider.enabled,
    models: provider.models,
  };
}

function readProvider(input: unknown): StoredProvider | null {
  if (!isRecord(input)) return null;
  const id = typeof input.id === "string" && input.id.trim() !== "" ? input.id : randomUUID();
  const protocol = normalizeProtocol(input.protocol);
  return {
    id,
    name: typeof input.name === "string" ? input.name : "未命名供应商",
    protocol,
    baseURL: typeof input.baseURL === "string" ? normalizeBaseURL(input.baseURL) : "",
    enabled: input.enabled !== false,
    models: Array.isArray(input.models)
      ? normalizeModels(
          input.models.map(readModel).filter((item): item is ModelEntry => item !== null),
        )
      : [],
    apiKeyEncrypted: typeof input.apiKeyEncrypted === "string" ? input.apiKeyEncrypted : null,
  };
}

function readModel(input: unknown): ModelEntry | null {
  if (!isRecord(input) || typeof input.id !== "string" || input.id.trim() === "") return null;
  return normalizeModel({
    id: input.id,
    name: typeof input.name === "string" ? input.name : "",
    enabled: input.enabled !== false,
    contextWindow:
      typeof input.contextWindow === "number" ? input.contextWindow : DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens:
      typeof input.maxOutputTokens === "number"
        ? input.maxOutputTokens
        : DEFAULT_MAX_OUTPUT_TOKENS,
    vision: input.vision === true,
    reasoning: input.reasoning === true,
    inputModalities: readModalities(input.inputModalities),
    outputModalities: readModalities(input.outputModalities),
    // false 是用户显式关掉的能力（Agent 候选链会跳过），undefined 才是「还没填」。
    toolCall: typeof input.toolCall === "boolean" ? input.toolCall : undefined,
    structuredOutput: input.structuredOutput === true,
  });
}

function readSelection(input: unknown): ModelSelection | null {
  if (!isRecord(input)) return null;
  if (typeof input.providerId !== "string" || typeof input.modelId !== "string") return null;
  return { providerId: input.providerId, modelId: input.modelId };
}

/** 保存时收敛默认选择：只留落在当前供应商 / 模型列表里的那一个。 */
function settleSelection(
  selection: ModelSelection,
  providers: StoredProvider[],
): ModelSelection | null {
  const provider = providers.find((item) => item.id === selection.providerId);
  return provider?.models.some((item) => item.id === selection.modelId) === true
    ? { providerId: selection.providerId, modelId: selection.modelId }
    : null;
}

function copySelection(selection: ModelSelection | null): ModelSelection | null {
  return selection === null
    ? null
    : { providerId: selection.providerId, modelId: selection.modelId };
}

function normalizeModels(models: ModelEntry[]): ModelEntry[] {
  const seen = new Set<string>();
  const result: ModelEntry[] = [];
  for (const model of models) {
    const entry = normalizeModel(model);
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    result.push(entry);
  }
  return result;
}

function normalizeModel(model: ModelEntry): ModelEntry {
  const id = model.id.trim();
  // 旧配置只有 vision：升级成模态列表，读写都继续用 vision 判断图片输入。
  const inputModalities = normalizeModalities(model.inputModalities, model.vision === true);
  const outputModalities = normalizeModalities(model.outputModalities, false);
  const entry: ModelEntry = {
    id,
    name: normalizeModelName(model),
    enabled: model.enabled !== false,
    // 老配置里没有这两个字段：按出厂默认值补齐（200K 窗口 / 64K 输出）。
    contextWindow:
      typeof model.contextWindow === "number" && model.contextWindow > 0
        ? Math.round(model.contextWindow)
        : DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens:
      typeof model.maxOutputTokens === "number" && model.maxOutputTokens > 0
        ? Math.round(model.maxOutputTokens)
        : DEFAULT_MAX_OUTPUT_TOKENS,
    inputModalities,
    outputModalities,
  };
  if (inputModalities.includes("image")) entry.vision = true;
  if (model.reasoning === true) entry.reasoning = true;
  if (model.toolCall === true) entry.toolCall = true;
  else if (model.toolCall === false) entry.toolCall = false;
  if (model.structuredOutput === true) entry.structuredOutput = true;
  return entry;
}

const MODALITIES: ModelModality[] = ["text", "image", "pdf", "audio", "video"];

/** 只保留认识的模态；旧配置没有列表时按 vision 补 image，否则缺省 text。 */
function normalizeModalities(
  input: ModelModality[] | undefined,
  vision: boolean,
): ModelModality[] {
  const result: ModelModality[] = [];
  for (const item of input ?? []) {
    if (MODALITIES.includes(item) && !result.includes(item)) result.push(item);
  }
  if (vision && !result.includes("image")) result.push("image");
  if (result.length === 0) result.push("text");
  return result;
}

function readModalities(input: unknown): ModelModality[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return normalizeModalities(
    input.filter((item): item is ModelModality => MODALITIES.includes(item as ModelModality)),
    false,
  );
}

function normalizeCompactionThreshold(input: unknown): number {
  if (typeof input !== "number" || !Number.isFinite(input)) return DEFAULT_COMPACTION_THRESHOLD;
  return Math.min(
    MAX_COMPACTION_THRESHOLD,
    Math.max(MIN_COMPACTION_THRESHOLD, Math.round(input)),
  );
}

function normalizeModelName(model: ModelEntry): string {
  const name = model.name.trim();
  return name === "" ? model.id : name;
}

function normalizeProtocol(input: unknown): ProviderProtocol {
  return PROTOCOLS.includes(input as ProviderProtocol)
    ? (input as ProviderProtocol)
    : "openai-chat";
}

/**
 * 只去空格和尾斜杠，不替用户补默认地址。
 *
 * 设置页是边改边存的：新增供应商时 Base URL 往往还空着，如果这里补一个默认地址，
 * 那份「半成品」就会以另一个地址落盘，用户回头看到的是自己没填过的域名。
 * 空地址的供应商在业界就是「还没配置好」，侧栏状态点会提示，不应该妨碍保存。
 */
function normalizeBaseURL(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function requiresApiKey(baseURL: string): boolean {
  let host = "";
  try {
    host = new URL(baseURL).hostname;
  } catch {
    return false;
  }
  return HOSTS_REQUIRING_KEY.some((pattern) => pattern.test(host));
}


function readLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  if (text === "") return fallback;
  return text.slice(0, MAX_LABEL_CHARS);
}

function readModelModalities(input: unknown): ModelModality[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return input.filter((item): item is ModelModality => MODALITIES.includes(item as ModelModality));
}

/** 导入校验：Base URL 必须是 https（本机地址才允许 http），挡住把 Key 发到明文链路。 */
function validateImportedBaseURL(value: unknown, providerName: string): string {
  const raw = typeof value === "string" ? normalizeBaseURL(value) : "";
  if (raw === "") throw new Error(`供应商「${providerName}」缺少 Base URL。`);
  if (raw.length > MAX_URL_CHARS) throw new Error(`供应商「${providerName}」的 Base URL 过长。`);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`供应商「${providerName}」的 Base URL 不合法。`);
  }
  const host = parsed.hostname.toLowerCase();
  const local =
    host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
    throw new Error(`供应商「${providerName}」的 Base URL 必须使用 https://（本机地址除外）。`);
  }
  return raw;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
