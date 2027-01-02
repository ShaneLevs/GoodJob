import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type RefObject } from "react";

import {
  ArrowUp,
  Check,
  ChevronDown,
  LoaderCircle,
  Package,
  Plus,
  Settings2,
  Square,
} from "lucide-react";

import {
  DEFAULT_COMPACTION_THRESHOLD,
  DEFAULT_REASONING_EFFORT,
  MAX_COMPACTION_THRESHOLD,
  MAX_UPLOAD_FILES,
  MIN_COMPACTION_THRESHOLD,
  UPLOAD_FILE_LIMIT_HINT,
  UPLOAD_FORMAT_HINT,
  isImageUploadName,
} from "@shared/types";
import type {
  ContextUsage,
  ConversationKey,
  ModelSelection,
  ModelsConfig,
  ReasoningEffort,
  SelectedSkillMeta,
  SkillInfo,
  UploadedFileMeta,
} from "@shared/types";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/ai-elements/input-group";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { formatContext, formatTokens } from "@/lib/format";
import { cn } from "@/lib/utils";

import type { useVoiceInterview } from "@/components/modules/interview/use-voice-interview";
import { appendSpokenText } from "@/components/modules/interview/use-voice-interview";
import { VoiceInterviewBar } from "@/components/modules/interview/VoiceInterviewBar";

import { collectPastedFiles, submittedMessageText } from "./composer-files";
import { ReasoningEffortSlider } from "./ReasoningEffortSlider";
import { SkillChip } from "./SkillChip";
import { UploadAttachment } from "./UploadAttachment";
import { useContextUsage } from "./use-context-usage";

interface ModelOption {
  key: string;
  label: string;
  context: string | null;
  selection: ModelSelection;
}

interface ModelGroup {
  name: string;
  options: ModelOption[];
}

interface ComposerProps {
  models: ModelsConfig | null;
  busy: boolean;
  allowUpload: boolean;
  /**
   * 是否启用主对话的 `/` Skill 选择框：只有主 Agent 页传 true；
   * 模拟面试等其他会话不启用（面试官不读用户 Skill）。
   */
  allowSkills?: boolean;
  /** 输入锁定（复盘生成中 / 失败时禁用输入与发送）。 */
  disabled?: boolean;
  /** 忙碌时仍允许发送并排队（仅主 Agent，AI SDK experimental_queue）。 */
  allowQueueSend?: boolean;
  conversationKey?: ConversationKey;
  placeholder: string;
  /** 预填进输入框的内容（不自动发送）。 */
  initialDraft?: string | null;
  onInitialDraftConsumed?: () => void;
  onSend: (
    text: string,
    uploads: UploadedFileMeta[],
    effort: ReasoningEffort,
    skills: SelectedSkillMeta[],
  ) => void;
  onStop: () => void;
  onSelectModel: (selection: ModelSelection) => void;
  onOpenModelSettings: () => void;
  /** 全局自动压缩阈值（百分比）；不传时只展示默认值。 */
  onSetCompactionThreshold?: (value: number) => void;
  /** 是否允许压缩上下文：模拟面试等场景关闭（不显示压缩按钮与自动压缩提示）。 */
  allowCompaction?: boolean;
  /** 手动压缩刚开始：外层在消息流里挂一条「压缩中」提示。 */
  onCompactStart?: () => void;
  /** 一次手动压缩成功落盘后通知外层，把提示换成「上下文已压缩」。 */
  onCompacted: () => void;
  /** 手动压缩失败：外层撤掉「压缩中」提示。 */
  onCompactFailed?: () => void;
  /** 运行中的语音面试：状态 / 实时转写都住在这个输入卡片里。 */
  voice?: ReturnType<typeof useVoiceInterview>;
  /** 朗读结束后由 hook 读取：输入框是否已有手打草稿（草稿优先，不自动开麦）。 */
  voiceDraftRef?: RefObject<boolean>;
  onOpenVoiceSettings?: () => void;
}

const EFFORT_OPTIONS: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

function effortLabel(effort: ReasoningEffort): string {
  return EFFORT_OPTIONS.find((option) => option.value === effort)?.label ?? "中";
}

type UsageKey = "instructions" | "input" | "output" | "reasoning";

interface UsageRow {
  key: UsageKey;
  label: string;
  value: number;
  colorClass: string;
}

/** 用量拆行：和 main 侧 measureMessages 的分类一一对应，色块在分段条和明细里共用。 */
function usageRows(usage: ContextUsage): UsageRow[] {
  return [
    {
      key: "instructions",
      label: "指令",
      value: usage.instructions,
      colorClass: "bg-context-instructions",
    },
    { key: "input", label: "输入", value: usage.input, colorClass: "bg-context-input" },
    { key: "output", label: "输出", value: usage.output, colorClass: "bg-context-output" },
    {
      key: "reasoning",
      label: "思考",
      value: usage.reasoning,
      colorClass: "bg-context-reasoning",
    },
  ];
}

function optionKey(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}

interface SlashToken {
  /** `/` 所在下标。 */
  start: number;
  /** 光标位置（选区结束）。 */
  end: number;
  /** `/` 后面的筛选词。 */
  query: string;
}

/** 光标前最近的 `/关键词` token（必须在开头或空白之后）；没有则返回 null。 */
function slashTokenAt(value: string, caret: number): SlashToken | null {
  const before = value.slice(0, caret);
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before);
  if (match === null) return null;
  return {
    start: caret - (match[1]?.length ?? 0) - 1,
    end: caret,
    query: match[1] ?? "",
  };
}

function skillMetaOf(skill: SkillInfo): SelectedSkillMeta {
  return { name: skill.name, title: skill.title, summary: skill.summary };
}

export function Composer({
  models,
  busy,
  allowUpload,
  allowSkills = false,
  disabled = false,
  allowQueueSend = false,
  conversationKey,
  placeholder,
  initialDraft = null,
  onInitialDraftConsumed,
  onSend,
  onStop,
  onSelectModel,
  onOpenModelSettings,
  onSetCompactionThreshold,
  allowCompaction = true,
  onCompactStart,
  onCompacted,
  onCompactFailed,
  voice,
  voiceDraftRef,
  onOpenVoiceSettings,
}: ComposerProps) {
  const [draft, setDraft] = useState("");
  /** 语音聆听 / 识别中：输入框主区域由实时转写接管，不再使用手打草稿。 */
  const voicePhase = voice?.state.phase;
  const capturing = voice !== undefined && (voicePhase === "listening" || voicePhase === "recognizing");
  const captureRef = useRef(capturing);
  captureRef.current = capturing;
  /** 聆听开始前的输入框草稿：点「继续说」时把后面的转写接在它后面，中间空一行。 */
  const captureBaseRef = useRef("");
  const wasCapturingRef = useRef(false);
  if (capturing && !wasCapturingRef.current) captureBaseRef.current = draft;
  if (!capturing && wasCapturingRef.current) captureBaseRef.current = "";
  wasCapturingRef.current = capturing;
  const hasDraft = draft.trim() !== "";
  useEffect(() => {
    if (voiceDraftRef !== undefined) voiceDraftRef.current = hasDraft;
  }, [hasDraft, voiceDraftRef]);
  const [effort, setEffort] = useState<ReasoningEffort>(DEFAULT_REASONING_EFFORT);
  // 模型弹层右上角的「自动压缩」：和设置页共用同一个全局阈值。
  const [compactionOpen, setCompactionOpen] = useState(false);
  const [compactionDraft, setCompactionDraft] = useState(
    models?.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD,
  );
  useEffect(() => {
    setCompactionDraft(models?.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD);
  }, [models?.compactionThreshold]);
  // 模型弹层自己控开合：点「模型设置」要先关掉它再开设置弹窗，不能交给 radix 默认行为。
  const [modelOpen, setModelOpen] = useState(false);
  const uploadKey: ConversationKey = conversationKey ?? "agent";
  const [pendingUploads, setPendingUploads] = useState<UploadedFileMeta[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // 主对话的 `/` Skill 选择框：可选项来自工作空间 skills/ + 预制 skill-creator；
  // 选中项挂在待发送区，随消息以 data-skill part 发出，main 只对选中的当轮开放。
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [pendingSkills, setPendingSkills] = useState<SelectedSkillMeta[]>([]);
  const [slash, setSlash] = useState<(SlashToken & { index: number }) | null>(null);
  const [skillError, setSkillError] = useState<string | null>(null);
  useEffect(() => {
    if (!allowSkills) {
      setSkills([]);
      setPendingSkills([]);
      setSlash(null);
      return;
    }
    let alive = true;
    const load = (): void => {
      void window.goodjob.skills
        .selectable()
        .then((next) => {
          if (!alive) return;
          setSkills(next);
          setSkillError(null);
          // 被删掉的 Skill 不能留在待发送区。
          setPendingSkills((prev) =>
            prev.filter((item) => next.some((skill) => skill.name === item.name)),
          );
        })
        .catch((cause: unknown) => {
          if (alive) setSkillError(cause instanceof Error ? cause.message : String(cause));
        });
    };
    load();
    const off = window.goodjob.skills.onChanged(load);
    return () => {
      alive = false;
      off();
    };
  }, [allowSkills]);
  // 粘贴落盘是异步的：期间锁发送，避免附件还没写进 uploads/ 就发出去。
  const [pasting, setPasting] = useState(false);
  // 压缩在 main 里同步执行：期间只锁发送，输入框继续可编辑。
  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const onInitialDraftConsumedRef = useRef(onInitialDraftConsumed);
  onInitialDraftConsumedRef.current = onInitialDraftConsumed;

  // 预填提示词：只进输入框，不自动发送（同一份提示词消费一次后父级清空）。
  useEffect(() => {
    if (initialDraft === null) return;
    setDraft(initialDraft);
    onInitialDraftConsumedRef.current?.();
    window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input === null) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, [initialDraft]);

  const active = models?.activeModel ?? null;
  const activeKey = active === null ? null : optionKey(active.providerId, active.modelId);
  const hasImagePending = pendingUploads.some((file) => isImageUploadName(file.fileName));
  // 没勾「视觉输入」的模型仍可收图（保存成文件），只是看不到画面，提前说明。
  const visionOff = active !== null && !active.vision;

  /*
   * 只列出「启用的供应商 × 启用的模型」，和 main 里 resolveActive 的可用范围保持一致，
   * 否则下拉里会出现选了也发不出去的模型。
   */
  const groups = useMemo<ModelGroup[]>(() => {
    const result: ModelGroup[] = [];
    for (const provider of models?.providers ?? []) {
      if (!provider.enabled) continue;
      const options = provider.models
        .filter((model) => model.enabled)
        .map((model) => ({
          key: optionKey(provider.id, model.id),
          label: model.name,
          context: formatContext(model.contextWindow),
          selection: { providerId: provider.id, modelId: model.id },
        }));
      if (options.length > 0) result.push({ name: provider.name, options });
    }
    return result;
  }, [models]);

  const hasOptions = groups.length > 0;
  const modelLabel = active === null ? "选择模型" : `${active.providerName}/${active.name}`;
  // 上下文用量：只在 main 算（与自动压缩阈值同一套），这里只管展示与手动压缩。
  const { usage, compact } = useContextUsage(conversationKey ?? null, busy);
  const usagePercent =
    usage.limit > 0 ? Math.min(100, Math.round((usage.used / usage.limit) * 100)) : 0;
  const rows = usageRows(usage);
  const breakdownTotal = rows.reduce((total, row) => total + row.value, 0);
  const breakdownPercent =
    usage.limit > 0 && breakdownTotal > 0
      ? Math.min(100, (breakdownTotal / usage.limit) * 100)
      : 0;
  const thresholdPercent =
    usage.limit > 0 ? Math.round((usage.threshold / usage.limit) * 100) : 0;
  const canSend =
    (draft.trim() !== "" || pendingUploads.length > 0 || pendingSkills.length > 0) &&
    (!busy || allowQueueSend) &&
    !disabled &&
    !compacting &&
    !pasting &&
    !capturing;

  const filteredSkills = useMemo(() => {
    const query = (slash?.query ?? "").trim().toLowerCase();
    return skills.filter((skill) => {
      if (query === "") return true;
      return (
        skill.name.toLowerCase().includes(query) ||
        skill.title.toLowerCase().includes(query) ||
        skill.summary.toLowerCase().includes(query)
      );
    });
  }, [skills, slash?.query]);

  const slashActiveIndex =
    slash === null ? 0 : Math.min(slash.index, Math.max(0, filteredSkills.length - 1));

  const chooseSkill = (skill: SkillInfo): void => {
    if (slash === null) return;
    const { start, end } = slash;
    const nextDraft = draft.slice(0, start) + draft.slice(end);
    const meta = skillMetaOf(skill);
    setDraft(nextDraft);
    setPendingSkills((prev) =>
      prev.some((item) => item.name === meta.name) ? prev : [...prev, meta],
    );
    setSlash(null);
    setSkillError(null);
    window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input === null) return;
      input.focus();
      input.setSelectionRange(start, start);
    });
  };

  /**
   * 语音转写接管为可编辑草稿：点输入框 / 打字 / 粘贴都立刻停麦并回到普通输入，
   * 已识别的实时文本原样保留，不因在途事件清空；只追加这一次动作带进来的字符。
   */
  const takeOverVoice = (append = ""): void => {
    if (!captureRef.current || voice === undefined) return;
    captureRef.current = false;
    const recognized = voice.state.interim;
    voice.takeOver();
    setDraft((prev) => appendSpokenText(prev, recognized) + append);
    window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input === null) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  };

  /** 完成回答：把聆听前已有的草稿带进 main 的定稿流程，发送成功后清掉草稿。 */
  const finishVoiceAnswer = (): void => {
    if (voice === undefined) return;
    const base = captureBaseRef.current;
    voice.finishAnswer(base, () => {
      setDraft((prev) => (prev === base ? "" : prev));
    });
  };

  /**
   * 中文输入法在聆听中直接开始组合输入：不能 preventDefault，也不能让只读属性挡住
   * 首个拼音。先同步放开 DOM 只读并把光标放到末尾，再接管并让浏览器默认的
   * composition 继续往输入框里写字（否则第一个字会被吞掉）。
   */
  const takeOverVoiceForIme = (): void => {
    const input = inputRef.current;
    if (input !== null) {
      input.readOnly = false;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    takeOverVoice();
  };

  const submit = (): void => {
    if (!canSend || captureRef.current) return;
    const text = submittedMessageText(draft, pendingUploads, pendingSkills);
    onSend(text, pendingUploads, effort, pendingSkills);
    setDraft("");
    setPendingUploads([]);
    setPendingSkills([]);
    setSlash(null);
    inputRef.current?.focus();
  };

  // 一条消息最多带 MAX_UPLOAD_FILES 个附件：选择框与粘贴共用一个剩余额度。
  const remainingSlots = Math.max(0, MAX_UPLOAD_FILES - pendingUploads.length);

  // 「+」上传：文件选择与落盘都在 main 侧完成（落工作空间的 uploads/，唯一落点），
  // 这里只把回执挂成待发附件；超出额度的那几个 main 不落盘，只回报个数。
  const uploadFiles = (): void => {
    if (!allowUpload || disabled) return;
    if (busy && !allowQueueSend) return;
    if (remainingSlots === 0) {
      setUploadError(`${UPLOAD_FILE_LIMIT_HINT}，先移除几个再选。`);
      return;
    }
    setUploadError(null);
    window.goodjob.chat
      .upload(uploadKey, remainingSlots)
      .then((result) => {
        if (result === null) return;
        if (result.uploaded.length > 0) {
          setPendingUploads((prev) => [...prev, ...result.uploaded]);
        }
        if (result.skipped > 0) {
          setUploadError(`${UPLOAD_FILE_LIMIT_HINT}，已忽略所选中的 ${result.skipped} 个。`);
        }
      })
      .catch((cause: unknown) => {
        setUploadError(cause instanceof Error ? cause.message : String(cause));
      });
  };

  /**
   * 粘贴进输入框的文件：落点、命名、白名单、大小上限与「+」上传完全一致
   * （都走 main 的 uploads/）。渲染层拿不到文件路径，所以先读成字节再交给 main。
   */
  const pasteFiles = async (files: File[]): Promise<void> => {
    setUploadError(null);
    const { accepted, problems } = await collectPastedFiles(files, remainingSlots);
    setPasting(accepted.length > 0);
    try {
      if (accepted.length > 0) {
        const uploaded = await window.goodjob.chat.uploadPasted(uploadKey, accepted);
        if (uploaded.length > 0) setPendingUploads((prev) => [...prev, ...uploaded]);
      }
    } catch (cause: unknown) {
      problems.push(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPasting(false);
    }
    if (problems.length > 0) setUploadError(problems.join(" "));
  };

  /**
   * 剪贴板里带文件时接管 paste；纯文本粘贴不拦，照旧由 textarea 处理。
   * 复制文件时剪贴板通常同时带文件名文本，这里 preventDefault 掉，免得文件名混进正文。
   */
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!allowUpload || disabled) return;
    const data = event.clipboardData;
    if (data === null) return;
    const files = Array.from(data.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (files.length === 0 && data.files.length > 0) files.push(...Array.from(data.files));
    if (files.length === 0) return;

    event.preventDefault();
    if (pasting || (busy && !allowQueueSend)) {
      setUploadError("正在生成回复或上传文件，稍后再粘贴。");
      return;
    }
    void pasteFiles(files);
  };

  // 手动压缩：main 的摘要调用是同步 IPC，压缩期间锁发送、按钮显示「压缩中」。
  const handleCompact = async (): Promise<void> => {
    if (!allowCompaction || compacting || busy || usage.used === 0) return;
    setCompacting(true);
    setCompactError(null);
    onCompactStart?.();
    try {
      await compact();
      onCompacted();
    } catch (cause: unknown) {
      onCompactFailed?.();
      setCompactError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCompacting(false);
    }
  };

  return (
    <form
      className="relative w-full"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {allowSkills && slash !== null && (
        <div
          role="listbox"
          aria-label="选择 Skill"
          className="absolute inset-x-0 bottom-full z-50 mb-2 overflow-hidden rounded-xl border border-border/70 bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          <div className="px-2.5 pt-1 pb-1 text-xs font-medium text-muted-foreground">Skill</div>
          {filteredSkills.length === 0 ? (
            <p className="px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
              没有匹配的 Skill。可以在设置 → Skill 管理上传用户 Skill，或选择 /skill-creator 根据当前对话创建一个。
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              {filteredSkills.map((skill, index) => {
                const active = index === slashActiveIndex;
                return (
                  <button
                    key={skill.name}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none transition-colors",
                      active ? "bg-foreground/[0.07]" : "hover:bg-muted",
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setSlash((prev) => (prev === null ? prev : { ...prev, index }))}
                    onClick={() => chooseSkill(skill)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm">/{skill.name}</span>
                        {skill.builtin === true && (
                          <span className="rounded-full border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            预制
                          </span>
                        )}
                        <span className="truncate text-xs text-muted-foreground">{skill.title}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                        {skill.summary}
                      </p>
                    </div>
                    <Check
                      className={cn(
                        "mt-0.5 size-3.5 shrink-0",
                        active ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {(uploadError !== null || skillError !== null) && (
        <p className="px-1 pb-1.5 text-xs text-destructive">{uploadError ?? skillError}</p>
      )}
      {visionOff && hasImagePending && (
        <p className="px-1 pb-1.5 text-xs text-muted-foreground">
          当前模型没有勾选「视觉输入」：图片会随消息一起保存，但模型看不到画面。可在设置 →
          模型里勾选。
        </p>
      )}
      <InputGroup className={cn(capturing && "bg-primary/[0.03] ring-1 ring-primary/25")}>
        {voice !== undefined && (
          <VoiceInterviewBar
            voice={voice}
            busy={busy}
            hasDraft={hasDraft}
            onOpenSettings={onOpenVoiceSettings ?? (() => {})}
          />
        )}
        {(pendingUploads.length > 0 || pendingSkills.length > 0) && (
          <InputGroupAddon align="block-start" className="flex-wrap">
            {pendingSkills.map((skill) => (
              <SkillChip
                key={skill.name}
                skill={skill}
                onRemove={() =>
                  setPendingSkills((prev) => prev.filter((item) => item.name !== skill.name))
                }
              />
            ))}
            {pendingUploads.map((file) => (
              <UploadAttachment
                key={file.fileName}
                file={file}
                conversationKey={uploadKey}
                onRemove={() =>
                  setPendingUploads((prev) =>
                    prev.filter((item) => item.fileName !== file.fileName),
                  )
                }
              />
            ))}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={inputRef}
          value={
            capturing && voice !== undefined
              ? appendSpokenText(captureBaseRef.current, voice.state.interim)
              : draft
          }
          readOnly={capturing}
          placeholder={
            capturing
              ? "直接说你的回答，说完点「完成回答」"
              : placeholder
          }
          disabled={disabled}
          className={cn(
            "max-h-48 min-h-16 p-3 disabled:cursor-not-allowed disabled:opacity-60",
            capturing && "cursor-text overflow-y-auto",
          )}
          onChange={(event) => {
            if (captureRef.current) {
              const interim = voice?.state.interim ?? "";
              const next = event.target.value;
              const appended = next.startsWith(interim) ? next.slice(interim.length) : next;
              takeOverVoice(appended);
              return;
            }
            const next = event.target.value;
            setDraft(next);
            if (allowSkills) {
              const caret = event.target.selectionStart ?? next.length;
              const token = slashTokenAt(next, caret);
              setSlash(token === null ? null : { ...token, index: 0 });
            }
          }}
          onBlur={() => {
            if (!allowSkills) return;
            window.setTimeout(() => setSlash(null), 120);
          }}
          onCompositionStart={() => {
            if (captureRef.current) takeOverVoiceForIme();
          }}
          onPointerDown={() => {
            if (captureRef.current) takeOverVoice();
          }}
          onFocus={() => {
            if (captureRef.current) takeOverVoice();
          }}
          onPaste={(event) => {
            if (captureRef.current) {
              event.preventDefault();
              takeOverVoice(event.clipboardData.getData("text/plain"));
              return;
            }
            handlePaste(event);
          }}
          onKeyDown={(event) => {
            if (captureRef.current) {
              if (
                event.nativeEvent.isComposing ||
                event.key === "Process" ||
                event.nativeEvent.keyCode === 229
              ) {
                takeOverVoiceForIme();
                return;
              }
              if (event.key === "Tab") return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                takeOverVoice();
                return;
              }
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                takeOverVoice("\n");
                return;
              }
              if (
                event.key.length === 1 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey
              ) {
                event.preventDefault();
                takeOverVoice(event.key);
                return;
              }
              takeOverVoice();
              return;
            }
            if (allowSkills && slash !== null) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (filteredSkills.length > 0) {
                  event.preventDefault();
                  setSlash((prev) => {
                    if (prev === null) return prev;
                    const current = Math.min(prev.index, filteredSkills.length - 1);
                    const delta = event.key === "ArrowDown" ? 1 : -1;
                    const next = (current + delta + filteredSkills.length) % filteredSkills.length;
                    return { ...prev, index: next };
                  });
                  return;
                }
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlash(null);
                return;
              }
              if (
                (event.key === "Enter" || event.key === "Tab") &&
                filteredSkills.length > 0 &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                const chosen = filteredSkills[slashActiveIndex];
                if (chosen !== undefined) chooseSkill(chosen);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <InputGroupAddon align="block-end" className="gap-1.5">
          {allowUpload && (
            <InputGroupButton
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground"
              aria-label={`上传参考文件（${UPLOAD_FORMAT_HINT}，${UPLOAD_FILE_LIMIT_HINT}），也可以直接在输入框里粘贴文件`}
              title={`上传或粘贴文件（${UPLOAD_FORMAT_HINT}，${UPLOAD_FILE_LIMIT_HINT}）`}
              disabled={(busy && !allowQueueSend) || pasting || disabled}
              onClick={uploadFiles}
            >
              <Plus />
            </InputGroupButton>
          )}

          {conversationKey !== undefined && usage.limit > 0 && (
            <HoverCard openDelay={10} closeDelay={100}>
              <HoverCardTrigger asChild>
                <InputGroupButton
                  size="sm"
                  variant="ghost"
                  className="shrink-0 text-xs text-muted-foreground"
                  aria-label="上下文用量"
                >
                  {usagePercent}%
                </InputGroupButton>
              </HoverCardTrigger>
              <HoverCardContent align="start" className="flex w-64 flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">上下文</span>
                  <span className="text-muted-foreground">
                    {formatTokens(usage.used)} / {formatTokens(usage.limit)}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label="上下文用量"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={usagePercent}
                  aria-valuetext={rows
                    .map((row) => `${row.label} ${formatTokens(row.value)}`)
                    .join("，")}
                  data-slot="context-usage-bar"
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    data-slot="context-usage-fill"
                    className="flex h-full overflow-hidden rounded-full"
                    style={{ width: `${breakdownPercent}%` }}
                  >
                    {rows.map((row) =>
                      row.value > 0 ? (
                        <span
                          key={row.key}
                          data-slot="context-usage-segment"
                          data-key={row.key}
                          aria-hidden="true"
                          className={cn("h-full shrink-0", row.colorClass)}
                          style={{ width: `${(row.value / breakdownTotal) * 100}%` }}
                        />
                      ) : null,
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  {rows.map((row) => (
                    <div key={row.key} className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <span
                          data-slot="context-usage-swatch"
                          data-key={row.key}
                          aria-hidden="true"
                          className={cn("size-2.5 shrink-0 rounded-[3px]", row.colorClass)}
                        />
                        {row.label}
                      </span>
                      <span className="tabular-nums">{formatTokens(row.value)}</span>
                    </div>
                  ))}
                </div>
                {allowCompaction && (
                  <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2">
                    <span className="text-xs text-muted-foreground">
                      到 {thresholdPercent}% 自动压缩
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || compacting || usage.used === 0}
                      onClick={() => void handleCompact()}
                    >
                      {compacting ? "压缩中" : "压缩"}
                    </Button>
                  </div>
                )}
                {allowCompaction && compactError !== null && (
                  <p className="text-xs text-destructive">{compactError}</p>
                )}
              </HoverCardContent>
            </HoverCard>
          )}

          {/* 右侧一组：模型选择器统一 `ml-auto` 推到最右。 */}
          <div className="ml-auto flex items-center gap-1">
            {/*
             * 模型 + 思考强度合成一个弹层：思考强度是「这个模型怎么想」的参数，
             * 和模型同属一次决策，单独占一个按钮只会让底部工具条越来越长。
             * 弹层里模型列表在上、思考强度拖动条在下，右上角是模型设置的入口。
             */}
            <Popover
              open={modelOpen}
              onOpenChange={(open) => {
                setModelOpen(open);
              }}
            >
              <PopoverTrigger asChild>
                <InputGroupButton
                  variant="ghost"
                  className="max-w-56 text-xs text-muted-foreground"
                  aria-label={`模型：${modelLabel}`}
                  disabled={disabled}
                >
                  <span className="truncate">{modelLabel}</span>
                  <ChevronDown className="size-3.5 shrink-0 opacity-60" />
                </InputGroupButton>
              </PopoverTrigger>
              <PopoverContent
                side="top"
                align="end"
                sideOffset={8}
                className="w-72 gap-0 rounded-xl p-0"
              >
                <div className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3">
                  <span className="text-xs font-medium text-muted-foreground">模型</span>
                  {/*
                   * 图标按钮用原生 title 而不是 Tooltip：弹层打开时 radix 会把焦点交给
                   * 第一个可聚焦元素（就是这个齿轮），而 Tooltip 在 focus 时也会展开，
                   * 于是弹层刚出现就会自己弹出一个「模型设置」气泡。
                   */}
                  <div className="flex items-center gap-0.5">
                    {allowCompaction && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant={compactionOpen ? "secondary" : "ghost"}
                        className="text-muted-foreground"
                        aria-label="自动压缩设置"
                        title={`自动压缩 ${compactionDraft}%`}
                        onClick={() => setCompactionOpen((open) => !open)}
                      >
                        <Package />
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      className="text-muted-foreground"
                      aria-label="模型设置"
                      title="模型设置"
                      onClick={() => {
                        setModelOpen(false);
                        onOpenModelSettings();
                      }}
                    >
                      <Settings2 />
                    </Button>
                  </div>
                </div>

                {hasOptions ? (
                  <div className="max-h-64 overflow-y-auto px-1.5 pb-1.5">
                    {groups.map((group) => (
                      <div key={group.name}>
                        <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
                          {group.name}
                        </div>
                        {group.options.map((option) => {
                          const selected = option.key === activeKey;
                          return (
                            <button
                              key={option.key}
                              type="button"
                              aria-pressed={selected}
                              className={cn(
                                "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:bg-muted",
                                selected && "bg-foreground/[0.06]",
                              )}
                              onClick={() => onSelectModel(option.selection)}
                            >
                              <span className="truncate">{option.label}</span>
                              {option.context !== null && (
                                <span className="ml-auto pl-2 text-[11px] text-muted-foreground tabular-nums">
                                  {option.context}
                                </span>
                              )}
                              <Check
                                className={cn(
                                  "size-3.5 shrink-0",
                                  selected ? "opacity-100" : "opacity-0",
                                )}
                              />
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-3 pt-1 pb-3 text-xs leading-relaxed text-muted-foreground">
                    还没有可用的模型。
                    <br />
                    先在设置里添加一个供应商，并为它启用至少一个模型。
                  </div>
                )}

                {/* 思考强度：只对勾了「推理」的模型有意义（普通模型传 reasoning_effort 会被中转 400）。 */}
                <div className="border-t border-border/60 px-3 pt-2 pb-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">思考强度</span>
                    {active?.reasoning === true ? (
                      <span className="text-xs">{effortLabel(effort)}</span>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">当前模型不支持</span>
                    )}
                  </div>
                  {active?.reasoning === true && (
                    <ReasoningEffortSlider
                      className="mt-2"
                      stops={EFFORT_OPTIONS}
                      value={effort}
                      onChange={setEffort}
                      ariaLabel="思考强度"
                    />
                  )}
                </div>

                {/* 右上角滑杆展开的全局设置：所有模型共用同一个压缩阈值。 */}
                {allowCompaction && compactionOpen && (
                  <div className="border-t border-border/60 px-3 pt-2 pb-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        自动压缩
                      </span>
                      <span className="text-xs tabular-nums">{compactionDraft}%</span>
                    </div>
                    <Slider
                      className="mt-2"
                      min={MIN_COMPACTION_THRESHOLD}
                      max={MAX_COMPACTION_THRESHOLD}
                      step={5}
                      value={[compactionDraft]}
                      aria-label="自动压缩阈值"
                      onValueChange={([next]) => {
                        if (typeof next === "number") setCompactionDraft(next);
                      }}
                      onValueCommit={([next]) => {
                        if (typeof next !== "number") return;
                        const clamped = Math.min(
                          MAX_COMPACTION_THRESHOLD,
                          Math.max(MIN_COMPACTION_THRESHOLD, Math.round(next)),
                        );
                        setCompactionDraft(clamped);
                        if (clamped !== (models?.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD)) {
                          onSetCompactionThreshold?.(clamped);
                        }
                      }}
                    />
                    <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                      对话用到上下文窗口的这个比例时，更早的消息会压进摘要。
                    </p>
                  </div>
                )}
              </PopoverContent>
            </Popover>
          </div>

          {busy && allowQueueSend && canSend && (
            <InputGroupButton
              key="queue-send"
              type="submit"
              size="icon-sm"
              variant="default"
              className="rounded-full"
              aria-label="发送并排队"
              title="发送并排队（当前回复结束后按顺序发出）"
            >
              <ArrowUp />
            </InputGroupButton>
          )}

          {busy ? (
            <InputGroupButton
              key="stop"
              size="icon-sm"
              variant="secondary"
              aria-label="停止生成"
              // key 让停止 / 发送两个分支不共用同一个 DOM 节点：否则点击停止时
              // React 会把节点的 type 从 button 改成 submit，浏览器接着走表单
              // 默认提交，把输入框里的草稿一并发出去。
              onClick={(event) => {
                event.preventDefault();
                onStop();
              }}
            >
              <Square className="size-3.5 fill-current" />
            </InputGroupButton>
          ) : voicePhase === "listening" && voice !== undefined ? (
            <InputGroupButton
              key="voice-finish"
              type="button"
              size="sm"
              variant="default"
              className="h-8 rounded-full px-3"
              onClick={finishVoiceAnswer}
            >
              完成回答
            </InputGroupButton>
          ) : voicePhase === "recognizing" ? (
            <InputGroupButton
              key="voice-recognizing"
              type="button"
              size="sm"
              variant="default"
              className="h-8 rounded-full px-3"
              disabled
            >
              <LoaderCircle className="animate-spin" />
              收尾中
            </InputGroupButton>
          ) : (
            <InputGroupButton
              key="send"
              type="submit"
              size="icon-sm"
              variant="default"
              className="rounded-full"
              aria-label="发送"
              disabled={!canSend}
            >
              <ArrowUp />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
