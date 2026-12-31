import type {
  VoiceKind,
  VoiceModelOption,
  VoiceVoiceCatalog,
  VoiceVoiceOption,
} from "@shared/types";

import { GOODJOB_USER_AGENT } from "../../user-agent";
import { VoiceError } from "./protocol";

/*
 * 语音模型 / 音色的官方清单。
 *
 * - 模型：百炼「查询模型列表」接口 `GET https://{WorkspaceId}.…maas.aliyuncs.com/api/v1/models`，
 *   按能力筛选。TTS 取 `TTS` 里的 qwen-audio 文生音模型（3.1 起只标 `TTS`，不再标
 *   `Realtime-Text-to-Speech`；Audiogen 的 3.1-tts-next 另走一套协议，排除），
 *   ASR 同时查 `Realtime-ASR` 与 `ASR` 两种能力（qwen-audio-4-asr-streaming 只标
 *   `ASR`，不再标 `Realtime-ASR`），再只留下 `qwen-audio-*-streaming` 的实时流式模型。
 *   Key 只在 main 里用，不出进程。
 * - 音色：官方「Qwen-Audio-TTS音色列表」页面（Markdown 版）。百炼没有列音色的 REST 接口，
 *   所以这里读文档页；取不到时回落到内置快照，设置页会注明。
 *
 * 纯解析函数（`parseModelList` / `parseVoiceDoc`）单独导出，冒烟脚本直接喂样例。
 * 火山引擎与 AssemblyAI 没有模型 / 音色列表接口，清单按官方文档内置（见各自小节）。
 */

const MODELS_PATH = "/api/v1/models";
const PAGE_SIZE = 100;
const TIMEOUT_MS = 15_000;

export const VOICE_DOC_URL =
  "https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list.md";

/** 去掉用户可能粘进来的协议头与尾部斜杠。 */
function normalizeEndpoint(endpoint: string): string {
  return endpoint.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/** 官方模型列表接口；筛选条件与 AOQ 能跑的两类模型对齐。 */
export function buildModelsUrl(endpoint: string, kind: VoiceKind): string {
  const params = new URLSearchParams({
    page_no: "1",
    page_size: String(PAGE_SIZE),
  });
  if (kind === "tts") {
    params.set("capabilities", "TTS");
    params.set("name", "qwen-audio");
  } else {
    // qwen-audio-3.x 的实时模型标 Realtime-ASR，4.x 标 ASR：两种都要查。
    params.append("capabilities", "Realtime-ASR");
    params.append("capabilities", "ASR");
    // 同一能力下还有 paraformer / fun-asr 等模型，这里只取 qwen-audio 这一支。
    params.set("name", "qwen-audio");
  }
  return `https://${normalizeEndpoint(endpoint)}${MODELS_PATH}?${params.toString()}`;
}

/** 解析 `GET /api/v1/models` 的响应；结构不认识时抛 `voice_task_failed`。 */
export function parseModelList(input: unknown, kind: VoiceKind): VoiceModelOption[] {
  const models = readModelObjects(input);
  if (models === null) {
    throw new VoiceError("voice_task_failed", "百炼返回的模型列表格式变了，暂时读不出来。");
  }
  const seen = new Set<string>();
  const options: VoiceModelOption[] = [];
  for (const item of models) {
    const id = typeof item.model === "string" ? item.model.trim() : "";
    if (id === "" || seen.has(id)) continue;
    if (kind === "asr" && !isStreamingAsrModel(id)) continue;
    if (kind === "tts" && !isQwenAudioTtsModel(item, id)) continue;
    seen.add(id);
    options.push({
      id,
      name:
        typeof item.name === "string" && item.name.trim() !== ""
          ? item.name.trim()
          : id,
      description: typeof item.description === "string" ? item.description.trim() : "",
    });
  }
  return options;
}

/**
 * 实时流式识别模型：`qwen-audio-4-asr-streaming`、`qwen-audio-3.1-asr-flash-streaming` 等。
 * 非流式的 `qwen-audio-4-asr` / `-filetrans` / `-message` 走另一套（整段音频 / 对话）接口，
 * 不能列进来。
 */
function isStreamingAsrModel(id: string): boolean {
  return id.startsWith("qwen-audio-") && id.endsWith("-streaming");
}

/**
 * Qwen-Audio-TTS 的实时合成任务只发文本。`qwen-audio-3.1-tts-next` 是 Audiogen
 * （还能输入参考音频，输出整段声景），协议和任务参数都不同，不能列进来。
 */
function isQwenAudioTtsModel(item: Record<string, unknown>, id: string): boolean {
  if (!id.startsWith("qwen-audio-")) return false;
  const meta = isRecord(item.inference_metadata) ? item.inference_metadata : null;
  if (meta === null) return true;
  const inputs = Array.isArray(meta.request_modality) ? meta.request_modality : [];
  const outputs = Array.isArray(meta.response_modality) ? meta.response_modality : [];
  // 老版本接口不带模态信息时只按模型 ID 判断，别把整个列表过滤空。
  if (inputs.length === 0 && outputs.length === 0) return true;
  return outputs.includes("Audio") && !inputs.includes("Audio");
}

function readModelObjects(input: unknown): Record<string, unknown>[] | null {
  if (!isRecord(input) || !isRecord(input.output)) return null;
  const models = input.output.models;
  if (!Array.isArray(models)) return null;
  return models.filter(isRecord);
}

/** 拉模型列表。错误都换成能直接显示在设置页的中文说明。 */
export async function fetchVoiceModels(
  endpoint: string,
  apiKey: string,
  kind: VoiceKind,
): Promise<VoiceModelOption[]> {
  const url = buildModelsUrl(endpoint, kind);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
        "user-agent": GOODJOB_USER_AGENT,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (cause) {
    throw new VoiceError(
      "voice_connect_failed",
      `连不上百炼的模型列表接口（${describe(cause)}）。检查网络和接入域名，例如 trial.cn-beijing.maas.aliyuncs.com。`,
    );
  }

  const body = await response.text();
  if (!response.ok) {
    throw new VoiceError(
      response.status === 401 || response.status === 403 ? "voice_auth_failed" : "voice_connect_failed",
      httpMessage(response.status, body),
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new VoiceError("voice_task_failed", "百炼返回的模型列表不是 JSON，可能被网关拦截了。");
  }
  return parseModelList(parsed, kind);
}

/**
 * 从官方音色列表页里取某个模型的系统音色；读不到时用内置快照并带上原因。
 */
export async function fetchVoiceCatalog(model: string): Promise<VoiceVoiceCatalog> {
  let warning: string | null = null;
  try {
    const response = await fetch(VOICE_DOC_URL, {
      headers: { accept: "text/markdown, text/plain", "user-agent": GOODJOB_USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const voices = parseVoiceDoc(await response.text(), model);
    if (voices.length > 0) {
      return { model, voices, source: "official", warning: null };
    }
    warning = `官方音色列表里没有 ${model} 的音色。`;
  } catch (cause) {
    warning = `读取官方音色列表失败（${describe(cause)}），先用内置列表。`;
  }
  return { model, voices: BUILTIN_VOICES[model] ?? [], source: "builtin", warning };
}

/**
 * 解析官方音色文档：找到 `### {model}` 这一节，按表格行提取 `名称` / `voice参数` /
 * `性别` / `特质`。文档里两种写法（`<strong>` 与 Markdown 粗体）都兼容。
 */
export function parseVoiceDoc(markdown: string, model: string): VoiceVoiceOption[] {
  const heading = new RegExp(`^###\\s+${escapeRegExp(model)}\\b.*$`, "m").exec(markdown);
  if (heading === null) return [];
  const rest = markdown.slice(heading.index + heading[0].length);
  // 下一个二级～六级标题都算本节结束（4.x 的模型节里有 `#### 语言、方言和口音` 子表）。
  const next = /^#{2,6}\s/m.exec(rest);
  const section = next === null ? rest : rest.slice(0, next.index);

  const seen = new Set<string>();
  const voices: VoiceVoiceOption[] = [];
  for (const row of section.split(/<tr\b[^>]*>/).slice(1)) {
    const voice = parseVoiceRow(row);
    if (voice === null || seen.has(voice.id)) continue;
    seen.add(voice.id);
    voices.push(voice);
  }
  return voices;
}

/**
 * 解析一行音色表格。两种写法：
 * - 3.x：单个单元格里 `**voice 参数**: <code>...</code>` + `**名称**` / `**性别**` / `**特质**`；
 * - 4.x：`<td>名称</td><td><code>voice_id\_v4</code></td><td>性别</td><td>功能适配标签</td>`。
 */
function parseVoiceRow(row: string): VoiceVoiceOption | null {
  const labeled = readVoiceId(row);
  if (labeled !== "") {
    const brand = readField(row, "名称");
    const gender = readField(row, "性别");
    const trait = readField(row, "特质");
    return {
      id: labeled,
      name: brand === "" ? labeled : brand,
      description: [gender, trait].filter((part) => part !== "").join(" · "),
    };
  }
  const cells = readCells(row);
  if (cells.length < 4) return null;
  const id = unescapeId(cells[1] ?? "");
  if (id === "" || /\s/.test(id)) return null;
  const name = (cells[0] ?? "").trim();
  const gender = (cells[2] ?? "").trim();
  const trait = (cells[3] ?? "").trim();
  return {
    id,
    name: name === "" ? id : name,
    description: [gender, trait].filter((part) => part !== "").join(" · "),
  };
}

/** 表格行的 `<td>` 单元格文本（去标签、还原 `\_`）。 */
function readCells(row: string): string[] {
  const cells: string[] = [];
  for (const match of row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)) {
    const raw = match[1] ?? "";
    const text = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    cells.push(unescapeId(text));
  }
  return cells;
}

function unescapeId(value: string): string {
  return value.replace(/\\_/g, "_").replace(/[\\*]/g, "").trim();
}

function readVoiceId(row: string): string {
  const patterns = [
    /<strong>\s*voice\s*参数\s*<\/strong>\s*[:：]\s*(?:<code>)?([A-Za-z0-9_.\\-]+)/i,
    /\*\*\s*voice\s*参数\s*\*\*\s*[:：]\s*(?:<code>)?([A-Za-z0-9_.\\-]+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(row);
    if (match !== null) return (match[1] ?? "").replace(/\\_/g, "_").trim();
  }
  return "";
}

/** 取表格单元格里 `名称` / `性别` / `特质` 这类字段的值。 */
function readField(row: string, label: string): string {
  const patterns = [
    new RegExp(`<strong>\\s*${label}\\s*</strong>\\s*[:：]\\s*([^<\\n]+)`),
    new RegExp(`\\*\\*\\s*${label}\\s*\\*\\*\\s*[:：]\\s*([^<\\n]+)`),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(row);
    if (match !== null) {
      return (match[1] ?? "").replace(/[\\*]/g, "").replace(/\\_/g, "_").trim();
    }
  }
  return "";
}

function httpMessage(status: number, body: string): string {
  const detail = readApiMessage(body);
  if (status === 401 || status === 403) {
    return `百炼没有接受这个 API Key（HTTP ${status}）${detail === "" ? "" : `：${detail}`}。确认 Key 属于当前业务空间。`;
  }
  if (status === 404) {
    return "这个接入域名上没有模型列表接口（HTTP 404）：填业务空间域名，例如 {WorkspaceId}.cn-beijing.maas.aliyuncs.com，或试用域名 trial.cn-beijing.maas.aliyuncs.com。";
  }
  return `百炼的模型列表接口返回 HTTP ${status}${detail === "" ? "" : `：${detail}`}。`;
}

function readApiMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed)) {
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") return parsed.message.trim();
      if (isRecord(parsed.error) && typeof parsed.error.message === "string") {
        return parsed.error.message.trim();
      }
    }
  } catch {
    // 网关可能直接回一段 HTML，交给下面截断。
  }
  const text = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, 160);
}

function describe(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === "TimeoutError") return "请求超时";
    return cause.message;
  }
  return String(cause);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 内置音色快照：官方文档页取不到时的兜底。覆盖 qwen-audio-4-tts 与 3.0 的两个模型，
 * 取值来自官方音色列表。
 */
export const BUILTIN_VOICES: Record<string, VoiceVoiceOption[]> = {
  "qwen-audio-4-tts": [
    { id: "longanlingxin_v4", name: "龙安灵心", description: "女 · 社交陪伴（旗舰音色）" },
    { id: "longanlingxi_v4", name: "龙安灵希", description: "女 · 社交陪伴（精品中文）" },
    { id: "longanfengyue_v4", name: "龙安风悦", description: "女 · 社交陪伴（精品中文）" },
    { id: "tangxiaoning_v4", name: "唐小柠", description: "女 · 小女孩" },
    { id: "longanhuan_v4", name: "龙安欢", description: "女 · 社交陪伴" },
    { id: "xunanchuan_v4", name: "许南川", description: "男 · 社交陪伴" },
    { id: "fangqingyue_v4", name: "方清越", description: "女 · 体育解说" },
    { id: "hanjinzhou_v4", name: "韩劲舟", description: "男 · 体育解说" },
    { id: "heyaochen_v4", name: "贺曜辰", description: "男 · 体育解说" },
    { id: "zhouzhiheng_v4", name: "周知衡", description: "男 · 体育解说" },
    { id: "chenganhe_v4", name: "程安和", description: "女 · 客服" },
    { id: "linyujia_v4", name: "林语嘉", description: "女 · 客服" },
    { id: "qiaoqingyou_v4", name: "乔晴悠", description: "女 · 客服" },
    { id: "suyuan_v4", name: "苏予安", description: "女 · 客服" },
    { id: "fangtinglan_v4", name: "方庭岚", description: "女 · 客服" },
    { id: "chenzhaoyang_v4", name: "陈昭阳", description: "男 · 客服" },
    { id: "liangmoheng_v4", name: "梁墨衡", description: "男 · 说书人" },
    { id: "suhuaining_v4", name: "苏怀宁", description: "女 · 有声书" },
    { id: "chengshuyan_v4", name: "程书晏", description: "男 · 有声书" },
    { id: "Ethan_v4", name: "Ethan", description: "男 · 英文男声" },
    { id: "Claire_v4", name: "Claire", description: "女 · 英文女声" },
    { id: "Beth_v4", name: "Beth", description: "女 · 美式女声" },
    { id: "Cally_v4", name: "Cally", description: "女 · 美式女声" },
    { id: "Abby_v4", name: "Abby", description: "女 · 美式女声" },
    { id: "xuyanchu_v4", name: "许言初", description: "女 · 新闻播报、有声书" },
    { id: "wenhuaizhi_v4", name: "闻怀之", description: "女 · 新闻播报、有声书、广告营销、客服助手、旁白" },
    { id: "huozhuoshi_v4", name: "霍拙石", description: "男 · 有声书、广告营销、旁白" },
    { id: "longxiaoxia_v4", name: "龙小夏", description: "女 · 语音助手" },
    { id: "yuxiaoyun_v4", name: "于小云", description: "女 · 广告营销、广播、客服助手、旁白" },
    { id: "anmingyuan_v4", name: "安明远", description: "男 · 广告营销、有声书、旁白" },
    { id: "longling_v4", name: "龙铃", description: "女 · 童声" },
    { id: "longniuniu_v4", name: "龙牛牛", description: "男 · 消费电子-儿童有声书" },
    { id: "longxiu_v4", name: "龙修", description: "男 · 有声书" },
  ],
  "qwen-audio-3.0-tts-flash": [
    { id: "longanfengyue", name: "龙安风悦", description: "女 · 自然亲切音" },
    { id: "longanyuanfei", name: "龙安元妃", description: "女 · 高傲妃子音" },
    { id: "longanlingxi", name: "龙安灵希", description: "女 · 可爱甜美音" },
    { id: "longanxiaoxin", name: "龙安小昕", description: "女 · 亲切活泼音" },
    { id: "longanhuan_v3.6", name: "龙安欢", description: "女" },
    { id: "longjielidou_v3.6", name: "龙杰力豆", description: "男 · 天真男童" },
    { id: "longpaopao_v3.6", name: "龙泡泡", description: "女 · 软糯可爱音" },
    { id: "longhuohuo_v3.6", name: "龙火火", description: "男 · 顽皮少年音" },
    { id: "longchuanshu_v3.6", name: "龙川叔", description: "男 · 川普大叔音" },
    { id: "loongmary", name: "loongmary", description: "女 · 温暖英音" },
    { id: "loongeva_v3.6", name: "loongeva", description: "女 · 高智美音" },
    { id: "loongjohn", name: "loongJohn", description: "男 · 沉稳亲切美音" },
  ],
  "qwen-audio-3.0-tts-plus": [
    { id: "longanlingxin", name: "龙安灵心", description: "女 · 知心温暖音" },
    { id: "longanlufeng", name: "龙安鲁风", description: "男 · 明亮开朗音" },
  ],
};

// —— 火山引擎（豆包语音）——

/*
 * 火山引擎没有「列出模型 / 音色」的 REST 接口，模型与音色都按官方文档整理成
 * 内置清单。3.0 双向流式合成只支持 3.0 音色；实时识别模型目前固定为
 * `seed-asr-realtime-2.0`。清单里预选最新的 3.0 模型 / 默认音色。
 */

export const VOLCENGINE_TTS_MODELS: VoiceModelOption[] = [
  {
    id: "doubao-seed-tts-3.0",
    name: "豆包语音合成 3.0",
    description: "双向流式 · 最新 3.0 大模型",
  },
];

export const VOLCENGINE_ASR_MODELS: VoiceModelOption[] = [
  {
    id: "seed-asr-realtime-2.0",
    name: "豆包实时语音识别 2.0",
    description: "WebSocket 实时流式 · Server VAD 自动分句",
  },
];

/** 默认模型：取清单第一项（最新的 3.0 / 2.0）。 */
export const VOLCENGINE_DEFAULT_TTS_MODEL = VOLCENGINE_TTS_MODELS[0]!.id;
export const VOLCENGINE_DEFAULT_ASR_MODEL = VOLCENGINE_ASR_MODELS[0]!.id;
/** 默认音色：Tina老师 3.0，面试官口播清晰。 */
export const VOLCENGINE_DEFAULT_VOICE = "multi_female_yingyujiaoxue_v3_uranus_bigtts";

/** 官方 3.0 音色清单（按场景挑常用项，设置页仍可手动输入其它音色 ID）。 */
export const VOLCENGINE_VOICES: VoiceVoiceOption[] = [
  { id: "multi_female_wenrouxiaoya_v3_uranus_bigtts", name: "温柔小雅 3.0", description: "女 · 温和亲切" },
  { id: "multi_female_zhixingnv_v3_uranus_bigtts", name: "知性女声 3.0", description: "女 · 知性沉稳" },
  { id: "multi_female_wenroushunv_v3_uranus_bigtts", name: "温柔淑女 3.0", description: "女 · 温柔自然" },
  { id: "multi_female_tuanzi_v3_uranus_bigtts", name: "团子 3.0", description: "女 · 通用" },
  { id: "multi_female_xinlingjitang_v3_uranus_bigtts", name: "心灵鸡汤 3.0", description: "女 · 温暖治愈" },
  { id: "multi_female_kefunvsheng_v3_uranus_bigtts", name: "暖阳女声 3.0", description: "女 · 客服场景" },
  { id: "multi_female_huoliyingxiao_nv_v3_uranus_bigtts", name: "活力小满 3.0", description: "女 · 活力营销" },
  { id: "multi_female_yingyujiaoxue_v3_uranus_bigtts", name: "Tina老师 3.0", description: "女 · 教学" },
  { id: "multi_female_xiaoxue_v3_uranus_bigtts", name: "儿童绘本 3.0", description: "女 · 有声阅读" },
  { id: "multi_female_shaoergushi_v3_uranus_bigtts", name: "少儿故事 3.0", description: "女 · 有声阅读" },
  { id: "multi_female_tvbnv_v3_uranus_bigtts", name: "TVB女声 3.0", description: "女 · 视频配音" },
  { id: "multi_female_qiaopinv_v3_uranus_bigtts", name: "俏皮女声 3.0", description: "女 · 俏皮" },
  { id: "multi_female_peiqi_v3_uranus_bigtts", name: "佩奇猪 3.0", description: "女 · 童声" },
  { id: "multi_male_taocheng_v3_uranus_bigtts", name: "小天 3.0", description: "男 · 通用" },
  { id: "multi_male_m191_v3_uranus_bigtts", name: "云舟 3.0", description: "男 · 通用" },
  { id: "multi_male_youyoujunzi_v3_uranus_bigtts", name: "悠悠君子 3.0", description: "男 · 从容" },
  { id: "multi_male_yangguangqingnian_v3_uranus_bigtts", name: "阳光青年 3.0", description: "男 · 阳光" },
  { id: "multi_male_xuanyijieshuo_v3_uranus_bigtts", name: "悬疑解说 3.0", description: "男 · 有声阅读" },
  { id: "multi_male_shenyeboke_v3_uranus_bigtts", name: "深夜播客 3.0", description: "男 · 播客" },
  { id: "multi_male_qingcang_v3_uranus_bigtts", name: "擎苍 3.0", description: "男 · 有声阅读" },
  { id: "multi_male_yizhipiannan_v3_uranus_bigtts", name: "译制片男 3.0", description: "男 · 视频配音" },
  { id: "multi_male_sunwukong_v3_uranus_bigtts", name: "猴哥 3.0", description: "男 · 角色扮演" },
  { id: "multi_male_ruyayichen_v3_uranus_bigtts", name: "儒雅逸辰 3.0", description: "男 · 儒雅" },
  { id: "multi_male_jamie_v3_uranus_bigtts", name: "Jamie 3.0", description: "男 · 英语（美式）" },
  { id: "multi_female_sarah_v3_uranus_bigtts", name: "Sarah 3.0", description: "女 · 英语（美式）" },
  { id: "multi_male_michael_kevin_v3_uranus_bigtts", name: "Michael_Kevin 3.0", description: "男 · 英语（美式）" },
  { id: "multi_male_kevin_v3_uranus_bigtts", name: "Kevin 3.0", description: "男 · 英语（美式）" },
  { id: "multi_female_myra_v3_uranus_bigtts", name: "Myra 3.0", description: "女 · 英语（美式）" },
  { id: "multi_female_changshadialectfemalevoicedb_1_v3_uranus_bigtts", name: "长沙小湘 3.0", description: "女 · 长沙话" },
  { id: "multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts", name: "粤语小滨 3.0", description: "男 · 粤语" },
  { id: "multi_female_henandialectfemalevoicedb_1_v3_uranus_bigtts", name: "豫州小妮 3.0", description: "女 · 河南话" },
  { id: "multi_female_sichuandialectfemalevoicedb_3_v3_uranus_bigtts", name: "安逸川妹 3.0", description: "女 · 四川话" },
];

export function volcengineModels(kind: VoiceKind): VoiceModelOption[] {
  return (kind === "tts" ? VOLCENGINE_TTS_MODELS : VOLCENGINE_ASR_MODELS).map((model) => ({
    ...model,
  }));
}

/** 火山引擎音色清单：同一份 3.0 音色对所有 3.0 模型可用。 */
export function volcengineVoiceCatalog(model: string): VoiceVoiceCatalog {
  return {
    model,
    voices: VOLCENGINE_VOICES.map((voice) => ({ ...voice })),
    source: "static",
    warning: null,
  };
}

// —— AssemblyAI ——

/*
 * AssemblyAI 的模型与音色也没有可直接读取的完整列表接口：
 * - 实时 STT 模型固定三种（assemblyai-stt-3-7-realtime-agent / -realtime /
 *   universal-3-6-pro），默认推荐 agent。
 * - TTS 模型两种（assemblyai-tts-1-1 支持 25 种语言，assemblyai-tts-1 仅 6 种），
 *   默认 1.1。
 * - 音色目录在控制台里有数千个（大多只能通过控制台复制 voice_id），这里按官方
 *   文档整理常用项，设置页仍支持手动输入其它音色 ID（例如声音复刻音色）。
 *
 * 实时 STT 走 wss://streaming.assemblyai.com/v3/ws（JSON Realtime 事件），
 * TTS 走 wss://tts.us.assemblyai.com/v1/ws（Generate / Flush / Audio 帧）。
 */

export const ASSEMBLYAI_TTS_MODELS: VoiceModelOption[] = [
  {
    id: "assemblyai-tts-1-1",
    name: "AssemblyAI TTS 1.1",
    description: "25 种语言 · 默认模型",
  },
  {
    id: "assemblyai-tts-1",
    name: "AssemblyAI TTS 1.0",
    description: "英 / 西 / 德 / 法 / 意 / 葡 6 种语言",
  },
];

export const ASSEMBLYAI_ASR_MODELS: VoiceModelOption[] = [
  {
    id: "assemblyai-stt-3-7-realtime-agent",
    name: "AssemblyAI STT 3.7 Realtime Agent",
    description: "32 种语言 · 面向实时语音对话 · 推荐",
  },
  {
    id: "assemblyai-stt-3-7-realtime",
    name: "AssemblyAI STT 3.7 Realtime",
    description: "32 种语言 · 会议记录 / 环境转写",
  },
  {
    id: "universal-3-6-pro",
    name: "Universal 3.6 Pro Realtime",
    description: "上一代流式旗舰模型",
  },
];

export const ASSEMBLYAI_DEFAULT_TTS_MODEL = ASSEMBLYAI_TTS_MODELS[0]!.id;
export const ASSEMBLYAI_DEFAULT_ASR_MODEL = ASSEMBLYAI_ASR_MODELS[0]!.id;
/** 默认音色：普通话默认男声 Hongbin，适合中文面试官。 */
export const ASSEMBLYAI_DEFAULT_TTS_VOICE = "aai-hongbin";

/** 六种基础语言（tts-1 也支持）；其它语言只有 tts-1-1 支持。 */
const ASSEMBLYAI_BASE_LANGUAGES = new Set([
  "english",
  "spanish",
  "german",
  "italian",
  "portuguese",
  "french",
]);

interface AssemblyAiVoice extends VoiceVoiceOption {
  /** 小写英文语言名，与 TTS 接口的 `language` 一致；用来按模型过滤。 */
  language: string;
}

const ASSEMBLYAI_VOICES: AssemblyAiVoice[] = [
  { id: "aai-hongbin", name: "Hongbin", description: "中文（普通话）· 沉稳男声", language: "chinese" },
  { id: "aai-heitung", name: "Hei-tung", description: "粤语 · 自然女声", language: "cantonese" },
  { id: "aai-montgomery", name: "Montgomery", description: "英语（美式）· 低沉沧桑男声", language: "english" },
  { id: "aai-selena", name: "Selena", description: "英语（美式）· 温暖清晰女声", language: "english" },
  { id: "aai-wallace", name: "Wallace", description: "英语 · 平静克制男声", language: "english" },
  { id: "aai-charlotte", name: "Charlotte", description: "英语（美式）· 成熟叙事女声", language: "english" },
  { id: "aai-arno", name: "Arno", description: "英语（美式）· 节奏明快男声", language: "english" },
  { id: "aai-hoyt", name: "Hoyt", description: "英语（英式）· 戏剧感男声", language: "english" },
  { id: "aai-nancy", name: "Nancy", description: "英语（英式）· 沉稳女声", language: "english" },
  { id: "aai-peter", name: "Peter", description: "英语（美式）· 通用男声", language: "english" },
  { id: "aai-darla", name: "Darla", description: "英语（美式）· 温暖女声", language: "english" },
  { id: "aai-kendra", name: "Kendra", description: "英语（美式）· 低沉从容女声", language: "english" },
  { id: "aai-antonioluis", name: "Antonio Luis", description: "西班牙语（墨西哥）· 低沉男声", language: "spanish" },
  { id: "aai-malvina", name: "Malvina", description: "西班牙语（墨西哥）· 清晰女声", language: "spanish" },
  { id: "aai-gunther", name: "Günther", description: "德语 · 流畅男声", language: "german" },
  { id: "aai-horstpeter", name: "Horst-Peter", description: "德语 · 温暖男声", language: "german" },
  { id: "aai-magdalena", name: "Magdalena", description: "德语 · 默认女声", language: "german" },
  { id: "aai-giada", name: "Giada", description: "意大利语 · 默认女声", language: "italian" },
  { id: "aai-nelson", name: "Nelson", description: "葡萄牙语 · 默认男声", language: "portuguese" },
  { id: "aai-leonce", name: "Léonce", description: "法语 · 沉稳男声", language: "french" },
  { id: "aai-donatien", name: "Donatien", description: "法语 · 默认男声", language: "french" },
  { id: "aai-kanon", name: "Kanon", description: "日语 · 默认女声", language: "japanese" },
  { id: "aai-hyerim", name: "Hyerim", description: "韩语 · 默认女声", language: "korean" },
  { id: "aai-shubham", name: "Shubham", description: "印地语 · 默认男声", language: "hindi" },
  { id: "aai-yasser", name: "Yasser", description: "阿拉伯语 · 默认男声", language: "arabic" },
  { id: "aai-tuan", name: "Tuấn", description: "越南语 · 默认男声", language: "vietnamese" },
  { id: "aai-kliment", name: "Kliment", description: "俄语 · 默认男声", language: "russian" },
  { id: "aai-egemen", name: "Egemen", description: "土耳其语 · 默认男声", language: "turkish" },
  { id: "aai-corne", name: "Corné", description: "荷兰语 · 默认男声", language: "dutch" },
  { id: "aai-mauritz", name: "Mauritz", description: "瑞典语 · 默认男声", language: "swedish" },
  { id: "aai-orla", name: "Orla", description: "丹麦语 · 默认男声", language: "danish" },
  { id: "aai-soile", name: "Soile", description: "芬兰语 · 默认女声", language: "finnish" },
  { id: "aai-oz", name: "Oz", description: "希伯来语 · 默认男声", language: "hebrew" },
  { id: "aai-espen", name: "Espen", description: "挪威语 · 默认男声", language: "norwegian" },
  { id: "aai-ina", name: "Ina", description: "罗马尼亚语 · 默认女声", language: "romanian" },
  { id: "aai-dua", name: "Dua", description: "乌尔都语 · 默认女声", language: "urdu" },
  { id: "aai-javierfernando", name: "Javier Fernando", description: "加泰罗尼亚语 · 默认男声", language: "catalan" },
  { id: "aai-marlize", name: "Marlize", description: "南非荷兰语 · 默认女声", language: "afrikaans" },
];

export function assemblyaiModels(kind: VoiceKind): VoiceModelOption[] {
  return (kind === "tts" ? ASSEMBLYAI_TTS_MODELS : ASSEMBLYAI_ASR_MODELS).map((model) => ({
    ...model,
  }));
}

/** `assemblyai-tts-1` 只列它支持的 6 种语言音色；1.1 列全部。 */
export function assemblyaiVoiceCatalog(model: string): VoiceVoiceCatalog {
  const baseOnly = model === "assemblyai-tts-1";
  return {
    model,
    voices: ASSEMBLYAI_VOICES.filter(
      (voice) => !baseOnly || ASSEMBLYAI_BASE_LANGUAGES.has(voice.language),
    ).map(({ language: _language, ...voice }) => ({ ...voice })),
    source: "static",
    warning: null,
  };
}
