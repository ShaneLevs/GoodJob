import fs from "node:fs";
import { randomUUID } from "node:crypto";

import {
  ToolLoopAgent,
  convertToModelMessages,
  experimental_createSteering as createSteering,
  generateText,
  isLoopFinished,
  pruneMessages,
  readUIMessageStream,
  toUIMessageStream,
  type Experimental_Steering as Steering,
  type FilePart,
  type TextPart,
  type ToolSet,
  type UIMessage,
} from "ai";

import {
  DEFAULT_REASONING_EFFORT,
  conversationScope,
  inboxItemText,
  interviewKeyTarget,
  isImageUploadName,
  messageMetaOf,
  repairStaleToolParts,
  type ChatLiveState,
  type ChatSendPayload,
  type ChatStreamEvent,
  type ContextUsage,
  type ConversationKey,
  type ReasoningEffort,
  type WireMessage,
} from "@shared/types";

import { readUploadImageDataUrl } from "../workspace/uploads";
import { describeLocalPath } from "../services/local-files";

import { createLanguageModel, createLanguageModelChain, requireModelChain } from "./model-provider";
import type { ResolvedModel } from "../stores/models";
import {
  chooseCutoff,
  contextBudget,
  estimateSize,
  estimateTokens,
  measureMessages,
  modelMessagesTokens,
  summarize,
} from "./context";
import type { AgentDeps } from "./deps";
import { buildInstructions as buildSessionInstructions } from "./instructions";
import { describeError, describeStreamError, sanitizeBaseURL } from "./logging";
import { logEvent, withLogWorkspace } from "../logging/service";
import {
  selectedSkillNamesFromMessages,
  selectedSkillsFor as resolveSelectedSkills,
} from "./skills";
import type { Skill } from "./skills/types";
import { toolsFor as buildTools } from "./tools";
import { localFileApproval } from "./tools/local-files";
import { skillRunApproval } from "./tools/skills";

type Emit = (event: ChatStreamEvent) => void;

/**
 * 结束通知里带一段正文预览：只给系统通知用，不参与上下文、不落盘。
 * 真正的「单次 AI 调用 15 分钟超时」在模型中间件里（model-timeout.ts），
 * 这里不再有首字节看门狗或整轮时长上限。
 */
const NOTIFICATION_PREVIEW_CHARS = 160;
/** 裁剪时保留最近这么多条消息里的工具调用 / 结果，其余的工具结果全部丢掉。 */
const INLINE_PRUNE_KEEP_MESSAGES = 6;
/** 视觉模型单张图片的最长边：1024px 足够读文字 / 看证件照，又不会把请求撑大。 */
const MODEL_IMAGE_WIDTH = 1024;
/** 一次请求最多附带最近这么多张图，避免整个会话的图片反复把上下文顶满。 */
const MODEL_IMAGE_LIMIT = 6;
/**
 * 自动标题的输出预算。推理模型会先花思考 token 再出正文，预算太小（曾经的 40）
 * 时思考就把额度吃光，正文为空，标题永远停在首条消息上。标题本身只有十几个字，
 * 600 对思考 + 正文都够，成本可以忽略。
 */
const TITLE_MAX_OUTPUT_TOKENS = 600;
/** 自动标题最多尝试次数：模型连续抽风时别每轮都烧一次调用，失败就保留临时标题。 */
const TITLE_MAX_ATTEMPTS = 3;

/**
 * 从会话尾部挑出最新的图片附件。只把图片送进模型（文档仍由 upload_read 读），
 * 并按上传顺序取最后 MODEL_IMAGE_LIMIT 张；同名文件不会重复出现（落盘时去重）。
 */
function imageAttachmentsForModel(messages: WireMessage[]): Set<string> {
  const names: string[] = [];
  for (const message of messages) {
    for (const raw of message.parts as unknown[]) {
      if (typeof raw !== "object" || raw === null) continue;
      const part = raw as { type?: unknown; data?: unknown };
      if (part.type !== "data-upload") continue;
      const fileName = (part.data as { fileName?: unknown } | null | undefined)?.fileName;
      if (
        typeof fileName === "string" &&
        isImageUploadName(fileName) &&
        !names.includes(fileName)
      ) {
        names.push(fileName);
      }
    }
  }
  return new Set(names.slice(-MODEL_IMAGE_LIMIT));
}

export class AgentRuntime {
  /**
   * 正在跑的 run：key → runId + controller。中止要按 runId 对账，见 abort()。
   * `owned` 在渲染层离开这个工作空间后置真：之后由 main 负责把助手消息落盘，
   * 回执 / 结果不会因为页面卸载而丢。
   */
  private readonly running = new Map<
    ConversationKey,
    {
      runId: string;
      controller: AbortController;
      owned: boolean;
      /** run 彻底收尾（含 done 事件）后 resolve：等被中止的旧轮收干净再开新轮。 */
      done: Promise<void>;
      resolveDone: () => void;
    }
  >();
  /**
   * 正在跑的 run 的 steering 入口：子任务回执在 run 期间到达时，经它插一句
   * user 消息，模型做完手头的事、下一个 step 边界处理。run 一结束就摘掉，
   * 之后到达的回执交给渲染层续跑（见 `shared/types/inbox.ts`）。
   */
  private readonly steerings = new Map<ConversationKey, { runId: string; steering: Steering }>();
  /** main 接管期间的最新助手消息快照：切回该工作空间时渲染层用它续上。 */
  private readonly ownedSnapshots = new Map<ConversationKey, UIMessage>();
  /** 渲染层卸载时记下的 key：run 还在解析模型时被切走，也要从第一段输出起落盘。 */
  private readonly detached = new Set<ConversationKey>();
  /** 正在生成自动标题的对话（同一条同时只飞一次请求）。 */
  private readonly titleRequests = new Set<ConversationKey>();
  /** 已经成功写过模型标题的对话：不再尝试。 */
  private readonly titleTitled = new Set<ConversationKey>();
  /** 尝试次数：推理模型偶尔会把预算全花在思考上，给几次机会再放弃。 */
  private readonly titleAttempts = new Map<ConversationKey, number>();
  /** 用户最近一次在场的时刻（发消息 / 点停止都刷新）：历史离场门的依据。 */
  private lastActivityAt = Date.now();

  constructor(private readonly deps: AgentDeps) {}

  /**
   * 把这条对话所有待投递的回执投给正在跑的 run。
   *
   * 投递是尽力而为：`queue()` 的返回要等到下一个 step 边界，这里不等它——
   * 等的话派发工具就会重新变成阻塞。投递成功后再标记已投递；失败（run 已经
   * 结束 / 被停止）就留着，等渲染层带着它们续跑一轮。
   */
  deliverPendingInbox(key: ConversationKey): void {
    const active = this.steerings.get(key);
    if (active === undefined) return;
    for (const item of this.deps.inbox.pending(key)) {
      const text = inboxItemText(item);
      const delivered = active.steering.queue(
        { role: "user", content: [{ type: "text", text }] },
        { id: `inbox-${item.id}` },
      );
      void delivered.then((outcome: { type: "delivered" | "not-delivered" }) => {
        if (outcome.type === "delivered") {
          this.deps.inbox.markDelivered(key, item.id, "steer");
        }
      });
    }
  }

  async send(payload: ChatSendPayload, emit: Emit): Promise<void> {
    // 后台 run 的日志与子任务归属自己的工作空间，不跟界面上的活动指针。
    return withLogWorkspace(this.deps.workspaceId, () => this.sendInner(payload, emit));
  }

  private async sendInner(payload: ChatSendPayload, emit: Emit): Promise<void> {
    const { key, runId } = payload;
    this.detached.delete(key);
    this.lastActivityAt = Date.now();

    /*
     * 先把历史里「停在半路的工具调用」收成终态再交给模型（见 repairStaleToolParts）：
     * 过期审批 / 上次被打断的工具调用如果原样送进 AI SDK，整条对话的每一轮都会以
     * "Tool result is missing for tool call …" 失败。发送这一刻这条会话还没有正在跑的
     * run（下面还有一道 running 检查），所以活动消息里的 input-available 也一定是
     * 上一轮留下的，一并修。
     */
    payload = {
      ...payload,
      messages: repairStaleToolParts(payload.messages, { repairActiveToolInput: true }),
    };

    const fail = (errorText: string): void => {
      emit({ key, runId, type: "chunk", chunk: { type: "error", errorText } });
      emit({ key, runId, type: "done" });
    };

    // 同一条对话同时只跑一个 run。被中止的上一轮还要等它彻底收尾（清 running 表、
    // 发 done）；「中断并发送」会在本地停止后立刻发下一条，这里等它收干净再开，
    // 不能把刚排队的消息误报成「上一条还在处理中」。
    while (true) {
      const existing = this.running.get(key);
      if (existing === undefined) break;
      if (!existing.controller.signal.aborted) {
        fail("上一条还在处理中，请先停止或等它完成。");
        return;
      }
      await existing.done;
    }

    // 选模型前先算图片：带图的消息只能交给链里的视觉候选，非视觉模型在构建时就跳过。
    const needsVision = imageAttachmentsForModel(payload.messages).size > 0;
    let chain: ResolvedModel[];
    try {
      chain = await requireModelChain(
        this.deps.models,
        await this.deps.modelSessions.chainFor(key, { needsVision }),
      );
    } catch (error) {
      fail(describeError(error));
      return;
    }
    const target = chain[0]!;

    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.running.set(key, {
      runId,
      controller,
      // 如果 run 还在解析模型时用户已经切走，从第一段输出起就由 main 落盘。
      owned: !this.deps.isActiveWorkspace() || this.detached.delete(key),
      done,
      resolveDone,
    });
    this.ownedSnapshots.delete(key);
    this.deps.notifyBusy();
    // 历史列表的「对话进行中」角标：开始与结束各推一次。
    this.deps.notifyConversationChanged(key);

    const startedAt = Date.now();
    const chunkTypes = new Map<string, number>();
    /** 旁路消费 UI 流、在后台空间里由 main 落盘的 Promise。 */
    let persistTask: Promise<UIMessage | null> | null = null;
    let firstChunkMs: number | null = null;
    /** 流内错误（不像 catch 那个会抛）：网关 400 之类只以 error chunk 出现，得记下来。 */
    let streamError: string | null = null;
    /** 结束通知的失败原因（catch / 流内错误都能填）。 */
    let failure: string | null = null;
    /** 结束通知的正文预览：只从 text-delta 攒一小段，不参与上下文。 */
    let preview = "";
    /** 同一工具审批可能被多次求值，只通知第一次。 */
    const notifiedApprovals = new Set<string>();
    /** 本轮以「等待用户审批」结尾：已经发过确认通知，别再补一条「执行完成」。 */
    let approvalRequested = false;
    const notifyApproval = (toolCallId: string, body: string): void => {
      if (notifiedApprovals.has(toolCallId)) return;
      notifiedApprovals.add(toolCallId);
      this.deps.systemNotify({ title: "GoodJob · 需要你的确认", body: clipNotification(body) });
    };

    try {
      // 以渲染层装配好的完整历史为准（含新用户消息），再做压缩与截尾。
      // 这几步必须在 try 内：任何一步抛错都要走到 finally 的 done，
      // 否则渲染层的流永远关不掉，UI 就卡在「正在思考…」。
      this.deps.conversations.updateMessages(key, payload.messages);
      await this.maybeCompact(key, target, controller.signal);

      const doc = this.deps.conversations.get(key);
      const tail = doc.messages.slice(doc.summarizedFrom);
      const selectedSkills = this.selectedSkillsFor(key, tail);
      const instructions = buildSessionInstructions(
        this.deps,
        key,
        doc.summary,
        this.deps.memory.read(),
        selectedSkills,
      );
      this.logChat({
        event: "run:start",
        key,
        runId,
        provider: target.providerName,
        protocol: target.protocol,
        baseURL: sanitizeBaseURL(target.baseURL),
        model: target.modelId,
        contextWindow: target.contextWindow,
        maxOutputTokens: target.maxOutputTokens,
        effort: target.reasoning ? this.effortFor(payload.effort) : "none",
        messages: tail.length,
        chars: estimateSize(tail),
        inputTokens: measureMessages(tail).total,
        instructionsChars: instructions.length,
      });

      // 子任务回执行的 steering 入口：run 期间到达的回执经它插一句 user 消息，
      // 模型做完手头的事、下一个 step 边界处理。run 一结束就摘掉（finally）。
      // 先登记再 stream：登记之前到达的回执会在下面补投一次。
      const steering = createSteering();
      this.steerings.set(key, { runId, steering });

      // 单轮可用输入预算：超过它就该停下来交给下一轮（下一轮开始前会 maybeCompact
      // 把旧段落并进摘要），否则供应商会用 context length exceeded 直接顶回来。
      // 预算跟着「当前生效候选」走：切到窗口更小的备用模型时门槛也要跟着降。
      let activeTarget = target;
      const agent = new ToolLoopAgent({
        model: createLanguageModelChain(chain, {
          ctx: { source: "agent", trace: runId, fields: { key } },
          onSwitch: (event) => {
            activeTarget = event.to;
            const reason = describeError(event.error);
            this.logChat({
              event: "model:fallback",
              key,
              runId,
              from: { provider: event.from.providerName, model: event.from.modelName },
              to: { provider: event.to.providerName, model: event.to.modelName },
              mode: event.mode,
              error: reason,
            });
            // 随消息落盘（不加 transient）：重新打开对话也能看到这轮切过模型。
            emit({
              key,
              runId,
              type: "chunk",
              chunk: {
                type: "data-model-fallback",
                data: {
                  from: { providerName: event.from.providerName, modelName: event.from.modelName },
                  to: { providerName: event.to.providerName, modelName: event.to.modelName },
                  reason,
                },
              },
            });
          },
          onSuccess: (success) => {
            activeTarget = success;
            this.deps.modelSessions.commit(key, success);
          },
        }),
        instructions,
        tools: this.toolsFor(key, selectedSkills),
        // 输出上限来自模型配置（默认 64K）：不传则供应商按自己的默认值截断。
        maxOutputTokens: target.maxOutputTokens,
        // 不设步数上限：长任务（整站搜岗、逐条抓 JD）本来就该一直跑下去，用户在
        // 场盯着，跑歪了点停止就行。必须显式 isLoopFinished()——不传就是 AI SDK
        // 的 isStepCount(20)，第 20 步就静默截断成一条空白助手消息。
        stopWhen: isLoopFinished(),
        // 循环中途的上下文保护：接近窗口时裁掉较早的工具结果（本地裁，不发模型
        // 请求）。run 开始前那次 maybeCompact 只管上一轮留下的历史，管不到这一轮
        // 循环里新长出来的 tool result。
        prepareStep: async ({ messages, stepNumber }) => {
          if (stepNumber === 0) return {};
          const used = modelMessagesTokens(messages);
          if (used < contextBudget(activeTarget).threshold) return {};
          const pruned = pruneMessages({
            messages,
            reasoning: "all",
            toolCalls: `before-last-${INLINE_PRUNE_KEEP_MESSAGES}-messages`,
            emptyMessages: "remove",
          });
          this.logChat({
            event: "run:prune",
            key,
            runId,
            step: stepNumber,
            before: used,
            after: modelMessagesTokens(pruned),
            by: "context-threshold",
          });
          return { messages: pruned };
        },
        // AI SDK 默认把警告丢给全局 logger（项目里没人接 = 静默）。收进 chat.log，
        // 下次再有什么「达到默认 stopWhen」之类的原因，日志里能直接看到。
        onWarning: (options) => {
          this.logChat({
            event: "run:warning",
            key,
            runId,
            provider: options.provider,
            model: options.model,
            warnings: options.warnings,
          });
        },
        // 思考等级只发给真正的推理模型：openai-compatible 会把所有非
        // provider-default 的值当 reasoning_effort 发出去，标准模型会被严格中转 400。
        ...(target.reasoning ? { reasoning: this.effortFor(payload.effort) } : {}),
        // 审批分级（ARCHITECTURE §4）：
        // - notify（外发邮件）与 ego_run（浏览器原始脚本）一律界面审批；
        // - export_write 永远审批（即使开了自动通过）；
        // - 子 Agent 没有 ego_run，浏览器只读面仍走受控动作。
        // - 「自动通过所有请求」（设置 → 浏览器，默认关）打开时上面这些全部不弹；
        // - 「永久允许浏览器操作」（审批卡片的「永久允许」按钮，设置里可关）只放行
        //   浏览器动作，外发邮件仍然弹审批。
        toolApproval: ({ toolCall }) => {
          // 导出是「往用户磁盘写文件」：即使开了「自动通过所有请求」也照样弹审批，
          // 这是和邮件 / 浏览器写动作不同的一类副作用。
          if (toolCall.toolName === "export_write") {
            const input = toolCall.input as { format?: unknown; fileName?: unknown };
            const fileName =
              typeof input.fileName === "string" && input.fileName.trim() !== ""
                ? input.fileName.trim()
                : "文件";
            const format = typeof input.format === "string" ? input.format : "文件";
            notifyApproval(toolCall.toolCallId, `Agent 想导出「${fileName}」（${format}），等你确认。`);
            return {
              type: "user-approval",
              reason: `即将导出一个 ${format} 文件：${fileName}`,
            };
          }
          // Skill 本地脚本：拥有当前用户全部文件与网络权限，永远逐次人工审批，
          // 不受「自动通过浏览器请求」或「永久允许浏览器操作」开关影响。
          const skillApproval = skillRunApproval(toolCall.toolName, toolCall.input);
          if (skillApproval !== undefined) {
            const input = toolCall.input as { name?: unknown; script?: unknown };
            notifyApproval(
              toolCall.toolCallId,
              `Agent 想在本机运行 Skill「${String(input.name ?? "Skill")}」的脚本 ${String(input.script ?? "")}，等你确认。`,
            );
            return skillApproval;
          }
          // 本机文件读取（只读）：内容会进入模型上下文，同样永远逐次人工审批，
          // 不受「自动通过所有请求」开关影响。
          const fileApproval = localFileApproval(toolCall.toolName, toolCall.input);
          if (fileApproval !== undefined) {
            const input = toolCall.input as { path?: unknown };
            const what = toolCall.toolName === "local_file_list" ? "查看本机目录" : "读取本机文件";
            const rawPath = typeof input.path === "string" ? input.path.trim() : "";
            notifyApproval(
              toolCall.toolCallId,
              `Agent 想${what}「${rawPath === "" ? "（未指定路径）" : describeLocalPath(rawPath)}」，等你确认。`,
            );
            return fileApproval;
          }
          if (this.deps.browserSettings.isAutoApprove()) return undefined;
          const browserOpen = this.deps.browserSettings.isAutoApproveBrowser();
          if (toolCall.toolName === "ego_run") {
            if (browserOpen) return undefined;
            const input = toolCall.input as { purpose?: unknown };
            const purpose =
              typeof input.purpose === "string" && input.purpose.trim() !== ""
                ? input.purpose.trim()
                : "一段浏览器脚本";
            notifyApproval(toolCall.toolCallId, `Agent 想在 EGO LITE 里执行脚本：${purpose}`);
            return {
              type: "user-approval",
              reason: `即将在 EGO LITE 里执行脚本：${purpose}`,
            };
          }
          if (toolCall.toolName === "notify") {
            notifyApproval(toolCall.toolCallId, "Agent 想发送一封邮件，等你确认。");
            return "user-approval";
          }
          if (toolCall.toolName === "browser_act") {
            if (browserOpen) return undefined;
            notifyApproval(toolCall.toolCallId, "Agent 想在 EGO LITE 里执行写操作，等你确认。");
            return "user-approval";
          }
          if (toolCall.toolName === "browser_submit") {
            const input = toolCall.input as { mode?: unknown; summary?: unknown };
            if (input.mode === "offline") return undefined;
            if (browserOpen) return undefined;
            const summary =
              typeof input.summary === "string" && input.summary.trim() !== ""
                ? input.summary
                : undefined;
            notifyApproval(
              toolCall.toolCallId,
              summary ?? "Agent 即将在 EGO LITE 里提交，等你确认。",
            );
            return { type: "user-approval", reason: summary ?? "即将在 EGO LITE 里执行提交动作。" };
          }
          return undefined;
        },
      });

      // 图片附件：只给勾了「视觉输入」的模型；图片本体从当前会话的 upload/ 读，
      // 缩到 1024px 后作为 file part 随用户消息发送。data-upload 仍原样留在落盘消息里
      // （界面靠它显示文件名 / 缩略图），不把 base64 写进 conversations 的 JSON。
      const modelImages = target.vision ? imageAttachmentsForModel(tail) : new Set<string>();
      const modelMessages = await convertToModelMessages(tail as UIMessage[], {
        convertDataPart: (part): TextPart | FilePart | undefined => {
          // 子任务回执：界面把回执拼成一条 data-inbox 消息续跑，模型看到的是正文。
          // 正文随 part 一起带过来（回执在 main 里已经标记投递，不能再靠 id 回查）。
          if (part.type === "data-inbox") {
            const text = (part.data as { text?: unknown } | null | undefined)?.text;
            return typeof text === "string" && text !== "" ? { type: "text", text } : undefined;
          }
          if (part.type !== "data-upload") return undefined;
          const fileName = (part.data as { fileName?: unknown } | null | undefined)?.fileName;
          if (typeof fileName !== "string" || !modelImages.has(fileName)) return undefined;
          const dataUrl = readUploadImageDataUrl(
            this.deps.uploadDir(key),
            fileName,
            MODEL_IMAGE_WIDTH,
          );
          if (dataUrl === null) return undefined;
          const separator = dataUrl.indexOf(",");
          if (separator < 0) return undefined;
          return {
            type: "file",
            mediaType: dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg",
            filename: fileName,
            data: dataUrl.slice(separator + 1),
          };
        },
      });
      const result = await agent.stream({
        messages: modelMessages,
        abortSignal: controller.signal,
        experimental_steering: steering,
      });
      // 上一轮遗留的回执：这一轮刚开跑就补投，别等到下一次有回执才动。
      this.deliverPendingInbox(key);
      // 错误文本自己翻译：AI SDK 默认把流内错误遮成「An error occurred.」，
      // 中转站的 400 理由（例如工具 schema 不合规）就全丢了。
      const stream = toUIMessageStream({ stream: result.fullStream, onError: describeStreamError });
      /*
       * 切到别的工作空间后渲染层不再消费这条流：main 必须自己把助手消息攒出来
       * 落盘，否则这一轮跑完结果就没了。always 起一个旁路消费，只有 owned 时才
       * 写盘——前台 run 仍然由渲染层 sync，避免两份写入互相覆盖。
       */
      const [uiStream, persistStream] = stream.tee();
      persistTask = this.consumeUiStreamForPersistence(
        key,
        payload.messages,
        persistStream,
        runId,
        startedAt,
      );
      for await (const chunk of uiStream) {
        if (firstChunkMs === null) {
          firstChunkMs = Date.now() - startedAt;
          this.logChat({ event: "run:first-chunk", key, runId, ms: firstChunkMs, chunk: chunk.type });
        }
        chunkTypes.set(chunk.type, (chunkTypes.get(chunk.type) ?? 0) + 1);
        if (chunk.type === "error") streamError = chunk.errorText;
        if (chunk.type === "tool-approval-request") approvalRequested = true;
        if (chunk.type === "text-delta" && preview.length < NOTIFICATION_PREVIEW_CHARS) {
          const delta = (chunk as { delta?: unknown }).delta;
          if (typeof delta === "string") preview += delta;
        }
        emit({ key, runId, type: "chunk", chunk });
      }
      if (streamError !== null) failure = streamError;
      this.logChat({
        event: "run:finish",
        key,
        runId,
        status: streamError !== null ? "stream-error" : "ok",
        ms: Date.now() - startedAt,
        firstChunkMs,
        chunkTypes: Object.fromEntries(chunkTypes),
        ...(streamError === null ? {} : { error: streamError }),
      });
    } catch (error) {
      failure = describeError(error);
      this.logChat({
        event: "run:finish",
        key,
        runId,
        status: controller.signal.aborted ? "aborted" : "error",
        ms: Date.now() - startedAt,
        firstChunkMs,
        chunkTypes: Object.fromEntries(chunkTypes),
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        // 栈只给真实错误配：主动停止的那份栈是 abort 的内部调用，没用。
        ...(!controller.signal.aborted && error instanceof Error ? { stack: error.stack } : {}),
      });
      // 用户主动停止：渲染层经 abortSignal 已知情，不必再发错误块。
      if (!controller.signal.aborted) {
        emit({ key, runId, type: "chunk", chunk: { type: "error", errorText: describeError(error) } });
      }
    } finally {
      // 后台接管的 run：把最后一份累积消息连同终态写进会话；前台 run 不写，
      // 渲染层会在 onFinish 后照旧 sync。
      let owned = this.running.get(key)?.owned === true;
      if (persistTask !== null) {
        const finalMessage = await persistTask.catch(() => null);
        // 收流与收尾之间可能刚好发生切换：再确认一次，避免最后一刻漏落盘。
        owned = owned || this.running.get(key)?.owned === true;
        if (owned) {
          const outcome = controller.signal.aborted
            ? "stopped"
            : failure !== null
              ? "failed"
              : "completed";
          const persisted = this.persistOwnedMessages(
            key,
            payload.messages,
            finalMessage,
            outcome,
            Date.now() - startedAt,
            failure,
          );
          const finalized = persisted as unknown as UIMessage;
          this.ownedSnapshots.set(key, finalized);
          this.deps.emitChatProgress(key, finalized);
        }
      }
      // 先摘 steering 再清 running：这之后到达的回执只能走界面续跑。
      const active = this.steerings.get(key);
      if (active !== undefined && active.runId === runId) this.steerings.delete(key);
      this.running.delete(key);
      this.deps.notifyBusy();
      this.deps.notifyConversationChanged(key);
      // 浏览器任务的 tab 锁是会话级的：run 结束（正常 / 出错 / 被停）就收掉。
      this.deps.browser.endTask(key);
      // 还有没投出去的回执：推一次收件箱状态，让渲染层决定要不要自动续跑
      // （设置里关掉自动续跑时它就只留在收件箱，等用户下次发消息）。
      this.deps.inbox.refresh(key);
      // 只在主 Agent 会话、且不是「用户主动停止 / 正在等审批」时提醒：
      // 停止说明人就在场，等审批的那一轮已经发过确认通知。
      if (
        conversationScope(key) === "agent" &&
        !controller.signal.aborted &&
        !approvalRequested
      ) {
        const text = preview.trim();
        this.deps.systemNotify(
          failure === null
            ? {
                title: "GoodJob · 执行完成",
                body: text === "" ? "本轮处理完成，回到 GoodJob 查看结果。" : clipNotification(text),
              }
            : {
                title: "GoodJob · 执行出错",
                body: clipNotification(failure),
              },
        );
      }
      emit({ key, runId, type: "done" });
      resolveDone();
    }
  }

  /**
   * 旁路消费 UI 流：readUIMessageStream 把 chunks 攒成一条完整 UIMessage。
   * 只有 run 被 main 接管（owned）时才真正写盘；否则只攒不写。
   */
  private async consumeUiStreamForPersistence(
    key: ConversationKey,
    base: WireMessage[],
    stream: ReadableStream,
    runId: string,
    startedAt: number,
  ): Promise<UIMessage | null> {
    let latest: UIMessage | null = null;
    let lastSavedAt = 0;
    try {
      for await (const raw of readUIMessageStream({ stream: stream as never })) {
        // 野生 ID 可能逐次变化：固定成 runId，进度写盘只覆盖这一条助手消息。
        const message = { ...raw, id: `msg_${runId}` } as UIMessage;
        latest = message;
        if (!this.isOwned(key)) continue;
        this.ownedSnapshots.set(key, message);
        this.deps.emitChatProgress(key, message);
        const now = Date.now();
        if (now - lastSavedAt < 600) continue;
        lastSavedAt = now;
        this.persistOwnedMessages(key, base, message, null, now - startedAt, null);
      }
    } catch {
      // 用户中止 / 流内错误：把已经攒到的部分留给 finally 收尾。
    }
    return latest;
  }

  /** 后台 run 的落盘：以渲染层最后发来的历史为底，追加/更新这一条助手消息。 */
  private persistOwnedMessages(
    key: ConversationKey,
    base: WireMessage[],
    message: UIMessage | null,
    outcome: "completed" | "stopped" | "failed" | null,
    durationMs: number,
    failure: string | null,
  ): WireMessage {
    const existing = message as unknown as WireMessage | null;
    const assistant: WireMessage =
      existing !== null
        ? {
            ...existing,
            metadata: {
              ...(typeof existing.metadata === "object" && existing.metadata !== null
                ? existing.metadata
                : {}),
              ...(outcome === null
                ? {}
                : { endedAt: new Date().toISOString(), outcome, durationMs }),
            },
          }
        : {
            id: `msg_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            role: "assistant",
            parts: [{ type: "text", text: failure ?? "本轮已中止。" }],
            metadata: {
              endedAt: new Date().toISOString(),
              outcome: outcome ?? "failed",
              durationMs,
            },
          };
    try {
      this.deps.conversations.updateMessages(key, [...base, assistant]);
    } catch {
      // 工作空间可能已被删除：后台收尾不能反过来把失败抛给用户。
    }
    // 第一轮结束后台 run 也要补自动标题（前台 run 走 conversations:sync 的入口）。
    void this.maybeSuggestTitle(key);
    return assistant;
  }

  /**
   * 一次 run 的收发痕迹。写两处：
   * - `<workspace>/logs/chat.log`：只记元数据（供应商 / 协议 / baseURL 的 origin /
   *   模型 / 消息规模 / 首字节耗时 / chunk 类型直方图 / 错误），不记 prompt 与输出；
   * - 统一运行日志（`~/.goodjob/logs/<date>/runs.jsonl`，source="agent"）：同一份
   *   事件 + 正文（由 ai 中间件另记 `ai:request` / `ai:response`）。
   */
  private logChat(entry: Record<string, unknown>): void {
    const event = typeof entry.event === "string" ? entry.event : "run:unknown";
    logEvent({
      at: new Date().toISOString(),
      source: "agent",
      event,
      trace: typeof entry.runId === "string" ? entry.runId : undefined,
      level: event === "run:finish" && entry.status !== "ok" ? "warn" : "info",
      ...entry,
    });
    try {
      const dir = this.deps.logsDir();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.appendFileSync(`${dir}/chat.log`, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, {
        mode: 0o600,
      });
    } catch {
      // 日志写不进去不影响对话（UI 的 chunk 流还在），只是这次没留下痕迹。
    }
  }

  /** 切走时调用：正在跑的 run 从这一刻起由 main 接管落盘（粘性，直到本轮结束）。 */
  takeOverAll(): void {
    for (const run of this.running.values()) run.owned = true;
  }

  /** 单条对话：页面重挂 / 重载时接管还在跑的这一轮。 */
  takeOver(key: ConversationKey): void {
    const run = this.running.get(key);
    if (run !== undefined) run.owned = true;
  }

  /** 渲染层离开了这条会话（切空间 / 换线程 / 重载）。 */
  markDetached(key: ConversationKey): void {
    this.detached.add(key);
  }

  /** 有没有正在跑的 run（工作空间列表的「工作中」用）。 */
  hasRunning(): boolean {
    return this.running.size > 0;
  }

  /** 某条对话是否有 main 这一轮的 run 在跑（历史对话列表的状态提示用）。 */
  isRunning(key: ConversationKey): boolean {
    return this.running.has(key);
  }

  /**
   * 第一轮结束后用模型生成一个短标题。
   *
   * 只在「已经有用户消息 + 助手回复」且还没生成过时触发；最多尝试 TITLE_MAX_ATTEMPTS 次，
   * 没配置模型 / 超时 / 出错都静默保留首条消息截断出来的临时标题，不影响对话。
   * 调用方（前台 sync / 后台落盘）不 await。
   */
  async maybeSuggestTitle(key: ConversationKey): Promise<void> {
    if (this.titleRequests.has(key) || this.titleTitled.has(key)) return;
    const attempts = this.titleAttempts.get(key) ?? 0;
    if (attempts >= TITLE_MAX_ATTEMPTS) return;
    const doc = this.deps.conversations.get(key);
    if (doc.titleGenerated || doc.archivedAt !== null) return;
    const userText = firstUserText(doc.messages);
    if (userText === null) return;
    const assistantText = firstAssistantReplyText(doc.messages);
    if (assistantText === null) return;

    this.titleRequests.add(key);
    this.titleAttempts.set(key, attempts + 1);
    try {
      const chain = await requireModelChain(
        this.deps.models,
        await this.deps.modelSessions.chainFor(key),
      );
      const result = await generateText({
        model: createLanguageModelChain(chain, {
          ctx: { source: "title", trace: key, fields: {} },
        }),
        prompt: [
          "给下面这轮求职助手对话起一个短标题。",
          "要求：简体中文，6-18 个字，概括用户这次要办的事；只输出标题本身，不要引号、句号、编号或「标题：」前缀；不要用「对话」「咨询」这类空泛词。",
          `用户：${clipText(userText, 600)}`,
          `助手：${clipText(assistantText, 800)}`,
        ].join("\n\n"),
        maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      });
      const title = cleanTitle(result.text);
      if (title === null) return; // 正文为空（思考吃光预算 / 被截断）：留给下一轮重试
      this.deps.conversations.setTitle(key, title, true);
      this.titleTitled.add(key);
    } catch {
      // 没模型 / 超时 / 中转站抽风：保留临时标题，绝不打扰对话。
    } finally {
      this.titleRequests.delete(key);
    }
  }

  /** 删除工作空间前等所有 run 收尾（最多等 timeoutMs）。 */
  async whenIdle(timeoutMs = 5_000): Promise<void> {
    const started = Date.now();
    while (this.running.size > 0 && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** 这条对话当前是不是由 main 接管落盘（渲染层的旧快照不能再覆盖它）。 */
  isOwned(key: ConversationKey): boolean {
    return this.running.get(key)?.owned === true;
  }

  /**
   * 这条对话是否有一轮由 main 落过盘。run 结束后仍保留到下一次 send：
   * 页面卸载时的迟到 sync 不能把已经落盘的最终结果又盖回旧快照。
   */
  hasOwnedSnapshot(key: ConversationKey): boolean {
    return this.ownedSnapshots.has(key);
  }

  /** 这条对话的实时快照：切回工作空间时前端用它判断「还在跑 / 只能看」。 */
  liveSnapshot(key: ConversationKey): ChatLiveState {
    const run = this.running.get(key);
    return {
      key,
      running: run !== undefined,
      owned: run?.owned === true,
      message: (this.ownedSnapshots.get(key) ?? null) as unknown as WireMessage | null,
    };
  }

  /**
   * 中止一条对话的 run。带 runId 时只停那一轮：渲染层取消上一个请求的 IPC
   * 可能晚于新请求到达，按 key 直接中止会把刚发起的新一轮一起杀掉。
   */
  abort(key: ConversationKey, runId?: string): void {
    this.lastActivityAt = Date.now();
    const active = this.running.get(key);
    if (active === undefined) return;
    if (runId !== undefined && active.runId !== runId) return;
    active.controller.abort();
  }

  /** 思考等级归一：渲染层没传或传了非法值就按默认（medium）。 */
  private effortFor(effort: ChatSendPayload["effort"]): ReasoningEffort {
    return effort === "low" || effort === "medium" || effort === "high" ? effort : DEFAULT_REASONING_EFFORT;
  }

  /** 停掉这个会话所有 run（删除工作空间 / 退出应用）。 */
  abortAll(): void {
    this.lastActivityAt = Date.now();
    for (const { controller } of this.running.values()) controller.abort();
    this.running.clear();
    // 子 agent 跑在 tool execute 里，不在这张 running 表里，单独收掉。
    this.deps.workflow.abortAll();
  }

  /** 当前会话的工具集；也公开给冒烟测试检查工具白名单。 */
  toolsFor(key: ConversationKey, selectedSkills: readonly Skill[] = []): ToolSet {
    return buildTools(this.deps, key, () => this.lastActivityAt, selectedSkills);
  }

  /** 当轮 `/` 选中的用户 Skill（只主 Agent 会话生效；面试 / 子 Agent 不读）。 */
  private selectedSkillsFor(key: ConversationKey, messages: WireMessage[]): Skill[] {
    if (conversationScope(key) !== "agent") return [];
    return resolveSelectedSkills(this.deps.skills, selectedSkillNamesFromMessages(messages));
  }

  /** 当前 GoodJob 对话最近一次工作流；渲染层挂载 / 切对话时拉一次。 */
  workflowGet(key: ConversationKey) {
    return this.deps.workflow.get(key);
  }

  /** 当前会话的完整指令；也公开给冒烟测试检查 persona / 轮次进度。 */
  buildInstructions(
    key: ConversationKey,
    summary: string | null,
    memoryText: string,
    selectedSkills: readonly Skill[] = [],
  ): string {
    return buildSessionInstructions(this.deps, key, summary, memoryText, selectedSkills);
  }

  /**
   * 压缩：把更早的消息并入摘要，输入预算只留「摘要 + 最近若干轮」。
   * 触发条件按模型的 contextWindow 与全局压缩阈值算（默认 50%），保留量也是 token 预算
   * 而不是固定条数——窗口 200K 和 1M 的模型本来就不该共用一个「保留 12 轮」。
   * 摘要失败只跳过本次压缩，不影响本次回复：宁可多花一次上下文，不让摘要故障挡住对话。
   */
  private async maybeCompact(
    key: ConversationKey,
    target: ResolvedModel,
    signal?: AbortSignal,
    force = false,
  ): Promise<void> {
    // 模拟面试不做摘要压缩：超阈值时直接裁掉更早的消息，只保留最近问答
    // （面试不需要跨轮摘要，题目进度由系统提示里的轮次记录承担）。
    if (interviewKeyTarget(key) !== null) {
      this.trimInterviewHistory(key, target);
      return;
    }
    const doc = this.deps.conversations.get(key);
    const budget = contextBudget(target);
    const tail = doc.messages.slice(doc.summarizedFrom);
    if (!force) {
      const instructionsText = buildSessionInstructions(
        this.deps,
        key,
        doc.summary,
        this.deps.memory.read(),
        this.selectedSkillsFor(key, tail),
      );
      const used = estimateTokens(instructionsText) + measureMessages(tail).total;
      if (used < budget.threshold) return;
    }

    // 切点对齐到 user 消息：把一轮问答（user + 助手回复 + 工具结果）整块吞进摘要，
    // 不要从两条消息中间切，否则模型会看到一个没有提问的答案。
    let cutoff = doc.summarizedFrom + chooseCutoff(tail, budget.keep);
    if (force && cutoff <= doc.summarizedFrom) {
      // 手动压缩且尾部本来就装得下：用户就是想现在压，那就只留最后一轮。
      let lastUser = -1;
      for (let i = tail.length - 1; i >= 0; i -= 1) {
        if (tail[i]?.role === "user") {
          lastUser = i;
          break;
        }
      }
      if (lastUser > 0) cutoff = doc.summarizedFrom + lastUser;
    }
    if (cutoff <= doc.summarizedFrom) return;

    const covered = doc.messages.slice(doc.summarizedFrom, cutoff);
    try {
      const summary = await summarize(
        createLanguageModel(target, { source: "summarize", fields: { key } }),
        doc.summary,
        covered,
        signal,
      );
      this.deps.conversations.applySummary(key, summary, cutoff);
    } catch {
      // 摘要失败：保持原状，下次再试。
    }
  }

  /**
   * 模拟面试的上下文保护：超过阈值时把更早的消息移出模型输入（不调模型、不写摘要），
   * 原文仍保留在 `messages` 里，需要时可用 conversation_read / conversation_search 回查。
   */
  private trimInterviewHistory(key: ConversationKey, target: ResolvedModel): void {
    const doc = this.deps.conversations.get(key);
    const budget = contextBudget(target);
    const tail = doc.messages.slice(doc.summarizedFrom);
    const instructionsText = buildSessionInstructions(
      this.deps,
      key,
      doc.summary,
      this.deps.memory.read(),
      this.selectedSkillsFor(key, tail),
    );
    const used = estimateTokens(instructionsText) + measureMessages(tail).total;
    if (used < budget.threshold) return;
    const cutoff = doc.summarizedFrom + chooseCutoff(tail, budget.keep);
    if (cutoff <= doc.summarizedFrom) return;
    this.deps.conversations.trimHistory(key, cutoff);
  }

  /**
   * 上下文用量（渲染层的「上下文」气泡）：同一套估算器算出来的，
   * 和自动压缩用的阈值完全一致，不会出现「界面说 88%，实际上已经不压了」。
   */
  async context(key: ConversationKey): Promise<ContextUsage> {
    const target = await this.sessionTarget(key);
    const doc = this.deps.conversations.get(key);
    if (target === null) {
      return {
        limit: 0,
        maxOutputTokens: 0,
        threshold: 0,
        instructions: 0,
        input: 0,
        output: 0,
        reasoning: 0,
        used: 0,
        summarizedMessages: doc.summarizedFrom,
      };
    }
    const budget = contextBudget(target);
    const tail = doc.messages.slice(doc.summarizedFrom);
    const instructionsText = buildSessionInstructions(
      this.deps,
      key,
      doc.summary,
      this.deps.memory.read(),
      this.selectedSkillsFor(key, tail),
    );
    const instructions = estimateTokens(instructionsText);
    const breakdown = measureMessages(tail);
    return {
      limit: budget.limit,
      maxOutputTokens: budget.maxOutputTokens,
      threshold: budget.threshold,
      instructions,
      input: breakdown.input,
      output: breakdown.output,
      reasoning: breakdown.reasoning,
      used: instructions + breakdown.total,
      summarizedMessages: doc.summarizedFrom,
    };
  }

  /**
   * 手动压缩（渲染层「压缩上下文」按钮）：和自动压缩同一条路径，只是不看阈值。
   * 返回压缩后的用量，让界面立刻反映结果。
   */
  async compact(key: ConversationKey): Promise<ContextUsage> {
    this.lastActivityAt = Date.now();
    const target = await this.sessionTarget(key);
    if (target !== null && !this.running.has(key)) {
      await this.maybeCompact(key, target, undefined, true);
    }
    return await this.context(key);
  }

  /**
   * 会话生效模型：自动切换后它就是下一次的起点；链为空（没有模型 / 全缺 Key）
   * 时退回 `resolveActive`，让用量面板仍能显示当前窗口而不是一串零。
   */
  private async sessionTarget(key: ConversationKey): Promise<ResolvedModel | null> {
    const chain = await this.deps.modelSessions.chainFor(key);
    const first = chain[0];
    if (first !== undefined) return first;
    return this.deps.models.resolveActive();
  }
}

/** 系统通知正文的单行截断：通知横幅放不下长段落。 */
function clipNotification(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > NOTIFICATION_PREVIEW_CHARS
    ? `${single.slice(0, NOTIFICATION_PREVIEW_CHARS)}…`
    : single;
}

/** 一条消息里的正文（忽略工具 / 附件 part）。 */
function messageText(message: WireMessage): string {
  const texts: string[] = [];
  for (const raw of message.parts) {
    if (typeof raw !== "object" || raw === null) continue;
    const part = raw as { type?: unknown; text?: unknown };
    if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
      texts.push(part.text);
    }
  }
  return texts.join("\n").trim();
}

/** 第一条用户消息的正文；没有文本（纯附件）时返回 null。 */
function firstUserText(messages: WireMessage[]): string | null {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = messageText(message);
    if (text !== "") return text;
  }
  return null;
}

/** 第一条用户消息之后的第一段已完成助手回复；还在流式 / 被停止 / 失败时返回 null。 */
function firstAssistantReplyText(messages: WireMessage[]): string | null {
  let seenUser = false;
  for (const message of messages) {
    if (message.role === "user") {
      seenUser = true;
      continue;
    }
    if (!seenUser || message.role !== "assistant") continue;
    if (messageMetaOf(message.metadata).outcome !== "completed") continue;
    const text = messageText(message);
    if (text !== "") return text;
  }
  return null;
}

/** 喂给标题模型的正文截断（只用来生成标题，不落盘）。 */
function clipText(text: string, limit: number): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length <= limit ? chars.join("") : `${chars.slice(0, limit).join("")}…`;
}

/** 清洗模型输出：去掉「标题：」前缀、引号、结尾标点，并限制长度。 */
function cleanTitle(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (firstLine === undefined) return null;
  let text = firstLine.replace(/^(标题|题目)\s*[:：]\s*/, "");
  text = text
    .replace(/^["'“”‘’「」『』《》【】\s]+/, "")
    .replace(/["'“”‘’「」『』《》【】\s]+$/, "")
    .replace(/[。．.!！?？,，:：;；]+$/, "")
    .trim();
  const chars = Array.from(text);
  if (chars.length === 0) return null;
  return chars.length <= 18 ? chars.join("") : `${chars.slice(0, 18).join("")}…`;
}
