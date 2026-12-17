import fs from "node:fs";
import path from "node:path";

import type {
  ModelCatalogInfo,
  ModelCatalogQuery,
  ModelModality,
} from "@shared/types";

import type { RootPaths } from "../workspace/paths";
import { GOODJOB_USER_AGENT } from "../user-agent";

/**
 * models.dev 模型库（https://models.dev/api.json）的只读查询。
 *
 * 设置页选中 / 输入一个模型 ID 后，用它自动填展示名、上下文窗口、输出上限和
 * 输入输出模态 / 能力（思考、工具调用、结构化输出、文件附件等）。整个文件约
 * 7MB，所以只在这里下载一次：内存缓存 6 小时，磁盘缓存放在根目录 `cache/`
 * 下，断网时回退到最后一次成功的结果。
 *
 * 这里不涉及任何 API Key，也不把整份模型库发给渲染层：渲染层一次只查一个 ID。
 */

const CATALOG_URL = "https://models.dev/api.json";
const FETCH_TIMEOUT_MS = 20_000;
/** 内存 / 磁盘缓存的新鲜期：6 小时后下次查询再拉一次。 */
const FRESH_MS = 6 * 60 * 60 * 1000;

type RawRecord = Record<string, unknown>;

interface CatalogHit {
  providerKey: string;
  providerName: string;
  apiHost: string | null;
  model: RawRecord;
}

interface CatalogIndex {
  hits: CatalogHit[];
  byModelId: Map<string, CatalogHit[]>;
  byCanonicalId: Map<string, CatalogHit[]>;
}

interface CachedCatalog {
  fetchedAt: number;
  data: unknown;
}

interface LoadedCatalog {
  root: string;
  at: number;
  index: CatalogIndex;
}

let loaded: LoadedCatalog | null = null;
let inflight: Promise<CatalogIndex> | null = null;

/** 查一个模型 ID 的基础信息；本地没有这份模型库且拉取失败时抛错（设置页只提示、不阻断保存）。 */
export async function lookupModelCatalog(
  paths: RootPaths,
  query: ModelCatalogQuery,
): Promise<ModelCatalogInfo | null> {
  const modelId = normalizeModelId(query.modelId);
  if (modelId === "") return null;

  const index = await loadCatalog(paths);
  const candidates = uniqueHits([
    ...(index.byModelId.get(modelId) ?? []),
    ...(index.byCanonicalId.get(modelId) ?? []),
  ]);
  if (candidates.length === 0) return null;

  const best = candidates
    .map((hit) => ({ hit, score: scoreHit(hit, query, modelId) }))
    .sort((left, right) => right.score - left.score)[0];
  if (best === undefined) return null;
  const info = toCatalogInfo(best.hit);
  if (info.id === "") info.id = modelId;
  if (info.name === "") info.name = info.id;
  return info;
}

async function loadCatalog(paths: RootPaths): Promise<CatalogIndex> {
  if (loaded !== null && loaded.root === paths.root && Date.now() - loaded.at < FRESH_MS) {
    return loaded.index;
  }
  if (inflight !== null) return await inflight;

  inflight = (async (): Promise<CatalogIndex> => {
    const disk = readCache(paths.modelCatalog);
    if (disk !== null && Date.now() - disk.fetchedAt < FRESH_MS) {
      const index = buildIndex(disk.data);
      loaded = { root: paths.root, at: disk.fetchedAt, index };
      return index;
    }

    try {
      const response = await fetch(CATALOG_URL, {
        headers: { accept: "application/json", "user-agent": GOODJOB_USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: unknown = await response.json();
      if (!isRecord(data) || Object.keys(data).length === 0) {
        throw new Error("接口返回了空的模型库");
      }
      const index = buildIndex(data);
      writeCache(paths.modelCatalog, { fetchedAt: Date.now(), data });
      loaded = { root: paths.root, at: Date.now(), index };
      return index;
    } catch (caught) {
      // 断网 / 接口挂了：有旧缓存就继续用（哪怕过期），没有才把错误交给设置页。
      if (disk !== null) {
        const index = buildIndex(disk.data);
        loaded = { root: paths.root, at: disk.fetchedAt, index };
        return index;
      }
      throw new Error(`读取 models.dev 模型库失败：${describe(caught)}`);
    }
  })().finally(() => {
    inflight = null;
  });

  return await inflight;
}

function buildIndex(data: unknown): CatalogIndex {
  const hits: CatalogHit[] = [];
  const byModelId = new Map<string, CatalogHit[]>();
  const byCanonicalId = new Map<string, CatalogHit[]>();
  if (!isRecord(data)) return { hits, byModelId, byCanonicalId };

  for (const [providerKey, rawProvider] of Object.entries(data)) {
    if (!isRecord(rawProvider)) continue;
    const providerName = text(rawProvider.name) ?? providerKey;
    const apiHost = hostOf(text(rawProvider.api));
    const models = rawProvider.models;
    if (!isRecord(models)) continue;

    for (const rawModel of Object.values(models)) {
      if (!isRecord(rawModel)) continue;
      const id = normalizeModelId(text(rawModel.id) ?? "");
      if (id === "") continue;
      const hit: CatalogHit = { providerKey, providerName, apiHost, model: rawModel };
      hits.push(hit);
      push(byModelId, id, hit);
      const canonical = normalizeModelId(text(rawModel.canonical_model_id) ?? "");
      if (canonical !== "" && canonical !== id) push(byCanonicalId, canonical, hit);
    }
  }

  return { hits, byModelId, byCanonicalId };
}

function toCatalogInfo(hit: CatalogHit): ModelCatalogInfo {
  const model = hit.model;
  const limit = isRecord(model.limit) ? model.limit : {};
  const modalities = isRecord(model.modalities) ? model.modalities : {};
  const inputModalities = modalitiesOf(modalities.input);
  const outputModalities = modalitiesOf(modalities.output);
  const cost = isRecord(model.cost) ? model.cost : {};
  const info: ModelCatalogInfo = {
    id: text(model.id) ?? "",
    name: text(model.name) ?? text(model.id) ?? "",
    providerId: hit.providerKey,
    providerName: hit.providerName,
    inputModalities,
    outputModalities,
    reasoning: model.reasoning === true,
    vision: inputModalities.includes("image"),
    toolCall: model.tool_call === true,
    structuredOutput: model.structured_output === true,
    attachment: model.attachment === true,
    temperature: model.temperature !== false,
    openWeights: model.open_weights === true,
  };
  const description = text(model.description);
  if (description !== undefined) info.description = description;
  const contextWindow = positive(limit.context);
  if (contextWindow !== undefined) info.contextWindow = contextWindow;
  const maxOutputTokens = positive(limit.output);
  if (maxOutputTokens !== undefined) info.maxOutputTokens = maxOutputTokens;
  const knowledge = text(model.knowledge);
  if (knowledge !== undefined) info.knowledge = knowledge;
  const releaseDate = text(model.release_date);
  if (releaseDate !== undefined) info.releaseDate = releaseDate;
  const lastUpdated = text(model.last_updated);
  if (lastUpdated !== undefined) info.lastUpdated = lastUpdated;
  const costInfo: NonNullable<ModelCatalogInfo["cost"]> = {};
  const inputCost = numberOf(cost.input);
  if (inputCost !== undefined) costInfo.input = inputCost;
  const outputCost = numberOf(cost.output);
  if (outputCost !== undefined) costInfo.output = outputCost;
  const cacheRead = numberOf(cost.cache_read);
  if (cacheRead !== undefined) costInfo.cacheRead = cacheRead;
  const cacheWrite = numberOf(cost.cache_write);
  if (cacheWrite !== undefined) costInfo.cacheWrite = cacheWrite;
  if (Object.keys(costInfo).length > 0) info.cost = costInfo;
  return info;
}

/** 同一模型 ID 在 models.dev 里会出现在官方和几十个中转站：按当前供应商 + 官方来源排序。 */
const CANONICAL_PROVIDERS = new Set([
  "openai",
  "anthropic",
  "google",
  "google-vertex",
  "deepseek",
  "mistral",
  "xai",
  "groq",
  "cohere",
  "togetherai",
  "fireworks-ai",
  "perplexity",
  "moonshotai",
  "zhipuai",
  "alibaba",
  "minimax",
  "meta",
  "openrouter",
]);

const HOST_HINTS: Array<[RegExp, string]> = [
  [/(^|\.)openai\.com$/i, "openai"],
  [/(^|\.)anthropic\.com$/i, "anthropic"],
  [/(^|\.)googleapis\.com$/i, "google"],
  [/(^|\.)deepseek\.com$/i, "deepseek"],
  [/(^|\.)openrouter\.ai$/i, "openrouter"],
  [/(^|\.)moonshot\.(ai|cn)$/i, "moonshotai"],
  [/(^|\.)bigmodel\.cn$/i, "zhipuai"],
  [/(^|\.)dashscope\.aliyuncs\.com$/i, "alibaba"],
  [/(^|\.)minimax\.(io|cn)$/i, "minimax"],
  [/(^|\.)mistral\.ai$/i, "mistral"],
  [/(^|\.)x\.ai$/i, "xai"],
  [/(^|\.)groq\.com$/i, "groq"],
];

function scoreHit(hit: CatalogHit, query: ModelCatalogQuery, modelId: string): number {
  let score = 0;
  const baseHost = hostOf(query.baseURL);
  if (baseHost !== null && hit.apiHost !== null && baseHost === hit.apiHost) score += 100;
  if (baseHost !== null) {
    for (const [pattern, key] of HOST_HINTS) {
      if (pattern.test(baseHost) && hit.providerKey === key) {
        score += 90;
        break;
      }
    }
  }

  const providerName = (query.providerName ?? "").trim().toLowerCase();
  if (providerName !== "") {
    if (hit.providerKey.toLowerCase() === providerName) score += 70;
    if (hit.providerName.toLowerCase() === providerName) score += 70;
  }

  if (CANONICAL_PROVIDERS.has(hit.providerKey)) score += 10;
  // 同一供应商里模型 ID 自身精确命中永远优先于 canonical_model_id 的间接命中。
  if (normalizeModelId(text(hit.model.id) ?? "") === modelId) score += 5;
  return score;
}

function readCache(file: string): CachedCatalog | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isRecord(parsed)) return null;
    if (typeof parsed.fetchedAt !== "number" || !Number.isFinite(parsed.fetchedAt)) return null;
    if (!isRecord(parsed.data) || Object.keys(parsed.data).length === 0) return null;
    return { fetchedAt: parsed.fetchedAt, data: parsed.data };
  } catch {
    return null;
  }
}

function writeCache(file: string, value: CachedCatalog): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // 7MB 的缓存不 pretty-print，节省一半磁盘与写入时间。
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch {
    // 缓存写不进去不影响本次查询；下次启动重新下载即可。
  }
}

function uniqueHits(hits: CatalogHit[]): CatalogHit[] {
  const seen = new Set<string>();
  const result: CatalogHit[] = [];
  for (const hit of hits) {
    const key = `${hit.providerKey}\u0000${text(hit.model.id) ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(hit);
  }
  return result;
}

function push(map: Map<string, CatalogHit[]>, key: string, hit: CatalogHit): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [hit]);
  else list.push(hit);
}

function modalitiesOf(input: unknown): ModelModality[] {
  if (!Array.isArray(input)) return ["text"];
  const result: ModelModality[] = [];
  for (const item of input) {
    if (
      (item === "text" ||
        item === "image" ||
        item === "pdf" ||
        item === "audio" ||
        item === "video") &&
      !result.includes(item)
    ) {
      result.push(item);
    }
  }
  return result.length > 0 ? result : ["text"];
}

function normalizeModelId(value: string): string {
  return value.trim().replace(/^models\//i, "").toLowerCase();
}

function hostOf(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function positive(value: unknown): number | undefined {
  const number = numberOf(value);
  return number !== undefined && number > 0 ? Math.round(number) : undefined;
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(caught: unknown): string {
  if (caught instanceof Error && caught.message.trim() !== "") return caught.message;
  return "网络不可用";
}
