import type {
  BrowserBackendStatus,
  ModelsConfig,
  VoiceSettings,
} from "@shared/types";

/**
 * 新手引导的五个任务是否已经满足。
 *
 * 这份判断只看真实状态，不看用户是从哪里完成的：在设置里装好 EGO LITE、配好模型 /
 * 语音、让 Agent 建好简历、授权过导出目录，都算完成；设置导航里的「新手引导 n/5」与
 * 引导页的下一步门禁共用同一份结论。
 */
export interface OnboardingSignals {
  backendStatus: BrowserBackendStatus | null;
  models: ModelsConfig | null;
  voice: VoiceSettings | null;
  /** 当前主简历是否已经不再是空白骨架（新建工作空间自带的 starter 不算）。 */
  resumeStarted: boolean;
  /** 是否已经授权过至少一个 Agent 导出目录（exports.json 非空）。 */
  exportReady: boolean;
}

export const ONBOARDING_STEPS = [
  { title: "安装 EGO LITE", short: "浏览器" },
  { title: "配置模型", short: "模型" },
  { title: "配置语音模型", short: "语音" },
  { title: "上传第一份简历", short: "简历" },
  { title: "授权导出文件夹", short: "导出" },
] as const;

export const ONBOARDING_TOTAL = ONBOARDING_STEPS.length;

/** 五步的完成状态，顺序与 ONBOARDING_STEPS 一致。 */
export function onboardingDone(signals: OnboardingSignals): boolean[] {
  return [
    signals.backendStatus?.installed === true,
    // activeModel 非空 = 至少有一个启用的供应商 + 启用的模型。
    signals.models?.activeModel !== null && signals.models?.activeModel !== undefined,
    signals.voice?.ready.interview === true,
    signals.resumeStarted,
    signals.exportReady,
  ];
}

export function onboardingCompletedCount(signals: OnboardingSignals): number {
  return onboardingDone(signals).filter(Boolean).length;
}

/** 第一个还没完成的任务；全部完成时落在最后一步（用于「继续引导」）。 */
export function firstIncompleteStep(signals: OnboardingSignals): number {
  const done = onboardingDone(signals);
  const index = done.findIndex((item) => !item);
  return index === -1 ? ONBOARDING_TOTAL - 1 : index;
}
