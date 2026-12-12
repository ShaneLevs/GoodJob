/**
 * 新手引导（首次启动的五个配置步骤）完成标记。
 *
 * 它是「这台机器上的这个人看过没有」，不属于工作空间，落在配置根目录的
 * `preferences.json` 里。看过一次后不再自动打开；关闭弹窗时也要先确认。
 */
export interface OnboardingState {
  version: number;
  /** true = 已看过 / 主动退出过新手引导，之后启动不再自动弹出。 */
  completed: boolean;
  /** 完成 / 退出的时刻（UTC ISO）；没看过为 null。 */
  completedAt: string | null;
}
