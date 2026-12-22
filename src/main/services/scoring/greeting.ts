import { z } from "zod";

import type { Job, JobGreeting } from "@shared/types";

/**
 * 招呼语（P6-E）：生成 → 人工确认 → 锁定。
 *
 * 只做草稿与确认，**不发消息**：发送仍走 `browser_submit` 的双重门。
 * 状态规则对齐 BossHunter `docs/greeting-review.md`：
 * - 每个岗位只生成一版，不反复改写、不因「文风不够好」判失败；
 * - 已人工确认的正文不被后续生成覆盖（编辑走 CAS）；
 * - 超长只提示精简，保留完整草稿（截断会毁掉唯一可用的那版）；
 * - 已有招呼语的开头做本地查重，避免一批投递全是同一个腔调。
 *
 * 纯函数：提示词与本地检查可脱离 Electron 单测。
 */

/** 硬上限：与输入框 / 保存校验共用（BossHunter 的口径是 300 字符）。 */
export const GREETING_MAX_CHARS = 300;
/** 建议区间：提示词里要求，超了只提示不判失败。 */
export const GREETING_SUGGESTED = { min: 40, max: 90 } as const;
/** 开头签名的长度与查重窗口。 */
const OPENER_CHARS = 24;
const OPENER_DUPLICATE_LIMIT = 8;

/** 禁用词：空泛的互联网黑话，读起来像群发。 */
const BANNED_PHRASES = ["赋能", "闭环", "抓手", "打法", "对齐颗粒度", "组合拳", "生态位", "护城河"];

export const greetingSchema = z.object({
  text: z.string().min(1),
  /** 这一版从哪里切入（只用于复盘，不展示给招聘方）。 */
  angle: z.string().max(80).default(""),
});

export type GreetingOutput = z.infer<typeof greetingSchema>;

/**
 * 招呼语提示词。
 *
 * 三条约束来自真实投递场景：
 * 1. 只引用简历里出现过的事实 / 链接（编造的成果一被追问就露馅）；
 * 2. 40–90 字、最多 300 字（BOSS 直聘 / 猎聘等平台的打招呼窗口会截断长文）；
 * 3. 最近 8 条已确认招呼语的开头要避开（同一批投递不能全是同一个句式）。
 */
export function greetingPrompt(input: {
  job: Job;
  companyName: string;
  resumeText: string;
  /** 最近已确认招呼语的首个分句（24 字内），最近的在前。 */
  recentOpeners: string[];
  /** 用户在求职偏好里写的关键词（优先于通用文风）。 */
  keywords: string[];
}): string {
  const openerBlock =
    input.recentOpeners.length === 0
      ? "（还没有历史招呼语）"
      : input.recentOpeners.map((opener, index) => `${index + 1}. ${opener}…`).join("\n");
  const keywordBlock =
    input.keywords.length === 0 ? "（用户没有指定关键词）" : input.keywords.join("、");

  return [
    "你在帮一位候选人在招聘平台上给招聘方发第一句打招呼消息。这不是求职信，就是聊天框里一条自然、真诚的 2–3 句开场。",
    "",
    `【岗位】${input.job.title}`,
    `【公司】${input.companyName === "" ? "（未关联公司）" : input.companyName}`,
    "【JD】",
    input.job.jd.trim() === "" ? "（还没有 JD 原文）" : input.job.jd.trim(),
    "",
    "【候选人简历】",
    input.resumeText.trim(),
    "",
    "【写作要求】",
    `- 40–90 字为宜，硬上限 ${GREETING_MAX_CHARS} 字；宁短勿长。`,
    "- 开头先用一句日常问候起手，比如「你好，我是…」或「您好，我是…」，再接正文；不要一上来就抛岗位分析或简历总结，也不要写「您好！非常荣幸…」这类客套模板。",
    "- 结构：问候之后接一句岗位切入点（JD 里具体的业务 / 技术方向）+ 一条简历里真实存在的相关经历（带成果或规模）。",
    "- 只写简历里出现过的事实、数字、公司和链接；简历里没有的经历、成果、证书一律不许编。",
    "- 用自然、口语化的说法，像一个真人正在招聘平台聊天框里打字；不要公文腔、书面套话或营销腔，不用感叹号堆情绪。",
    `- 禁用这些词：${BANNED_PHRASES.join("、")}。`,
    "- 不要写「贵司」「贵公司」「非常荣幸」「期待您的回复」「希望能有机会」这类模板句；不要自称「本人」。",
    "- JD 提供了具体业务场景、而简历里又有相关经历时，可以带一句克制的判断；信息不足就别硬编。",
    `- 用户关注的关键词（能自然带出就带，不能就忽略）：${keywordBlock}`,
    "",
    "【要避开的历史开头】（这些已经用过了，新的一条不要用相似的句式或起手词；「你好」「您好」这类日常问候可以照常使用）",
    openerBlock,
    "",
    "输出 JSON：text 是招呼语正文，angle 用一句话说明你选了什么切入点。",
  ].join("\n");
}

/** 本地质量检查：只产提醒，不改写、不判失败。 */
export function greetingStyleNotes(text: string, recentOpeners: string[] = []): string[] {
  const notes: string[] = [];
  const trimmed = text.trim();
  if (trimmed === "") return ["招呼语是空的。"];

  if (trimmed.length > GREETING_MAX_CHARS) {
    notes.push(`超过 ${GREETING_MAX_CHARS} 字（当前 ${trimmed.length} 字），平台可能截断，建议精简。`);
  } else if (trimmed.length > GREETING_SUGGESTED.max * 2) {
    notes.push(`偏长（${trimmed.length} 字），建议压到 ${GREETING_SUGGESTED.min}–${GREETING_SUGGESTED.max} 字。`);
  }

  const banned = BANNED_PHRASES.filter((phrase) => trimmed.includes(phrase));
  if (banned.length > 0) notes.push(`用了空泛词：${banned.join("、")}。`);

  const opener = greetingOpener(trimmed);
  const duplicate = recentOpeners.find((item) => item.trim() !== "" && item.trim() === opener);
  if (duplicate !== undefined) notes.push(`开头和已有招呼语重复：「${duplicate}…」。`);

  if (/[！!]{1}/.test(trimmed)) notes.push("有感叹号，招聘场景里容易显得用力过猛。");

  return notes;
}

/**
 * 保存招呼语的合法化（生成 / 手动编辑共用）：
 * - 去首尾空白，空内容拒绝；
 * - 超长**保留**，只回提醒（BossHunter 的教训：截断会毁掉唯一可用的那版）。
 */
export function normalizeGreeting(
  text: string,
  source: JobGreeting["source"],
  confirmed: boolean,
  recentOpeners: string[] = [],
  nowMs: number = Date.now(),
): JobGreeting {
  const trimmed = text.trim();
  if (trimmed === "") throw new Error("招呼语不能为空。");
  const at = new Date(nowMs).toISOString();
  return {
    text: trimmed,
    source,
    confirmedAt: confirmed ? at : null,
    styleNotes: greetingStyleNotes(trimmed, recentOpeners),
    generatedAt: at,
  };
}

/** 首个分句（按中英文标点切），截到 max 字。 */
export function firstClause(text: string, max: number = OPENER_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const cut = flat.split(/[，,。.！!？?；;：:\n]/)[0] ?? flat;
  const head = cut.trim() === "" ? flat : cut.trim();
  return head.length > max ? head.slice(0, max) : head;
}

/** 日常问候前缀（「你好」「您好」允许带语气词与标点）。 */
const GREETING_PREFIX = /^(?:你好|您好)(?:呀|啊|哦)?[\s，,。.！!？?；;：:~～\-]*/;

/**
 * 招呼语开头签名：先去掉「你好 / 您好」这类日常问候，再取首个分句，截到 max 字。
 * 问候是正常起手，不算重复；查重看的是问候之后的第一句怎么开头。
 */
export function greetingOpener(text: string, max: number = OPENER_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const rest = flat.replace(GREETING_PREFIX, "").trim();
  return firstClause(rest === "" ? flat : rest, max);
}

/** 查重窗口：最近 N 条已确认招呼语。 */
export const GREETING_DUPLICATE_WINDOW = OPENER_DUPLICATE_LIMIT;
