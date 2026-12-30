import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  GripVertical,
  LoaderCircle,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";

import type {
  ModelCatalogInfo,
  ModelEntry,
  ModelModality,
  ModelProbeResult,
  ModelSelection,
  ModelsConfig,
  ProviderConfig,
  ProviderDraft,
  PublicProvider,
  RemoteModelInfo,
} from "@shared/types";
import {
  DEFAULT_COMPACTION_THRESHOLD,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_COMPACTION_THRESHOLD,
  MIN_COMPACTION_THRESHOLD,
} from "@shared/types";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { formatContext } from "@/lib/format";
import { cn, ipcErrorMessage } from "@/lib/utils";

import { PROTOCOL_OPTIONS, PROVIDER_PRESETS, type PresetModel } from "./presets";
import { useAutoSave } from "./use-autosave";

interface ModelsSettingsProps {
  models: ModelsConfig;
  onSaved: (models: ModelsConfig) => void;
}

/** 一次改动把整份供应商列表排进自动保存队列（旧快照自动作废）。 */
interface ModelsSnapshot {
  providers: ProviderDraft[];
  autoFallback: boolean;
}

/** Provider state while editing: stored key presence plus a pending key change. */
interface ProviderEdit extends ProviderConfig {
  hasApiKey: boolean;
  /** `undefined` keeps the stored key, `null` clears it, a string replaces it. */
  apiKey?: string | null;
}

export function ModelsSettings({ models, onSaved }: ModelsSettingsProps) {
  const [providers, setProviders] = useState<ProviderEdit[]>(() => models.providers.map(toEdit));
  const [selectedId, setSelectedId] = useState<string | null>(
    () => models.providers[0]?.id ?? null,
  );
  /** 主模型报错时自动切换备用模型；顺序就是下方列表顺序。 */
  const [autoFallback, setAutoFallback] = useState(models.autoFallback);
  const [editingModel, setEditingModel] = useState<{
    providerId: string;
    model: ModelEntry | null;
  } | null>(null);
  /** 列表内的校验提示（模型 ID 重复），与保存失败分开显示。 */
  const [error, setError] = useState<string | null>(null);

  const provider = providers.find((item) => item.id === selectedId) ?? null;

  /*
   * 自动保存：本地 draft 先落 state（输入才不卡），停手后由 `useAutoSave` 落盘。
   * 落盘结果只回填"主进程才知道"的字段（hasApiKey、已存 Key 的结算），
   * 不回写整份 providers，否则用户正在输入的框会被打断。
   *
   * 注意：这里**不做**“配置不完整就不保存”的校验。新增供应商时 Base URL 和模型
   * 往往还空着，拦下来只会让用户以为“设置根本不保存”——退出设置就丢了。
   * 半成品照常落盘，能不能用交给左侧状态点提示。
   */
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const autoFallbackRef = useRef(autoFallback);
  autoFallbackRef.current = autoFallback;

  const save = useCallback(
    async (snapshot: ModelsSnapshot): Promise<void> => {
      const next = await window.goodjob.models.save({
        providers: snapshot.providers,
        autoFallback: snapshot.autoFallback,
      });
      onSaved(next);
      // 只回填这次快照里的开关：落盘期间用户又拨了一下，就等下一次保存。
      if (autoFallbackRef.current === snapshot.autoFallback) {
        autoFallbackRef.current = next.autoFallback;
        setAutoFallback(next.autoFallback);
      }

      /*
       * 只把主进程才知道的字段（hasApiKey）贴回去，并按「哪一项确实被这份快照
       * 存过」结算 API Key 输入框：存过的新 Key 清空、不再回显；用户在落盘期间
       * 又敲进去的字符不能被抹掉，留着等下一轮保存。
       */
      const current = providersRef.current;
      const settled = current.map((item) => {
        const saved = next.providers.find((entry) => entry.id === item.id);
        if (saved === undefined) return item;
        const queued = snapshot.providers.find((entry) => entry.id === item.id);
        const sameKey = queued !== undefined && (queued.apiKey ?? null) === (item.apiKey ?? null);
        // 存过的新 Key 清空输入框；刚点过「清除」的也回到「保持已存」的初始态。
        const keySettled =
          sameKey &&
          item.apiKey !== undefined &&
          (item.apiKey === null || item.apiKey.trim() !== "");
        return {
          ...item,
          hasApiKey: saved.hasApiKey,
          apiKey: keySettled ? undefined : item.apiKey,
        };
      });
      providersRef.current = settled;
      setProviders(settled);
    },
    [onSaved],
  );

  const autosave = useAutoSave(save);

  /** 把当前整份供应商列表排进自动保存队列（旧快照自动作废）。 */
  const scheduleSave = (next: ProviderEdit[]): void => {
    providersRef.current = next;
    setProviders(next);
    autosave.schedule({
      providers: next.map(toDraft),
      autoFallback: autoFallbackRef.current,
    });
  };

  /** 自动切换开关：只改本地值并排一次保存，不需要单独 IPC。 */
  const changeAutoFallback = (value: boolean): void => {
    autoFallbackRef.current = value;
    setAutoFallback(value);
    autosave.schedule({
      providers: providersRef.current.map(toDraft),
      autoFallback: value,
    });
  };

  /** 供应商拖动排序：数组顺序就是候选链 / 选择器的顺序。 */
  const moveProvider = (sourceId: string, targetId: string): void => {
    const list = providersRef.current;
    const from = list.findIndex((item) => item.id === sourceId);
    const to = list.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    scheduleSave(moveItem(list, from, to));
  };

  const patchProvider = (id: string, patch: Partial<ProviderEdit>): void => {
    scheduleSave(providersRef.current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  /*
   * 两个「试一下」都只用**已落盘的**配置（Key 只在 main 解密，渲染层不参与）。
   * 所以先 flush 一次自动保存：用户刚敲完 Base URL / Key 就点按钮时，
   * 那 400ms 防抖里的改动也必须在盘上，否则会拿旧配置去请求。
   */
  const flush = autosave.flush;
  const probeModels = useCallback(
    async (providerId: string): Promise<RemoteModelInfo[]> => {
      await flush();
      return window.goodjob.models.probeList(providerId);
    },
    [flush],
  );

  const probeModel = useCallback(
    async (providerId: string, modelId: string): Promise<ModelProbeResult> => {
      await flush();
      return window.goodjob.models.probeModel(providerId, modelId);
    },
    [flush],
  );

  const addProvider = (presetKey: string): void => {
    const preset = PROVIDER_PRESETS.find((item) => item.key === presetKey);
    if (preset === undefined) return;

    const added: ProviderEdit = {
      id: crypto.randomUUID(),
      name: preset.name,
      protocol: preset.protocol,
      baseURL: preset.baseURL,
      enabled: true,
      hasApiKey: false,
      apiKey: undefined,
      models: preset.models.map(fromPresetModel),
    };
    scheduleSave([...providersRef.current, added]);
    setSelectedId(added.id);
  };

  const removeProvider = (id: string): void => {
    const next = providersRef.current.filter((item) => item.id !== id);
    setSelectedId((current) => (current === id ? (next[0]?.id ?? null) : current));
    scheduleSave(next);
  };

  const editingProvider =
    editingModel === null
      ? null
      : (providers.find((item) => item.id === editingModel.providerId) ?? null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 px-6 pt-6 pb-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">模型设置</h1>
        </div>
        <div className="flex items-center gap-3">
          <AutoFallbackControl value={autoFallback} onChange={changeAutoFallback} />
          <CompactionThresholdControl
            value={models.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD}
            onSaved={onSaved}
          />
        </div>
      </div>

      {/*
       * 默认模型：两个起点分开配。对话默认是用户开新对话 / 没手动选过模型时的起点；
       * 子 Agent 默认同时用于派发的子任务与后台任务，不配就跟随对话默认。
       */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-6 pb-4">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">对话默认</span>
          <ModelSelect
            providers={providers}
            value={models.defaultModel}
            inheritLabel="自动（第一个可用模型）"
            ariaLabel="对话默认模型"
            onSelect={(selection) => {
              void window.goodjob.models.selectDefault(selection).then(onSaved);
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">子 Agent 默认</span>
          <ModelSelect
            providers={providers}
            value={models.subagentModel}
            inheritLabel="跟随对话默认"
            ariaLabel="子 Agent 默认模型"
            onSelect={(selection) => {
              void window.goodjob.models.selectSubagentDefault(selection).then(onSaved);
            }}
          />
        </div>
        <span className="text-[11px] leading-relaxed text-muted-foreground">
          子任务（公司调研 / 岗位建档 / 定制稿）与后台任务（匹配度 / 完整性 / 招呼语 / 自我介绍 / 语料整理与优化）都用子 Agent 默认；对话里手动换模型不影响它。
        </span>
      </div>

      {autosave.error !== null && (
        <div className="mx-6 mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{autosave.error}</span>
        </div>
      )}

      {error !== null && (
        <div className="mx-6 mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="flex min-h-0 flex-1 border-t">
        <div className="flex w-52 shrink-0 flex-col border-r bg-muted/30">
          <div className="flex h-10 items-center justify-between pr-2 pl-4">
            <span className="text-xs text-muted-foreground">供应商</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label="添加供应商">
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {PROVIDER_PRESETS.map((preset) => (
                  <DropdownMenuItem key={preset.key} onSelect={() => addProvider(preset.key)}>
                    {preset.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {providers.map((item) => {
              const status = providerStatus(item);
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-0.5"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    const sourceId = event.dataTransfer.getData("text/plain");
                    if (sourceId !== "") moveProvider(sourceId, item.id);
                  }}
                >
                  <span
                    draggable
                    onDragStart={(event) => startDrag(event, item.id)}
                    className="flex size-5 shrink-0 cursor-grab items-center justify-center text-muted-foreground/40 hover:text-foreground active:cursor-grabbing"
                    title="拖动调整顺序（越靠前越优先）"
                    aria-hidden
                  >
                    <GripVertical className="size-3.5" />
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
                      item.id === selectedId
                        ? "bg-accent font-medium text-accent-foreground"
                        : "text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    <span className="truncate">{item.name || "未命名供应商"}</span>
                    <span
                      className={cn(
                        "ml-auto size-1.5 shrink-0 rounded-full",
                        status.tone === "on" && "bg-emerald-500",
                        status.tone === "warn" && "bg-amber-500",
                        status.tone === "off" && "bg-muted-foreground/40",
                      )}
                      title={status.label}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5">
          {providers.length === 0 ? (
            <Empty className="pt-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Settings2 />
                </EmptyMedia>
                <EmptyTitle>还没有供应商</EmptyTitle>
                <EmptyDescription>
                  模型请求要发给某个供应商。先添加一个，再填它的 Base URL 和模型。
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm">
                      <Plus />
                      添加供应商
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {PROVIDER_PRESETS.map((preset) => (
                      <DropdownMenuItem key={preset.key} onSelect={() => addProvider(preset.key)}>
                        {preset.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </EmptyContent>
            </Empty>
          ) : provider === null ? (
            <p className="pt-10 text-center text-sm text-muted-foreground">选择一个供应商</p>
          ) : (
            <ProviderForm
              key={provider.id}
              provider={provider}
              canStoreKey={models.canStoreKey}
              onChange={(patch) => patchProvider(provider.id, patch)}
              onRemove={() => removeProvider(provider.id)}
              onAddModel={() => setEditingModel({ providerId: provider.id, model: null })}
              onEditModel={(model) => setEditingModel({ providerId: provider.id, model })}
              onTestModel={(modelId) => probeModel(provider.id, modelId)}
            />
          )}
        </div>
      </div>

      <ModelEditor
        open={editingModel !== null}
        model={editingModel?.model ?? null}
        providerName={editingProvider?.name ?? ""}
        providerBaseURL={editingProvider?.baseURL ?? ""}
        onCancel={() => setEditingModel(null)}
        onFetchModels={
          editingModel === null ? undefined : () => probeModels(editingModel.providerId)
        }
        onSubmit={(entry) => {
          if (editingModel === null) return;
          const target = providers.find((item) => item.id === editingModel.providerId);
          if (target === undefined) return;
          const duplicate = target.models.some(
            (item) => item.id === entry.id && item.id !== editingModel.model?.id,
          );
          if (duplicate) {
            setError("这个供应商里已经有同 ID 的模型了。");
            return;
          }
          const next =
            editingModel.model === null
              ? [...target.models, entry]
              : target.models.map((item) =>
                  item.id === editingModel.model?.id ? entry : item,
                );
          patchProvider(editingModel.providerId, { models: next });
          setEditingModel(null);
        }}
      />
    </div>
  );
}

/** 默认模型下拉里的「自动」值：null 在 Radix Select 里没法当 value。 */
const AUTO_MODEL_VALUE = "__auto__";

function modelValue(selection: ModelSelection): string {
  return `${selection.providerId}::${selection.modelId}`;
}

/**
 * 「默认模型」的两个下拉共用这一个选择器：按供应商分组列出启用的模型。
 * 停用的供应商 / 模型仍在列表里但不可选，这样已保存的选择不会变成一片空白。
 */
function ModelSelect({
  providers,
  value,
  inheritLabel,
  ariaLabel,
  onSelect,
}: {
  providers: PublicProvider[];
  value: ModelSelection | null;
  /** 列表顶部的「不指定」项：对话默认是自动，子 Agent 默认是跟随对话。 */
  inheritLabel: string;
  ariaLabel: string;
  onSelect: (selection: ModelSelection | null) => void;
}) {
  const groups = providers
    .map((provider) => ({ provider, models: provider.models }))
    .filter((group) => group.models.length > 0);

  return (
    <Select
      value={value === null ? AUTO_MODEL_VALUE : modelValue(value)}
      onValueChange={(next) => {
        if (next === AUTO_MODEL_VALUE) {
          onSelect(null);
          return;
        }
        const [providerId, modelId] = next.split("::");
        if (providerId !== undefined && modelId !== undefined) {
          onSelect({ providerId, modelId });
        }
      }}
    >
      <SelectTrigger size="sm" className="w-60" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectItem value={AUTO_MODEL_VALUE}>{inheritLabel}</SelectItem>
        {groups.map(({ provider, models }) => (
          <SelectGroup key={provider.id}>
            <SelectLabel>{provider.name || "未命名供应商"}</SelectLabel>
            {models.map((model) => (
              <SelectItem
                key={modelValue({ providerId: provider.id, modelId: model.id })}
                value={modelValue({ providerId: provider.id, modelId: model.id })}
                disabled={!provider.enabled || !model.enabled}
              >
                {model.name || model.id}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * 自动切换开关：顺序就是下方供应商 / 模型列表（可拖动排序）的嵌套顺序。
 * 切换只写会话内存，不改变默认模型；关掉后行为与旧版一致。
 */
function AutoFallbackControl({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label
      className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
      title="按下方供应商 / 模型列表的顺序尝试：某个模型报错（网络、401、429、5xx、超时）就换下一个。只对当前对话生效，不改变默认模型。"
    >
      <Switch
        checked={value}
        aria-label="主模型报错时自动切换备用模型"
        onCheckedChange={onChange}
      />
      <span className="whitespace-nowrap">主模型报错时自动切换</span>
    </label>
  );
}

/**
 * 全局自动压缩阈值：放在模型设置右上角，所有模型共用。
 * 拖动条 / 数字框都只改本地草稿，松手或回车才落盘，避免每拖一格写一次盘。
 */
function CompactionThresholdControl({
  value,
  onSaved,
}: {
  value: number;
  onSaved: (models: ModelsConfig) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = (next: number): void => {
    const clamped = Math.min(
      MAX_COMPACTION_THRESHOLD,
      Math.max(MIN_COMPACTION_THRESHOLD, Math.round(next)),
    );
    setDraft(clamped);
    if (clamped === value || saving) return;
    setSaving(true);
    void window.goodjob.models
      .setCompactionThreshold(clamped)
      .then(onSaved)
      .finally(() => setSaving(false));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" title="统一设置模型的自动压缩阈值">
          <SlidersHorizontal />
          自动压缩 {value}%
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-medium">上下文自动压缩</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              所有模型共用。用到窗口的 {draft}% 时，把更早的消息压进摘要。
            </p>
          </div>
          <Badge variant="secondary" className="shrink-0 tabular-nums">
            {draft}%
          </Badge>
        </div>

        <div className="flex flex-col gap-2">
          <Slider
            min={MIN_COMPACTION_THRESHOLD}
            max={MAX_COMPACTION_THRESHOLD}
            step={5}
            value={[draft]}
            onValueChange={([next]) => {
              if (typeof next === "number") setDraft(next);
            }}
            onValueCommit={([next]) => {
              if (typeof next === "number") commit(next);
            }}
            aria-label="上下文自动压缩阈值"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              默认 {DEFAULT_COMPACTION_THRESHOLD}%
            </span>
            <div className="flex items-center gap-1">
              <Input
                inputMode="numeric"
                className="h-7 w-14 text-right"
                value={draft}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next)) {
                    setDraft(
                      Math.min(MAX_COMPACTION_THRESHOLD, Math.max(MIN_COMPACTION_THRESHOLD, next)),
                    );
                  }
                }}
                onBlur={() => commit(draft)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commit(draft);
                }}
                aria-label="自动压缩百分比"
              />
              <span className="text-xs text-muted-foreground">%</span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t pt-2">
          <p className="max-w-52 text-[11px] leading-relaxed text-muted-foreground">
            窗口只是可用输入的一部分；输出预留较多时，实际触发点会更早。
          </p>
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => commit(DEFAULT_COMPACTION_THRESHOLD)}
          >
            恢复默认
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface ProviderFormProps {
  provider: ProviderEdit;
  canStoreKey: boolean;
  onChange: (patch: Partial<ProviderEdit>) => void;
  onRemove: () => void;
  onAddModel: () => void;
  onEditModel: (model: ModelEntry) => void;
  /** 对一个已添加的模型发一次最小请求，验证端点 / Key / 模型 id 通不通。 */
  onTestModel: (modelId: string) => Promise<ModelProbeResult>;
}

/** 某一行模型的探测状态：跑着的时候显示转圈，结束后一直留到最后一次结果面板。 */
interface ModelProbeState {
  running: boolean;
  result?: ModelProbeResult;
}

/** 行内按钮的颜色：测过才染色（通过绿 / 失败红），没测过保持默认。 */
function probeTone(result: ModelProbeResult | undefined): string {
  if (result === undefined) return "";
  return result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive";
}

function ProviderForm({
  provider,
  canStoreKey,
  onChange,
  onRemove,
  onAddModel,
  onEditModel,
  onTestModel,
}: ProviderFormProps) {
  const pendingKey = provider.apiKey;
  const [probes, setProbes] = useState<Record<string, ModelProbeState>>({});
  /** 最后一条测试结果：模型多的时候行内放不下完整错误，单独一行展示。 */
  const [lastProbe, setLastProbe] = useState<{ modelId: string; result: ModelProbeResult } | null>(
    null,
  );

  const runTest = async (modelId: string): Promise<void> => {
    setProbes((current) => ({ ...current, [modelId]: { running: true } }));
    let result: ModelProbeResult;
    try {
      result = await onTestModel(modelId);
    } catch (caught) {
      result = { ok: false, message: ipcErrorMessage(caught) };
    }
    setProbes((current) => ({ ...current, [modelId]: { running: false, result } }));
    setLastProbe({ modelId, result });
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 items-center gap-2">
        <Input
          value={provider.name}
          placeholder="供应商名称"
          className="h-8 flex-1 border-transparent px-1 text-base font-semibold shadow-none focus-visible:border-input"
          onChange={(event) => onChange({ name: event.target.value })}
        />
        <Switch
          checked={provider.enabled}
          aria-label="启用这个供应商"
          onCheckedChange={(checked) => onChange({ enabled: checked })}
        />
        <DeleteButton
          label="删除供应商"
          title="删除这个供应商？"
          description="它的模型和已保存的 API Key 会一起删除。"
          onConfirm={onRemove}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="provider-base-url" className="text-xs text-muted-foreground">
          Base URL
        </Label>
        <Input
          id="provider-base-url"
          spellCheck={false}
          value={provider.baseURL}
          placeholder="https://api.openai.com/v1"
          onChange={(event) => onChange({ baseURL: event.target.value })}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs text-muted-foreground">API 格式</Label>
        <Select
          value={provider.protocol}
          onValueChange={(value) => onChange({ protocol: value as ProviderConfig["protocol"] })}
        >
          <SelectTrigger className="w-full" aria-label="API 格式">
            {/* 触发器只显示格式名：默认会把两行选项文字整块搬进来，溢出 32px 的行高。 */}
            <SelectValue>
              {PROTOCOL_OPTIONS.find((option) => option.value === provider.protocol)?.label ??
                "选择 API 格式"}
            </SelectValue>
          </SelectTrigger>
          {/*
           * 选项是两行（格式 + 一句话说明），所以：
           * - popper 定位：item-aligned 会把选中项顶到触发器上，列表整体上移顶到框外；
           * - 每项 py-2：36px 的行高放不下两行文字 + 上下间距。
           */}
          <SelectContent position="popper" align="start">
            {PROTOCOL_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value} className="py-2">
                <span className="flex flex-col items-start gap-0.5">
                  <span className="text-sm">{option.label}</span>
                  <span className="text-xs leading-snug text-muted-foreground">{option.hint}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="provider-key" className="text-xs text-muted-foreground">
          API Key
        </Label>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            id="provider-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1"
            disabled={!canStoreKey}
            value={pendingKey ?? ""}
            placeholder={
              pendingKey === null
                ? "保存后清除已存 Key"
                : provider.hasApiKey
                  ? "•••••••• 已保存，留空则不修改"
                  : "sk-..."
            }
            onChange={(event) => onChange({ apiKey: event.target.value })}
          />
          {provider.hasApiKey && (
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => onChange({ apiKey: null })}
            >
              清除
            </Button>
          )}
        </div>
        <p className={cn("text-xs", canStoreKey ? "text-muted-foreground" : "text-amber-600")}>
          {canStoreKey
            ? "加密后只保存在这台电脑上。使用本地模型时可以留空。"
            : "当前系统无法保存 API Key，使用本地模型时可以直接留空。"}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">模型列表</span>
        <Button variant="outline" size="sm" onClick={onAddModel}>
          <Plus />
          添加模型
        </Button>
      </div>

      {provider.models.length === 0 ? (
        <div className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
          还没有模型，先添加一个
        </div>
      ) : (
        <div className="divide-y rounded-lg border">
          {provider.models.map((model) => (
            <div
              key={model.id}
              className="flex items-center gap-1 px-1 py-2"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                const sourceId = event.dataTransfer.getData("text/plain");
                const from = provider.models.findIndex((item) => item.id === sourceId);
                const to = provider.models.findIndex((item) => item.id === model.id);
                if (from >= 0 && to >= 0 && from !== to) {
                  onChange({ models: moveItem(provider.models, from, to) });
                }
              }}
            >
              <span
                draggable
                onDragStart={(event) => startDrag(event, model.id)}
                className="flex size-5 shrink-0 cursor-grab items-center justify-center text-muted-foreground/40 hover:text-foreground active:cursor-grabbing"
                title="拖动调整顺序（越靠前越优先）"
                aria-hidden
              >
                <GripVertical className="size-3.5" />
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
                  <span className="min-w-0 grow basis-24 truncate font-mono text-xs" title={model.id}>
                    {model.name || model.id}
                  </span>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {model.contextWindow !== undefined && (
                      <Badge variant="secondary" className="text-[10px]">
                        {formatContext(model.contextWindow) ?? "0"}
                      </Badge>
                    )}
                    {model.vision === true && (
                      <Badge variant="secondary" className="text-[10px]">
                        视觉
                      </Badge>
                    )}
                    {model.inputModalities?.includes("pdf") === true && (
                      <Badge variant="secondary" className="text-[10px]">
                        文件
                      </Badge>
                    )}
                    {model.reasoning === true && (
                      <Badge variant="secondary" className="text-[10px]">
                        推理
                      </Badge>
                    )}
                    {model.toolCall === true && (
                      <Badge variant="secondary" className="text-[10px]">
                        工具
                      </Badge>
                    )}
                    {model.structuredOutput === true && (
                      <Badge variant="secondary" className="text-[10px]">
                        结构化
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Switch
                    size="sm"
                    checked={model.enabled}
                    aria-label={`启用 ${model.id}`}
                    onCheckedChange={(checked) =>
                      onChange({
                        models: provider.models.map((item) =>
                          item.id === model.id ? { ...item, enabled: checked } : item,
                        ),
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`测试连接 ${model.id}`}
                    title="测试连接"
                    disabled={probes[model.id]?.running === true}
                    onClick={() => void runTest(model.id)}
                  >
                    {probes[model.id]?.running === true ? (
                      <LoaderCircle className="animate-spin" />
                    ) : (
                      <PlugZap className={probeTone(probes[model.id]?.result)} />
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="编辑模型"
                    onClick={() => onEditModel(model)}
                  >
                    <Pencil />
                  </Button>
                  <DeleteButton
                    label="删除模型"
                    title="删除这个模型？"
                    description="只从当前供应商里移除，不影响其他配置。"
                    onConfirm={() =>
                      onChange({ models: provider.models.filter((item) => item.id !== model.id) })
                    }
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {lastProbe !== null && <ProbeResultLine modelId={lastProbe.modelId} result={lastProbe.result} />}
    </div>
  );
}

function ProbeResultLine({
  modelId,
  result,
}: {
  modelId: string;
  result: ModelProbeResult;
}) {
  return (
    <div data-slot="probe-result" className="flex flex-col gap-1.5 text-xs">
      <div
        className={cn(
          "flex items-start gap-2 rounded-lg px-3 py-2",
          result.ok
            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
            : "border border-destructive/30 bg-destructive/10 text-destructive",
        )}
      >
        {result.ok ? (
          <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
        ) : (
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        )}
        <span className="min-w-0 break-words">
          <span className="font-mono">{modelId}</span>
          <span className="mx-1.5 opacity-50">·</span>
          {result.message}
        </span>
      </div>

      {/* 逐项预检（P6 §9）：通过的项收起，只展开需要处理的，避免成功也刷一屏。 */}
      {result.checks !== undefined && result.checks.length > 0 && (
        <ul className="grid gap-1 rounded-lg border bg-muted/30 px-3 py-2">
          {result.checks.map((check) => (
            <li key={check.id} className="flex items-start gap-1.5 leading-relaxed">
              {check.status === "pass" ? (
                <CircleCheck className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : check.status === "warning" ? (
                <CircleAlert className="mt-0.5 size-3 shrink-0 text-amber-600 dark:text-amber-400" />
              ) : (
                <CircleAlert className="mt-0.5 size-3 shrink-0 text-destructive" />
              )}
              <span className="min-w-0">
                <span className="font-medium">{check.title}</span>
                <span className="mx-1 opacity-50">·</span>
                <span className={check.status === "error" ? "text-destructive" : "text-muted-foreground"}>
                  {check.message}
                </span>
                {check.status !== "pass" && check.action !== "" && (
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    去改：{check.action}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DeleteButton({
  label,
  title,
  description,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={label}>
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-white hover:bg-destructive/90"
            onClick={onConfirm}
          >
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface ModelEditorProps {
  open: boolean;
  model: ModelEntry | null;
  /** 当前供应商：查 models.dev 时用来在同一个模型 ID 的多个来源里挑最匹配的。 */
  providerName: string;
  providerBaseURL: string;
  onCancel: () => void;
  onSubmit: (model: ModelEntry) => void;
  /** 从这个供应商的接口读候选模型；拿不到时仍可手填模型 ID。 */
  onFetchModels?: () => Promise<RemoteModelInfo[]>;
}

function ModelEditor({
  open,
  model,
  providerName,
  providerBaseURL,
  onCancel,
  onSubmit,
  onFetchModels,
}: ModelEditorProps) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutputTokens, setMaxOutputTokens] = useState("");
  const [inputModalities, setInputModalities] = useState<ModelModality[]>(["text"]);
  const [outputModalities, setOutputModalities] = useState<ModelModality[]>(["text"]);
  const [reasoning, setReasoning] = useState(false);
  const [toolCall, setToolCall] = useState(false);
  const [structuredOutput, setStructuredOutput] = useState(false);
  const [enabled, setEnabled] = useState(true);

  // models.dev 查询结果：自动填表单，也展示匹配到的来源与能力摘要。
  const [catalog, setCatalog] = useState<ModelCatalogInfo | null>(null);
  const [catalogState, setCatalogState] = useState<
    "idle" | "loading" | "found" | "not-found" | "error"
  >("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  /** 这次匹配到的模型库信息是否已经自动填进表单（编辑已有模型时不覆盖原值）。 */
  const [catalogApplied, setCatalogApplied] = useState(false);
  /** 新模型只自动填一次：用户之后手动改的字段不再被查询结果覆盖。 */
  const appliedFor = useRef<string | null>(null);
  const lookupSeq = useRef(0);
  const idInputRef = useRef<HTMLInputElement | null>(null);
  const vision = inputModalities.includes("image");

  // 模型 ID 的可选项：从供应商接口读一次，选完不重复读（要重读有刷新按钮）。
  const [pickerOpen, setPickerOpen] = useState(false);
  const [remote, setRemote] = useState<RemoteModelInfo[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  /** 键盘上下选中的候选下标；-1 表示没有。 */
  const [activeIndex, setActiveIndex] = useState(-1);

  // 每次打开都用当前模型重置表单。
  useEffect(() => {
    if (!open) return;
    setId(model?.id ?? "");
    setName(model?.name ?? "");
    setContextWindow(model?.contextWindow === undefined ? "" : String(model.contextWindow));
    setMaxOutputTokens(
      model?.maxOutputTokens === undefined ? "" : String(model.maxOutputTokens),
    );
    setInputModalities(
      model?.inputModalities ??
        (model?.vision === true ? ["text", "image"] : ["text"]),
    );
    setOutputModalities(model?.outputModalities ?? ["text"]);
    setReasoning(model?.reasoning === true);
    setToolCall(model?.toolCall === true);
    setStructuredOutput(model?.structuredOutput === true);
    setEnabled(model?.enabled !== false);
    setPickerOpen(false);
    setRemote(null);
    setFetchError(null);
    setFetching(false);
    setActiveIndex(-1);
    setCatalog(null);
    setCatalogState("idle");
    setCatalogError(null);
    setCatalogApplied(false);
    // 编辑已有模型时，打开表单不该用模型库覆盖用户存过的值；只有模型 ID 变了才自动填。
    appliedFor.current = model === null ? null : model.id.trim().toLowerCase() || null;
    lookupSeq.current += 1;
  }, [open, model]);

  const loadModels = async (): Promise<void> => {
    if (onFetchModels === undefined || fetching) return;
    setFetching(true);
    setFetchError(null);
    try {
      setRemote(await onFetchModels());
    } catch (caught) {
      setRemote([]);
      setFetchError(ipcErrorMessage(caught));
    } finally {
      setFetching(false);
    }
  };

  /** 把 models.dev 的信息填进表单；模型 ID 变化时直接用模型库的值覆盖。 */
  const applyCatalog = (info: ModelCatalogInfo): void => {
    setName(info.name);
    if (info.contextWindow !== undefined) {
      setContextWindow(String(info.contextWindow));
    }
    if (info.maxOutputTokens !== undefined) {
      setMaxOutputTokens(String(info.maxOutputTokens));
    }
    setInputModalities(info.inputModalities.length > 0 ? info.inputModalities : ["text"]);
    setOutputModalities(info.outputModalities.length > 0 ? info.outputModalities : ["text"]);
    setReasoning(info.reasoning);
    setToolCall(info.toolCall);
    setStructuredOutput(info.structuredOutput);
  };

  // 输入模型 ID 后停顿一下再查 models.dev（每次输入都请求太吵）。
  useEffect(() => {
    if (!open) return;
    const trimmed = id.trim();
    if (trimmed === "") {
      setCatalog(null);
      setCatalogState("idle");
      setCatalogError(null);
      setCatalogApplied(false);
      return;
    }

    const seq = lookupSeq.current + 1;
    lookupSeq.current = seq;
    const timer = window.setTimeout(() => {
      setCatalogState("loading");
      setCatalogError(null);
      setCatalogApplied(false);
      void window.goodjob.models
        .catalog({ modelId: trimmed, providerName, baseURL: providerBaseURL })
        .then((info) => {
          if (lookupSeq.current !== seq) return;
          setCatalog(info);
          setCatalogState(info === null ? "not-found" : "found");
          const key = trimmed.toLowerCase();
          if (info !== null && appliedFor.current !== key) {
            appliedFor.current = key;
            applyCatalog(info);
            setCatalogApplied(true);
          }
        })
        .catch((caught: unknown) => {
          if (lookupSeq.current !== seq) return;
          setCatalog(null);
          setCatalogState("error");
          setCatalogError(ipcErrorMessage(caught));
        });
    }, 450);

    return () => window.clearTimeout(timer);
    // applyCatalog 只做 state 更新，不需要进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id, providerName, providerBaseURL, model]);

  /** 选中一个候选：填 ID，顺手把空的展示名 / 上下文窗口补上。 */
  const pick = (item: RemoteModelInfo): void => {
    setId(item.id);
    appliedFor.current = null;
    if (name.trim() === "" && item.name !== item.id) setName(item.name);
    if (contextWindow.trim() === "" && item.contextWindow !== undefined) {
      setContextWindow(String(item.contextWindow));
    }
    setPickerOpen(false);
    setActiveIndex(-1);
    idInputRef.current?.focus();
  };

  /** 展开候选面板；首次展开时从供应商接口拉一次模型列表。 */
  const openPicker = (): void => {
    setPickerOpen(true);
    if (remote === null && !fetching && onFetchModels !== undefined) void loadModels();
  };

  // 输入内容本身就是筛选词（同时允许手动填写任意 ID）。
  const keyword = id.trim().toLowerCase();
  const candidates =
    remote === null
      ? []
      : keyword === ""
        ? remote
        : remote.filter(
            (item) =>
              item.id.toLowerCase().includes(keyword) ||
              item.name.toLowerCase().includes(keyword),
          );

  // 输入变化后候选变了，旧的键盘选中下标不再可靠。
  useEffect(() => {
    setActiveIndex(-1);
  }, [id, remote]);

  const handleIdKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!pickerOpen) {
        openPicker();
        return;
      }
      if (candidates.length > 0) {
        setActiveIndex((prev) => (prev < 0 ? 0 : Math.min(prev + 1, candidates.length - 1)));
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (pickerOpen && candidates.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? candidates.length - 1 : prev - 1));
      }
    } else if (event.key === "Enter") {
      const active = activeIndex >= 0 ? candidates[activeIndex] : undefined;
      if (pickerOpen && active !== undefined) {
        event.preventDefault();
        pick(active);
      }
    }
  };

  const submit = (): void => {
    const trimmedId = id.trim();
    if (trimmedId === "") return;
    const tokens = Number(contextWindow);
    const maxTokens = Number(maxOutputTokens);
    onSubmit({
      id: trimmedId,
      name: name.trim() === "" ? trimmedId : name.trim(),
      enabled,
      contextWindow:
        Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens:
        Number.isFinite(maxTokens) && maxTokens > 0
          ? Math.round(maxTokens)
          : DEFAULT_MAX_OUTPUT_TOKENS,
      vision,
      reasoning,
      inputModalities,
      outputModalities,
      toolCall,
      structuredOutput,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{model === null ? "添加模型" : "编辑模型"}</DialogTitle>
          <DialogDescription>模型 ID 会作为请求里的 `model` 字段发给供应商。</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="model-id" className="text-xs text-muted-foreground">
              模型 ID
            </Label>
            {/* 输入框 + autocomplete：点击 / 聚焦自动展开候选，输入即筛选，也可手动填任意 ID。 */}
            <Popover
              open={pickerOpen}
              onOpenChange={(next) => setPickerOpen(next)}
            >
              <PopoverAnchor asChild>
                <div className="relative flex-1">
                  <Input
                    id="model-id"
                    spellCheck={false}
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={pickerOpen}
                    aria-controls="model-id-options"
                    aria-autocomplete="list"
                    className="w-full pr-8"
                    ref={idInputRef}
                    value={id}
                    placeholder="例如 gpt-4o、claude-sonnet-4-5"
                    onClick={openPicker}
                    onKeyDown={handleIdKeyDown}
                    onChange={(event) => {
                      appliedFor.current = null;
                      setId(event.target.value);
                      if (!pickerOpen) openPicker();
                    }}
                  />
                  <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                </div>
              </PopoverAnchor>
              <PopoverContent
                align="start"
                side="bottom"
                className="w-(--radix-popover-anchor-width) max-w-[calc(100vw-2rem)] gap-2 p-2"
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
              >
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="text-xs text-muted-foreground">
                    {fetchError !== null
                      ? "读取失败"
                      : remote === null
                        ? "从接口读取模型"
                        : keyword === ""
                          ? `共 ${remote.length} 个模型`
                          : `${candidates.length} / ${remote.length}`}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="重新获取模型列表"
                    title="重新获取"
                    disabled={fetching || onFetchModels === undefined}
                    onClick={() => void loadModels()}
                  >
                    <RefreshCw className={cn(fetching && "animate-spin")} />
                  </Button>
                </div>

                {fetchError !== null && (
                  <p className="px-1 text-xs leading-relaxed break-words text-destructive">
                    {fetchError}
                  </p>
                )}

                {fetching && remote === null ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                    <LoaderCircle className="size-3.5 animate-spin" />
                    正在读取…
                  </div>
                ) : candidates.length === 0 ? (
                  <p className="px-1 py-4 text-center text-xs text-muted-foreground">
                    {fetchError !== null
                      ? "可以直接手填模型 ID。"
                      : keyword === ""
                        ? "没有可选的模型，可以直接手填模型 ID。"
                        : "没有匹配的模型，可直接按输入的 ID 保存。"}
                  </p>
                ) : (
                  <div
                    id="model-id-options"
                    role="listbox"
                    className="max-h-64 overflow-y-auto"
                  >
                    {candidates.map((item, index) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={item.id === id.trim()}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => pick(item)}
                        className={cn(
                          "flex w-full flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent",
                          (index === activeIndex || item.id === id.trim()) && "bg-accent",
                        )}
                      >
                        <span className="flex w-full items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-medium">
                            {item.name}
                          </span>
                          {item.contextWindow !== undefined && (
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {formatContext(item.contextWindow)}
                            </span>
                          )}
                        </span>
                        {/* 展示名和 ID 一样时不重复写两行。 */}
                        {item.name !== item.id && (
                          <span className="w-full truncate font-mono text-[11px] text-muted-foreground">
                            {item.id}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </PopoverContent>
            </Popover>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              可以从接口读取列表里选，也可以直接手填任意模型 ID。匹配到 models.dev
              的模型会自动补全名称、窗口与能力。
            </p>

            {catalogState === "loading" && (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" />
                正在查 models.dev…
              </div>
            )}

            {catalogState === "found" && catalog !== null && (
              <div className="rounded-lg border bg-muted/30 px-2.5 py-2 text-xs">
                <div className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {catalog.name}
                      <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                        {catalog.providerName}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {catalog.contextWindow !== undefined
                        ? `${formatContext(catalog.contextWindow)} 上下文`
                        : "窗口未知"}
                      {catalog.maxOutputTokens !== undefined &&
                        ` · 最多输出 ${formatContext(catalog.maxOutputTokens)}`}
                    </p>
                    <CatalogBadges info={catalog} />
                  </div>
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                    <CircleCheck className="size-3" />
                    {catalogApplied ? "已自动填入" : "来自 models.dev"}
                  </span>
                </div>
              </div>
            )}

            {catalogState === "not-found" && (
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                models.dev 没有这个模型 ID，按手填的值保存（中转站的私有别名很常见）。
              </p>
            )}

            {catalogState === "error" && catalogError !== null && (
              <p className="text-[11px] leading-relaxed break-words text-muted-foreground">
                models.dev 查询失败，手填的值照常保存：{catalogError}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="model-name" className="text-xs text-muted-foreground">
              显示名称（可选）
            </Label>
            <Input
              id="model-name"
              spellCheck={false}
              value={name}
              placeholder="留空则与模型 ID 相同"
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="model-context" className="text-xs text-muted-foreground">
              上下文窗口（token）
            </Label>
            <Input
              id="model-context"
              inputMode="numeric"
              value={contextWindow}
              placeholder={`默认 ${DEFAULT_CONTEXT_WINDOW}`}
              onChange={(event) => setContextWindow(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="model-max-output" className="text-xs text-muted-foreground">
              最大输出（token）
            </Label>
            <Input
              id="model-max-output"
              inputMode="numeric"
              value={maxOutputTokens}
              placeholder={`默认 ${DEFAULT_MAX_OUTPUT_TOKENS}`}
              onChange={(event) => setMaxOutputTokens(event.target.value)}
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              单次回复的上限，同时会从上下文窗口里预留这么多空间。
            </p>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">模型能力</span>
              <span className="text-[11px] text-muted-foreground">
                {catalog !== null ? "来自 models.dev，可手动修改" : "可手动填写"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch size="sm" checked={reasoning} onCheckedChange={setReasoning} />
                思考过程
              </label>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch size="sm" checked={toolCall} onCheckedChange={setToolCall} />
                工具调用
              </label>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  size="sm"
                  checked={structuredOutput}
                  onCheckedChange={setStructuredOutput}
                />
                结构化输出
              </label>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch size="sm" checked={enabled} onCheckedChange={setEnabled} />
                启用
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <ModalityPicker
                label="输入类型"
                value={inputModalities}
                onChange={setInputModalities}
              />
              <ModalityPicker
                label="输出类型"
                value={outputModalities}
                onChange={setOutputModalities}
              />
            </div>
            {!vision && (
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                输入类型里没有「图片」时，上传的图片只保存成文件，不会交给模型看。
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            取消
          </Button>
          <Button disabled={id.trim() === ""} onClick={submit}>
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const MODALITY_LABELS: Record<ModelModality, string> = {
  text: "文本",
  image: "图片",
  pdf: "PDF",
  audio: "音频",
  video: "视频",
};

function ModalityPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ModelModality[];
  onChange: (next: ModelModality[]) => void;
}) {
  const toggle = (modality: ModelModality, checked: boolean): void => {
    if (checked && !value.includes(modality)) {
      onChange([...value, modality]);
    } else if (!checked && value.includes(modality)) {
      const next = value.filter((item) => item !== modality);
      // 至少留一种类型，否则模型既不能读也不能写。
      onChange(next.length > 0 ? next : value);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-x-3 gap-y-1.5">
        {(Object.keys(MODALITY_LABELS) as ModelModality[]).map((modality) => (
          <label
            key={modality}
            className="flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Checkbox
              checked={value.includes(modality)}
              onCheckedChange={(checked) => toggle(modality, checked === true)}
            />
            {MODALITY_LABELS[modality]}
          </label>
        ))}
      </div>
    </div>
  );
}

function CatalogBadges({ info }: { info: ModelCatalogInfo }) {
  const badges: string[] = [];
  for (const modality of info.inputModalities) {
    if (modality !== "text") badges.push(`${MODALITY_LABELS[modality]}输入`);
  }
  if (info.reasoning) badges.push("思考");
  if (info.toolCall) badges.push("工具");
  if (info.structuredOutput) badges.push("结构化");
  if (info.attachment && !info.inputModalities.includes("pdf")) badges.push("附件");
  if (info.openWeights) badges.push("开放权重");

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {badges.length === 0 ? (
        <span className="text-[11px] text-muted-foreground">纯文本</span>
      ) : (
        badges.map((label) => (
          <Badge key={label} variant="secondary" className="text-[10px] font-normal">
            {label}
          </Badge>
        ))
      )}
    </div>
  );
}

/** 原生 HTML5 拖动只传一个 id：供应商与模型各自在自己的列表里解析。 */
function startDrag(event: DragEvent, id: string): void {
  event.dataTransfer.setData("text/plain", id);
  event.dataTransfer.effectAllowed = "move";
}

/** 数组内前移 / 后移一项；`from` / `to` 由调用方保证在范围内。 */
function moveItem<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

function toEdit(provider: PublicProvider): ProviderEdit {
  const { hasApiKey, ...rest } = provider;
  return { ...rest, hasApiKey, apiKey: undefined };
}

function toDraft(provider: ProviderEdit): ProviderDraft {
  const { hasApiKey: _hasApiKey, ...rest } = provider;
  return rest;
}

function fromPresetModel(preset: PresetModel): ModelEntry {
  return {
    id: preset.id,
    name: preset.name ?? preset.id,
    enabled: true,
    contextWindow: preset.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: preset.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    vision: preset.vision,
    reasoning: preset.reasoning,
    inputModalities: preset.vision === true ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    toolCall: true,
  };
}

/** 官方端点一定会校验 Key；其他地址按自建/中转处理。 */
const OFFICIAL_HOSTS =
  /(^|\.)(openai\.com|anthropic\.com|googleapis\.com|deepseek\.com|openrouter\.ai)$/i;

function providerStatus(provider: ProviderEdit): { tone: "on" | "warn" | "off"; label: string } {
  if (!provider.enabled) return { tone: "off", label: "已停用" };
  if (provider.models.every((model) => !model.enabled)) {
    return { tone: "warn", label: "没有启用的模型" };
  }
  if (provider.baseURL.trim() === "") return { tone: "warn", label: "还没填 Base URL" };
  const needsKey = OFFICIAL_HOSTS.test(safeHost(provider.baseURL));
  const hasKey =
    provider.hasApiKey ||
    (typeof provider.apiKey === "string" && provider.apiKey.trim() !== "");
  if (needsKey && !hasKey) return { tone: "warn", label: "还没有填写 API Key" };
  return { tone: "on", label: "就绪" };
}

function safeHost(baseURL: string): string {
  try {
    return new URL(baseURL).hostname;
  } catch {
    return "";
  }
}
