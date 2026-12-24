import { z } from "zod";

import type { Job, JobSelfIntro } from "@shared/types";

import { greetingOpener } from "./greeting";

/**
 * 岗位定制的自我介绍（2026-12-17）：用于投递后与招聘方进一步沟通，或填写平台的自我介绍栏。
 *
 * 与招呼语是两个独立字段、独立任务、独立 IPC：各自生成 → 人工确认 → 锁定；
 * 不发消息；只引用简历真实事实；超长只提醒不截断（500 字以上给黄色偏长提醒）。
 * 纯函数：提示词、质量提醒与合法化可脱离 Electron 单测。
 */

export const SELF_INTRO_IDEAL_MIN = 150;
export const SELF_INTRO_IDEAL_MAX = 300;
/** 超过这里只提示偏长、保留全文；不是硬上限、不拦保存。 */
export const SELF_INTRO_TOO_LONG = 500;

/** 禁用词：空泛的互联网黑话，读起来像模板或营销稿。 */
export const SELF_INTRO_BANNED_PHRASES = [
  "赋能",
  "闭环",
  "抓手",
  "打法",
  "对齐颗粒度",
  "组合拳",
  "生态位",
  "护城河",
];

const OPENER_CHARS = 24;

export const selfIntroSchema = z.object({
  text: z.string().min(1),
});

export type SelfIntroOutput = z.infer<typeof selfIntroSchema>;

/**
 * 自我介绍提示词。
 *
 * 约束（2026-12-17 产品定稿）：
 * - 岗位定制，不是求职信；沿用招呼语同一套输入：岗位标题 / JD、公司名、主简历、按 baseLocation
 *   解析后的偏好关键词；
 * - 150–300 字为宜，超过 500 字只提醒偏长并保留全文；
 * - 只引用简历真实出现的事实 / 数字 / 公司 / 链接，不编造、不假设简历没有的公司背景；
 * - 平实书面语、不自称「本人」、不堆感叹号与营销腔，禁用一组空泛词，不写成招呼语或重复模板。
 */
export function selfIntroPrompt(input: {
  job: Job;
  companyName: string;
  resumeText: string;
  /** 用户在求职偏好里写的关键词（优先于通用文风，能自然带出就带、不能就忽略）。 */
  keywords: string[];
  /** 用户这次生成 / 重新生成时填写的额外要求（可选）。 */
  requirements?: string;
}): string {
  const keywordBlock =
    input.keywords.length === 0 ? "（用户没有指定关键词）" : input.keywords.join("、");
  const greetingText = input.job.greeting?.text?.trim() ?? "";
  const requirements = (input.requirements ?? "").trim();

  const lines = [
    "你在帮一位候选人写岗位定制的自我介绍。它用于投递后与招聘方进一步沟通，或填写招聘平台的自我介绍栏；这不是求职信。",
    "",
    `【岗位】${input.job.title}`,
    `【公司】${input.companyName === "" ? "（未关联公司）" : input.companyName}`,
    "【JD】",
    input.job.jd.trim() === "" ? "（还没有 JD 原文）" : input.job.jd.trim(),
    "",
    "【候选人简历】",
    input.resumeText.trim(),
    "",
    ...(requirements === ""
      ? []
      : [
          "【用户的额外要求（最高优先级，请尽量满足）】",
          requirements,
          "说明：以上要求只用于调整切入点、表达重点、结构、语气、详略与长度；仍然必须遵守真实事实边界，不得为了满足要求而编造、夸大或补写没有的经历、数字与公司背景。",
          "",
        ]),
    "【写作要求】",
    `- ${SELF_INTRO_IDEAL_MIN}–${SELF_INTRO_IDEAL_MAX} 字为宜；超过 ${SELF_INTRO_TOO_LONG} 字会提醒偏长，保留全文，不要为了凑字数写空话。`,
    "- 结构：开头先用自然的问候起手（如「你好，我是…」或「您好，我是…」），先说我是谁、与这个岗位最相关的经历；再给 1–2 条只来自简历的真实成果 / 项目，保留原有数字与规模；接着说为什么选这个岗位或能给团队带来什么，简短收尾；可分段 1–3 段。",
    "- 只引用简历里真实出现的事实、数字、公司、链接和项目细节；简历没有的经历、成果、数字、公司背景一律不许编，也不要假设简历里没有的公司背景。",
    "- 用平实、自然的表达，像本人在跟招聘方聊天介绍自己；不要公文腔或营销腔，不要自称「本人」，不要堆感叹号。",
    `- 禁用这些空泛词：${SELF_INTRO_BANNED_PHRASES.join("、")}。`,
    "- 不要写成一句招呼语，也不要套用或重复下面的模板。",
    `- 用户关注的关键词（能自然带出就带，不能就忽略）：${keywordBlock}`,
  ];
  if (greetingText !== "") {
    lines.push(
      "",
      "【现有招呼语（这是招呼语，不是自我介绍；不要重复这句，也不要套用它的模板）】",
      greetingText,
    );
  }
  lines.push("", "输出 JSON：text 是自我介绍正文。");
  return lines.join("\n");
}

/** 本地质量检查：只产提醒，不改写、不判失败、不截断。 */
export function selfIntroStyleNotes(text: string, existingGreeting = ""): string[] {
  const notes: string[] = [];
  const trimmed = text.trim();
  if (trimmed === "") return ["自我介绍是空的。"];

  if (trimmed.length > SELF_INTRO_TOO_LONG) {
    notes.push(
      `偏长（当前 ${trimmed.length} 字，超过 ${SELF_INTRO_TOO_LONG} 字），建议压到 ${SELF_INTRO_IDEAL_MIN}–${SELF_INTRO_IDEAL_MAX} 字；全文已保留，不会截断。`,
    );
  }

  const banned = SELF_INTRO_BANNED_PHRASES.filter((phrase) => trimmed.includes(phrase));
  if (banned.length > 0) notes.push(`用了空泛词：${banned.join("、")}。`);

  if (trimmed.includes("本人")) notes.push("不要自称「本人」，用「我」或直接说经历。");

  const greeting = existingGreeting.trim();
  if (greeting !== "") {
    const opener = greetingOpener(trimmed, OPENER_CHARS);
    if (greetingOpener(greeting, OPENER_CHARS) === opener) {
      notes.push(`开头和现有招呼语重复：「${opener}…」。`);
    }
  }

  return notes;
}

/**
 * 自我介绍合法化（生成 / 手动保存共用）：去首尾空白，空内容拒绝；超长**保留**只回提醒。
 */
export function normalizeSelfIntro(
  text: string,
  source: JobSelfIntro["source"],
  confirmed: boolean,
  existingGreeting = "",
  nowMs: number = Date.now(),
): JobSelfIntro {
  const trimmed = text.trim();
  if (trimmed === "") throw new Error("自我介绍不能为空。");
  const at = new Date(nowMs).toISOString();
  return {
    text: trimmed,
    source,
    confirmedAt: confirmed ? at : null,
    styleNotes: selfIntroStyleNotes(trimmed, existingGreeting),
    generatedAt: at,
  };
}
