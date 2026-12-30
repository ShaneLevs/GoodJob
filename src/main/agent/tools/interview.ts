import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { ConversationKey, WireMessage } from "@shared/types";

import { MAX_ROUNDS } from "../../stores/domain/interviews";
import {
  CORPUS_DRAW_DEFAULT_COUNT,
  CORPUS_DRAW_MAX_COUNT,
  sampleCorpusQuestions,
} from "../../services/corpus";
import type { AgentDeps } from "../deps";
import { corpusReadTools } from "./corpus";

/** 面试对话只取用户 / 面试官的正文文本；工具调用、思考与控制消息不进原文回执。 */
function interviewTranscript(messages: WireMessage[]): Array<{
  index: number;
  role: "user" | "assistant";
  text: string;
}> {
  const rows: Array<{ index: number; role: "user" | "assistant"; text: string }> = [];
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    const text = message.parts
      .filter((part): part is { type: "text"; text: string } => {
        return (
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string"
        );
      })
      .map((part) => part.text.trim())
      .filter((part) => part !== "")
      .join("\n");
    if (text === "") return;
    rows.push({ index, role: message.role, text });
  });
  return rows;
}

/**
 * 主 Agent 的模拟面试记录只读工具面：
 * - `interview_list`：列出当前工作空间全部面试摘要（岗位、状态、题数、复盘状态与分数）；
 * - `interview_get`：读某一场的全部题目 / 追问 / 回答 / 小结与最终复盘总评，
 *   需要逐字原话时可附对话原文。
 *
 * 只有只读权限：不提供记录题目、结束面试或改写总评的写入口（那些只属于面试官会话 / 主进程）。
 */
export function interviewReadTools(deps: AgentDeps): ToolSet {
  const { interviews, jobs, conversations } = deps;
  return {
    interview_list: tool({
      description:
        "只读列出当前工作空间的全部模拟面试记录：id、绑定岗位、状态、模式 / 侧重点、已记录题数、复盘状态与参考分、创建 / 结束时间。" +
        "用户问面试记录、复盘内容或面试建议时，先用它查全部面试与真实 id，再用 interview_get 读某一场的完整问答与总评。只读，不能修改或删除面试记录。",
      inputSchema: z.object({}),
      execute: () =>
        interviews
          .list()
          .slice()
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((interview) => ({
            id: interview.id,
            jobId: interview.jobId,
            jobTitle: jobs.get(interview.jobId)?.title ?? null,
            status: interview.status,
            mode: interview.config.mode,
            recordedQuestions: interview.rounds.length,
            focus: interview.config.focus,
            reviewStatus: interview.reviewStatus,
            score: interview.review?.score ?? null,
            hasReview: interview.review !== null,
            reviewError: interview.reviewError,
            createdAt: interview.createdAt,
            finishedAt: interview.finishedAt,
          })),
    }),

    interview_get: tool({
      description:
        "只读读取一场模拟面试的完整记录（id 来自 interview_list）：全部题目的 question / followUps / answer / note、最终复盘总评（overall、四维 dimensions、逐题 roundAssessments、亮点 / 风险 / 建议）与面试配置。" +
        "需要核对逐字对话原文时传 includeTranscript=true。只有只读权限，不能修改题目、改写或编造总评，也不要声称改过任何面试记录。",
      inputSchema: z.object({
        id: z.string().trim().min(1).describe("面试 id（interview_list 返回的 id）"),
        includeTranscript: z
          .boolean()
          .optional()
          .describe("是否同时返回本场对话原文（用户与面试官的文本消息，不含工具调用）；默认 false"),
      }),
      execute: ({ id, includeTranscript }) => {
        const interview = interviews.get(id.trim());
        if (interview === null) {
          throw new Error(`面试记录不存在：${id}（先用 interview_list 查真实 id）`);
        }
        const jobTitle = jobs.get(interview.jobId)?.title ?? null;
        const record = { ...interview, jobTitle };
        if (includeTranscript !== true) return record;
        const key = `interview:${interview.id}` as ConversationKey;
        const doc = conversations.get(key);
        return { ...record, transcript: interviewTranscript(doc.messages) };
      },
    }),
  };
}

export function interviewSessionTools(deps: AgentDeps, interviewId: string): ToolSet {
  const { resumes, jobs, companies, interviews, corpus } = deps;

  const mustInterview = () => {
    const interview = interviews.get(interviewId);
    if (interview === null) throw new Error("这条面试记录已被删除。");
    return interview;
  };

  return {
    // 面试语料库：只读查阅整个题库（corpus_list / corpus_get），没有任何写入口。
    ...corpusReadTools(deps, "interview"),
    job_info: tool({
      description:
        "查看当前面试岗位的档案（标题 / 薪资 / JD 原文 / 匹配度报告）与公司名。开场准备时与 resume_read / job_tailored_read / company_info 一起一次性读完本场核心资料（在内部形成提纲，后续只在需核对事实或读新资料时再读）；面试提问以这里为准。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        const job = jobs.get(interview.jobId);
        if (job === null) throw new Error(`岗位不存在：${interview.jobId}（可能已被删除）`);
        const company = job.companyId === null ? null : companies.get(job.companyId);
        return { ...job, companyName: company?.name ?? null };
      },
    }),
    company_info: tool({
      description:
        "查看当前面试岗位关联公司的档案与调研快照（行业 / 规模 / 城市 / 官网 / 工商登记 / 劳动争议摘要 / 调研 research）。" +
        "开场准备时与 job_info / resume_read / job_tailored_read 一起一次性读完本场核心资料（后续只在需核对事实或读新资料时再读）；" +
        "岗位未关联公司档案或调研为空时返回 linked=false，如实基于已有岗位与简历资料提问，不要编造公司信息。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        const job = jobs.get(interview.jobId);
        if (job === null) throw new Error(`岗位不存在：${interview.jobId}（可能已被删除）`);
        if (job.companyId === null) {
          return {
            linked: false,
            note: "这个岗位没有关联公司档案。只基于岗位 JD 与简历资料提问，不要编造公司信息。",
          };
        }
        const company = companies.get(job.companyId);
        if (company === null) {
          return {
            linked: false,
            note: "关联的公司档案不存在（可能已被删除）。只基于已有资料提问，不要编造公司信息。",
          };
        }
        return { linked: true, ...company };
      },
    }),
    resume_read: tool({
      description:
        "读取主简历基准（最新定稿版本，还没有定稿时回退当前工作稿；定制稿的底稿；这个岗位没有定制稿时，本场以主简历为基准）。开场准备时一次性读取，后续只在需核对事实或读新资料时再读。",
      inputSchema: z.object({}),
      execute: () => resumes.readBaseline()?.content ?? "",
    }),
    job_tailored_read: tool({
      description:
        "读取当前岗位的定制简历（有定制稿时面试提问的主要口径）；缺失时返回空字符串。开场准备时一次性读取，后续只在需核对事实或读新资料时再读。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        return resumes.readTailored(interview.jobId) ?? "";
      },
    }),
    job_script_read: tool({
      description:
        "读取当前岗位的面试话术（候选人准备过的答案，追问时用来验证深度）" +
        "；缺失时返回空字符串。开场准备时按需读取，后续只在需核对事实或读新资料时再读。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        return resumes.readScript(interview.jobId)?.content ?? "";
      },
    }),
    corpus_draw_questions: tool({
      description:
        "从当前工作空间的面试语料库随机抽取一些问题，作为模拟面试的选题参考（可选，不是必问清单）。" +
        "需要查阅整个题库时用 corpus_list / corpus_get（只读）。" +
        `count 是本次抽取题数（1–${CORPUS_DRAW_MAX_COUNT}，默认 ${CORPUS_DRAW_DEFAULT_COUNT}）；exclude 可传已经抽过或已经问过的问题文本，避免重复；多次调用可换一批题。` +
        "面试不要求全部从语料库里出题：结合岗位 JD、基准简历、公司资料与本场侧重点自行取舍，也可以自己出题；不要把语料库工具、抽取结果或候选人以前保存的回答透露给候选人。",
      inputSchema: z.object({
        count: z.number().int().min(1).max(CORPUS_DRAW_MAX_COUNT).optional(),
        exclude: z
          .array(z.string())
          .optional()
          .describe("已经抽过或已经问过的问题文本，抽题时会排除"),
      }),
      execute: ({ count, exclude }) => {
        mustInterview();
        const items = corpus.list();
        if (items.length === 0) {
          return {
            total: 0,
            drawn: 0,
            questions: [] as string[],
            note: "面试语料库为空，没有可抽取的题目；按岗位 JD、简历与本场侧重点自行出题即可。",
          };
        }
        const sampled = sampleCorpusQuestions(items, { count, exclude });
        return {
          total: items.length,
          drawn: sampled.length,
          questions: sampled.map((item) => item.question),
          note:
            sampled.length < (count ?? CORPUS_DRAW_DEFAULT_COUNT)
              ? "可选的新问题不足，实际返回了全部剩余题目。以上是随机抽取的候选题目，不是必问清单：结合岗位与侧重点取舍，也可以自己出题；不要向候选人透露题目来自语料库。"
              : "以上是随机抽取的候选题目，不是必问清单：结合岗位 JD、基准简历与本场侧重点取舍，不必全部问完，也可以自己出题；不要向候选人透露题目来自语料库。",
        };
      },
    }),
    interview_round_log: tool({
      description: `记录已完成的一题（每完成一题含追问收束后必须调用，没有记录不算完成一题）。question=本题主问题；followUps=追问列表；answer=候选人回答要点。同一题补记（主问题相同）会整体覆盖。自由提问不设目标题数，硬上限 ${MAX_ROUNDS} 题；核心覆盖方面每个至少问到一次（答不上来也算覆盖并记入总评），覆盖进度靠对话与已落账记录自行盘点、不新增字段；不同主问题不重复，回到同一话题必须是更深的追问。`,
      inputSchema: z.object({
        question: z.string(),
        followUps: z.array(z.string()).optional(),
        answer: z.string().optional(),
      }),
      execute: ({ question, followUps, answer }) => {
        const next = interviews.logRound(interviewId, { question, followUps, answer });
        const total = next.rounds.length;
        const limit =
          total >= MAX_ROUNDS
            ? ` 已达 ${MAX_ROUNDS} 题硬上限：立即收束面试并调用 interview_finish 结束面试（独立复盘评估器会在后台生成总评）。`
            : "";
        return `已记录第 ${total} 题（自由提问，不设目标题数）。${limit}`;
      },
    }),
    interview_finish: tool({
      description:
        "结束本场面试（一旦调用不可撤销；本工具没有参数，不接收任何总评内容）。" +
        "调用后面试记录置为已结束、review 保持为空，main 侧会立即自动启动一次独立复盘评估器在后台生成结构化复盘（四维、逐题复盘、亮点 / 风险 / 建议）。" +
        "不要自己写评分、亮点 / 风险 / 建议或逐题小结；调用成功后只回复一句简短结束语（例如「面试结束，复盘正在生成。」）。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        if (interview.status === "finished" || interview.review !== null) {
          throw new Error("这场面试已经结束了，不能重复结束。");
        }
        interviews.finish(interviewId);
        void deps.interviewReview.start(interviewId);
        return "面试已结束，独立复盘评估器正在生成复盘。请只回复一句简短结束语（例如「面试结束，复盘正在生成。」），不要输出评分、亮点 / 风险 / 建议或逐题小结。";
      },
    }),
  };
}
