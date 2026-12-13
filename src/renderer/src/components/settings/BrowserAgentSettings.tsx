import { useCallback, useEffect, useRef, useState } from "react";

import { CircleAlert, Lock, RefreshCw, ShieldAlert } from "lucide-react";

import type {
  BrowserAgentSettings,
  BrowserBackendStatus,
  BrowserGuardStatus,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Favicon } from "@/components/shared/Favicon";
import { cn } from "@/lib/utils";

import { useAutoSave } from "./use-autosave";

/** 表单草稿：数字框留字符串，空着 / 打字中途都不算可保存的值。 */
interface AgentForm {
  enabled: boolean;
  autoApprove: boolean;
  autoApproveBrowser: boolean;
  dailyLimit: string;
  intervalSeconds: string;
  windowEnabled: boolean;
  windowStart: string;
  windowEnd: string;
  navigateLimit: string;
}

/** 落盘快照：只有数字都解析成功时才会排进自动保存。 */
interface AgentSnapshot {
  enabled: boolean;
  autoApprove: boolean;
  autoApproveBrowser: boolean;
  dailyLimit: number;
  intervalSeconds: number;
  windowEnabled: boolean;
  windowStart: string;
  windowEnd: string;
  navigateLimit: number;
}

/**
/**
 * 浏览器自动化设置（P4 / P6）：启用开关 + EGO LITE 检测 + 提交限速参数 + 风险告知。
 *
 * 浏览器任务只在用户本机安装的 EGO LITE 里执行；未安装时这里给出安装入口，
 * 任务不可用。如实告知自动化操作招聘账号有封号风险；网页登录态与浏览数据
 * 由 EGO LITE 自己的浏览器资料管理。
 *
 * 没有「保存」按钮：改动停手 400ms 自动落盘（`useAutoSave`），右上角只读状态。
 */
export function BrowserAgentSettings() {
  const [settings, setSettings] = useState<BrowserAgentSettings | null>(null);
  const [form, setForm] = useState<AgentForm | null>(null);
  const [backend, setBackend] = useState<BrowserBackendStatus | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [checkingBackend, setCheckingBackend] = useState(false);
  const [guard, setGuard] = useState<BrowserGuardStatus | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // 保存回调里要读「当前表单」，但回调本身不稳定：统一走 ref。
  const formRef = useRef<AgentForm | null>(null);
  formRef.current = form;

  useEffect(() => {
    let alive = true;
    void window.goodjob.agent
      .getSettings()
      .then((next) => {
        if (!alive) return;
        setSettings(next);
        setForm(formFrom(next));
        setGuard(next.guard);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void window.goodjob.agent
      .getBackendStatus()
      .then((next) => {
        if (!alive) return;
        setBackend(next);
        setBackendError(null);
      })
      .catch((cause: unknown) => {
        if (alive) setBackendError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const refreshBackend = useCallback(async (): Promise<void> => {
    setCheckingBackend(true);
    try {
      const next = await window.goodjob.agent.refreshBackendStatus();
      setBackend(next);
      setBackendError(null);
    } catch (cause) {
      setBackendError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCheckingBackend(false);
    }
  }, []);

  const unlock = useCallback(async (): Promise<void> => {
    setUnlocking(true);
    try {
      setGuard(await window.goodjob.agent.unlockGuard());
    } catch {
      // 解锁失败就保持原状：下一个 tick 拉一次状态即可，不弹新错误。
      setGuard(await window.goodjob.agent.getGuardStatus().catch(() => guard));
    } finally {
      setUnlocking(false);
    }
  }, [guard]);

  // 今天被安全验证冻结的站点：由 main 在页面弹出滑块 / 人机校验时自动写入，
  // 到期（本地当天 24:00）后 status 里就不再返回。
  const challengedSites = (guard?.today ?? []).filter(
    (site) =>
      site.challengedUntil !== null && new Date(site.challengedUntil).getTime() > Date.now(),
  );

  const save = useCallback(async (snapshot: AgentSnapshot): Promise<void> => {
    const sendWindows = [`${snapshot.windowStart}-${snapshot.windowEnd}`];
    const next = await window.goodjob.agent.saveSettings({
      enabled: snapshot.enabled,
      autoApprove: snapshot.autoApprove,
      autoApproveBrowser: snapshot.autoApproveBrowser,
      // 规则只走 guard 一份，submit.* 由 main 同步，避免两份数字各说各话。
      guard: {
        windowEnabled: snapshot.windowEnabled,
        sendWindows,
        minIntervalSeconds: snapshot.intervalSeconds,
        dailyLimitPerSite: snapshot.dailyLimit,
        navigateDailyLimit: snapshot.navigateLimit,
      },
    });
    setSettings(next);
    setGuard(next.guard);

    // main 会把越界数字夹回合法区间、把时段规范化：只有用户没继续改这一项时才回填。
    const current = formRef.current;
    if (current === null) return;
    const fresh = formFrom(next);
    const patched = reconcile(current, snapshot, fresh);
    if (patched === null) return;
    formRef.current = patched;
    setForm(patched);
  }, []);

  const autosave = useAutoSave(save);

  /** 改表单并排队保存；数字不合法（空 / 非正整数）时只改显示，不落盘。 */
  const update = (apply: (prev: AgentForm) => AgentForm): void => {
    const prev = formRef.current;
    if (prev === null) return;
    const next = apply(prev);
    formRef.current = next;
    setForm(next);

    const dailyLimit = parseWholeNumber(next.dailyLimit);
    const intervalSeconds = parseWholeNumber(next.intervalSeconds);
    const navigateLimit = parseWholeNumber(next.navigateLimit);
    if (dailyLimit === null || intervalSeconds === null || navigateLimit === null) return;
    // 时段格式本地先看一遍：写错就在页面上标出来，不发 IPC 让 main 抛错。
    if (!TIME_RE.test(next.windowStart) || !TIME_RE.test(next.windowEnd)) return;
    autosave.schedule({
      enabled: next.enabled,
      autoApprove: next.autoApprove,
      autoApproveBrowser: next.autoApproveBrowser,
      dailyLimit,
      intervalSeconds,
      windowEnabled: next.windowEnabled,
      windowStart: next.windowStart,
      windowEnd: next.windowEnd,
      navigateLimit,
    });
  };

  if (loadError !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">浏览器</h1>
        <div className="mt-6 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }

  if (settings === null || form === null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">浏览器</h1>
        <p className="mt-1 text-sm text-muted-foreground">正在读取浏览器自动化设置…</p>
      </div>
    );
  }

  const error = autosave.error;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pt-6 pb-4">
        <h1 className="text-lg font-semibold tracking-tight">浏览器</h1>
      </div>

      {error !== null && (
        <div
          className={cn(
            "mx-6 mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
            "border-destructive/30 bg-destructive/10 text-destructive",
          )}
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto border-t p-6">
        <div className="flex flex-col gap-6">
          <section className="flex items-center justify-between gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">启用浏览器自动化</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                开启后，GoodJob 主对话会出现浏览器工具（ego_skill / ego_run）：先读 EGO 的
                版本指南，再执行脚本；每次脚本都会弹确认卡片。派给子 agent 的任务也能用只读的
                browser_read / browser_tab 自己开网页。任务在 EGO LITE 的独立窗口里执行，顶栏
                胶囊会亮成「执行中」；每一步都会留下审计记录。
              </p>
            </div>
            <Switch
              checked={form.enabled}
              aria-label="启用浏览器自动化"
              onCheckedChange={(checked) => update((prev) => ({ ...prev, enabled: checked }))}
            />
          </section>

          <section className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <Label className="text-sm font-medium">EGO LITE 检测</Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  浏览器任务只在 EGO LITE 里执行，使用它自己的浏览器环境和登录态。
                  未检测到 EGO LITE 时浏览器任务不可用，需要先安装。
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 shrink-0 gap-1 text-xs"
                disabled={checkingBackend}
                onClick={() => void refreshBackend()}
              >
                <RefreshCw className={cn("size-3", checkingBackend && "animate-spin")} />
                重新检测
              </Button>
            </div>

            {backendError !== null ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                检测失败：{backendError}
              </div>
            ) : backend === null ? (
              <p className="text-xs text-muted-foreground">正在检测 EGO LITE…</p>
            ) : backend.installed ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs leading-relaxed">
                <div className="font-medium text-foreground">
                  已检测到 EGO LITE
                  {backend.version === null ? "" : ` ${backend.version}`}
                </div>
                <p className="mt-1 text-muted-foreground">
                  新的浏览器任务会自动使用 EGO LITE。遇到登录、验证码或扫码时，请直接在
                  EGO LITE 窗口完成，确认后 Agent 继续操作。
                </p>
                {backend.command !== null && (
                  <code className="mt-1 block break-all rounded bg-muted px-1.5 py-1 text-[11px] text-muted-foreground">
                    {backend.command}
                  </code>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs leading-relaxed">
                <div className="font-medium text-foreground">未检测到 EGO LITE</div>
                <p className="mt-1 text-muted-foreground">
                  浏览器任务在安装前不可用。Boss 直聘等站点的登录、抓 JD 与投递都需要在
                  EGO LITE 里执行——内嵌浏览器触发的自动化连接会被站点风控识别。
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 gap-1 text-xs"
                  onClick={() =>
                    void window.goodjob.app.openExternal(backend.installUrl).catch(() => {})
                  }
                >
                  <Favicon href={backend.installUrl} className="size-3" />
                  安装 EGO LITE
                </Button>
              </div>
            )}
          </section>

          <section className="flex items-center justify-between gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">自动通过所有请求</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                打开后，所有需要审批的动作（浏览器点击 / 填写 / 提交、外发邮件）不再弹确认
                卡片，直接执行。适合盯着的长任务，重要账号不建议长期开着。
              </p>
            </div>
            <Switch
              checked={form.autoApprove}
              aria-label="自动通过所有请求"
              onCheckedChange={(checked) => update((prev) => ({ ...prev, autoApprove: checked }))}
            />
          </section>

          <section className="flex items-center justify-between gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">永久允许浏览器操作</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                打开后，浏览器脚本、页面写操作与提交不再逐次弹确认卡片；外发邮件仍然要你确认。
                对话里的审批卡片左侧有「永久允许」按钮，点一次就会打开这个开关，随时可以在这里关掉。
              </p>
            </div>
            <Switch
              checked={form.autoApproveBrowser}
              aria-label="永久允许浏览器操作"
              onCheckedChange={(checked) =>
                update((prev) => ({ ...prev, autoApproveBrowser: checked }))
              }
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">投递护栏</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                约束受控动作入口（子 Agent 的只读面与历史数据）的提交与导航。主 Agent 的
                ego_run 脚本不经过这条路：脚本里的一次提交不会被时段、额度、间隔或熔断拦截。
                间隔不是固定值：按高斯分布取，偶尔还会多等几秒，看起来更像人在操作。
              </p>
              <p className="mt-1 text-xs leading-relaxed text-destructive">
                脚本模式下护栏不强制执行；投递前仍应让 Agent 把提交摘要给你确认。
              </p>
            </div>

            {guard?.lock !== null && guard?.lock !== undefined && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <Lock className="mt-0.5 size-3.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">已触发风控锁：{guard.lock.reason}</div>
                  <p className="mt-1">
                    解锁时间 {formatTime(guard.lock.until)}。到期自动恢复；确需提前继续，先确认账号状态。
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 text-xs"
                  disabled={unlocking}
                  onClick={() => void unlock()}
                >
                  解除锁定
                </Button>
              </div>
            )}

            {challengedSites.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    已当日冻结：{challengedSites.map((site) => site.host).join("、")}
                  </div>
                  <p className="mt-1">
                    页面弹出过安全验证（滑块 / 人机校验），今天对这些站的提交、上传与导航都会被拒绝，
                    冻结到 {formatTime(challengedSites[0]?.challengedUntil ?? "")}（本地当天结束）。
                    这是风控前兆：先在 EGO LITE 窗口里人工完成验证，今天别再让 Agent 碰这些站。
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 text-xs"
                  disabled={unlocking}
                  onClick={() => void unlock()}
                >
                  解除今日冻结
                </Button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="agent-daily-limit" className="text-xs text-muted-foreground">
                  单站每日提交上限（次）
                </Label>
                <Input
                  id="agent-daily-limit"
                  inputMode="numeric"
                  value={form.dailyLimit}
                  onChange={(event) =>
                    update((prev) => ({ ...prev, dailyLimit: event.target.value }))
                  }
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="agent-interval" className="text-xs text-muted-foreground">
                  两次提交的期望间隔（秒）
                </Label>
                <Input
                  id="agent-interval"
                  inputMode="numeric"
                  value={form.intervalSeconds}
                  onChange={(event) =>
                    update((prev) => ({ ...prev, intervalSeconds: event.target.value }))
                  }
                />
              </div>
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">
              提交与「上传附件」分开计数：上传简历附件不占这里的提交次数，也不受发送时段与
              提交间隔限制，但同样受锁定与失败退避约束。
            </p>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <Label className="text-sm font-medium">发送时段</Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  只在这个时段内提交（含开始、不含结束）。深夜连续投递是最容易触发风控的
                  特征之一；改完当天就生效。
                </p>
              </div>
              <Switch
                checked={form.windowEnabled}
                aria-label="启用发送时段"
                onCheckedChange={(checked) => update((prev) => ({ ...prev, windowEnabled: checked }))}
              />
            </div>

            {form.windowEnabled && (
              <div className="grid grid-cols-2 gap-3">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="agent-window-start" className="text-xs text-muted-foreground">
                    开始（HH:MM）
                  </Label>
                  <Input
                    id="agent-window-start"
                    value={form.windowStart}
                    aria-invalid={!TIME_RE.test(form.windowStart)}
                    onChange={(event) =>
                      update((prev) => ({ ...prev, windowStart: event.target.value }))
                    }
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="agent-window-end" className="text-xs text-muted-foreground">
                    结束（HH:MM）
                  </Label>
                  <Input
                    id="agent-window-end"
                    value={form.windowEnd}
                    aria-invalid={!TIME_RE.test(form.windowEnd)}
                    onChange={(event) =>
                      update((prev) => ({ ...prev, windowEnd: event.target.value }))
                    }
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="agent-navigate-limit" className="text-xs text-muted-foreground">
                单站每日页面访问上限（0 = 不限制）
              </Label>
              <Input
                id="agent-navigate-limit"
                inputMode="numeric"
                value={form.navigateLimit}
                onChange={(event) =>
                  update((prev) => ({ ...prev, navigateLimit: event.target.value }))
                }
              />
              <p className="text-xs text-muted-foreground">
                只统计打开页面 / 刷新 / 前进后退；snapshot、点击、填写不占额度。
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">今日用量</Label>
              {guard === null || guard.today.length === 0 ? (
                <p className="text-xs text-muted-foreground">今天还没有提交、上传或导航记录。</p>
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1.5 text-left font-medium">站点</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">提交</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">上传</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">导航</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">上次提交</th>
                      </tr>
                    </thead>
                    <tbody>
                      {guard.today.map((site) => (
                        <tr
                          key={site.host}
                          className={cn(
                            "border-t",
                            site.host === guard.currentHost && "bg-accent/40",
                          )}
                        >
                          <td className="max-w-40 truncate px-2.5 py-1.5" title={site.host}>
                            {site.host}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">
                            {site.submissions}/{guard.rules.dailyLimitPerSite}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">
                            {site.uploads}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">
                            {guard.rules.navigateDailyLimit === 0
                              ? site.navigations
                              : `${site.navigations}/${guard.rules.navigateDailyLimit}`}
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                            {site.lastSubmitAt === null ? "—" : formatTime(site.lastSubmitAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-xs leading-relaxed">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <CircleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              风险与边界（请阅读）
            </div>
            <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
              <li>
                自动化操作招聘平台账号<strong className="text-foreground">可能触发风控甚至封号</strong>
                ：请把提交量压在限速之内，重要账号的关键操作建议全程在场审批。
              </li>
              <li>
                网页登录态与浏览数据由 EGO LITE 自己的浏览器资料管理，GoodJob 不读取、不迁移也不清空。
              </li>
              <li>
                命令白名单不含 cookies / 存储 / eval / 网络劫持等能力；每一步的完整命令都会记入审计日志，
                其中不含页面正文。
              </li>
              <li>
                投递平台适配模板没有界面编辑器，需要调整时直接编辑这个文件；Agent 在投递前会读取它：
                <code className="block break-all rounded bg-muted px-1 py-0.5">{settings.playbooksPath}</code>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

/** 正整数；空串或打字中途的乱码一律返回 null（那就先不落盘）。 */
function parseWholeNumber(raw: string): number | null {
  const text = raw.trim();
  if (text === "" || !/^\d+$/.test(text)) return null;
  return Number(text);
}

/** `HH:MM`（24 小时）。本地先校验，避免把明显写错的值发到 main 再抛错。 */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function formFrom(settings: BrowserAgentSettings): AgentForm {
  const [start, end] = splitWindow(settings.guard.rules.sendWindows[0] ?? "09:00-21:00");
  return {
    enabled: settings.enabled,
    autoApprove: settings.autoApprove,
    autoApproveBrowser: settings.autoApproveBrowser,
    dailyLimit: String(settings.guard.rules.dailyLimitPerSite),
    intervalSeconds: String(settings.guard.rules.minIntervalSeconds),
    windowEnabled: settings.guard.rules.windowEnabled,
    windowStart: start,
    windowEnd: end,
    navigateLimit: String(settings.guard.rules.navigateDailyLimit),
  };
}

function splitWindow(text: string): [string, string] {
  const [start = "09:00", end = "21:00"] = text.split("-");
  return [start, end];
}

/**
 * main 回填：只替换「用户在这次保存之后没再改过」的字段，正在打字的那一项保持原样。
 * 返回 null 表示没有任何字段需要回填。
 */
function reconcile(current: AgentForm, sent: AgentSnapshot, fresh: AgentForm): AgentForm | null {
  const next: AgentForm = { ...current };
  let changed = false;
  /** 文本型字段（数字框与时段框）；布尔开关单独处理。 */
  type TextKey =
    | "dailyLimit"
    | "intervalSeconds"
    | "navigateLimit"
    | "windowStart"
    | "windowEnd";
  /** 用户没动过：当前值仍是这次发出去的那份（数字转回字符串再比）。 */
  const apply = (key: TextKey, sentValue: string): void => {
    if (current[key] !== sentValue) return;
    if (current[key] === fresh[key]) return;
    next[key] = fresh[key];
    changed = true;
  };

  apply("dailyLimit", String(sent.dailyLimit));
  apply("intervalSeconds", String(sent.intervalSeconds));
  apply("navigateLimit", String(sent.navigateLimit));
  apply("windowStart", sent.windowStart);
  apply("windowEnd", sent.windowEnd);

  if (current.windowEnabled === sent.windowEnabled && current.windowEnabled !== fresh.windowEnabled) {
    next.windowEnabled = fresh.windowEnabled;
    changed = true;
  }
  if (
    current.autoApproveBrowser === sent.autoApproveBrowser &&
    current.autoApproveBrowser !== fresh.autoApproveBrowser
  ) {
    next.autoApproveBrowser = fresh.autoApproveBrowser;
    changed = true;
  }
  return changed ? next : null;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
