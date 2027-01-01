import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { UIMessage } from "ai";

import { STALE_APPROVAL_REASON } from "@shared/types";

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/ai-elements/code-block";
import { useMessageScrollerScrollable } from "@/components/ui/ai-elements/message-scroller";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/ai-elements/trace";
import { workTraceTitle } from "@/lib/work-summary";

import { AssistantMarkdown } from "./AssistantMarkdown";

/** 工具 part 的宽松视图：工具名/状态/输入输出都从这取。 */
export interface ToolPartView {
  type: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  /** 「等待批准」态才有：approval.id 是批准 / 拒绝要回填的凭据。 */
  approval?: {
    id: string;
    requestReason?: string;
    isAutomatic?: boolean;
    /** 已拒绝 / 过期取消时给用户看的说明。 */
    reason?: string;
  };
}

/**
 * 把一条消息的 parts 切成两种块：正文块，和「思考 + 工具调用」块。
 *
 * reasoning / tool-* / steering-message 连续出现就合并成一个 Trace（AI Elements 的
 * chain-of-thought 结构：一串可展开的步骤行），中间夹着正文时切开——保持流式的真实顺序。
 * steering-message 是 run 期间插进来的子任务回执（AI SDK 的 steering），它出现在
 * step 边界，和思考 / 工具调用同属「工作过程」。其他 part（step-start / file / data-*）不进渲染。
 */
export type TraceGroup =
  | { kind: "text"; key: string; part: { type: "text"; text: string } }
  | { kind: "trace"; key: string; parts: UIMessage["parts"] };

/** steering-message 的宽松视图：id + 文本 parts。 */
export interface SteeringPartView {
  type: "steering-message";
  id?: string;
  parts?: Array<{ type: string; text?: string }>;
}

export function steeringText(part: SteeringPartView): string {
  return (part.parts ?? [])
    .map((item) => (item.type === "text" && typeof item.text === "string" ? item.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

export function groupTraceParts(parts: UIMessage["parts"]): TraceGroup[] {
  const groups: TraceGroup[] = [];
  let buffer: UIMessage["parts"] = [];

  const flush = (): void => {
    if (buffer.length === 0) return;
    groups.push({ kind: "trace", key: `trace-${groups.length}`, parts: buffer });
    buffer = [];
  };

  for (const part of parts) {
    if (part.type === "text") {
      flush();
      groups.push({ kind: "text", key: `text-${groups.length}`, part });
      continue;
    }
    if (
      part.type === "reasoning" ||
      part.type === "steering-message" ||
      part.type.startsWith("tool-")
    ) {
      buffer.push(part);
    }
  }
  flush();

  return groups;
}

/**
 * 工具名 → 中文标签。工具是 `<名词>_<动作>` 的 snake_case，这里拆开查两张小表，
 * 新增工具不用改这里；查不到就原样显示。
 */
const TOOL_NOUNS: Record<string, string> = {
  browser: "页面",
  memory: "记忆",
  resume: "简历",
  resume_tailored: "定制稿",
  resume_job: "岗位匹配",
  script: "话术",
  job: "岗位",
  company: "公司",
  application: "投递",
  pipeline: "流水线",
};

const TOOL_VERBS: Record<string, string> = {
  read: "读取",
  list: "查看",
  get: "查看",
  write: "写入",
  create: "新建",
  update: "更新",
  delete: "删除",
  act: "操作",
  submit: "提交",
  evaluate: "评估",
  check: "检查",
  finalize: "定稿",
  advance: "推进",
  info: "查看",
};

/** 名字不按 `<名词>_<动作>` 来的少数几个，单独给标签。 */
const TOOL_SPECIAL: Record<string, string> = {
  upload_list: "查看上传文件",
  upload_read: "读取上传文件",
  local_file_list: "查看本机目录",
  local_file_read: "读取本机文件",
  notify: "发送通知",
  request_confirmation: "请求确认",
  memory_read: "读取记忆",
  memory_write: "更新记忆",
  browser_read: "读取页面",
  browser_act: "操作页面",
  browser_submit: "提交表单",
  ego_skill: "读取浏览器指南",
  ego_run: "执行浏览器脚本",
  // 子任务派发面（P6-G）：后台派发、查询、中止。
  subagent_dispatch: "派发子任务",
  subagent_run: "等待子任务",
  subagent_status: "查看子任务",
  subagent_cancel: "中止子任务",
  workflow_dispatch: "派发工作流",
  workflow_run: "等待工作流",
  workspace_overview: "盘点工作空间",
  // 任务清单（To Do 清单）：主 Agent 长任务的步骤清单。
  plan_write: "更新 To Do 清单",
  plan_read: "读取 To Do 清单",
  // 技能：内置 / 用户 Skill 读取与主 Agent 的用户 Skill 管理。
  skill_read: "读取技能",
  skill_list: "查看 Skill",
  skill_get: "读取 Skill",
  skill_create: "创建 Skill",
  skill_update: "更新 Skill",
  skill_delete: "删除 Skill",
  skill_run: "运行 Skill 脚本",
};

export function toolLabel(name: string): string {
  const special = TOOL_SPECIAL[name];
  if (special !== undefined) return special;
  const segments = name.split("_");
  const verb = segments[segments.length - 1] ?? name;
  const noun = TOOL_NOUNS[segments.slice(0, -1).join("_")];
  const action = TOOL_VERBS[verb];
  return noun !== undefined && action !== undefined ? `${action}${noun}` : name;
}

/** JSON / 字符串统一成一段可复制的文本。 */
function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  return JSON.stringify(value, null, 2) ?? String(value);
}

/**
 * 折叠块自己收起时，把「折叠块下沿」钉在收起前的位置：下沿下面的正文不跟着往上跳。
 *
 * 为什么不用浏览器的原生滚动锚定：它挑的是视口里某个节点，遇到折叠块内部的高度
 * 动画（Radix 的 accordion-up 是逐帧改高度的）并不总能保住正文的位置，实测会整体
 * 上移一截。这里直接盯住折叠块的下沿——它下面是正文——在收起动画的每一帧按差值
 * 修正 scrollTop，收起结束后停手。
 *
 * 只在两种前提下生效：
 * - 读者已经翻到折叠块上沿之下（他在读折叠块或它下面的内容）；停在块上面时收起
 *   发生在阅读位置下方，不该动他的位置；
 * - 折叠块下沿之后还有可见内容。读者正停在块里时，收起来的正是他看的东西，
 *   没有可以保持的位置。
 * 滚轮 / 触摸 / 键盘一介入就立刻停手，不抢读者的滚动。
 */
function usePinBottomOnCollapse(open: boolean, enabled = true) {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<{ top: number; bottom: number } | null>(null);
  const previousOpen = useRef(open);
  const stopRef = useRef<(() => void) | null>(null);

  // 持续记录折叠块在视口里的位置：只在展开时记录（历史里已经收起的块没有可保持的位置，
  // 也避免给每条老消息都挂一个 scroll / ResizeObserver 监听）。
  useLayoutEffect(() => {
    if (!open) return;
    const node = nodeRef.current;
    if (node === null) return;
    const viewport = node.closest<HTMLElement>('[data-slot="message-scroller-viewport"]');
    if (viewport === null) return;
    const record = (): void => {
      const rect = node.getBoundingClientRect();
      boxRef.current = { top: rect.top, bottom: rect.bottom };
    };
    record();
    viewport.addEventListener("scroll", record, { passive: true });
    const observer = new ResizeObserver(record);
    observer.observe(node);
    observer.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", record);
      observer.disconnect();
      stopRef.current?.();
    };
  }, [open]);

  useLayoutEffect(() => {
    const wasOpen = previousOpen.current;
    previousOpen.current = open;
    if (!wasOpen || open || !enabled) return;
    const node = nodeRef.current;
    const box = boxRef.current;
    const viewport =
      node === null ? null : node.closest<HTMLElement>('[data-slot="message-scroller-viewport"]');
    if (node === null || box === null || viewport === null) return;
    const viewportRect = viewport.getBoundingClientRect();
    if (box.top > viewportRect.top + 1) return;
    if (box.bottom > viewportRect.bottom) return;

    stopRef.current?.();
    const target = box.bottom;
    const startedAt = performance.now();
    let frame = 0;
    let stopped = false;
    const apply = (): boolean => {
      if (stopped || !node.isConnected) return false;
      const delta = node.getBoundingClientRect().bottom - target;
      if (Math.abs(delta) > 0.5) viewport.scrollTop += delta;
      return true;
    };
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      if (frame !== 0) cancelAnimationFrame(frame);
      viewport.removeEventListener("wheel", stop);
      viewport.removeEventListener("touchmove", stop);
      viewport.removeEventListener("keydown", stop);
      if (stopRef.current === stop) stopRef.current = null;
    };
    viewport.addEventListener("wheel", stop, { passive: true });
    viewport.addEventListener("touchmove", stop, { passive: true });
    viewport.addEventListener("keydown", stop);
    stopRef.current = stop;
    apply();
    const tick = (): void => {
      if (!apply() || performance.now() - startedAt > 360) {
        stop();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }, [enabled, open]);

  return nodeRef;
}

/**
 * 一轮 run 的「工作过程」：思考 + 工具调用 + 中间正文整段折成一行，标题是工作量摘要
 * （调用了几个工具、思考了几次、用时多久）。**运行中也默认收起**，不主动展开把正文 /
 * 下方答复挤走；用户点标题才展开或收起，结束后同样保持收起（不自动展开）。
 *
 * `pending`（有工具在等批准）也不强制展开：审批卡片渲染在折叠块外面（见 ChatPanel），
 * 不会跟着折叠一起消失；标题改显示「等待批准」，用户仍能一眼看到有动作在等确认。
 */
export function WorkBlock({
  groups,
  streaming,
  pending,
  tailPart,
  elapsedMs,
}: {
  groups: TraceGroup[];
  streaming: boolean;
  /** 这一轮里有工具在等用户批准。 */
  pending: boolean;
  tailPart: UIMessage["parts"][number] | undefined;
  elapsedMs: number | null;
}) {
  const [open, setOpen] = useState<boolean>();
  const active = streaming || pending;
  // 默认收起（包括首轮思考、streaming 运行中与等待批准）；收到第一段思考内容就
  // 显示摘要行，用户点标题手动展开 / 收起，open 状态在流式期间持续被尊重。
  const openState = open ?? false;
  // 读者已经离开实时位置（往上翻着读）才由这里保位置；贴着底时让自动跟随去贴底，
  // 两边都改 scrollTop 会在收起那一帧互相拉扯，反而闪一下。
  const scrollable = useMessageScrollerScrollable();
  const pinRef = usePinBottomOnCollapse(openState, scrollable.end);
  const title = pending ? "等待批准" : workTraceTitle(groups, elapsedMs);

  return (
    <div ref={pinRef} className="min-w-0">
      <TraceCollapsible open={openState} onOpenChange={setOpen}>
        <div className="border-b border-border/60 pb-2">
          <TraceCollapsibleTrigger>
            <TraceLine status={streaming ? "running" : undefined}>
              <TraceTitle title={title}>{title}</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
        </div>
        <TraceCollapsibleContent>
          <Trace>
            {groups.map((group) =>
              group.kind === "text" ? (
                <AssistantMarkdown key={group.key} streaming={streaming && group.part === tailPart}>
                  {group.part.text}
                </AssistantMarkdown>
              ) : (
                group.parts.map((part, index) =>
                  part.type === "reasoning" ? (
                    <ReasoningRow
                      key={`${group.key}-${index}`}
                      text={part.text}
                      streaming={streaming && part === tailPart && part.state !== "done"}
                      runActive={active}
                    />
                  ) : part.type === "steering-message" ? (
                    <SteeringRow
                      key={`${group.key}-${index}`}
                      part={part as unknown as SteeringPartView}
                    />
                  ) : (
                    <ToolRow
                      key={`${group.key}-${index}`}
                      part={part as unknown as ToolPartView}
                      runActive={active}
                    />
                  ),
                )
              ),
            )}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}

/**
 * run 期间插进来的子任务回执（AI SDK 的 steering message）。它出现在 step 边界，
 * 是「工作过程」的一部分；收起时只留一行，展开是回执全文。
 */
function SteeringRow({ part }: { part: SteeringPartView }) {
  const [open, setOpen] = useState(false);
  const text = steeringText(part);
  const title = text.split("\n")[0]?.trim() ?? "子任务回执";

  const line = (
    <TraceLine>
      <TraceTitle>{title}</TraceTitle>
    </TraceLine>
  );

  if (text === "") return line;

  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="whitespace-pre-wrap text-xs">
        {text}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/**
 * 思考内容：标题写状态，展开是模型的原始推理文本；无图标，完成后默认收起。
 * 正文最多露 10 行，超出在框内滚动（跟随到底部，用户往上翻后不再抢滚动），
 * 否则长思考会把下面的工具行和正文一直往下推。
 */
function ReasoningRow({
  text,
  streaming,
  runActive,
}: {
  text: string;
  streaming: boolean;
  /** 整轮 run 还在跑：run 结束时外层 WorkBlock 会统一收起，这里不要再抢位置。 */
  runActive: boolean;
}) {
  const [open, setOpen] = useState<boolean>();
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastHeightRef = useRef(0);
  const wasStreamingRef = useRef(streaming);
  const openState = open ?? streaming;
  const scrollable = useMessageScrollerScrollable();
  const pinRef = usePinBottomOnCollapse(openState, runActive && scrollable.end);

  // 思考一结束就收起：即使读者在流式过程中手动展开过，也回到默认的折叠态。
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) setOpen(undefined);
    wasStreamingRef.current = streaming;
  }, [streaming]);

  useEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    // 用「这次增长之前」的高度判断读者是否停在底部：scroll 事件是异步派发的，
    // 靠它记跟随状态会被下一段 delta 抢先，读者往上翻也会被拽回底部。
    const atBottom = body.scrollTop + body.clientHeight >= lastHeightRef.current - 8;
    if (streaming && atBottom) body.scrollTop = body.scrollHeight;
    lastHeightRef.current = body.scrollHeight;
  }, [text, streaming]);

  const line = (
    <TraceLine status={streaming ? "running" : undefined}>
      <TraceTitle>{streaming ? "思考中" : "思考完成"}</TraceTitle>
    </TraceLine>
  );

  if (text.length === 0) return line;

  return (
    <div ref={pinRef} className="min-w-0">
      <TraceCollapsible
        open={openState}
        onOpenChange={(next) => {
          setOpen(next);
          // 重新展开时按「从底部继续跟随」处理，而不是沿用折叠前的高度。
          if (next) lastHeightRef.current = 0;
        }}
      >
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">
          <div ref={bodyRef} className="max-h-[10lh] overflow-y-auto overscroll-contain">
            {text}
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}

/** 一条工具调用：标题是「运行 + 中文工具名」，无图标；输入 / 输出 / 错误折在行内。
 *  执行中展开，完成后默认收起。等待批准时只留一行状态，不自动展开调用参数——
 *  批准卡 `ApprovalCard` 已经在思维链外面展示要确认的内容与按钮（见 AI Elements 的
 *  confirmation）。 */
function ToolRow({ part, runActive }: { part: ToolPartView; runActive: boolean }) {
  const [open, setOpen] = useState<boolean>();
  const name = part.type.slice("tool-".length);
  const label = toolLabel(name);

  const running =
    part.state === "input-streaming" ||
    part.state === "input-available" ||
    part.state === "approval-responded";
  const failed = part.state === "output-error";
  const denied = part.state === "output-denied";
  // 过期审批被收成 output-denied，但那是「没等到你就继续了」，不是用户点了拒绝。
  const cancelled = denied && part.approval?.reason === STALE_APPROVAL_REASON;
  const waiting =
    part.state === "approval-requested" && part.approval !== undefined && !part.approval.isAutomatic;

  const status = failed
    ? ("error" as const)
    : waiting
      ? ("pending" as const)
      : running
        ? ("running" as const)
        : undefined;

  const title = failed
    ? `运行 ${label} 失败`
    : cancelled
      ? `已取消：${label}`
      : denied
        ? `已拒绝：${label}`
        : waiting
          ? `等待批准：${label}`
          : `运行 ${label}`;

  const errorText = failed ? part.errorText : undefined;
  // 过期审批收成「已取消」：原因写在 approval.reason 里，展开时给用户看一眼。
  const note = denied ? part.approval?.reason : undefined;
  const hasDetail =
    (part.input !== undefined && part.input !== null) ||
    (part.output !== undefined && part.output !== null) ||
    (errorText !== undefined && errorText !== "") ||
    (note !== undefined && note !== "");
  const scrollable = useMessageScrollerScrollable();
  const pinRef = usePinBottomOnCollapse(open ?? running, runActive && scrollable.end);

  const line = (
    <TraceLine status={status}>
      <TraceTitle>{title}</TraceTitle>
    </TraceLine>
  );

  return (
    <div ref={pinRef} className="flex min-w-0 flex-col gap-1.5">
      {hasDetail ? (
        <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="text-xs">
            <ToolDetail input={part.input} output={part.output} errorText={errorText} note={note} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        line
      )}
    </div>
  );
}

/** 工具入参 / 输出。长 JSON 用 CodeBlock 折在 Trace 里，带复制按钮。 */
function ToolDetail({
  input,
  output,
  errorText,
  note,
}: {
  input: unknown;
  output: unknown;
  errorText: string | undefined;
  note: string | undefined;
}) {
  return (
    <div className="flex flex-col gap-2">
      {note !== undefined && note !== "" && (
        <p className="text-xs text-muted-foreground">{note}</p>
      )}
      {input !== undefined && input !== null && (
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>调用参数</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={valueText(input)} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-56">
            {valueText(input)}
          </CodeBlockContent>
        </CodeBlock>
      )}
      {errorText !== undefined && errorText !== "" && (
        <CodeBlock size="sm" variant="destructive">
          <CodeBlockHeader>
            <CodeBlockTitle>错误</CodeBlockTitle>
          </CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-56">
            {errorText}
          </CodeBlockContent>
        </CodeBlock>
      )}
      {output !== undefined && output !== null && (
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>结果</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={valueText(output)} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-56">
            {valueText(output)}
          </CodeBlockContent>
        </CodeBlock>
      )}
    </div>
  );
}
