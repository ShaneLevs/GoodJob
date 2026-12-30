import { APICallError, NoObjectGeneratedError } from "ai";
import { z } from "zod";

import type {
  CorpusItem,
  CorpusSuggestionSource,
  Interview,
  Job,
  WireMessage,
} from "@shared/types";

import { classifyScoringError } from "./scoring/errors";

/**
 * 面试语料库的纯逻辑（可在 jiti 冒烟里直接单测）：
 * - 整理面试：对话原文提取、rounds 兜底、过滤 / 归一化模型输出；
 * - 优化回答：确定性选材（主简历、≤5 个有 JD 的岗位、≤30 条其它语料）与提示词；
 * - 失败原因人话化。
 */

export const CORPUS_MAX_JOBS = 5;
export const CORPUS_MAX_OTHER_ITEMS = 30;
export const CORPUS_MAX_JOB_JD_CHARS = 3000;
export const CORPUS_MAX_TOTAL_JD_CHARS = 10000;
export const CORPUS_MAX_OTHER_QUESTION_CHARS = 400;
export const CORPUS_MAX_OTHER_ANSWER_CHARS = 900;
/** 用户填写的优化方向 / 要求最大字符数（超出截断）。 */
export const CORPUS_MAX_DIRECTION_CHARS = 1000;
export const CORPUS_EMPTY_ANSWER_PLACEHOLDER = "当前没有回答，请起草。";
/** 模拟面试 Agent 从语料库随机抽题：默认抽几题 / 单次最多抽几题。 */
export const CORPUS_DRAW_DEFAULT_COUNT = 5;
export const CORPUS_DRAW_MAX_COUNT = 10;
/** 主 Agent 一次批量写入语料库的上限。 */
export const CORPUS_BATCH_MAX = 30;

/** 语料问题去重键：trim + 空白归一 + 忽略大小写（主 Agent 批量生成与面试整理共用）。 */
export function normalizeCorpusQuestionKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

const CONTROL_PREFIXES = ["（面试开始", "（我选择提前结束", "（面试结束", "（系统"];
const CONTROL_PATTERN = /^（(?:面试开始|我选择提前结束|面试结束|系统)/;

export const corpusImportSchema = z.object({
  items: z.array(
    z.object({
      question: z.string(),
      answer: z.string(),
      /** 与语料库已有问题语义重复时，原样填那条已有问题；新问题留空 / 省略。 */
      duplicateOf: z.string().optional(),
    }),
  ),
});

export const corpusOptimizeSchema = z.object({
  answer: z.string().min(1),
});

export type CorpusImportOutput = z.infer<typeof corpusImportSchema>;
export type CorpusOptimizeOutput = z.infer<typeof corpusOptimizeSchema>;

export interface CorpusTranscriptTurn {
  role: "interviewer" | "candidate";
  text: string;
}

/** 从消息 part 中取正文 text，忽略工具调用、语音状态、附件等非文本 part。 */
function messageText(message: WireMessage): string {
  const pieces: string[] = [];
  for (const raw of message.parts) {
    if (typeof raw !== "object" || raw === null) continue;
    const part = raw as { type?: unknown; text?: unknown };
    if (part.type !== "text") continue;
    if (typeof part.text !== "string") continue;
    const text = part.text.trim();
    if (text !== "") pieces.push(text);
  }
  return pieces.join("\n").trim();
}

/**
 * 把 interview:<id> 会话转成问答原文：
 * 只取 user / assistant 的文本正文；系统控制消息不进入候选人回答。
 */
export function extractCorpusTranscript(messages: WireMessage[]): CorpusTranscriptTurn[] {
  const turns: CorpusTranscriptTurn[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = messageText(message);
    if (text === "") continue;
    if (message.role === "user") {
      if (CONTROL_PREFIXES.some((prefix) => text.startsWith(prefix)) || CONTROL_PATTERN.test(text)) {
        continue;
      }
      turns.push({ role: "candidate", text });
    } else {
      turns.push({ role: "interviewer", text });
    }
  }
  return turns;
}

/** 结构化 rounds 的兜底文本：只保留有题目且记录了回答的轮次（含追问）。 */
export function buildRoundsFallback(interview: Interview): string {
  if (interview.rounds.length === 0) return "";
  return interview.rounds
    .flatMap((round) => {
      const lines: string[] = [];
      const answer = round.answer.trim();
      const question = round.question.trim();
      if (question !== "" && answer !== "") {
        lines.push(`Q：${question}\nA：${answer}`);
      }
      for (const followUp of round.followUps ?? []) {
        const cleaned = followUp.trim();
        if (cleaned !== "" && answer !== "") {
          lines.push(`Q（追问）：${cleaned}\nA（同一段回答要点，如实际并非对应此题请勿硬配）：${answer}`);
        }
      }
      return lines;
    })
    .join("\n\n");
}

/** 模型返回的 items 清洗：question 与 answer 都 trim 后非空，保持原顺序；duplicateOf 非空标记语义重复。 */
export function normalizeImportItems(
  raw: Array<{ question?: unknown; answer?: unknown; duplicateOf?: unknown }>,
): Array<{ question: string; answer: string; duplicate?: boolean }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const question = typeof entry?.question === "string" ? entry.question.trim() : "";
    const answer = typeof entry?.answer === "string" ? entry.answer.trim() : "";
    if (question === "" || answer === "") return [];
    const duplicate =
      typeof entry?.duplicateOf === "string" && entry.duplicateOf.trim() !== "";
    return [duplicate ? { question, answer, duplicate: true } : { question, answer }];
  });
}

function normalizeQuestionKey(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * 从面试语料库里随机抽 count 道题（不放回，Fisher–Yates 部分洗牌）。
 * exclude 传已经抽过 / 已经问过的问题文本（按 trim + 空白归一匹配），避免重复。
 * random 可注入以便单测验证抽题分布 / 不放回；默认 Math.random。
 */
export function sampleCorpusQuestions(
  items: readonly CorpusItem[],
  options: { count?: number; exclude?: readonly string[] } = {},
  random: () => number = Math.random,
): CorpusItem[] {
  const rawCount = options.count;
  const count =
    typeof rawCount === "number" && Number.isFinite(rawCount)
      ? Math.min(CORPUS_DRAW_MAX_COUNT, Math.max(1, Math.round(rawCount)))
      : CORPUS_DRAW_DEFAULT_COUNT;
  const excluded = new Set(
    (options.exclude ?? [])
      .map((entry) => normalizeQuestionKey(entry))
      .filter((entry) => entry !== ""),
  );
  const pool = items.filter((item) => !excluded.has(normalizeQuestionKey(item.question)));
  const limit = Math.min(count, pool.length);
  for (let i = 0; i < limit; i += 1) {
    const span = pool.length - i;
    const offset = Math.min(span - 1, Math.max(0, Math.floor(random() * span)));
    const j = i + offset;
    const current = pool[i]!;
    pool[i] = pool[j]!;
    pool[j] = current;
  }
  return pool.slice(0, limit);
}

function clip(text: string, maxChars: number): { text: string; truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return { text: trimmed, truncated: false };
  return {
    text: `${trimmed.slice(0, maxChars).trimEnd()}\n…（已省略，原文过长）`,
    truncated: true,
  };
}

/**
 * 归一化任务里用户填写的额外要求 / 优化方向（投递文案与语料优化共用）：
 * trim，非字符串按空处理，超长截断。
 */
export function normalizeOptimizeDirection(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length <= CORPUS_MAX_DIRECTION_CHARS) return trimmed;
  return trimmed.slice(0, CORPUS_MAX_DIRECTION_CHARS).trimEnd();
}

export interface CorpusJobContext {
  jobId: string;
  title: string;
  jd: string;
  truncated: boolean;
}

export interface CorpusOtherContext {
  id: string;
  question: string;
  answer: string;
  truncated: boolean;
}

export interface CorpusOptimizeContext {
  resumeText: string;
  jobContexts: CorpusJobContext[];
  otherContexts: CorpusOtherContext[];
  summary: CorpusSuggestionSource;
}

/**
 * 优化回答的确定性选材：
 * - 主简历全文；
 * - 非空 JD 岗位最多 5 个：优先当前卡片来源岗位（存在且仍有 JD），其余按最近更新；
 * - 其它语料问答（排除当前卡片）按 updatedAt 新到旧最多 30 条。
 * 单条过长截断并写明省略；岗位 JD 还受总字符上限约束。
 */
export function selectOptimizeContext(input: {
  item: CorpusItem;
  jobs: Job[];
  items: CorpusItem[];
  resumeText: string;
}): CorpusOptimizeContext {
  const { item, resumeText } = input;
  const byRecent = [...input.jobs].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
  );
  const orderedJobs: Job[] = [];
  const seen = new Set<string>();
  if (item.sourceJobId !== null) {
    const source = input.jobs.find((job) => job.id === item.sourceJobId);
    if (source !== undefined && source.jd.trim() !== "") {
      orderedJobs.push(source);
      seen.add(source.id);
    }
  }
  for (const job of byRecent) {
    if (orderedJobs.length >= CORPUS_MAX_JOBS) break;
    if (seen.has(job.id) || job.jd.trim() === "") continue;
    orderedJobs.push(job);
    seen.add(job.id);
  }
  const jobContexts: CorpusJobContext[] = [];
  let jdBudget = CORPUS_MAX_TOTAL_JD_CHARS;
  for (const job of orderedJobs.slice(0, CORPUS_MAX_JOBS)) {
    if (jdBudget <= 0) break;
    const limit = Math.min(CORPUS_MAX_JOB_JD_CHARS, jdBudget);
    const raw = job.jd;
    const clipped = raw.trim().length <= limit;
    const text = clipped ? raw.trim() : `${raw.trim().slice(0, limit).trimEnd()}\n…（已省略，JD 原文过长）`;
    if (text === "") continue;
    jdBudget -= Math.min(raw.trim().length, limit);
    jobContexts.push({ jobId: job.id, title: job.title, jd: text, truncated: !clipped });
  }

  const others = input.items
    .filter((entry) => entry.id !== item.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, CORPUS_MAX_OTHER_ITEMS);
  const otherContexts: CorpusOtherContext[] = others.map((entry) => {
    const q = clip(entry.question, CORPUS_MAX_OTHER_QUESTION_CHARS);
    const a = clip(entry.answer, CORPUS_MAX_OTHER_ANSWER_CHARS);
    return {
      id: entry.id,
      question: q.text,
      answer: a.text,
      truncated: q.truncated || a.truncated,
    };
  });

  return {
    resumeText,
    jobContexts,
    otherContexts,
    summary: {
      resumeUsed: true,
      jobIds: jobContexts.map((job) => job.jobId),
      jobTitles: jobContexts.map((job) => job.title),
      otherCount: otherContexts.length,
    },
  };
}

function describeTranscript(turns: CorpusTranscriptTurn[]): string {
  if (turns.length === 0) return "（本场对话原文为空）";
  return turns
    .map((turn) => `${turn.role === "interviewer" ? "面试官" : "候选人"}：${turn.text}`)
    .join("\n\n");
}

function describeRounds(interview: Interview): string {
  if (interview.rounds.length === 0) return "（本场没有结构化题目记录）";
  return interview.rounds
    .map((round) => {
      const lines = [`题号 ${round.no}｜主问题：${round.question.trim()}`];
      const followUps = (round.followUps ?? []).map((entry) => entry.trim()).filter((entry) => entry !== "");
      if (followUps.length > 0) lines.push(`追问：${followUps.join("；")}`);
      lines.push(`记录的回答要点（仅用于对齐题号与题目，回答以对话原文为准）：${round.answer.trim() || "（未记录）"}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

/** 整理面试提示词：原文是回答最高权威，rounds 只对齐题号题目；原文缺失才退回 rounds 摘要。 */
export function buildCorpusImportPrompt(input: {
  interview: Interview;
  job: Job | null;
  transcript: CorpusTranscriptTurn[];
  fallbackFromRounds: string;
  existingQuestions?: readonly string[];
}): string {
  const { interview, job, transcript, fallbackFromRounds } = input;
  const hasTranscript = transcript.length > 0;
  const existingQuestions = (input.existingQuestions ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return [
    "你是面试语料整理助手。请把下面这场已结束的模拟面试整理成独立的面试问答卡片，供候选人以后复习。只输出 JSON，不要输出解释或 Markdown。",
    "",
    "【本场信息】",
    `岗位：${job?.title ?? "（岗位已删除或未找到）"}`,
    job !== null && job.jd.trim() !== "" ? `岗位 JD（仅作理解背景，不要照抄成回答）：\n${job.jd.trim().slice(0, 1200)}` : "",
    `模式：${interview.config.mode === "voice" ? "语音" : "文本"}`,
    interview.config.focus.trim() !== "" ? `本场侧重点：${interview.config.focus.trim()}` : "",
    "",
    "【本场结构化题目记录（只用于对齐题号与题目，不是回答的最高权威）】",
    describeRounds(interview),
    "",
    "【本场完整对话原文（回答的最高权威）】",
    describeTranscript(transcript),
    !hasTranscript && fallbackFromRounds.trim() !== ""
      ? `\n【对话原文缺失，以下是用结构化 rounds 的 question / answer 摘要兜底的材料（不要编造未记录内容）】\n${fallbackFromRounds}`
      : "",
    "",
    "【语料库已有问题（语义去重参考，只用于填写 duplicateOf）】",
    existingQuestions.length === 0
      ? "（语料库为空）"
      : existingQuestions.map((question, index) => `${index + 1}. ${question}`).join("\n"),
    "",
    "【提取规则（必须全部遵守）】",
    "- 只提取真正被面试官问到、并且候选人给出了实际回应的主问题和每一条追问。主问题与每条追问各自成为独立卡片，保持实际提问顺序。",
    "- 排除：系统控制消息、工具调用、语音状态、面试官点评 / 总结 / 评价、开场寒暄与结束语、候选人向面试官提出的问题（不是被问到的内容）、没有候选人回答的题目。",
    "- 面试官点评、复盘评语、结束语不是问题；没有回答的题目不生成卡片。",
    "- 回答必须来自候选人的实际回答内容：可轻度整理口语重复、语气词并合理分段，但必须保留第一人称、原意、真实事实与数字；不要优化润色、不要扩写、不要补写简历或原文之外的内容。",
    "- 候选人明确说「不会」「不清楚」「没做过」的，如实保留原意，不能编一个答案。",
    "- 若对话原文可用，以对话原文为回答依据；rounds 里的摘要只对齐题目。只有对话原文完全缺失时，才用 rounds 里的 question / answer 摘要作为题目和回答来源，且不编造未记录内容。",
    "- 语义去重：把每条提取出的问题与「语料库已有问题」逐条比较。即使本场提问的措辞不同，只要核心意思 / 考察意图与某条已有问题相同（同义改写、换问法、只改修饰或语序），就算重复：仍然照常输出这条 question 与 answer，但 duplicateOf 必须原样填写那条已有问题的文本（便于统计跳过数量）。确实是新的考察点则 duplicateOf 留空字符串，不要因为措辞相近就误判重复。",
    "- question、answer 都必须是非空字符串。零有效问答时输出 {\"items\":[]}。",
    "",
    "【输出 JSON 结构】",
    "{\"items\":[{\"question\":\"被问到的问题原意\",\"answer\":\"候选人的实际回答整理\",\"duplicateOf\":\"\"}]}",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** 优化单条回答提示词：只输出当前问题的口述优化回答，严格事实边界。 */
export function buildCorpusOptimizePrompt(input: {
  item: CorpusItem;
  resumeText: string;
  jobContexts: CorpusJobContext[];
  otherContexts: CorpusOtherContext[];
  direction?: string;
}): string {
  const { item, resumeText, jobContexts, otherContexts } = input;
  const direction = normalizeOptimizeDirection(input.direction);
  const currentAnswer =
    item.answer.trim() === "" ? CORPUS_EMPTY_ANSWER_PLACEHOLDER : item.answer.trim();
  const jobsText =
    jobContexts.length === 0
      ? "（本工作空间当前没有可参考的岗位 JD：只依据主简历、当前问题与当前回答来优化，不要提到不存在的岗位要求。）"
      : jobContexts
          .map(
            (job, index) =>
              `岗位 ${index + 1}（id=${job.jobId}，标题=${job.title}${job.truncated ? "，JD 已截断" : ""}）：\n${job.jd}`,
          )
          .join("\n\n");
  const othersText =
    otherContexts.length === 0
      ? "（没有其它语料可供参考。）"
      : otherContexts
          .map(
            (entry, index) =>
              `其它语料 ${index + 1}${entry.truncated ? "（已截断）" : ""}：\n问：${entry.question}\n答：${entry.answer}`,
          )
          .join("\n\n");
  return [
    "你是面试回答优化助手。请针对「当前问题」，为候选人写一版更清楚、更能直接说出口的面试回答。只输出 JSON 对象，不要输出思考过程、解释或 Markdown。",
    "",
    "【当前问题（只优化这一个问题）】",
    `问题：${item.question.trim()}`,
    `当前回答：\n${currentAnswer}`,
    "",
    ...(direction === ""
      ? []
      : [
          "【用户的优化方向与要求（最高优先级，请尽量满足）】",
          direction,
          "说明：以上要求只用于调整表达重点、结构、语气、详略与长度；仍然必须遵守下面的真实事实边界，不得为了满足要求而编造、夸大或补写没有的经历与数据。",
          "",
        ]),
    "【主简历（真实事实来源）】",
    resumeText.trim(),
    "",
    "【可参考的岗位 JD（最多 5 个；没有就是 0 个岗位）】",
    jobsText,
    "",
    "【其它语料问答（最多 30 条，仅参考表达风格与思路）】",
    othersText,
    "",
    "【优化要求（必须全部遵守）】",
    "- 第一人称面试口述回答：先给结论或亮点，再展开；结构清楚、平实自然，能背能说，长度适中，不写成长篇求职信。",
    "- 不堆营销词或空泛黑话，禁止使用「赋能、闭环、抓手、组合拳、对齐颗粒度、打通链路」等空泛词；不要自称「本人」。",
    "- 结合岗位 JD 里与候选人最相关的 1–2 条要求，优先突出主简历或当前回答里最匹配的真实经历、职责、项目和结果。",
    "- 严格只使用主简历或当前回答里真实出现过的公司、项目、职责、技术栈、数字、链接与结果；不得编造、不得夸大、不得补写没有的经历或数据。数字保持准确，不把参与写成主导。",
    "- 其它语料只参考表达风格与组织思路：不得搬用其它卡片里的经历、数字、答案事实，也不要把多张卡片的内容重复堆叠进这一题。",
    "- 如果当前回答为空，请依据主简历起草一版针对当前问题的回答，同样不得超出主简历真实事实。",
    "- 只输出当前这一个问题的优化后的回答正文：不要生成新问题、评分、建议清单、开头寒暄或结尾提问。",
    "",
    "【输出 JSON 结构】",
    "{\"answer\":\"优化后的回答正文\"}",
  ].join("\n");
}

/** 优化参考摘要的人话文本（弹窗里展示用）。 */
export function describeSuggestionSource(source: CorpusSuggestionSource): string[] {
  const lines: string[] = [];
  lines.push(source.resumeUsed ? "参考了主简历全文" : "未使用主简历");
  if (source.jobIds.length === 0) {
    lines.push("未参考岗位 JD（工作空间当前没有带 JD 的岗位）");
  } else {
    lines.push(`参考了 ${source.jobIds.length} 个岗位 JD：${source.jobTitles.join("、")}`);
  }
  lines.push(`参考了 ${source.otherCount} 条其它语料问答`);
  const direction = source.direction?.trim() ?? "";
  if (direction !== "") lines.push(`按你的优化要求优化：${direction}`);
  return lines;
}

/**
 * 失败原因人话化：我们自己抛的中文业务错误原样返回；模型层错误给可执行的下一步。
 */
export function describeCorpusFailure(error: unknown, action: "整理" | "优化回答"): string {
  if (NoObjectGeneratedError.isInstance(error)) {
    if (error.finishReason === "length") {
      return `${action}失败：模型输出被截断，没有返回完整结果，请重试或换一个输出上限更大的模型。`;
    }
    return `${action}失败：模型返回的结果格式不符合要求，请重试或换一个支持结构化输出更稳的模型。`;
  }
  if (APICallError.isInstance(error)) {
    const meta = classifyScoringError(error);
    const raw = error.message.trim();
    const hint = meta.hint === "" ? "请稍后重试。" : meta.hint;
    return `${action}失败：${raw === "" ? "模型请求没有成功" : raw}（${hint}）`;
  }
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim() !== "") return error.trim();
  return `${action}失败：发生未知错误，请重试。`;
}
