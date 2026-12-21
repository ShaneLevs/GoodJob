import {
  APICallError,
  NoObjectGeneratedError,
  RetryError,
  ToolLoopAgent,
  tool,
  type LanguageModel,
} from "ai";
import { z } from "zod";

import type {
  Interview,
  InterviewReview,
  InterviewReviewDimension,
  InterviewReviewDimensionId,
  InterviewReviewEvidence,
  InterviewReviewVerdict,
  InterviewRoundAssessment,
  InterviewRound,
  WireMessage,
  Company,
  Job,
} from "@shared/types";

import { createLanguageModel } from "../agent/model-provider";
import { AiCallTimeoutError } from "../agent/model-timeout";
import type { ModelSessionStore } from "../agent/model-fallback";
import { log, withLogWorkspace } from "../logging/service";
import type { ConversationsStore } from "../stores/conversations";
import type { CompaniesStore } from "../stores/domain/companies";
import {
  DEFAULT_REVIEW_ERROR,
  REVIEW_DIMENSION_NAMES,
  REVIEW_DIMENSION_ORDER,
  type InterviewsStore,
} from "../stores/domain/interviews";
import type { JobsStore } from "../stores/domain/jobs";
import type { ModelsStore, ResolvedModel } from "../stores/models";
import type { ResumeStore } from "../stores/resumes";

/**
 * 独立复盘评估器（interview review upgrade v1）。
 *
 * 面试官结束面试（interview_finish）后由 main 自动启动一次：只读本场完整对话原文、
 * 轮次记录、岗位 / JD、基准简历、公司档案与调研快照、形式与侧重点，用当前已配置的
 * 文本模型 / 该面试会话模型跑服务内 ToolLoopAgent（只读材料工具 + submit_interview_review
 * 工具提交结构化结果，校验错误回传给模型自我修正），归一化校验后落库 InterviewsStore。
 * 不走主 Agent 的会话工具面、不联网、不改工作空间其它数据；模型仍可直接输出 JSON 文本时
 * 按旧路径解析兜底。请求 / 解析失败自动重试一次，仍失败写入人话失败态供界面重试。
 *
 * 并发与幂等：
 * - 同一场面试同时只允许一个 run（active map）；
 * - 成功后不可覆盖（store.completeReview 校验 review 为空 / 状态生成中）；
 * - 重试仅允许失败态；
 * - cancel 会中止请求，晚到结果因记录不存在 / token 不匹配 / 状态已不是生成中而不写回；
 * - 生成中重启在 reviver 转成 failed「上次复盘生成被中断」，可重试。
 */

/** 控制 / 系统类用户消息（不计入候选人回答）。 */
const CONTROL_PREFIXES = ["（面试开始", "（我选择提前结束", "（面试结束", "（系统"];
const CONTROL_PATTERN = /^（(?:面试开始|我选择提前结束|面试结束|系统)/;

const REVIEW_RETRY_REMINDER =
  "\n\n【重试提醒】上一次输出未通过校验或请求失败。请严格按上面的 JSON 结构完整输出（优先调用 submit_interview_review 提交）：" +
  "四维必须齐全且按 expression / depth / structure / match 顺序；roundAssessments 必须与轮次记录一一对应；" +
  "有分数的维度必须提供本场原话证据；证据不足的维度 score 写 null 并在 comment 写明「本场未考察到 / 证据不足」；" +
  "不要输出 JSON 以外的解释文字。";

/** 复盘 Agent 的步数上限：读材料 + 校验提交 + 至多两次按校验错误自我修正。 */
const REVIEW_AGENT_MAX_STEPS = 5;
/** 结构化提交工具名（服务内部工具，不挂到主 Agent / 子 Agent 工具面）。 */
const REVIEW_SUBMIT_TOOL = "submit_interview_review";

const reviewOutputSchema = z.object({
  score: z.number().nullable(),
  overall: z.string(),
  strengths: z.array(z.string()).optional(),
  weaknesses: z.array(z.string()).optional(),
  suggestions: z.array(z.string()).optional(),
  dimensions: z.array(
    z.object({
      id: z.enum(["expression", "depth", "structure", "match"]),
      name: z.string().optional(),
      score: z.number().nullable(),
      comment: z.string(),
      evidence: z
        .array(
          z.object({
            roundNo: z.number(),
            quote: z.string(),
            note: z.string().nullable().optional(),
          }),
        )
        .optional(),
    }),
  ),
  roundAssessments: z.array(
    z.object({
      roundNo: z.number(),
      verdict: z.enum(["strong", "mixed", "weak"]),
      summary: z.string(),
      gaps: z.array(z.string()).optional(),
      referenceAnswer: z.string().nullable().optional(),
    }),
  ),
});

export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/** 兜底解析：模型不接受工具调用时，按旧行为从正文 JSON 解析结构化复盘。 */
function parseReviewOutputText(text: string): ReviewOutput | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  const unfenced = fenced ? fenced[1]!.trim() : trimmed;
  const candidates = [unfenced];
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start !== -1 && end > start) {
    const sliced = unfenced.slice(start, end + 1);
    if (sliced !== unfenced) candidates.push(sliced);
  }
  for (const candidate of candidates) {
    try {
      const parsed = reviewOutputSchema.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // 继续尝试下一个候选片段
    }
  }
  return null;
}

/** 复盘输出校验错误（归类为「返回结果不完整」）。 */
export class InterviewReviewValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InterviewReviewValidationError";
  }
}

/** 模型不可用（未配置 / 缺 Key），不重试，直接人话失败。 */
class ReviewModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewModelUnavailableError";
  }
}

export interface TranscriptTurn {
  role: "interviewer" | "candidate";
  text: string;
}

/** 从消息 part 中取正文 text（忽略工具调用、思考、附件等非文本 part）。 */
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
 * 把 `interview:<id>` 会话转成复盘用的问答原文：
 * - 只取文本 part，工具调用 / 工具结果 / 附件 / 语音状态不计入；
 * - 面试开始指令、提前结束指令等系统控制消息不计入候选人回答；
 * - 对话原文是候选人真实回答的权威依据。
 */
export function extractTranscriptTurns(messages: WireMessage[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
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

/** 本场是否有任何可评价的回答：有非控制候选人对话，或轮次记录里有回答要点。 */
export function hasEffectiveAnswer(interview: Interview, turns: TranscriptTurn[]): boolean {
  if (turns.some((turn) => turn.role === "candidate" && turn.text.trim() !== "")) return true;
  return interview.rounds.some((round) => round.answer.trim() !== "");
}

function describeCompany(company: Company | null): string {
  if (company === null) {
    return "（未关联公司档案或资料不存在：不要编造公司业务、规模、融资或司法风险。）";
  }
  const lines: string[] = [`公司名：${company.name}`];
  if (company.industry.trim() !== "") lines.push(`行业：${company.industry}`);
  if (company.scale.trim() !== "") lines.push(`规模：${company.scale}`);
  if (company.city.trim() !== "") lines.push(`城市：${company.city}`);
  if (company.website.trim() !== "") lines.push(`官网：${company.website}`);
  const reg = company.registration;
  const regBits = [
    reg.legalName && `企业名称：${reg.legalName}`,
    reg.creditCode && `统一社会信用代码：${reg.creditCode}`,
    reg.legalRepresentative && `法定代表人：${reg.legalRepresentative}`,
    reg.registeredCapital && `注册资本：${reg.registeredCapital}`,
    reg.establishedAt && `成立日期：${reg.establishedAt}`,
    reg.status && `经营状态：${reg.status}`,
    reg.registeredAddress && `注册地址：${reg.registeredAddress}`,
    reg.businessScope && `经营范围：${reg.businessScope}`,
  ].filter((item): item is string => item !== "");
  if (regBits.length > 0) lines.push(`工商信息：\n${regBits.join("\n")}`);
  if (company.legal.summary.trim() !== "") {
    const count =
      company.legal.laborDisputeCount === null ? "" : `（劳动争议案件数：${company.legal.laborDisputeCount}）`;
    lines.push(`劳动争议摘要${count}：${company.legal.summary.trim()}`);
  }
  if (company.research.trim() !== "") {
    lines.push(`调研快照：\n${company.research.trim()}`);
  }
  if (lines.length === 1) {
    return `${lines[0]}\n（公司档案资料为空：不要编造）`;
  }
  return lines.join("\n");
}

function describeRounds(rounds: InterviewRound[]): string {
  if (rounds.length === 0) return "（本场没有记录的题目）";
  return rounds
    .map((round) => {
      const lines = [`第 ${round.no} 题（roundNo=${round.no}）`, `主问题：${round.question}`];
      if (round.followUps !== undefined && round.followUps.length > 0) {
        lines.push(`追问：${round.followUps.join("；")}`);
      }
      lines.push(`回答要点（面试官记录的摘要，仅用于对齐题号与题目）：${round.answer.trim() === "" ? "（未记录）" : round.answer.trim()}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

function describeTurns(turns: TranscriptTurn[]): string {
  if (turns.length === 0) return "（本场对话为空，没有候选人回答）";
  return turns
    .map((turn) => `${turn.role === "candidate" ? "候选人" : "面试官"}：${turn.text}`)
    .join("\n\n");
}

function describeJob(job: Job | null): string {
  if (job === null) {
    return "（岗位档案不存在或已删除：只基于本场对话与简历资料复盘，不要编造岗位要求。）";
  }
  return [
    `岗位标题：${job.title}`,
    job.salaryBand.trim() === "" ? "" : `薪资：${job.salaryBand.trim()}`,
    job.baseLocation.trim() === "" ? "" : `Base 地：${job.baseLocation.trim()}`,
    `JD：\n${job.jd.trim() === "" ? "（JD 为空）" : job.jd.trim()}`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** 组织独立复盘评估器的完整输入提示词（只读材料 + 评分 / 证据 / 输出要求）。 */
export function buildInterviewReviewPrompt(input: {
  interview: Interview;
  job: Job | null;
  company: Company | null;
  resumeLabel: string;
  resumeText: string;
  turns: TranscriptTurn[];
}): string {
  const { interview, job, company, resumeLabel, resumeText, turns } = input;
  const focus = interview.config.focus.trim();
  const jobBlock = describeJob(job);

  return [
    "你是 GoodJob 的独立复盘评估器。一名候选人刚完成一场模拟面试，被绑定岗位的面试官已经结束面试（interview_finish），现在由你只读地复盘本场问答并输出结构化总评。",
    "你是只读的：可以用工具重新查看本场材料，并通过 submit_interview_review 提交结构化复盘结果；不提问、不改工作空间数据、不联网。优先用 submit_interview_review 提交结果；工具返回 ok=false 时按 errors 修正后重新提交；只有无法调用工具时才直接输出 JSON 文本，不要输出 JSON 以外的文字。",
    "",
    "【可用工具】",
    "- interview_transcript_read：读取本场完整对话原文（候选人真实回答的权威依据）",
    "- interview_rounds_read：读取本场结构化题号 / 题目 / 追问 / 回答要点",
    "- interview_job_read：读取岗位档案与 JD",
    "- interview_company_read：读取公司档案与调研快照",
    "- interview_resume_read：读取基准简历（有定制稿时优先定制稿）",
    "- submit_interview_review：提交结构化复盘结果（工具侧校验四维 / 证据 / 逐题对齐，未通过时按返回错误修正后再提交）",
    "",
    "【岗位档案与 JD】",
    jobBlock,
    "",
    `【基准简历】（${resumeLabel}）`,
    resumeText.trim() === "" ? "（基准简历内容为空）" : resumeText.trim(),
    "",
    "【公司档案与调研快照】",
    describeCompany(company),
    "",
    "【本场方式 / 模式 / 侧重点】",
    "方式：自由提问（不设固定题数，硬上限 24 题）",
    `模式：${interview.config.mode === "voice" ? "语音（转写文本）" : "文本"}`,
    `侧重点：${focus === "" ? "（用户未填写侧重点）" : focus}`,
    "",
    "【本场题目记录（结构化题号 / 题目 / 追问 / 面试官记的回答要点）】",
    describeRounds(interview.rounds),
    "",
    "【本场完整对话原文（候选人真实回答的权威依据）】",
    describeTurns(turns),
    "",
    "【复盘规则（必须逐条遵守）】",
    "1. 权威顺序：对话原文是候选人真实回答的唯一依据。轮次记录里的「回答要点」是面试官记的摘要，只用于对齐题号与题目；若摘要与对话原文不一致，以对话原文为准。本提示输入已排除系统 / 控制消息（如面试开始指令、提前结束指令）、工具调用与语音状态，它们都不计入候选人回答。",
    "2. 评分锚点（0–100 整数，统一口径）：90–100 表现突出（有具体事实与结果数字，能回应追问与边界 / 取舍，几乎不丢关键点）；75–89 良好（主要点完整、有例子，但细节 / 证据或岗位贴合度还有缺口）；60–74 基础（能答但空泛、需要较多追问才给出信息，缺少量化结果或关键点）；0–59 待提升（答不上来、跑题或没有可验证的个人贡献 / 事实）；null 未考察到（本场回答不足以判断该维度，不能拿 0 分充数）。",
    "3. 四维固定四项、顺序固定为：expression（表达）、depth（深度）、structure（结构）、match（岗位匹配）；四个维度必须完整输出四条，id 分别用 expression / depth / structure / match，name 分别写 表达 / 深度 / 结构 / 岗位匹配。",
    "   - 表达：回答是否条理清楚、重点突出、简洁有逻辑；只基于文本作答内容评，不评语速 / 口音 / 口头禅。",
    "   - 深度：技术 / 业务理解、细节、依据、权衡取舍与复盘思考。",
    "   - 结构：回答组织是否清楚（如先结论后展开、STAR 讲经历、因果链），能否让面试官快速抓住重点。",
    "   - 岗位匹配：回答是否支撑 JD 的核心要求、经历与岗位相关度、动机是否成立。",
    "4. 证据规则：每个维度字段含 id、name、score（0–100 整数或 null）、comment（2–3 句评语）、evidence 数组。有分数的维度至少有 1 条 evidence：roundNo 必须是本场已记录的题号（取自上面轮次记录），quote 必须是该候选人回答的原话摘录（可截断并用省略号，不得改写或编造），note 写必要简短说明。找不到足够证据的维度：score 写 null，comment 如实写明「本场未考察到 / 证据不足」以及缺哪类问题或哪段回答，evidence 可为空；不编造能力短板或高分。",
    "5. score：综合参考分（0–100 整数）或 null。必须与四维口径一致，不允许四维明显低分而总分虚高。没有任何有效回答（零轮次，或全部没有有效作答）时 score 必须是 null，四维 score 必须全为 null 并在各自 comment 写「本场未考察到」或「证据不足」；roundAssessments 与轮次记录对齐（有记录就每题如实写未作答 / 无法评价）；overall 如实说明本场没有可复盘的问答，不硬凑评分或亮点。作答极少 / 只覆盖少数维度时，只给有证据的维度分数和综合参考分，其余维度 score 为 null，并在 overall 说明有效回答太少、参考价值有限。",
    "6. roundAssessments：必须与上面轮次记录一一对应（数量相同、按题号顺序、不重不漏；没有轮次记录时输出空数组 []）。每项含 roundNo、verdict（strong=表现突出 / mixed=表现一般 / weak=待提升）、summary（一句话说清这题答得好 / 差在哪 + 下次怎么改）、gaps（这题缺什么的列表，可为空 []）。",
    "7. referenceAnswer：可选，只给关键失分题（建议至多 2–3 题）。内容是「参考回答思路 / 改写示范」：基于候选人真实的简历经历与本场回答重新组织（例如用 STAR 排结构、指出该补哪类真实数字、先结论后展开）；不得变更或编造公司 / 项目 / 职责 / 数字，缺真实数据的地方提示补充真实数据，不替候选人造数；正文开头必须标注「参考回答思路（不是标准答案）」。",
    "8. overall：总体结论（2–4 句或一小段 Markdown），说清整体表现与最值得改进的一点；新流程不再把四维分数表写进 overall。",
    "9. strengths（亮点）、weaknesses（风险与不足）、suggestions（改进建议）：保留数组字段；每条尽量对应具体轮次或原话（引用或概述候选人原话）；suggestions 必须是可执行动作，且至少一条落在本场具体失分点 / 具体回答上。",
    "10. 调用 submit_interview_review 提交一个符合下面结构的对象（不要 Markdown 代码块、不要额外解释）；若无法调用工具，就直接输出同一结构的 JSON 对象：",
    "{",
    '  "score": 0-100 的整数或 null,',
    '  "overall": "总体结论",',
    '  "strengths": ["亮点"],',
    '  "weaknesses": ["风险与不足"],',
    '  "suggestions": ["可执行改进建议"],',
    '  "dimensions": [',
    '    { "id": "expression", "name": "表达", "score": 0-100 或 null, "comment": "2-3 句评语", "evidence": [{ "roundNo": 1, "quote": "候选人原话摘录", "note": "简短说明（可选）" }] },',
    '    { "id": "depth", "name": "深度", "score": 0-100 或 null, "comment": "...", "evidence": [] },',
    '    { "id": "structure", "name": "结构", "score": 0-100 或 null, "comment": "...", "evidence": [] },',
    '    { "id": "match", "name": "岗位匹配", "score": 0-100 或 null, "comment": "...", "evidence": [] }',
    "  ],",
    '  "roundAssessments": [',
    '    { "roundNo": 1, "verdict": "strong | mixed | weak", "summary": "这题好坏与下次怎么改", "gaps": ["缺少的内容"], "referenceAnswer": "可选：参考回答思路（不是标准答案）：..." }',
    "  ]",
    "}",
  ].join("\n");
}

function normalizeScore(value: number | null): number | null {
  if (value === null) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function isDimensionId(value: unknown): value is InterviewReviewDimensionId {
  return (
    value === "expression" || value === "depth" || value === "structure" || value === "match"
  );
}

function isVerdict(value: unknown): value is InterviewReviewVerdict {
  return value === "strong" || value === "mixed" || value === "weak";
}

function cleanStringList(value: string[] | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "string") return [];
    const trimmed = item.trim();
    return trimmed === "" ? [] : [trimmed];
  });
}

function ensureUnassessedComment(comment: string): string {
  if (comment.includes("未考察到") || comment.includes("证据不足")) return comment;
  return `${comment}（本场未考察到 / 证据不足）`;
}

const REFERENCE_MARKER = "参考回答思路（不是标准答案）";

/**
 * 落库前的归一化与校验：
 * - 分数取整夹到 0–100 或 null；去空白；
 * - 四维齐全、顺序固定、名称规范；
 * - 有分数的维度至少一条证据；roundNo 必须是本场已记录题号；
 * - roundAssessments 与 rounds 一一对应（同长度、按题号顺序、不重不漏）；
 * - 没有任何有效回答时强制 score=null、四维全 null，不伪造评分；
 * - 总分与四维口径一致（偏差过大视为不合法，走失败重试）。
 * 任何结构非法都抛 InterviewReviewValidationError，不落库。
 */
export function normalizeInterviewReview(
  raw: ReviewOutput,
  context: { rounds: InterviewRound[]; hasEffectiveAnswer: boolean },
): InterviewReview {
  const fail = (message: string): never => {
    throw new InterviewReviewValidationError(message);
  };

  if (raw === null || typeof raw !== "object") fail("返回的复盘不是对象。");
  const overall = typeof raw.overall === "string" ? raw.overall.trim() : "";
  if (overall === "") fail("overall（总体结论）不能为空。");

  if (!Array.isArray(raw.dimensions)) fail("缺少 dimensions 四维结构。");
  if (raw.dimensions.length !== REVIEW_DIMENSION_ORDER.length) {
    fail(`dimensions 必须刚好四项（实际 ${raw.dimensions.length} 项）。`);
  }
  const byId = new Map<InterviewReviewDimensionId, (typeof raw.dimensions)[number]>();
  for (const item of raw.dimensions) {
    if (item === null || typeof item !== "object" || !isDimensionId(item.id)) {
      fail("dimensions 含未知或缺失的维度 id。");
    }
    if (byId.has(item.id)) fail(`dimensions 含重复维度：${item.id}。`);
    byId.set(item.id, item);
  }
  for (const id of REVIEW_DIMENSION_ORDER) {
    if (!byId.has(id)) fail(`dimensions 缺少维度：${REVIEW_DIMENSION_NAMES[id]}（${id}）。`);
  }

  const recordedRoundNos = new Set(context.rounds.map((round) => round.no));
  const forceBlank = !context.hasEffectiveAnswer;
  const dimensions: InterviewReviewDimension[] = REVIEW_DIMENSION_ORDER.map((id) => {
    const item = byId.get(id)!;
    const score = forceBlank ? null : normalizeScore(item.score);
    const comment = typeof item.comment === "string" ? item.comment.trim() : "";
    if (comment === "") fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」的 comment 不能为空。`);
    const evidenceRaw = Array.isArray(item.evidence) ? item.evidence : [];
    if (item.evidence !== undefined && !Array.isArray(item.evidence)) {
      fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」的 evidence 必须是数组。`);
    }
    const evidence: InterviewReviewEvidence[] = evidenceRaw.map((entry, index) => {
      if (entry === null || typeof entry !== "object") {
        fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」第 ${index + 1} 条证据不是对象。`);
      }
      const rawNo = entry.roundNo;
      if (typeof rawNo !== "number" || !Number.isInteger(rawNo)) {
        fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」的证据题号不是整数。`);
      }
      if (!recordedRoundNos.has(rawNo)) {
        fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」的证据题号 ${rawNo} 不在本场轮次记录中。`);
      }
      const quote = typeof entry.quote === "string" ? entry.quote.trim() : "";
      if (quote === "") {
        fail(`维度「${REVIEW_DIMENSION_NAMES[id]}」的证据 quote 不能为空。`);
      }
      const note = typeof entry.note === "string" ? entry.note.trim() : "";
      return note === "" ? { roundNo: rawNo, quote } : { roundNo: rawNo, quote, note };
    });
    if (context.rounds.length === 0 && evidence.length > 0) {
      fail(`本场没有记录题号，维度「${REVIEW_DIMENSION_NAMES[id]}」不能引用证据。`);
    }
    if (score !== null && evidence.length === 0) {
      fail(`有分数的维度「${REVIEW_DIMENSION_NAMES[id]}」至少需要一条原话证据。`);
    }
    return {
      id,
      name: REVIEW_DIMENSION_NAMES[id],
      score,
      comment: score === null ? ensureUnassessedComment(comment) : comment,
      evidence,
    };
  });

  if (!Array.isArray(raw.roundAssessments)) fail("缺少 roundAssessments 逐题复盘结构。");
  if (raw.roundAssessments.length !== context.rounds.length) {
    fail(
      `roundAssessments 必须与 rounds 一一对应（期望 ${context.rounds.length} 条，实际 ${raw.roundAssessments.length} 条）。`,
    );
  }
  const roundAssessments: InterviewRoundAssessment[] = raw.roundAssessments.map((item, index) => {
    const expectedNo = context.rounds[index]!.no;
    if (item === null || typeof item !== "object") fail(`roundAssessments 第 ${index + 1} 项不是对象。`);
    if (!Number.isInteger(item.roundNo) || item.roundNo !== expectedNo) {
      fail(`roundAssessments 第 ${index + 1} 项题号必须为 ${expectedNo}（按题号顺序一一对应）。`);
    }
    if (!isVerdict(item.verdict)) fail(`roundAssessments 第 ${index + 1} 项 verdict 不合法。`);
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    if (summary === "") fail(`roundAssessments 第 ${index + 1} 项 summary 不能为空。`);
    const gaps = cleanStringList(item.gaps);
    const assessment: InterviewRoundAssessment = {
      roundNo: item.roundNo,
      verdict: item.verdict,
      summary,
      gaps,
    };
    const referenceRaw =
      typeof item.referenceAnswer === "string" ? item.referenceAnswer.trim() : "";
    if (referenceRaw !== "") {
      assessment.referenceAnswer = referenceRaw.includes(REFERENCE_MARKER)
        ? referenceRaw
        : `${REFERENCE_MARKER}：\n${referenceRaw}`;
    }
    return assessment;
  });

  let score = forceBlank ? null : normalizeScore(raw.score);

  if (forceBlank) {
    // 没有任何有效回答：绝不伪造评分（总分与四维全部 null，不硬凑）。
    score = null;
  } else {
    const scored = dimensions
      .map((dimension) => dimension.score)
      .filter((value): value is number => value !== null);
    if (scored.length === 0) {
      score = null;
    } else {
      const mean = Math.round(scored.reduce((sum, value) => sum + value, 0) / scored.length);
      if (score === null) {
        score = mean;
      } else {
        // 不允许四维明显低分而总分虚高：偏差超过 15 分视为口径不一致。
        if (Math.abs(score - mean) > 15) {
          fail(`综合参考分 ${score} 与四维平均分 ${mean} 差距过大，口径不一致。`);
        }
      }
    }
  }

  return {
    score,
    overall,
    strengths: cleanStringList(raw.strengths),
    weaknesses: cleanStringList(raw.weaknesses),
    suggestions: cleanStringList(raw.suggestions),
    dimensions,
    roundAssessments,
  };
}

/** 人话化失败原因（模型不可用 / 服务异常或超时 / 返回结果不完整），不暴露堆栈。 */
export function humanizeInterviewReviewError(error: unknown): string {
  if (error instanceof ReviewModelUnavailableError) return error.message;
  if (error instanceof InterviewReviewValidationError) {
    return `返回结果不完整：AI 返回的复盘未通过校验（${error.message}），请重试。`;
  }
  if (NoObjectGeneratedError.isInstance(error)) {
    return "返回结果不完整：AI 没有按要求返回完整的复盘内容，请重试。";
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    if (status === 401 || status === 403) {
      return "模型不可用：模型服务鉴权失败，请到设置里检查该供应商的 API Key 后重试。";
    }
    if (status === 429) {
      return "服务异常或超时：模型服务被限流，请稍后重试。";
    }
    return `服务异常或超时：模型服务暂时不可用${status === undefined ? "" : `（HTTP ${status}）`}，请稍后重试。`;
  }
  if (RetryError.isInstance(error)) {
    return humanizeInterviewReviewError(error.lastError);
  }
  if (error instanceof AiCallTimeoutError || (error instanceof Error && error.name === "TimeoutError")) {
    return "服务异常或超时：模型服务响应超时，请稍后重试。";
  }
  if (error instanceof Error) {
    const message = error.message;
    if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
      return "服务异常或超时：模型服务响应超时，请稍后重试。";
    }
    if (/fetch failed|ECONN|ENOTFOUND|network|socket|连接/i.test(message)) {
      return "服务异常或超时：无法连接模型服务，请检查网络与模型设置后重试。";
    }
  }
  return "服务异常或超时：复盘生成时发生异常，请重试。";
}

export interface InterviewReviewDeps {
  workspaceId: string;
  models: ModelsStore;
  modelSessions: ModelSessionStore;
  interviews: InterviewsStore;
  jobs: JobsStore;
  companies: CompaniesStore;
  resumes: ResumeStore;
  conversations: ConversationsStore;
  /** 测试替身：替换真实 LanguageModel 实例；默认 createLanguageModel + 运行日志。 */
  buildModel?: (target: ResolvedModel) => LanguageModel;
}

interface ActiveReview {
  token: symbol;
  controller: AbortController;
  promise: Promise<void>;
}

export class InterviewReviewService {
  private readonly active = new Map<string, ActiveReview>();

  constructor(private readonly deps: InterviewReviewDeps) {}

  /** 自动启动一次复盘（面试结束 / 重试后调用）；同一场已在生成中时复用同一次 run。 */
  start(interviewId: string): Promise<void> {
    const existing = this.active.get(interviewId);
    if (existing !== undefined) return existing.promise;
    const interview = this.deps.interviews.get(interviewId);
    if (interview === null) return Promise.resolve();
    if (interview.status !== "finished") return Promise.resolve();
    if (interview.review !== null || interview.reviewStatus !== "generating") {
      return Promise.resolve();
    }
    const controller = new AbortController();
    const token = Symbol(interviewId);
    const promise = withLogWorkspace(this.deps.workspaceId, () =>
      this.run(interviewId, token, controller),
    )
      .catch((error: unknown) => {
        log("task", "interview-review:unexpected", {
          level: "error",
          trace: `interview-review:${interviewId}`,
          interviewId,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        const current = this.active.get(interviewId);
        if (current?.token === token) this.active.delete(interviewId);
      });
    this.active.set(interviewId, { token, controller, promise });
    return promise;
  }

  /**
   * 重试失败态复盘：返回更新后的面试记录（进入生成中）。
   * 生成中重复调用幂等返回当前记录，不重复启动；已完成 / 进行中拒绝；
   * 仅 failed 才会真正重新启动评估器。
   */
  retry(interviewId: string): Interview {
    const current = this.deps.interviews.get(interviewId);
    if (current === null) throw new Error(`面试不存在：${interviewId}`);
    if (current.reviewStatus === "generating" && this.active.has(interviewId)) return current;
    if (current.reviewStatus === "failed") {
      // 上一次 run 可能刚写完失败态、finally 还没清理；清掉旧控制器再启动新的。
      this.cancel(interviewId);
    }
    const updated = this.deps.interviews.retryReview(interviewId);
    if (updated.reviewStatus === "generating") void this.start(interviewId);
    return updated;
  }

  /** 取消某场面试的复盘生成（删除面试 / 删除岗位）：中止请求，晚到结果不写回。 */
  cancel(interviewId: string): void {
    const active = this.active.get(interviewId);
    if (active === undefined) return;
    this.active.delete(interviewId);
    active.controller.abort();
  }

  /** 中止当前工作空间全部复盘生成（工作空间删除 / 应用退出）。 */
  cancelAll(): void {
    const entries = [...this.active.values()];
    this.active.clear();
    for (const entry of entries) entry.controller.abort();
  }

  /** 等当前所有复盘收尾（测试与退出收尾用）。 */
  async whenIdle(timeoutMs = 5_000): Promise<void> {
    const started = Date.now();
    while (this.active.size > 0 && Date.now() - started < timeoutMs) {
      await Promise.all([...this.active.values()].map((entry) => entry.promise));
    }
  }

  hasActive(interviewId: string): boolean {
    return this.active.has(interviewId);
  }

  private isCurrentRun(interviewId: string, token: symbol): boolean {
    return this.active.get(interviewId)?.token === token;
  }

  private async resolveModel(interviewId: string): Promise<ResolvedModel> {
    const key = `interview:${interviewId}` as const;
    const chain = await this.deps.modelSessions.chainFor(key);
    const first = chain[0];
    if (first !== undefined) return first;
    // 候选链为空：区分「未配置模型」与「缺 API Key」，给可执行的人话提示。
    const active = await this.deps.models.resolveActive();
    if (active !== null && active.missingApiKey) {
      throw new ReviewModelUnavailableError(
        `模型不可用：供应商「${active.providerName}」还没有填写 API Key，请先到设置里补上后重试。`,
      );
    }
    throw new ReviewModelUnavailableError(
      "模型不可用：还没有可用的文本模型，请先到设置里配置并启用一个模型后重试。",
    );
  }

  private async run(
    interviewId: string,
    token: symbol,
    controller: AbortController,
  ): Promise<void> {
    const interview = this.deps.interviews.get(interviewId);
    if (interview === null || interview.review !== null || interview.reviewStatus !== "generating") {
      return;
    }
    const trace = `interview-review:${interviewId}`;
    log("task", "interview-review:start", {
      trace,
      interviewId,
      jobId: interview.jobId,
    });

    let model: LanguageModel;
    let target: ResolvedModel;
    try {
      target = await this.resolveModel(interviewId);
      model = this.deps.buildModel
        ? this.deps.buildModel(target)
        : createLanguageModel(target, {
            source: "task",
            trace,
            fields: { interviewId, kind: "interview-review" },
          });
    } catch (error) {
      if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;
      const reason = humanizeInterviewReviewError(error);
      this.fail(interviewId, reason, trace);
      return;
    }

    // 准备只读材料（如果面试已被删除则直接放弃）。
    const latest = this.deps.interviews.get(interviewId);
    if (latest === null || latest.review !== null || latest.reviewStatus !== "generating") return;
    const job = this.deps.jobs.get(latest.jobId);
    const company =
      job === null || job.companyId === null ? null : this.deps.companies.get(job.companyId);
    const baseline = this.readBaselineResume(latest.jobId);
    const messages = this.deps.conversations.get(`interview:${interviewId}`).messages;
    const turns = extractTranscriptTurns(messages);
    const effective = hasEffectiveAnswer(latest, turns);
    const basePrompt = buildInterviewReviewPrompt({
      interview: latest,
      job,
      company,
      resumeLabel: baseline.label,
      resumeText: baseline.text,
      turns,
    });

    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;
      // 每次尝试独立状态：模型可通过 submit_interview_review 自纠提交，直到通过校验或步数用尽。
      const state: { accepted: InterviewReview | null; lastReason: string } = {
        accepted: null,
        lastReason: "",
      };
      try {
        const agent = new ToolLoopAgent({
          model,
          tools: this.buildReviewTools(interviewId, state),
          stopWhen: ({ steps }) =>
            state.accepted !== null || steps.length >= REVIEW_AGENT_MAX_STEPS,
          maxRetries: 0,
          maxOutputTokens: target.maxOutputTokens,
        });
        const result = await agent.generate({
          prompt: attempt === 1 ? basePrompt : `${basePrompt}${REVIEW_RETRY_REMINDER}`,
          abortSignal: controller.signal,
        });
        if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;

        let normalized = state.accepted;
        if (normalized === null) {
          // 兜底：模型未调用提交工具时，按旧行为解析正文 JSON（仍是同一套归一化校验）。
          const parsed = parseReviewOutputText(result.text);
          if (parsed === null) {
            throw new InterviewReviewValidationError(
              state.lastReason !== ""
                ? state.lastReason
                : "模型没有通过 submit_interview_review 提交有效的复盘结果。",
            );
          }
          normalized = normalizeInterviewReview(parsed, {
            rounds: latest.rounds,
            hasEffectiveAnswer: effective,
          });
        }
        if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;
        const existing = this.deps.interviews.get(interviewId);
        if (
          existing === null ||
          existing.review !== null ||
          existing.reviewStatus !== "generating"
        ) {
          return;
        }
        this.deps.interviews.completeReview(interviewId, normalized);
        log("task", "interview-review:finish", {
          trace,
          interviewId,
          model: `${target.providerName}/${target.modelName}`,
          score: normalized.score,
          attempts: attempt,
          steps: result.steps.length,
          submittedViaTool: state.accepted !== null,
        });
        return;
      } catch (error) {
        if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;
        lastError = error;
        log("task", "interview-review:attempt-failed", {
          trace,
          interviewId,
          attempt,
          reason: error instanceof Error ? error.message.slice(0, 300) : String(error),
        });
        // 模型不可用重试无意义，直接走失败态。
        if (error instanceof ReviewModelUnavailableError) break;
      }
    }

    if (controller.signal.aborted || !this.isCurrentRun(interviewId, token)) return;
    const reason =
      lastError === null
        ? DEFAULT_REVIEW_ERROR
        : humanizeInterviewReviewError(lastError);
    this.fail(interviewId, reason, trace);
  }

  /** 基准简历：有非空定制稿优先定制稿，否则主简历（最新定稿，没有定稿时当前稿）。 */
  private readBaselineResume(jobId: string): { label: string; text: string } {
    const tailored = this.deps.resumes.readTailored(jobId);
    if (tailored !== null && tailored.trim() !== "") {
      return { label: `该岗位定制简历（tailored/${jobId}.md）`, text: tailored };
    }
    const baseline = this.deps.resumes.readBaseline();
    const label =
      baseline?.version != null
        ? `主简历（最新定稿 v${baseline.version}）`
        : "主简历（main/resume.md）";
    return { label, text: baseline?.content ?? "" };
  }

  /**
   * 复盘评估 Agent 的工具面：只读材料 + 结构化提交。
   * 所有读取都绑定当前 interviewId 且每次重新读最新记录；提交只登记结果，落库仍由 run() 的
   * 状态机在确认面试未删除 / 仍为生成中后完成（晚到结果不写回）。
   */
  private buildReviewTools(
    interviewId: string,
    state: { accepted: InterviewReview | null; lastReason: string },
  ) {
    const interactionKey = `interview:${interviewId}` as const;
    const roundsTool = tool({
      description: "读取本场面试的结构化题目记录（题号 / 题目 / 追问 / 面试官记录的回答要点）。",
      inputSchema: z.object({}),
      execute: async () => {
        const latest = this.deps.interviews.get(interviewId);
        if (latest === null) return "（面试记录不存在或已被删除）";
        return describeRounds(latest.rounds);
      },
    });
    const transcriptTool = tool({
      description:
        "读取本场完整对话原文（候选人真实回答的唯一权威依据，已排除系统控制消息与工具调用）。",
      inputSchema: z.object({}),
      execute: async () => {
        const doc = this.deps.conversations.get(interactionKey);
        return describeTurns(extractTranscriptTurns(doc.messages));
      },
    });
    const jobTool = tool({
      description: "读取本场绑定岗位的档案与 JD。",
      inputSchema: z.object({}),
      execute: async () => {
        const latest = this.deps.interviews.get(interviewId);
        return describeJob(latest === null ? null : this.deps.jobs.get(latest.jobId));
      },
    });
    const companyTool = tool({
      description: "读取本场绑定岗位关联的公司档案与调研快照。",
      inputSchema: z.object({}),
      execute: async () => {
        const latest = this.deps.interviews.get(interviewId);
        const job = latest === null ? null : this.deps.jobs.get(latest.jobId);
        const company =
          job === null || job.companyId === null ? null : this.deps.companies.get(job.companyId);
        return describeCompany(company);
      },
    });
    const resumeTool = tool({
      description: "读取本场复盘用的基准简历（该岗位有非空定制稿时优先定制稿，否则主简历）。",
      inputSchema: z.object({}),
      execute: async () => {
        const latest = this.deps.interviews.get(interviewId);
        if (latest === null) return "（面试记录不存在或已被删除）";
        const baseline = this.readBaselineResume(latest.jobId);
        const text = baseline.text.trim();
        return `【基准简历】（${baseline.label}）\n${text === "" ? "（基准简历内容为空）" : text}`;
      },
    });
    const submitTool = tool({
      description:
        "提交本场模拟面试复盘的结构化结果。工具会校验四维结构、分数口径、原话证据与逐题对齐；返回 ok=false 时按 errors 修正后再次调用本工具。",
      inputSchema: reviewOutputSchema,
      execute: async (raw) => {
        const latest = this.deps.interviews.get(interviewId);
        if (latest === null) {
          return {
            ok: false,
            errors: ["面试记录不存在或已被删除，无法提交。"],
            message: "面试记录不存在或已被删除。",
          };
        }
        const turns = extractTranscriptTurns(this.deps.conversations.get(interactionKey).messages);
        try {
          const normalized = normalizeInterviewReview(raw, {
            rounds: latest.rounds,
            hasEffectiveAnswer: hasEffectiveAnswer(latest, turns),
          });
          state.accepted = normalized;
          return { ok: true, message: "已通过结构与证据校验，不要重复提交。" };
        } catch (error) {
          const reason =
            error instanceof InterviewReviewValidationError ? error.message : "复盘结构校验失败。";
          state.lastReason = reason;
          return {
            ok: false,
            errors: [reason],
            message: `未通过结构与证据校验，请按 errors 修正后再次调用 ${REVIEW_SUBMIT_TOOL}。`,
          };
        }
      },
    });
    return {
      interview_rounds_read: roundsTool,
      interview_transcript_read: transcriptTool,
      interview_job_read: jobTool,
      interview_company_read: companyTool,
      interview_resume_read: resumeTool,
      [REVIEW_SUBMIT_TOOL]: submitTool,
    };
  }

  private fail(interviewId: string, reason: string, trace: string): void {
    const existing = this.deps.interviews.get(interviewId);
    if (existing === null) return;
    if (existing.review !== null || existing.reviewStatus !== "generating") return;
    this.deps.interviews.failReview(interviewId, reason);
    log("task", "interview-review:failed", {
      trace,
      interviewId,
      level: "error",
      reason,
    });
  }
}
