import { emailDomain, mailServerPreset, type MailServerEndpoint } from "@shared/types";

/**
 * 发信邮箱的服务器端点（表单态）：域名预设与手填共用一张形状。
 *
 * `manual` 是纯界面状态，不落盘：用户手改过的字段（服务器 / 端口 / TLS）不再被
 * 域名预设覆盖，没改过的字段继续跟着发信邮箱走，换域名时自动更新。
 */
export interface ServerDraft {
  host: string;
  port: string;
  secure: boolean;
  manual: {
    host: boolean;
    port: boolean;
    secure: boolean;
  };
}

/** SMTP + IMAP 一对端点，一起随发信邮箱变化。 */
export interface ServerPair {
  smtp: ServerDraft;
  imap: ServerDraft;
}

const ALL_AUTO: ServerDraft["manual"] = { host: false, port: false, secure: false };

/** 预设端点 → 表单态（端口转字符串，三个字段都算自动）。 */
export function serverDraftFrom(endpoint: MailServerEndpoint): ServerDraft {
  return {
    host: endpoint.host,
    port: String(endpoint.port),
    secure: endpoint.secure,
    manual: ALL_AUTO,
  };
}

/**
 * 磁盘上的端点 → 表单态。
 *
 * 与预设一致（或还空着）的字段算自动，之后会跟着域名更新；与预设不同的字段算
 * 手填，换域名不覆盖。没有预设时，已经填了地址的服务器算手填——不然从「无映射
 * 域名」切到另一个「无映射域名」会把用户手写的地址清掉。
 */
export function serverDraftFromStored(
  account: { host: string; port: number; secure: boolean },
  expected: MailServerEndpoint | null,
): ServerDraft {
  const host = account.host.trim();
  const knownHost = expected !== null && host.toLowerCase() === expected.host;
  return {
    host: account.host,
    port: String(account.port),
    secure: account.secure,
    manual: {
      host: host !== "" && !knownHost,
      port: expected !== null && String(account.port) !== String(expected.port),
      secure: expected !== null && account.secure !== expected.secure,
    },
  };
}

/**
 * 发信邮箱变了：域名有预设时，把「没手改过」的字段换成新预设（切换已知域名会
 * 更新到新地址）；域名合法但不在表里时清掉自动填过的服务器地址、端口回默认，
 * 让用户手填而不是沿用上一家的服务器；邮箱还没写成完整地址时原样不动。
 */
export function autofillServers(pair: ServerPair, account: string): ServerPair {
  const preset = mailServerPreset(account);
  if (preset !== null) {
    return {
      smtp: mergePreset(pair.smtp, preset.smtp),
      imap: mergePreset(pair.imap, preset.imap),
    };
  }
  if (!shouldClear(emailDomain(account))) return pair;
  return {
    smtp: clearedAutoServer(pair.smtp, 465),
    imap: clearedAutoServer(pair.imap, 993),
  };
}

/**
 * 域名不在映射表里时要不要清掉自动填过的地址。
 *
 * 打字过程中会短暂出现 `user@qq.c` 这种半截域名：顶级标签只有一位，明显还没写完，
 * 先不动服务器框，免得每敲一个字就闪一次「地址被清空」。只要求两个字符以上。
 */
function shouldClear(domain: string | null): boolean {
  if (domain === null) return false;
  const labels = domain.split(".");
  const topLevel = labels[labels.length - 1] ?? "";
  return topLevel.length >= 2;
}

/** 预设值只填没手改过的字段：手填的地址、端口、TLS 选择都留着。 */
function mergePreset(draft: ServerDraft, endpoint: MailServerEndpoint): ServerDraft {
  return {
    host: draft.manual.host ? draft.host : endpoint.host,
    port: draft.manual.port ? draft.port : String(endpoint.port),
    secure: draft.manual.secure ? draft.secure : endpoint.secure,
    manual: draft.manual,
  };
}

/** 自动填过的端点回到空白 + 默认端口；手填过的字段原样保留。 */
function clearedAutoServer(draft: ServerDraft, defaultPort: number): ServerDraft {
  return {
    host: draft.manual.host ? draft.host : "",
    port: draft.manual.port ? draft.port : String(defaultPort),
    secure: draft.manual.secure ? draft.secure : true,
    manual: draft.manual,
  };
}
