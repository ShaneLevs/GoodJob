import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { MAX_ROUNDS } from "../../stores/domain/interviews";
import {
  CORPUS_DRAW_DEFAULT_COUNT,
  CORPUS_DRAW_MAX_COUNT,
  sampleCorpusQuestions,
} from "../../services/corpus";
import type { AgentDeps } from "../deps";

export function interviewSessionTools(deps: AgentDeps, interviewId: string): ToolSet {
  const { resumes, jobs, companies, interviews, corpus } = deps;

  const mustInterview = () => {
    const interview = interviews.get(interviewId);
    if (interview === null) throw new Error("这条面试记录已被删除。");
    return interview;
  };

  const formatAtInit = interviews.get(interviewId)?.config.format === "free" ? "free" : "followup";

  return {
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
        "读取主简历 resume.md 的完整内容（定制稿的底稿；这个岗位没有定制稿时，本场以主简历为基准）。开场准备时一次性读取，后续只在需核对事实或读新资料时再读。",
      inputSchema: z.object({}),
      execute: () => resumes.read({ kind: "main" })?.content ?? "",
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
        "读取当前岗位的面试话术（候选人准备过的答案，追问时用来验证深度）；缺失时返回空字符串。开场准备时按需读取，后续只在需核对事实或读新资料时再读。",
      inputSchema: z.object({}),
      execute: () => {
        const interview = mustInterview();
        return resumes.readScript(interview.jobId)?.content ?? "";
      },
    }),
    corpus_draw_questions: tool({
      description:
        "从当前工作空间的面试语料库随机抽取一些问题，作为模拟面试的选题参考（可选，不是必问清单）。" +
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
      description:
        formatAtInit === "free"
          ? `记录已完成的一题（每完成一题含追问收束后必须调用，没有记录不算完成一题）。question=本题主问题；followUps=追问列表；answer=候选人回答要点。同一题补记（主问题相同）会整体覆盖。自由提问不设目标题数，硬上限 ${MAX_ROUNDS} 题；核心覆盖方面每个至少问到一次（答不上来也算覆盖并记入总评），覆盖进度靠对话与已落账记录自行盘点、不新增字段；不同主问题不重复，回到同一话题必须是更深的追问。`
          : `记录已完成的一轮面试（每轮收束后必须调用，没有记录不算完成一轮）。question=本轮主问题；followUps=追问列表（0~2 条，按检查清单缺口选择追问方向，不凑数、不重复同一句）；answer=候选人回答要点。同一轮补记（主问题相同）会整体覆盖。`,
      inputSchema: z.object({
        question: z.string(),
        followUps: z.array(z.string()).optional(),
        answer: z.string().optional(),
      }),
      execute: ({ question, followUps, answer }) => {
        const next = interviews.logRound(interviewId, { question, followUps, answer });
        const total = next.rounds.length;
        if (next.config.format === "free") {
          const limit =
            total >= MAX_ROUNDS
              ? ` 已达 ${MAX_ROUNDS} 题硬上限：立即收束面试并调用 interview_finish 结束面试（独立复盘评估器会在后台生成总评）。`
              : "";
          return `已记录第 ${total} 题（自由提问，不设目标题数）。${limit}`;
        }
        return `已记录第 ${total} 轮（设定 ${next.config.rounds} 轮）。`;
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
