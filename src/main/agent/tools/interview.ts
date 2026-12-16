import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { MAX_ROUNDS } from "../../stores/domain/interviews";
import type { AgentDeps } from "../deps";

export function interviewSessionTools(deps: AgentDeps, interviewId: string): ToolSet {
  const { resumes, jobs, companies, interviews } = deps;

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
              ? ` 已达 ${MAX_ROUNDS} 题硬上限：立即收束面试并调用 interview_submit_review 出总评。`
              : "";
          return `已记录第 ${total} 题（自由提问，不设目标题数）。${limit}`;
        }
        return `已记录第 ${total} 轮（设定 ${next.config.rounds} 轮）。`;
      },
    }),
    interview_submit_review: tool({
      description:
        "收束面试并保存总评（必须基于本场回答，不编造、不凭空给高分）：score=总评分(0-100，须有本场回答依据)；" +
        "overall=Markdown 总评正文，表达 / 深度 / 结构 / 岗位匹配四个维度各给 0-100 分与两三句评语，再按轮或按题给一句话小结，评语尽量对应具体轮次 / 题号并引用或概述候选人原话，证据不足的维度 / 方面如实写「本场未考察到」并说明缺哪类问题或回答；" +
        "strengths=亮点、weaknesses=风险与不足（尽量对应具体轮次 / 题号并引用或概述原话）；" +
        "suggestions=逐条可执行建议，且至少针对关键失分题（或最值得重答的一题）给一条「参考回答思路 / 改写示范」（如 STAR 组织：情境、任务、个人行动、结果数字，不要求逐字）；" +
        "roundNotes=按已记录轮次 / 题目顺序对齐，每条写清这轮 / 这题好在哪或差在哪 + 下次怎么改。保存后在回复里给用户完整总评。",
      inputSchema: z.object({
        score: z.number().min(0).max(100),
        overall: z.string(),
        strengths: z.array(z.string()).optional(),
        weaknesses: z.array(z.string()).optional(),
        suggestions: z.array(z.string()).optional(),
        roundNotes: z.array(z.string()).optional(),
      }),
      execute: ({ score, overall, strengths, weaknesses, suggestions, roundNotes }) => {
        interviews.finish(
          interviewId,
          {
            score,
            overall,
            strengths: strengths ?? [],
            weaknesses: weaknesses ?? [],
            suggestions: suggestions ?? [],
          },
          roundNotes,
        );
        return "总评已保存，面试已结束。请在回复里把总评完整讲给用户。";
      },
    }),
  };
}
