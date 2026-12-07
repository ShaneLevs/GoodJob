import fs from "node:fs";

import { safeStorage } from "electron";

import { isValidEmailAddress } from "@shared/types";
import type {
  DigestKind,
  DigestSchedule,
  NotificationDraft,
  NotificationSettings,
  NotifyMailAccountDraft,
} from "@shared/types";

import { writeJsonFile, type RootPaths } from "../workspace/paths";

const VERSION = 1;

/**
 * 通知配置（P3 M3）：`~/.goodjob/notifications.json`（0600），全局一份——所有工作区
 * 共用同一个通知邮箱。密码与 models.json 的 API Key 同一纪律：
 * safeStorage 加密后落盘，明文只在 main 内存里存在，不进渲染层、不进日志。
 *
 * 这里只管配置的存取；发送 / 回信监控 / 调度在 services/notify.ts。
 */

/** 一个邮件账户在磁盘上的形态：密码是 base64 密文。 */
interface StoredMailAccount {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  /** base64 of `safeStorage.encryptStringAsync(...)`；没有为 null。 */
  passwordEncrypted: string | null;
}

interface StoredDigest {
  daily: DigestSchedule;
  weekly: DigestSchedule;
  /** 上次触发的本地日期（YYYY-MM-DD）：到点即记账，一天最多自动发一次。 */
  lastDigest: Record<DigestKind, string | null>;
}

interface StoredNotifications {
  version: number;
  /** 接收邮箱：通知 / 报告 / 确认邮件的收件地址（用户自己的邮箱）。 */
  recipient: string;
  fromAddress: string;
  smtp: StoredMailAccount;
  imap: StoredMailAccount;
  digest: StoredDigest;
}

/** main 内部用的已解密账户；password 为 null 表示没存密码（不鉴权或用户没填）。 */
export interface ResolvedMailAccount {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string | null;
}

const DEFAULT_DAILY: DigestSchedule = { enabled: false, time: "09:00" };
const DEFAULT_WEEKLY: DigestSchedule = { enabled: false, time: "09:00", weekday: 1 };

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export class NotifyStore {
  private readonly root: RootPaths;
  private doc: StoredNotifications;
  /** 延迟到保存密码时才探测，避免仅查看通知设置就请求钥匙串权限。 */
  private passwordStorageAvailable: boolean | null = null;

  constructor(root: RootPaths) {
    this.root = root;
    this.doc = this.read();
  }

  /** 连续写入串行化：并发解密遇到密钥轮换时只写一次盘。 */
  private writeChain: Promise<void> = Promise.resolve();
  private persist(): Promise<void> {
    this.writeChain = this.writeChain.then(() => {
      writeJsonFile(this.root.notifications, this.doc);
    });
    return this.writeChain;
  }

  private async checkPasswordStorage(): Promise<boolean> {
    this.passwordStorageAvailable = await safeStorage.isAsyncEncryptionAvailable();
    return this.passwordStorageAvailable;
  }

  async toPublic(): Promise<NotificationSettings> {
    return {
      recipient: this.doc.recipient,
      fromAddress: this.doc.fromAddress,
      smtp: toPublicAccount(this.doc.smtp),
      imap: toPublicAccount(this.doc.imap),
      digest: {
        daily: { ...this.doc.digest.daily },
        weekly: { ...this.doc.digest.weekly },
      },
      canStorePassword: this.passwordStorageAvailable !== false,
    };
  }

  async save(draft: NotificationDraft): Promise<NotificationSettings> {
    if (draft.recipient !== undefined) {
      // 只有「这次改成了另一个非法值」才拒绝：已经存盘的旧值原样再存一遍不拦，
      // 免得一份历史配置里的手填内容把这张表单整体锁死（改日报时刻也存不了）。
      requireEmailFormat(draft.recipient, this.doc.recipient, "接收邮箱");
      this.doc.recipient = draft.recipient.trim();
    }
    if (draft.fromAddress !== undefined) {
      this.doc.fromAddress = draft.fromAddress.trim();
    }

    // 先把两份账户的校验都跑完再落字段：SMTP 过了、IMAP 抛错时不留半份写入。
    const smtp = draft.smtp === undefined ? null : mergeAccount(this.doc.smtp, draft.smtp, "SMTP");
    const imap = draft.imap === undefined ? null : mergeAccount(this.doc.imap, draft.imap, "IMAP");

    if (smtp !== null && draft.smtp !== undefined) {
      this.doc.smtp = smtp;
      await this.encryptPassword(this.doc.smtp, draft.smtp.password);
    }
    if (imap !== null && draft.imap !== undefined) {
      this.doc.imap = imap;
      await this.encryptPassword(this.doc.imap, draft.imap.password);
    }
    if (draft.digest?.daily !== undefined) {
      this.doc.digest.daily = mergeSchedule(this.doc.digest.daily, draft.digest.daily);
    }
    if (draft.digest?.weekly !== undefined) {
      this.doc.digest.weekly = mergeSchedule(this.doc.digest.weekly, draft.digest.weekly);
    }
    await this.persist();
    return this.toPublic();
  }

  /** 已解密的 SMTP 配置；没配 host 时返回 null（对工具报「未配置」）。 */
  async resolveSmtp(): Promise<ResolvedMailAccount | null> {
    return await this.resolveAccount(this.doc.smtp);
  }

  /** 已解密的 IMAP 配置；没配 host 时返回 null。 */
  async resolveImap(): Promise<ResolvedMailAccount | null> {
    return await this.resolveAccount(this.doc.imap);
  }

  /** 用户填的接收邮箱；没填时为空串。 */
  configuredRecipient(): string {
    return this.doc.recipient;
  }

  /** 用户填的发件人（显示名或完整地址）；没填时为空串（发送时用 SMTP 账户）。 */
  configuredFrom(): string {
    return this.doc.fromAddress;
  }

  /** 「测试连接」用：表单账户 + 已存密码（password 省略时）合成一份待测配置。 */
  async resolveTestAccount(
    which: "smtp" | "imap",
    draft: NotifyMailAccountDraft,
  ): Promise<ResolvedMailAccount | null> {
    const stored = which === "smtp" ? this.doc.smtp : this.doc.imap;
    let password: string | null;
    if (draft.password === undefined) {
      password =
        stored.passwordEncrypted === null ? null : await this.decrypt(stored.passwordEncrypted);
    } else {
      password = draft.password === null || draft.password.trim() === "" ? null : draft.password.trim();
    }
    const host = (typeof draft.host === "string" ? draft.host : stored.host).trim();
    if (host === "") return null;
    return {
      host,
      port: normalizePort(draft.port, stored.port) ?? stored.port,
      secure: draft.secure !== undefined ? draft.secure === true : stored.secure,
      user: (typeof draft.user === "string" ? draft.user : stored.user).trim(),
      password,
    };
  }

  private async resolveAccount(account: StoredMailAccount): Promise<ResolvedMailAccount | null> {
    let password: string | null;
    if (account.passwordEncrypted !== null) {
      password = await this.decrypt(account.passwordEncrypted);
    } else {
      password = null;
    }
    const host = account.host.trim();
    if (host === "") return null;
    return {
      host,
      port: account.port,
      secure: account.secure,
      user: account.user,
      password,
    };
  }

  async markDigestRun(kind: DigestKind, date: string): Promise<void> {
    this.doc.digest.lastDigest[kind] = date;
    await this.persist();
  }

  digestLastRun(kind: DigestKind): string | null {
    return this.doc.digest.lastDigest[kind];
  }

  private async encryptPassword(
    account: StoredMailAccount,
    pending: string | null | undefined,
  ): Promise<void> {
    if (pending === undefined) return; // 省略 = 保持已存密码
    if (pending === null || pending.trim() === "") {
      account.passwordEncrypted = null;
      return;
    }
    if (!(await this.checkPasswordStorage())) {
      throw new Error("当前系统无法访问钥匙串，邮箱密码不会被保存。");
    }
    account.passwordEncrypted = (
      await safeStorage.encryptStringAsync(pending.trim())
    ).toString("base64");
  }

  private async decrypt(ciphertext: string): Promise<string | null> {
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(ciphertext, "base64"),
      );
      if (shouldReEncrypt) {
        const encrypted = (await safeStorage.encryptStringAsync(result)).toString("base64");
        if (this.doc.smtp.passwordEncrypted === ciphertext) {
          this.doc.smtp.passwordEncrypted = encrypted;
          await this.persist();
        } else if (this.doc.imap.passwordEncrypted === ciphertext) {
          this.doc.imap.passwordEncrypted = encrypted;
          await this.persist();
        }
      }
      return result;
    } catch {
      // 钥匙串被重置 / 换了机器：当作没存密码，由连接测试暴露问题。
      return null;
    }
  }

  private read(): StoredNotifications {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.root.notifications, "utf8"));
      return revive(raw);
    } catch {
      return freshDoc();
    }
  }
}

function freshDoc(): StoredNotifications {
  return {
    version: VERSION,
    recipient: "",
    fromAddress: "",
    smtp: emptyAccount(465),
    imap: emptyAccount(993),
    digest: {
      daily: { ...DEFAULT_DAILY },
      weekly: { ...DEFAULT_WEEKLY },
      lastDigest: { daily: null, weekly: null },
    },
  };
}

function emptyAccount(port: number): StoredMailAccount {
  return { host: "", port, secure: true, user: "", passwordEncrypted: null };
}

function toPublicAccount(account: StoredMailAccount) {
  return {
    host: account.host,
    port: account.port,
    secure: account.secure,
    user: account.user,
    hasPassword: account.passwordEncrypted !== null,
  };
}

function revive(raw: unknown): StoredNotifications {
  const doc = freshDoc();
  if (typeof raw !== "object" || raw === null) return doc;
  const record = raw as Record<string, unknown>;
  if (typeof record.recipient === "string") doc.recipient = record.recipient.trim();
  if (typeof record.fromAddress === "string") doc.fromAddress = record.fromAddress.trim();
  const smtp = readAccount(record.smtp, 465);
  if (smtp !== null) doc.smtp = smtp;
  const imap = readAccount(record.imap, 993);
  if (imap !== null) doc.imap = imap;
  if (typeof record.digest === "object" && record.digest !== null) {
    const digest = record.digest as Record<string, unknown>;
    const daily = readSchedule(digest.daily);
    if (daily !== null) doc.digest.daily = daily;
    const weekly = readSchedule(digest.weekly);
    if (weekly !== null) doc.digest.weekly = weekly;
    if (typeof digest.lastDigest === "object" && digest.lastDigest !== null) {
      const last = digest.lastDigest as Record<string, unknown>;
      if (typeof last.daily === "string") doc.digest.lastDigest.daily = last.daily;
      if (typeof last.weekly === "string") doc.digest.lastDigest.weekly = last.weekly;
    }
  }
  return doc;
}

function readAccount(input: unknown, fallbackPort: number): StoredMailAccount | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  return {
    host: typeof record.host === "string" ? record.host : "",
    port: normalizePort(record.port, fallbackPort) ?? fallbackPort,
    secure: record.secure !== false,
    user: typeof record.user === "string" ? record.user.trim() : "",
    passwordEncrypted: typeof record.passwordEncrypted === "string" ? record.passwordEncrypted : null,
  };
}

function mergeAccount(previous: StoredMailAccount, draft: NotifyMailAccountDraft, label: string): StoredMailAccount {
  const port = normalizePort(draft.port, previous.port);
  if (port === null) throw new Error(`${label}端口不合法（1–65535）：${String(draft.port)}`);
  const user = typeof draft.user === "string" ? draft.user : previous.user;
  requireEmailFormat(user, previous.user, `${label}账户`);
  return {
    host: typeof draft.host === "string" ? draft.host.trim() : previous.host,
    port,
    secure: draft.secure !== undefined ? draft.secure === true : previous.secure,
    user: user.trim(),
    passwordEncrypted: previous.passwordEncrypted,
  };
}

/**
 * 邮箱格式校验（main 侧兜底，渲染层已有同样的拦截）。
 *
 * 只拦「这次改成了一个非法的地址」：空值与「和已存值相同」都放行——历史配置里
 * 可能存着手填的非标准地址，用户改别的字段时不该被它挡住，也不该被它悄悄改掉。
 */
function requireEmailFormat(next: string, stored: string, label: string): void {
  if (next.trim() === "") return;
  if (next.trim() === stored.trim()) return;
  if (isValidEmailAddress(next)) return;
  throw new Error(`${label}格式不对（应形如 you@example.com）：${next.trim()}`);
}

function mergeSchedule(previous: DigestSchedule, patch: Partial<DigestSchedule>): DigestSchedule {
  const next: DigestSchedule = { ...previous };
  if (patch.enabled !== undefined) next.enabled = patch.enabled === true;
  if (patch.time !== undefined) {
    if (!TIME_PATTERN.test(patch.time.trim())) {
      throw new Error(`时刻格式不对（应为 HH:mm）：${patch.time}`);
    }
    next.time = patch.time.trim();
  }
  if (patch.weekday !== undefined) {
    const weekday = Math.round(patch.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw new Error(`星期不合法（0–6，0 是周日）：${String(patch.weekday)}`);
    }
    next.weekday = weekday;
  }
  return next;
}

function readSchedule(input: unknown): DigestSchedule | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  const time = typeof record.time === "string" && TIME_PATTERN.test(record.time.trim())
    ? record.time.trim()
    : null;
  if (time === null) return null;
  const schedule: DigestSchedule = { enabled: record.enabled === true, time };
  const weekday = typeof record.weekday === "number" ? Math.round(record.weekday) : null;
  if (weekday !== null && weekday >= 0 && weekday <= 6) schedule.weekday = weekday;
  return schedule;
}

function normalizePort(input: unknown, fallback: number): number | null {
  if (input === undefined || input === null || input === "") return fallback;
  const port = Math.round(Number(input));
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}
