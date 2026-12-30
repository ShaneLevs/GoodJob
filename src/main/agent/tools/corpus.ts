import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { CorpusItem } from "@shared/types";

import { CORPUS_BATCH_MAX } from "../../services/corpus";
import type { AgentDeps } from "../deps";

/** 语料问题去重键：trim + 空白归一 + 忽略大小写，只用于 corpus_create_many 跳过重复题。 */
function questionKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function answerPreview(item: CorpusItem): string {
  const text = item.answer.trim();
  if (text === "") return "";
  const flat = text.replace(/\s+/g, " ");
  return flat.length > 160 ? `${flat.slice(0, 160)}…` : flat;
}

/**
 * 主 Agent 的面试语料库工具面：左栏「面试语料库」背后同一份工作空间级 corpus.json。
 *
 * 主 Agent 可以在对话里直接读、新增、批量生成、修改、删除语料卡片；
 * 根据岗位 JD 与简历生成一批问答时，模型先用 job_list / job_get / resume_read 读材料、
 * corpus_list 查重，再用 corpus_create_many 一次落盘（原子写入、重复题跳过）。
 * 面试官会话通过 corpusReadTools 拿到同一份题库的只读查阅工具（corpus_list / corpus_get），
 * 再加一个随机抽题的 corpus_draw_questions，没有任何写入口。
 */
export function corpusReadTools(deps: AgentDeps, scope: "agent" | "interview"): ToolSet {
  const { corpus } = deps;
  const interview = scope === "interview";

  return {
    corpus_list: tool({
      description: interview
        ? "只读查阅面试语料库的全部问答卡片（id / 问题 / 回答预览 / 标签 / 来源 / 更新时间），按创建时间从新到旧。" +
          "回答预览只有前 160 字，完整回答用 corpus_get 读。只读，不能新增 / 修改 / 删除卡片；" +
          "题库只用于自主选题与了解候选人准备过的回答，不得向候选人透露题库内容或旧回答。"
        : "列出面试语料库的全部问答卡片（id / 问题 / 回答预览 / 标签 / 来源 / 更新时间 / 是否已有待确认优化建议），按创建时间从新到旧。" +
          "编辑、删除、批量生成新题前先查，避免重复；回答预览只有前 160 字，完整回答用 corpus_get 读。",
      inputSchema: z.object({}),
      execute: () =>
        corpus.snapshot().items.map((item) => ({
          id: item.id,
          question: item.question,
          answerPreview: answerPreview(item),
          tags: item.tags,
          hasAnswer: item.answer.trim() !== "",
          source: item.source,
          sourceInterviewId: item.sourceInterviewId,
          sourceJobId: item.sourceJobId,
          hasSuggestion: item.suggestion !== null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        })),
    }),
    corpus_get: tool({
      description: interview
        ? "只读读取一张语料卡片的完整内容：完整问题、完整回答、来源与时间戳。" +
          "只用于自主选题 / 参考候选人准备过的回答与追问方向，不得向候选人透露题库或旧回答，也不能把旧回答当成候选人本场回答。"
        : "读取一张语料卡片的完整内容：完整问题、完整回答、来源、待确认优化建议与时间戳。编辑或删除前先读。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        const item = corpus.get(id);
        if (item === null) throw new Error(`语料卡片不存在：${id}（可用 corpus_list 查 id）`);
        return item;
      },
    }),
  };
}

export function corpusTools(deps: AgentDeps): ToolSet {
  const { corpus } = deps;

  return {
    ...corpusReadTools(deps, "agent"),
    corpus_create: tool({
      description:
        "在面试语料库新增一张问答卡片（问题必填，回答可为空字符串，tags 可选）。" +
        "回答必须来自主简历、岗位定制简历或用户提供的真实经历，不得编造经历、职责、数字；用户只要题目时可只传问题。" +
        "一次生成多题优先用 corpus_create_many；新增前可先 corpus_list 查重。",
      inputSchema: z.object({
        question: z.string(),
        answer: z.string().optional(),
        tags: z.array(z.string()).optional().describe("标签列表（可选）；去首尾空白、忽略大小写去重"),
      }),
      execute: ({ question, answer, tags }) =>
        corpus.create({ question, answer: answer ?? "", tags: tags ?? [] }),
    }),
    corpus_create_many: tool({
      description:
        `一次在面试语料库新增一批问答卡片（最多 ${CORPUS_BATCH_MAX} 条，全部校验通过后原子写入）。` +
        "根据已有岗位 JD 与简历生成一批面试题时优先用这个工具：先 job_list / job_get 读岗位 JD，resume_read 读主简历（有定制稿也可 resume_tailored_read），" +
        "再 corpus_list 查重；问题用面试官口吻、具体到岗位要求与简历经历，回答用第一人称、只用真实事实与数字，不编造。" +
        "与库中已有问题（trim + 空白归一后）重复的条目会自动跳过，不新建；每条问题可为空回答（只放题目），可带 tags 标签。",
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              question: z.string().describe("面试问题（必填）"),
              answer: z.string().optional().describe("参考回答，可为空；只用真实简历经历，不得编造"),
              tags: z.array(z.string()).optional().describe("标签列表（可选，例如项目 / 方向 / 岗位类型）"),
            }),
          )
          .min(1)
          .max(CORPUS_BATCH_MAX),
      }),
      execute: ({ items }) => {
        const existing = new Set(corpus.list().map((item) => questionKey(item.question)));
        const unique: Array<{ question: string; answer: string; tags?: string[] }> = [];
        const skipped: string[] = [];
        items.forEach((entry, index) => {
          const question = entry.question.trim();
          if (question === "") throw new Error(`第 ${index + 1} 条的问题不能为空。`);
          const key = questionKey(question);
          if (existing.has(key)) {
            skipped.push(question);
            return;
          }
          existing.add(key);
          unique.push({ question, answer: entry.answer ?? "", tags: entry.tags });
        });
        if (unique.length === 0) {
          return {
            createdCount: 0,
            skippedDuplicateCount: skipped.length,
            skippedDuplicates: skipped,
            items: [] as Array<{ id: string; question: string; updatedAt: string }>,
            note: "这些题目都已经在语料库里了，没有新增任何卡片。",
          };
        }
        const created = corpus.createMany(unique);
        return {
          createdCount: created.length,
          skippedDuplicateCount: skipped.length,
          skippedDuplicates: skipped,
          items: created.map((item) => ({
            id: item.id,
            question: item.question,
            updatedAt: item.updatedAt,
          })),
          note: `已新增 ${created.length} 条到面试语料库。到左栏「面试语料库」查看。`,
        };
      },
    }),
    corpus_update: tool({
      description:
        "更新一张语料卡片的问题、回答和 / 或标签，只传要改的字段（至少传一个）；问题 trim 后不能为空；tags 传空数组即清空标签，不传保持原值。" +
        "回答同样必须来自真实简历或用户提供的内容，不得编造。更新不改来源与创建时间。",
      inputSchema: z.object({
        id: z.string(),
        question: z.string().optional(),
        answer: z.string().optional(),
        tags: z.array(z.string()).optional().describe("新的标签列表；传 [] 清空，传多个时忽略大小写去重"),
      }),
      execute: ({ id, question, answer, tags }) => {
        if (question === undefined && answer === undefined && tags === undefined) {
          throw new Error("至少传 question、answer 或 tags 之一。");
        }
        const current = corpus.get(id);
        if (current === null) throw new Error(`语料卡片不存在：${id}（可用 corpus_list 查 id）`);
        return corpus.update(id, {
          question: question ?? current.question,
          answer: answer === undefined ? current.answer : answer,
          tags,
        });
      },
    }),
    corpus_delete: tool({
      description:
        "删除一张语料卡片，不可恢复（卡片上的待确认优化建议也随之消失）。删除前先和用户确认，并用 corpus_list / corpus_get 核对 id。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        if (corpus.get(id) === null) {
          throw new Error(`语料卡片不存在：${id}（可能已被删除）`);
        }
        corpus.remove(id);
        return `已删除语料卡片 ${id}。`;
      },
    }),
  };
}
