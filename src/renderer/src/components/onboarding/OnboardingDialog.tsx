import { useEffect, useState } from "react";

import {
  ArrowRight,
  Check,
  CircleAlert,
  CircleCheck,
  FileUp,
  FolderOutput,
  Globe2,
  LoaderCircle,
  Mic,
  Plug,
  RefreshCw,
  X,
} from "lucide-react";

import type {
  BrowserBackendStatus,
  ModelsConfig,
  VoiceSettings,
} from "@shared/types";

import bee from "@/assets/bee.svg";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Favicon } from "@/components/shared/Favicon";
import {
  ONBOARDING_STEPS,
  ONBOARDING_TOTAL,
  onboardingDone,
  type OnboardingSignals,
} from "@/lib/onboarding";
import { cn } from "@/lib/utils";

const EGO_LITE_SITE = "https://lite.ego.app/zh-cn";

interface OnboardingDialogProps {
  open: boolean;
  /** 打开时落在哪一步：自动打开从 0 开始，从设置手动打开落到第一个未完成的步骤。 */
  initialStep?: number;
  backendStatus: BrowserBackendStatus | null;
  models: ModelsConfig | null;
  voice: VoiceSettings | null;
  resumeStarted: boolean;
  /** 是否已经授权过至少一个导出目录（第 4 步的完成判据）。 */
  exportReady: boolean;
  /** 强制重新探测 EGO LITE（用户可能刚装完切回来）。 */
  onRefreshBackend: () => Promise<void>;
  onOpenModelSettings: () => void;
  onOpenVoiceSettings: () => void;
  /** 打开设置 → Agent 设置 → 导出位置（第 4 步的授权入口）。 */
  onOpenExportSettings: () => void;
  /**
   * 选简历文件 → 上传 → 自动发送第一条消息。返回 false 表示用户取消了选择。
   * 成功后停在最后一步（上传简历本身），关闭弹窗后才看对话。
   */
  onUploadResume: () => Promise<boolean>;
  /** 关闭 / 退出引导：写「已看过」标记，之后不再自动弹出。 */
  onFinish: () => void;
}

/**
 * 首次启动的新手引导：全屏弹窗，五步分别检查 EGO LITE、模型、语音模型、导出文件夹
 * 授权与第一份简历。
 *
 * - 每一步都可以从弹窗左下角跳过；下一步按钮只在对应任务真的完成时可用。
 * - 右上角关闭会先确认，确认后写完成标记。
 * - 第 2、3、4 步会打开设置弹窗（盖在引导上面），关闭设置后引导仍然在这里。
 */
export function OnboardingDialog({
  open,
  initialStep = 0,
  backendStatus,
  models,
  voice,
  resumeStarted,
  exportReady,
  onRefreshBackend,
  onOpenModelSettings,
  onOpenVoiceSettings,
  onOpenExportSettings,
  onUploadResume,
  onFinish,
}: OnboardingDialogProps) {
  const [step, setStep] = useState(initialStep);
  const [confirmClose, setConfirmClose] = useState(false);
  const [checking, setChecking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // 每次打开都从调用方指定的步骤开始。
  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setConfirmClose(false);
    setUploading(false);
    setUploadError(null);
  }, [open, initialStep]);

  const signals: OnboardingSignals = { backendStatus, models, voice, resumeStarted, exportReady };
  const done = onboardingDone(signals);
  const canNext = done[step] === true;
  const isLast = step === ONBOARDING_TOTAL - 1;
  const currentStep = ONBOARDING_STEPS[step] ?? ONBOARDING_STEPS[0];

  const refreshBackend = async (): Promise<void> => {
    if (checking) return;
    setChecking(true);
    try {
      await onRefreshBackend();
    } finally {
      setChecking(false);
    }
  };

  const upload = async (): Promise<void> => {
    if (uploading) return;
    setUploadError(null);
    setUploading(true);
    try {
      // 上传成功不关弹窗：简历是最后一步，停在这里等 Agent 建好（完成按钮随之可用）；
      // 用户点「完成」关闭引导后才看对话里正在生成的简历。
      if (await onUploadResume()) {
        setStep(ONBOARDING_TOTAL - 1);
      }
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUploading(false);
    }
  };

  const next = (): void => {
    if (!canNext) return;
    if (isLast) {
      onFinish();
      return;
    }
    setStep((current) => Math.min(ONBOARDING_TOTAL - 1, current + 1));
  };

  const skip = (): void => {
    if (isLast) {
      onFinish();
      return;
    }
    setStep((current) => Math.min(ONBOARDING_TOTAL - 1, current + 1));
  };

  const activeModel = models?.activeModel ?? null;
  const modelMissingKey = activeModel !== null && !activeModel.ready;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        // 点遮罩 / 按 Esc 都不直接关闭：先让用户确认（关闭按钮同理）。
        if (!nextOpen) setConfirmClose(true);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[86vh] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">新手引导</DialogTitle>

        <div className="flex max-h-[86vh] min-h-0 flex-col">
          {/* 顶部：品牌 + 五步进度 + 关闭 */}
          <header className="flex shrink-0 items-center gap-4 border-b border-border/60 px-6 py-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <img src={bee} alt="" className="size-8 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">GoodJob 新手引导</p>
                <p className="text-[11px] text-muted-foreground">
                  {done.filter(Boolean).length} / {ONBOARDING_TOTAL} 已完成
                </p>
              </div>
            </div>

            <div className="mx-auto hidden items-center gap-1.5 md:flex">
              {ONBOARDING_STEPS.map((item, index) => {
                const complete = done[index] === true;
                const current = index === step;
                return (
                  <div
                    key={item.title}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px]",
                      current
                        ? "bg-foreground/[0.07] font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                    aria-current={current ? "step" : undefined}
                  >
                    <span
                      className={cn(
                        "flex size-4 items-center justify-center rounded-full text-[10px]",
                        complete
                          ? "bg-emerald-500 text-white"
                          : current
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {complete ? <Check className="size-2.5" /> : index + 1}
                    </span>
                    {item.short}
                  </div>
                );
              })}
            </div>

            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto text-muted-foreground"
              aria-label="关闭新手引导"
              onClick={() => setConfirmClose(true)}
            >
              <X />
            </Button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-10">
              <div className="flex items-center gap-3">
                <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <StepIcon step={step} />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] text-muted-foreground">
                    第 {step + 1} 步 · {currentStep.short}
                  </p>
                  <h2 className="text-2xl font-semibold tracking-tight">{currentStep.title}</h2>
                </div>
                {done[step] === true && (
                  <Badge variant="secondary" className="ml-auto shrink-0 gap-1">
                    <CircleCheck className="size-3.5" />
                    已完成
                  </Badge>
                )}
              </div>

              <p className="text-sm leading-relaxed text-muted-foreground">
                {stepDescription(step)}
              </p>

              <div className="rounded-2xl border bg-card p-5">
                {step === 0 && (
                  <div className="flex flex-col gap-4">
                    <StatusLine
                      ok={backendStatus?.installed === true}
                      okText={
                        backendStatus?.version !== null &&
                        backendStatus?.version !== undefined
                          ? `已检测到 EGO LITE ${backendStatus.version}`
                          : "已检测到 EGO LITE"
                      }
                      pendingText="还没有检测到 EGO LITE"
                    />
                    {backendStatus?.installed === true && backendStatus.command !== null && (
                      <p className="font-mono text-[11px] break-all text-muted-foreground">
                        {backendStatus.command}
                      </p>
                    )}
                    {backendStatus?.installed !== true && (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        浏览器任务只在 EGO LITE 独立窗口里执行，使用你自己的登录态。
                        安装完成后回到这里点「重新检测」；切回应用窗口时也会自动再测一次。
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {backendStatus?.installed !== true && (
                        <Button
                          onClick={() => {
                            void window.goodjob.app.openExternal(EGO_LITE_SITE);
                          }}
                        >
                          <Favicon href={EGO_LITE_SITE} className="size-3.5" />
                          前往官网下载
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        disabled={checking}
                        onClick={() => void refreshBackend()}
                      >
                        <RefreshCw className={cn(checking && "animate-spin")} />
                        {checking ? "检测中…" : "重新检测"}
                      </Button>
                    </div>
                    <p className="text-[11px] text-muted-foreground">{EGO_LITE_SITE}</p>
                  </div>
                )}

                {step === 1 && (
                  <div className="flex flex-col gap-4">
                    <StatusLine
                      ok={activeModel !== null}
                      okText={
                        activeModel === null
                          ? ""
                          : `${activeModel.providerName} / ${activeModel.name}`
                      }
                      pendingText="还没有配置模型"
                    />
                    {modelMissingKey && (
                      <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                        模型已添加，但还没有可用的 API Key（或供应商需要 Key）。补上后才能在对话里使用。
                      </p>
                    )}
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      对话、简历生成与所有工具调用都走你配置的供应商。设置弹窗会盖在引导上面，
                      配置完关闭设置就会回到这里。
                    </p>
                    <div>
                      <Button onClick={onOpenModelSettings}>
                        <Plug />
                        打开模型设置
                      </Button>
                    </div>
                  </div>
                )}

                {step === 2 && (
                  <div className="flex flex-col gap-4">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <StatusLine
                        ok={voice?.ready.tts === true}
                        okText="语音合成已就绪"
                        pendingText="语音合成未配置"
                      />
                      <StatusLine
                        ok={voice?.ready.asr === true}
                        okText="语音识别已就绪"
                        pendingText="语音识别未配置"
                      />
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      模拟面试要能朗读问题、也要能听清你的回答，所以语音合成与语音识别
                      都配好才算完成。设置弹窗关闭后会回到这里。
                    </p>
                    <div>
                      <Button onClick={onOpenVoiceSettings}>
                        <Mic />
                        打开语音设置
                      </Button>
                    </div>
                  </div>
                )}

                {step === 3 && (
                  <div className="flex flex-col gap-4">
                    <StatusLine
                      ok={exportReady}
                      okText="已授权导出文件夹"
                      pendingText="还没有授权导出文件夹"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Agent 导出 PDF / Word / Excel / CSV 时只能写进你授权的文件夹。
                      打开导出位置，用系统对话框选一个文件夹授权即可；设置弹窗关闭后会回到这里。
                    </p>
                    <div>
                      <Button onClick={onOpenExportSettings}>
                        <FolderOutput />
                        打开导出位置
                      </Button>
                    </div>
                  </div>
                )}

                {step === 4 && (
                  <div className="flex flex-col gap-4">
                    <StatusLine
                      ok={resumeStarted}
                      okText="已创建第一份简历"
                      pendingText="还没有填写过简历内容"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      选择一个 PDF / Word / Markdown / 文本文件。上传后会立即自动发送第一条消息，
                      让 Agent 根据这份文件为你创建简历。
                    </p>
                    {uploadError !== null && (
                      <p className="text-xs text-destructive">{uploadError}</p>
                    )}
                    <div>
                      <Button disabled={uploading} onClick={() => void upload()}>
                        {uploading ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <FileUp />
                        )}
                        {uploading ? "正在上传…" : "选择简历文件"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 底部：左下角灰色的「跳过」，右侧上一步 / 下一步。 */}
          <footer className="flex shrink-0 items-center gap-2 border-t border-border/60 px-6 py-4">
            <Button
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={skip}
            >
              跳过
            </Button>
            <div className="flex-1" />
            <Button
              variant="outline"
              disabled={step === 0}
              onClick={() => setStep((current) => Math.max(0, current - 1))}
            >
              上一步
            </Button>
            {isLast ? (
              <Button disabled={!canNext} onClick={onFinish}>
                完成
              </Button>
            ) : (
              <Button disabled={!canNext} onClick={next}>
                下一步
                <ArrowRight data-icon="inline-end" />
              </Button>
            )}
          </footer>
        </div>

        <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>退出新手引导？</AlertDialogTitle>
              <AlertDialogDescription>
                退出后不会再自动打开。没完成的部分可以从设置里的「新手引导」继续。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续引导</AlertDialogCancel>
              <AlertDialogAction onClick={onFinish}>退出</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function StepIcon({ step }: { step: number }) {
  switch (step) {
    case 0:
      return <Globe2 className="size-5" />;
    case 1:
      return <Plug className="size-5" />;
    case 2:
      return <Mic className="size-5" />;
    case 3:
      return <FolderOutput className="size-5" />;
    default:
      return <FileUp className="size-5" />;
  }
}

function stepDescription(step: number): string {
  switch (step) {
    case 0:
      return "先安装 EGO LITE：GoodJob 的浏览器任务在它里面执行，登录态与浏览器资料也由它管理。";
    case 1:
      return "再配置一个模型：GoodJob 的对话、简历与工具调用都通过 AI SDK 发给你的模型供应商。";
    case 2:
      return "如果你要用模拟面试，配置语音模型：面试官要能开口朗读，也要能听懂你的回答。";
    case 3:
      return "再授权一个导出文件夹：Agent 导出的 PDF、Word、Excel 等文件只会写进这里。";
    default:
      return "最后上传一份简历：Agent 会读取文件内容，为你建立第一份可编辑的主简历。";
  }
}

/** 一行状态：绿色的完成 / 灰色的待办。 */
function StatusLine({
  ok,
  okText,
  pendingText,
}: {
  ok: boolean;
  okText: string;
  pendingText: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg px-3 py-2 text-xs",
        ok
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "bg-muted text-muted-foreground",
      )}
    >
      {ok ? (
        <CircleCheck className="size-3.5 shrink-0" />
      ) : (
        <CircleAlert className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 break-words">{ok ? okText : pendingText}</span>
    </div>
  );
}
