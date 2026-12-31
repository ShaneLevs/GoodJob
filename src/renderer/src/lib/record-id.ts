/**
 * 对话回复里的记录 ID：把 `ci_...` / `iv_...` / `todo_...` 这类稳定 ID
 * 在 Markdown 渲染时变成可点击的内部跳转链接。
 *
 * 只识别有明确落点的实体 ID；前缀和长度与 main 侧生成规则保持一致
 * （见 `src/main/stores/json-collection.ts` / `corpus.ts` / `resumes.ts` 等）。
 */

export type RecordKind =
  | "job"
  | "company"
  | "interview"
  | "corpus"
  | "todo"
  | "resume"
  | "cityProfile"
  | "workflow";

export interface RecordLinkTarget {
  kind: RecordKind;
  id: string;
}

export const RECORD_KIND_LABELS: Record<RecordKind, string> = {
  job: "岗位",
  company: "公司",
  interview: "模拟面试",
  corpus: "语料卡片",
  todo: "待办",
  resume: "简历",
  cityProfile: "求职偏好城市方案",
  workflow: "任务流",
};

const PREFIX_KIND: Record<string, RecordKind> = {
  job_: "job",
  co_: "company",
  iv_: "interview",
  ci_: "corpus",
  todo_: "todo",
  rs_: "resume",
  cp_: "cityProfile",
  wf_: "workflow",
};

/** 与 main 的 ID 生成规则一致：前缀 + 12 位小写 hex。 */
const RECORD_ID_SOURCE = "(?:job|co|iv|ci|todo|rs|cp|wf)_[0-9a-f]{12}";
const SINGLE_RECORD_ID_RE = new RegExp(`^(${RECORD_ID_SOURCE})$`);
const RECORD_ID_RE = new RegExp(
  `(?<![A-Za-z0-9_])(${RECORD_ID_SOURCE})(?![A-Za-z0-9_])`,
  "g",
);

export function parseRecordId(value: string): RecordLinkTarget | null {
  const match = SINGLE_RECORD_ID_RE.exec(value.trim());
  if (match === null) return null;
  const id = match[1]!;
  const prefix = id.slice(0, id.indexOf("_") + 1);
  const kind = PREFIX_KIND[prefix];
  if (kind === undefined) return null;
  return { kind, id };
}

/** 内部记录链接用锚点 URL，避开外链协议校验；渲染层 `components.a` 拦截成按钮。 */
const RECORD_HREF_PREFIX = "#goodjob-record/";

export function recordLinkHref(target: RecordLinkTarget): string {
  return `${RECORD_HREF_PREFIX}${target.kind}/${target.id}`;
}

export function parseRecordLinkHref(
  href: string | null | undefined,
): RecordLinkTarget | null {
  if (href === null || href === undefined || !href.startsWith(RECORD_HREF_PREFIX)) {
    return null;
  }
  const rest = href.slice(RECORD_HREF_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const kind = rest.slice(0, slash) as RecordKind;
  const id = rest.slice(slash + 1);
  const target = parseRecordId(id);
  if (target === null || target.kind !== kind) return null;
  return target;
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
}

/** 把一段纯文本里的 ID 拆成 text / link 节点；没有命中返回 null。 */
function linkifyText(value: string): MdNode[] | null {
  const nodes: MdNode[] = [];
  let last = 0;
  // 用新的 RegExp 避免全局正则的 lastIndex 在多次调用之间残留。
  const pattern = new RegExp(RECORD_ID_RE.source, "g");
  for (const match of value.matchAll(pattern)) {
    const id = match[1];
    const index = match.index;
    if (id === undefined || index === undefined) continue;
    const target = parseRecordId(id);
    if (target === null) continue;
    if (index > last) {
      nodes.push({ type: "text", value: value.slice(last, index) });
    }
    nodes.push({
      type: "link",
      url: recordLinkHref(target),
      title: null,
      children: [{ type: "text", value: id }],
    });
    last = index + id.length;
  }
  if (nodes.length === 0) return null;
  if (last < value.length) {
    nodes.push({ type: "text", value: value.slice(last) });
  }
  return nodes;
}

/** 代码块、已有链接与 HTML 都不改写，避免破坏示例或产生嵌套链接。 */
const SKIP_CHILD_TYPES = new Set([
  "link",
  "linkReference",
  "code",
  "html",
  "image",
  "imageReference",
]);

/**
 * 行内代码如果整段就是一个记录 ID（模型习惯写成 `ci_xxx`），也转成可点击链接。
 * 代码块（```）以及行内代码里夹着别的代码（如 `const id = 'todo_xxx'`）不动。
 */
function linkInlineCode(node: MdNode): MdNode | null {
  if (typeof node.value !== "string") return null;
  const target = parseRecordId(node.value);
  if (target === null) return null;
  return {
    type: "link",
    url: recordLinkHref(target),
    title: null,
    children: [node],
  };
}

function transformChildren(node: MdNode): void {
  const children = node.children;
  if (!Array.isArray(children)) return;
  const next: MdNode[] = [];
  for (const child of children) {
    if (child.type === "text" && typeof child.value === "string") {
      const replacement = linkifyText(child.value);
      if (replacement !== null) {
        next.push(...replacement);
        continue;
      }
    } else if (child.type === "inlineCode") {
      const linked = linkInlineCode(child);
      if (linked !== null) {
        next.push(linked);
        continue;
      }
    } else if (!SKIP_CHILD_TYPES.has(child.type)) {
      transformChildren(child);
    }
    next.push(child);
  }
  node.children = next;
}

/**
 * remark 插件：把 Markdown 文本节点里的记录 ID 换成内部链接。
 * 在 Streamdown 的默认 GFM 插件之后运行，只处理纯文本节点。
 */
export function remarkRecordIds() {
  return (tree: MdNode): void => {
    transformChildren(tree);
  };
}
