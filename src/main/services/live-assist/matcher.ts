import type { CorpusItem, LiveAssistMatch } from "@shared/types";

/*
 * 语料库本地检索（纯逻辑，零依赖）：中文 bigram + ASCII 词，BM25 打分。
 * 语料量级是几十到几百张卡片，不需要向量库；匹配在毫秒级完成，断网也能用。
 */

export interface SearchableCorpusItem {
  item: CorpusItem;
}

/** 高频疑问 / 口头虚词：不参与打分，否则「什么 / 怎么 / 介绍」会让无关问题也命中。 */
const STOP_TOKENS = new Set([
  "什么", "怎么", "怎样", "如何", "为什么", "为啥", "是否", "哪个", "哪些", "哪里",
  "多少", "可以", "能不能", "能不", "可不可以", "有没有", "要不要", "会不会", "请问",
  "一下", "一个", "一段", "我们", "你们", "他们", "自己", "自我", "这个", "那个",
  "这些", "那些", "以及", "或者", "还是", "但是", "然后", "所以", "如果", "因为",
  "就是", "不是", "没有", "这样", "那样", "时候", "现在", "今天", "最近", "简单",
  "介绍", "说说", "谈谈", "聊聊", "讲讲", "描述", "具体", "主要", "方面", "例子",
  "什么样", "你会", "你能", "怎么想", "想法",
]);

export function tokenize(text: string): string[] {
  const normalized = text.toLowerCase().normalize("NFKC");
  const tokens: string[] = [];
  const push = (token: string): void => {
    if (token !== "" && !STOP_TOKENS.has(token)) tokens.push(token);
  };
  let cjkRun = "";
  const flushCjk = (): void => {
    if (cjkRun === "") return;
    if (cjkRun.length === 1) {
      push(cjkRun);
    } else {
      for (let i = 0; i < cjkRun.length - 1; i += 1) {
        push(cjkRun.slice(i, i + 2));
      }
    }
    cjkRun = "";
  };
  const isCjk = (char: string): boolean => /[\u3400-\u9fff\uf900-\ufaff]/.test(char);
  const isWordChar = (char: string): boolean => /[a-z0-9_+#.-]/.test(char);
  let index = 0;
  while (index < normalized.length) {
    const char = normalized[index] ?? "";
    if (isCjk(char)) {
      cjkRun += char;
      index += 1;
      continue;
    }
    flushCjk();
    if (isWordChar(char)) {
      const start = index;
      while (index < normalized.length && isWordChar(normalized[index] ?? "")) {
        index += 1;
      }
      push(normalized.slice(start, index));
      continue;
    }
    index += 1;
  }
  flushCjk();
  return tokens;
}

interface IndexedDoc {
  item: CorpusItem;
  tf: Map<string, number>;
  /** 问题与标签里出现过的词元：答案里的词只能加权，不能单独撑起一条匹配。 */
  core: Set<string>;
  length: number;
}

const QUESTION_WEIGHT = 3;
const TAG_WEIGHT = 2;
const ANSWER_WEIGHT = 1;

function buildDoc(item: CorpusItem): IndexedDoc {
  const tf = new Map<string, number>();
  const add = (text: string, weight: number): void => {
    for (const token of tokenize(text)) {
      tf.set(token, (tf.get(token) ?? 0) + weight);
    }
  };
  add(item.question, QUESTION_WEIGHT);
  add(item.tags.join(" "), TAG_WEIGHT);
  const core = new Set(tf.keys());
  add(item.answer, ANSWER_WEIGHT);
  let length = 0;
  for (const count of tf.values()) length += count;
  return { item, tf, core, length };
}

/**
 * 在语料库里找最相关的卡片。返回按得分降序的 top N；没有共享词元时返回空数组。
 * 擅长处理标准题 + 关键词命中；表述差异很大的追问仍可能落空（这是纯本地检索的边界）。
 */
export function searchCorpus(
  items: readonly CorpusItem[],
  query: string,
  limit = 3,
): LiveAssistMatch[] {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0 || items.length === 0) return [];
  const querySet = new Set(queryTokens);
  const docs = items.filter((item) => item.question.trim() !== "").map(buildDoc);
  if (docs.length === 0) return [];

  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const token of doc.tf.keys()) {
      if (querySet.has(token)) df.set(token, (df.get(token) ?? 0) + 1);
    }
  }
  if (df.size === 0) return [];

  const avgLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const k1 = 1.2;
  const b = 0.75;
  const queryNorm = query.replace(/\s+/g, "").toLowerCase();
  const scored = docs.map((doc) => {
    let coreHit = false;
    for (const token of querySet) {
      if (doc.core.has(token)) {
        coreHit = true;
        break;
      }
    }
    if (!coreHit) return { item: doc.item, score: 0 };
    let score = 0;
    for (const [token, qCount] of countTokens(queryTokens)) {
      const tf = doc.tf.get(token);
      if (tf === undefined) continue;
      const dfCount = df.get(token) ?? 0;
      const idf = Math.log(1 + (docs.length - dfCount + 0.5) / (dfCount + 0.5));
      const denom = tf + k1 * (1 - b + (b * doc.length) / avgLength);
      score += Math.min(1, qCount) * idf * ((tf * (k1 + 1)) / denom);
    }
    // 整题命中 / 包含关系：给一个与长度无关的加权，避免长句被 BM25 长度惩罚压下去。
    const itemQuestion = doc.item.question.replace(/\s+/g, "").toLowerCase();
    if (itemQuestion !== "" && itemQuestion.length >= 4) {
      if (queryNorm.includes(itemQuestion)) score += 2.5;
      else if (itemQuestion.includes(queryNorm) && queryNorm.length >= 4) score += 1.5;
    }
    return { item: doc.item, score };
  });
  // 低于这个分的命中基本是单个常见 bigram 的巧合，宁可不展示也别误导。
  const best = scored.reduce((max, entry) => Math.max(max, entry.score), 0);
  const floor = Math.max(0.35, best * 0.25);
  return scored
    .filter((entry) => entry.score > 0 && entry.score >= floor)
    .sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
    .slice(0, Math.max(1, limit))
    .map((entry) => ({
      itemId: entry.item.id,
      question: entry.item.question,
      answer: entry.item.answer,
      tags: [...entry.item.tags],
      score: Math.round(entry.score * 1000) / 1000,
    }));
}

function countTokens(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}
