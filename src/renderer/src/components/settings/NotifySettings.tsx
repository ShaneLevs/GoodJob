import { useCallback, useEffect, useRef, useState } from "react";

import { CircleAlert, CircleCheck, LoaderCircle, Send, WandSparkles } from "lucide-react";

import {
  emailDomain,
  isValidEmailAddress,
  mailServerPreset,
  type MailServerPreset,
} from "@shared/types";
import type {
  DigestKind,
  DigestSchedule,
  NotificationDraft,
  NotificationSettings,
  NotifyTestKind,
  NotifyTestResult,
} from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { autofillServers, serverDraftFrom, serverDraftFromStored, type ServerDraft } from "@/lib/notify-mail";
import { cn } from "@/lib/utils";

import { useAutoSave } from "./use-autosave";

/** 发信邮箱：账户与密码只填一次，SMTP 发信 / IMAP 收信共用。 */
interface MailboxDraft {
  user: string;
  password?: string | null;
  hasPassword: boolean;
}

/** 表单快照：一次改动把整份表单排进自动保存队列（旧快照自动作废）。 */
interface NotifySnapshot {
  recipient: string;
  fromAddress: string;
  mailbox: MailboxDraft;
  smtp: ServerDraft;
  imap: ServerDraft;
  daily: DigestSchedule;
  weekly: DigestSchedule;
}

/** 输错过的字段：失焦之后才把格式提示放出来，别在打字中途报红。 */
interface TouchedFields {
  recipient: boolean;
  account: boolean;
}

/** 打开表单时的值：判断「格式错误是这次新写的，还是历史配置本来就有的」。 */
interface EmailBaseline {
  recipient: string;
  account: string;
}

/**
 * 通知设置（P3 M3）：发信邮箱（SMTP / IMAP 共用账户）+ 接收邮箱 + 日报 / 周报调度。
 * 密码与模型 API Key 同一纪律：不回显（只显示有没有已存），留空即保持原值。
 *
 * 没有「保存」按钮：改动停手 400ms 自动落盘（`useAutoSave`），右上角只读状态。
 * 「测试连接」「立即生成」仍是显式动作，不随改动触发。
 *
 * 邮箱地址先过格式校验；格式不对时不落盘，也不清空已经填好的内容。发信邮箱
 * 通过校验后，@ 后面的域名会带出常见服务商的 SMTP / IMAP 地址与端口——只填
 * 用户没手动改过的端点，手填过的地址不会被覆盖。
 */
export function NotifySettings() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [form, setForm] = useState<NotifySnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [touched, setTouched] = useState<TouchedFields>({ recipient: false, account: false });
  /** 打开时的邮箱值：和它一样的非法值来自历史配置，不拦保存。 */
  const [baseline, setBaseline] = useState<EmailBaseline | null>(null);

  const [testing, setTesting] = useState<NotifyTestKind | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<NotifyTestKind, NotifyTestResult>>>({});
  const [digestBusy, setDigestBusy] = useState<DigestKind | null>(null);
  const [digestNotice, setDigestNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);

  // 保存回调里要读「当前表单」，但回调本身不稳定：统一走 ref。
  const formRef = useRef<NotifySnapshot | null>(null);
  formRef.current = form;

  useEffect(() => {
    let alive = true;
    void window.goodjob.notify
      .get()
      .then((next) => {
        if (!alive) return;
        setSettings(next);
        setForm(fromSettings(next));
        setBaseline({
          recipient: next.recipient.trim(),
          account: (next.smtp.user || next.imap.user).trim(),
        });
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = useCallback(async (snapshot: NotifySnapshot): Promise<void> => {
    const next = await window.goodjob.notify.save(toDraftRequest(snapshot));
    setSettings(next);

    // 主进程会做清洗（去空格、端口/时刻校验、密文结算）。只有用户在这期间没再
    // 动过表单时才把结果回填，否则会把正在输入的框打断 —— 下次保存再收口。
    const current = formRef.current;
    if (current === null || fingerprint(current) !== fingerprint(snapshot)) return;
    const settled = fromSettings(next);
    formRef.current = settled;
    setForm(settled);
  }, []);

  const autosave = useAutoSave(save);

  /**
   * 改表单并排队保存。邮箱格式不对时只改显示不落盘：错误值不该写进配置，用户
   * 已经填好的内容也一个都不清。端口没填好（空 / 越界）同理——main 会直接抛
   * 「端口不合法」，没必要为打字中途的临时值弹一次错误。
   */
  const update = (apply: (prev: NotifySnapshot) => NotifySnapshot): void => {
    const prev = formRef.current;
    if (prev === null) return;
    const next = apply(prev);
    formRef.current = next;
    setForm(next);
    if (blockingEmailError(next, baseline) !== null) return;
    if (!isPortDraftValid(next.smtp.port) || !isPortDraftValid(next.imap.port)) return;
    autosave.schedule(next);
  };

  if (loadError !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">通知</h1>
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
        <h1 className="text-lg font-semibold tracking-tight">通知</h1>
        <p className="mt-1 text-sm text-muted-foreground">正在读取通知配置…</p>
      </div>
    );
  }

  const { mailbox, smtp, imap, daily, weekly } = form;

  const accountEmail = mailbox.user.trim();
  const accountDomain = emailDomain(accountEmail);
  const preset = mailServerPreset(accountEmail);
  const accountFormatError = accountError(form, baseline);
  const recipientFormatError = recipientError(form, baseline);
  const blocked = blockingEmailError(form, baseline);
  /** 格式错误只在失焦之后才亮红：打字中途报红只会打断人。 */
  const visibleError =
    (touched.account && accountFormatError !== null) ||
    (touched.recipient && recipientFormatError !== null);

  const test = async (kind: NotifyTestKind): Promise<void> => {
    if (accountFormatError !== null) {
      setTouched((prev) => ({ ...prev, account: true }));
      return;
    }
    const account = toAccountDraft(kind === "smtp" ? smtp : imap, mailbox);
    setTesting(kind);
    setTestResults((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const result = await window.goodjob.notify.test({ kind, account });
      setTestResults((prev) => ({ ...prev, [kind]: result }));
    } catch (cause) {
      setTestResults((prev) => ({
        ...prev,
        [kind]: { ok: false, message: cause instanceof Error ? cause.message : String(cause) },
      }));
    } finally {
      setTesting(null);
    }
  };

  const runDigest = async (kind: DigestKind): Promise<void> => {
    if (blocked !== null) {
      setTouched({ recipient: true, account: true });
      return;
    }
    setDigestBusy(kind);
    setDigestNotice(null);
    try {
      const result = await window.goodjob.notify.runDigest(kind);
      setDigestNotice({ tone: result.ok ? "ok" : "error", message: result.message });
    } catch (cause) {
      setDigestNotice({
        tone: "error",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setDigestBusy(null);
    }
  };

  /** 显式「按域名填写」：连手填过的端点也一起换成预设值。 */
  const applyPreset = (): void => {
    if (preset === null) return;
    update((prev) => ({
      ...prev,
      smtp: serverDraftFrom(preset.smtp),
      imap: serverDraftFrom(preset.imap),
    }));
  };

  /** 改发信账户：先写值，再按域名带出两端服务器（手填过的不覆盖）。 */
  const changeAccount = (value: string): void => {
    update((prev) => {
      const mailbox = { ...prev.mailbox, user: value };
      const servers = autofillServers({ smtp: prev.smtp, imap: prev.imap }, value);
      return { ...prev, mailbox, ...servers };
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-baseline gap-2 px-6 pt-6 pb-4">
        <h1 className="text-lg font-semibold tracking-tight">通知</h1>
        <span
          className={cn(
            "ml-auto text-[11px]",
            visibleError ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {visibleError
            ? "邮箱格式不对，未保存"
            : blocked !== null
              ? "未保存"
              : autosave.state === "saving" || autosave.state === "pending"
                ? "保存中…"
                : autosave.state === "error"
                  ? "未保存"
                  : "已自动保存"}
        </span>
      </div>

      {autosave.error !== null && (
        <NoticeBar tone="error" message={autosave.error} className="mx-6 mb-3" />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto border-t p-6">
        <div className="flex flex-col gap-6">
          <p className="text-xs leading-relaxed text-muted-foreground">
            这里配两个邮箱：<strong className="font-medium text-foreground">发信邮箱</strong>
            （通知从它发出，你的确认回信也回到它）和
            <strong className="font-medium text-foreground">接收邮箱</strong>
            （你自己收信、回信的那个）。邮件只发给你，不替你对外发求职邮件。
            密码经钥匙串加密后只存在本机，渲染层拿不到明文；留空表示保持已存密码。
          </p>


          <section className="flex flex-col gap-1.5">
            <Label htmlFor="notify-recipient" className="text-xs text-muted-foreground">
              接收邮箱
            </Label>
            <Input
              id="notify-recipient"
              type="email"
              spellCheck={false}
              value={form.recipient}
              placeholder="you@example.com"
              aria-invalid={touched.recipient && recipientFormatError !== null}
              aria-describedby={
                touched.recipient && recipientFormatError !== null ? "notify-recipient-hint" : undefined
              }
              onChange={(event) =>
                update((prev) => ({ ...prev, recipient: event.target.value }))
              }
              onBlur={() => setTouched((prev) => ({ ...prev, recipient: true }))}
            />
            {touched.recipient && recipientFormatError !== null ? (
              <p id="notify-recipient-hint" className="text-xs leading-relaxed text-destructive">
                {recipientFormatError}
              </p>
            ) : (
              <p className="text-xs leading-relaxed text-muted-foreground">
                通知、日报 / 周报、确认邮件都发到这里。确认时直接回复那封邮件即可，回信会到达下面的发信邮箱，由 IMAP 收取。留空时发到已配置的账户。
              </p>
            )}
          </section>

          <section className="flex flex-col gap-1.5">
            <Label htmlFor="notify-from" className="text-xs text-muted-foreground">
              发件人（可选，留空时用发信账户）
            </Label>
            <Input
              id="notify-from"
              type="text"
              spellCheck={false}
              value={form.fromAddress}
              placeholder="GoodJob"
              onChange={(event) =>
                update((prev) => ({ ...prev, fromAddress: event.target.value }))
              }
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              填显示名（如 GoodJob）或完整邮箱地址。纯显示名会自动拼上发信账户，收件人看到的是「GoodJob &lt;你的邮箱&gt;」。
            </p>
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label className="text-sm font-medium">发信邮箱</Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  通知、报告与确认邮件从这里发出；你的确认回信也回到这个邮箱。账户与密码只填一次，SMTP 与 IMAP 共用。
                </p>
              </div>
              {!settings.canStorePassword && (
                <Badge variant="secondary" className="shrink-0 text-[10px]">
                  钥匙串不可用，无法保存密码
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notify-account" className="text-xs text-muted-foreground">
                  账户
                </Label>
                <Input
                  id="notify-account"
                  type="email"
                  spellCheck={false}
                  value={mailbox.user}
                  placeholder="me@example.com"
                  aria-invalid={touched.account && accountFormatError !== null}
                  aria-describedby={
                    touched.account && accountFormatError !== null ? "notify-account-hint" : undefined
                  }
                  onChange={(event) => changeAccount(event.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, account: true }))}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notify-password" className="text-xs text-muted-foreground">
                  密码 / 授权码
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="notify-password"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!settings.canStorePassword}
                    value={mailbox.password ?? ""}
                    placeholder={
                      mailbox.password === null
                        ? "已清除，自动保存后删除"
                        : mailbox.password !== undefined
                          ? "输入新密码"
                          : mailbox.hasPassword
                            ? "已保存，留空则不修改"
                            : "密码或服务商授权码"
                    }
                    onChange={(event) =>
                      update((prev) => ({
                        ...prev,
                        mailbox: {
                          ...prev.mailbox,
                          password: event.target.value === "" ? undefined : event.target.value,
                        },
                      }))
                    }
                  />
                  {mailbox.hasPassword && mailbox.password === undefined && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        update((prev) => ({
                          ...prev,
                          mailbox: { ...prev.mailbox, password: null },
                        }))
                      }
                    >
                      清除
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {accountFormatError !== null && touched.account ? (
              <p id="notify-account-hint" className="text-xs leading-relaxed text-destructive">
                {accountFormatError}
              </p>
            ) : (
              <ServerPresetHint
                preset={preset}
                domain={accountDomain}
                smtp={smtp}
                imap={imap}
                onApply={applyPreset}
              />
            )}

            <div className="flex flex-col gap-4 border-t pt-4">
              <ServerFields
                kind="smtp"
                label="SMTP"
                hint="发信：465 用直连 TLS，587 用 STARTTLS。"
                hostPlaceholder="smtp.example.com"
                draft={smtp}
                preset={preset}
                testResult={testResults.smtp}
                testing={testing === "smtp"}
                onChange={(apply) => update((prev) => ({ ...prev, smtp: apply(prev.smtp) }))}
                onTest={() => void test("smtp")}
              />
              <ServerFields
                kind="imap"
                label="IMAP"
                hint="收你的确认回信：993 用直连 TLS。各家 IDLE 行为不一，建议先点「测试连接」。"
                hostPlaceholder="imap.example.com"
                draft={imap}
                preset={preset}
                testResult={testResults.imap}
                testing={testing === "imap"}
                onChange={(apply) => update((prev) => ({ ...prev, imap: apply(prev.imap) }))}
                onTest={() => void test("imap")}
              />
            </div>
          </section>

          <section className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <Label className="text-sm font-medium">每日汇总（日报）</Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  到点发起一次 Agent 运行，汇总岗位 / 投递 / 公司数据发到你邮箱；没有记录会如实说。
                </p>
              </div>
              <Switch
                checked={daily.enabled}
                aria-label="启用日报"
                onCheckedChange={(checked) =>
                  update((prev) => ({ ...prev, daily: { ...prev.daily, enabled: checked } }))
                }
              />
            </div>
            {daily.enabled && (
              <div className="flex items-center gap-2">
                <Label htmlFor="daily-time" className="text-xs text-muted-foreground">
                  发送时刻
                </Label>
                <Input
                  id="daily-time"
                  type="time"
                  value={daily.time}
                  className="w-28"
                  onChange={(event) =>
                    update((prev) => ({
                      ...prev,
                      daily: { ...prev.daily, time: event.target.value || prev.daily.time },
                    }))
                  }
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={digestBusy !== null}
                  onClick={() => void runDigest("daily")}
                >
                  {digestBusy === "daily" ? <LoaderCircle className="animate-spin" /> : <Send />}
                  立即生成
                </Button>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <Label className="text-sm font-medium">每周汇总（周报）</Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  选定星期与时刻，每周发一次这一周的进展汇总。
                </p>
              </div>
              <Switch
                checked={weekly.enabled}
                aria-label="启用周报"
                onCheckedChange={(checked) =>
                  update((prev) => ({ ...prev, weekly: { ...prev.weekly, enabled: checked } }))
                }
              />
            </div>
            {weekly.enabled && (
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="weekly-time" className="text-xs text-muted-foreground">
                  发送时刻
                </Label>
                <Input
                  id="weekly-time"
                  type="time"
                  value={weekly.time}
                  className="w-28"
                  onChange={(event) =>
                    update((prev) => ({
                      ...prev,
                      weekly: { ...prev.weekly, time: event.target.value || prev.weekly.time },
                    }))
                  }
                />
                <Select
                  value={String(weekly.weekday ?? 1)}
                  onValueChange={(value) =>
                    update((prev) => ({
                      ...prev,
                      weekly: { ...prev.weekly, weekday: Number(value) },
                    }))
                  }
                >
                  <SelectTrigger className="w-32" aria-label="周报发送日">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEEKDAYS.map((day) => (
                      <SelectItem key={day.value} value={String(day.value)}>
                        {day.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={digestBusy !== null}
                  onClick={() => void runDigest("weekly")}
                >
                  {digestBusy === "weekly" ? <LoaderCircle className="animate-spin" /> : <Send />}
                  立即生成
                </Button>
              </div>
            )}
          </section>

          {digestNotice !== null && (
            <NoticeBar tone={digestNotice.tone} message={digestNotice.message} />
          )}
        </div>
      </div>
    </div>
  );
}

const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: "每周一" },
  { value: 2, label: "每周二" },
  { value: 3, label: "每周三" },
  { value: 4, label: "每周四" },
  { value: 5, label: "每周五" },
  { value: 6, label: "每周六" },
  { value: 0, label: "每周日" },
];

/** 主进程回传的配置 → 表单快照（密码不回显，刚存的也不会再显示）。 */
function fromSettings(settings: NotificationSettings): NotifySnapshot {
  // 账户与密码共用：优先 SMTP，旧配置只填了 IMAP 时也能读出来。
  const user = settings.smtp.user || settings.imap.user;
  const preset = mailServerPreset(user);
  return {
    recipient: settings.recipient,
    fromAddress: settings.fromAddress,
    mailbox: {
      user,
      password: undefined,
      hasPassword: settings.smtp.hasPassword || settings.imap.hasPassword,
    },
    smtp: serverDraftFromStored(settings.smtp, preset?.smtp ?? null),
    imap: serverDraftFromStored(settings.imap, preset?.imap ?? null),
    daily: settings.digest.daily,
    weekly: settings.digest.weekly,
  };
}

function toAccountDraft(server: ServerDraft, mailbox: MailboxDraft) {
  const port = Number(server.port);
  return {
    host: server.host.trim(),
    port: Number.isInteger(port) && port > 0 ? port : 0,
    secure: server.secure,
    user: mailbox.user.trim(),
    password: mailbox.password,
  };
}

function toDraftRequest(snapshot: NotifySnapshot): NotificationDraft {
  return {
    recipient: snapshot.recipient,
    fromAddress: snapshot.fromAddress,
    smtp: toAccountDraft(snapshot.smtp, snapshot.mailbox),
    imap: toAccountDraft(snapshot.imap, snapshot.mailbox),
    digest: {
      daily: dailyDigestPatch(snapshot.daily),
      weekly: weeklyDigestPatch(snapshot.weekly),
    },
  };
}

/** 保存载荷里 digest 的清洗：空时刻用回原值，交给 main 做格式校验。 */
function dailyDigestPatch(daily: DigestSchedule) {
  return { enabled: daily.enabled, time: daily.time };
}

function weeklyDigestPatch(weekly: DigestSchedule) {
  return { enabled: weekly.enabled, time: weekly.time, weekday: weekly.weekday ?? 1 };
}

/** 端口框能不能落盘：空着 / 越界时先不打扰 main。 */
function isPortDraftValid(raw: string): boolean {
  const text = raw.trim();
  if (text === "" || !/^\d+$/.test(text)) return false;
  const port = Number(text);
  return port >= 1 && port <= 65535;
}

/**
 * 接收邮箱的格式提示；空着不算错（发送时回退到账户），打开时就有的历史值也不算。
 */
function recipientError(snapshot: NotifySnapshot, baseline: EmailBaseline | null): string | null {
  return emailError(
    snapshot.recipient,
    baseline?.recipient ?? "",
    "接收邮箱",
    "you@example.com",
  );
}

/** 发信账户的格式提示；空着不算错（可以先配 SMTP 再补账户）。 */
function accountError(snapshot: NotifySnapshot, baseline: EmailBaseline | null): string | null {
  return emailError(
    snapshot.mailbox.user,
    baseline?.account ?? "",
    "发信邮箱",
    "me@example.com",
  );
}

/**
 * 一个邮箱字段的格式提示。
 *
 * 空值放行；和打开表单时一样的值放行——历史配置里可能存着手填的非标准地址，
 * 不该因为改别的字段就整张表单都存不了。用户改成了另一个非法值时才算错。
 */
function emailError(value: string, baseline: string, label: string, example: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === baseline) return null;
  if (isValidEmailAddress(trimmed)) return null;
  return `${label}格式不对：应形如 ${example}（不能有空格，@ 后面要带域名）。`;
}

/** 有它就先不落盘：错误值不该写进配置。 */
function blockingEmailError(
  snapshot: NotifySnapshot,
  baseline: EmailBaseline | null,
): string | null {
  return recipientError(snapshot, baseline) ?? accountError(snapshot, baseline);
}

/** 快照的稳定指纹：用来判断「保存期间用户有没有继续改」。 */
function fingerprint(snapshot: NotifySnapshot): string {
  const server = (draft: ServerDraft): string =>
    [draft.host, draft.port, draft.secure ? "1" : "0"].join("\u0000");
  return JSON.stringify([
    snapshot.recipient,
    snapshot.fromAddress,
    snapshot.mailbox.user,
    snapshot.mailbox.password ?? "k",
    snapshot.mailbox.hasPassword ? "1" : "0",
    server(snapshot.smtp),
    server(snapshot.imap),
    snapshot.daily.enabled,
    snapshot.daily.time,
    snapshot.weekly.enabled,
    snapshot.weekly.time,
    snapshot.weekly.weekday ?? 1,
  ]);
}

/**
 * 发信账户下面那行说明：识别到了哪个服务商 / 两端的值是不是自动填的 /
 * 没有预设时提醒手填。绝不声称填了实际没填的东西。
 */
function ServerPresetHint({
  preset,
  domain,
  smtp,
  imap,
  onApply,
}: {
  preset: MailServerPreset | null;
  domain: string | null;
  smtp: ServerDraft;
  imap: ServerDraft;
  onApply: () => void;
}) {
  if (preset === null) {
    if (domain === null) return null;
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        没有 {domain} 的内置服务器地址，请手动填写下面的 SMTP / IMAP 服务器；格式不对会挡住保存。
      </p>
    );
  }
  const smtpMatches = smtp.host === preset.smtp.host;
  const imapMatches = imap.host === preset.imap.host;
  const allMatched = smtpMatches && imapMatches;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-relaxed text-muted-foreground">
      <span>
        识别为 <strong className="font-medium text-foreground">{preset.label}</strong>（{domain}）：
        {allMatched
          ? "服务器地址已按域名填好，端口与加密方式一并给出。"
          : "已填的服务器与它不符——改过的不再自动覆盖，可点右侧换回预设。"}
      </span>
      {!allMatched && (
        <Button type="button" variant="outline" size="sm" onClick={onApply}>
          <WandSparkles />
          按域名填写
        </Button>
      )}
    </div>
  );
}

function ServerFields({
  kind,
  label,
  hint,
  hostPlaceholder,
  draft,
  preset,
  testResult,
  testing,
  onChange,
  onTest,
}: {
  kind: NotifyTestKind;
  label: string;
  hint: string;
  /** 服务器输入框的示例域名：SMTP 给 smtp、IMAP 给 imap，避免误导。 */
  hostPlaceholder: string;
  draft: ServerDraft;
  /** 发信邮箱域名对应的预设；没有预设 / 邮箱不合法时为 null。 */
  preset: MailServerPreset | null;
  testResult?: NotifyTestResult;
  testing: boolean;
  onChange: (apply: (draft: ServerDraft) => ServerDraft) => void;
  onTest: () => void;
}) {
  const expected = preset === null ? null : kind === "smtp" ? preset.smtp : preset.imap;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <Label className="text-sm font-medium">{label} 服务器</Label>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</p>
        </div>
        <Button variant="outline" size="sm" disabled={testing} onClick={onTest}>
          {testing ? <LoaderCircle className="animate-spin" /> : null}
          测试连接
        </Button>
      </div>
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`notify-${kind}-host`} className="text-xs text-muted-foreground">
            服务器
          </Label>
          <Input
            id={`notify-${kind}-host`}
            spellCheck={false}
            value={draft.host}
            placeholder={hostPlaceholder}
            onChange={(event) =>
              // 手改服务器地址：这个字段之后不再被域名预设覆盖。
              onChange((prev) => ({
                ...prev,
                host: event.target.value,
                manual: { ...prev.manual, host: true },
              }))
            }
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`notify-${kind}-port`} className="text-xs text-muted-foreground">
            端口
          </Label>
          <Input
            id={`notify-${kind}-port`}
            inputMode="numeric"
            value={draft.port}
            onChange={(event) =>
              onChange((prev) => ({
                ...prev,
                port: event.target.value,
                manual: { ...prev.manual, port: true },
              }))
            }
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <Switch
          size="sm"
          checked={draft.secure}
          onCheckedChange={(checked) =>
            onChange((prev) => ({
              ...prev,
              secure: checked,
              manual: { ...prev.manual, secure: true },
            }))
          }
        />
        直连 TLS（465 / 993 勾选；587 等 STARTTLS 取消勾选）
      </label>
      {expected !== null && draft.host !== expected.host && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {preset?.label} 的 {label} 是 {expected.host} · {expected.port}（
          {expected.secure ? "直连 TLS" : "STARTTLS"}），点上面「按域名填写」可换成它。
        </p>
      )}
      {testResult !== undefined && (
        <NoticeBar tone={testResult.ok ? "ok" : "error"} message={testResult.message} />
      )}
    </div>
  );
}

function NoticeBar({
  tone,
  message,
  className,
}: {
  tone: "ok" | "error";
  message: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
        tone === "ok"
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "border-destructive/30 bg-destructive/10 text-destructive",
        className,
      )}
    >
      {tone === "ok" ? (
        <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
      ) : (
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
      )}
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}
