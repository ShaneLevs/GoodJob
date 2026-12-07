/*
 * —— 通知发信邮箱的服务商预设 ——
 *
 * 发信邮箱的 @ 后面就是域名，SMTP / IMAP 服务器地址由服务商固定，不需要用户手填。
 * 这里维护一张「域名 → 服务器」的映射表（公开邮箱服务商），主进程与渲染层共用：
 *
 * - 渲染层用它做域名校验后的自动填充与「按域名填写」按钮；
 * - 只覆盖常见公开邮箱服务商。企业邮箱 / 自有域名各不相同（同一套 Exchange、
 *   腾讯企业邮也能接任意域名），没有映射就保持为空、让用户手填，不乱猜。
 */

/** 一个服务器端点：域名、端口与是否直连 TLS（465 / 993 = true，587 等 = false）。 */
export interface MailServerEndpoint {
  host: string;
  port: number;
  secure: boolean;
}

/** 一个服务商给出的 SMTP / IMAP 端点。 */
export interface MailServerPreset {
  /** 给人看的服务商名，用于界面提示。 */
  label: string;
  smtp: MailServerEndpoint;
  imap: MailServerEndpoint;
}

/** 映射表的一行：一个服务商、它名下的域名，以及两端服务器。 */
interface MailServerRule extends MailServerPreset {
  domains: string[];
}

/**
 * 常见公开邮箱服务商。加新服务商只加一行，域名一律小写、不带 @。
 *
 * 端口取值与各家客户端文档一致：能直连 TLS 就用 465 / 993；只支持 STARTTLS
 * 的（Outlook 的 SMTP、iCloud、GMX）用 587 + secure: false。
 */
const MAIL_SERVER_RULES: MailServerRule[] = [
  {
    label: "QQ 邮箱",
    domains: ["qq.com", "vip.qq.com", "foxmail.com"],
    smtp: { host: "smtp.qq.com", port: 465, secure: true },
    imap: { host: "imap.qq.com", port: 993, secure: true },
  },
  {
    label: "网易 163 邮箱",
    domains: ["163.com"],
    smtp: { host: "smtp.163.com", port: 465, secure: true },
    imap: { host: "imap.163.com", port: 993, secure: true },
  },
  {
    label: "网易 126 邮箱",
    domains: ["126.com"],
    smtp: { host: "smtp.126.com", port: 465, secure: true },
    imap: { host: "imap.126.com", port: 993, secure: true },
  },
  {
    label: "网易 yeah 邮箱",
    domains: ["yeah.net"],
    smtp: { host: "smtp.yeah.net", port: 465, secure: true },
    imap: { host: "imap.yeah.net", port: 993, secure: true },
  },
  {
    label: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    smtp: { host: "smtp.gmail.com", port: 465, secure: true },
    imap: { host: "imap.gmail.com", port: 993, secure: true },
  },
  {
    label: "Outlook / Hotmail",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    smtp: { host: "smtp-mail.outlook.com", port: 587, secure: false },
    imap: { host: "outlook.office365.com", port: 993, secure: true },
  },
  {
    label: "iCloud 邮箱",
    domains: ["icloud.com", "me.com", "mac.com"],
    smtp: { host: "smtp.mail.me.com", port: 587, secure: false },
    imap: { host: "imap.mail.me.com", port: 993, secure: true },
  },
  {
    label: "Yahoo 邮箱",
    domains: ["yahoo.com", "ymail.com"],
    smtp: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
    imap: { host: "imap.mail.yahoo.com", port: 993, secure: true },
  },
  {
    label: "新浪邮箱",
    domains: ["sina.com", "sina.cn", "vip.sina.com"],
    smtp: { host: "smtp.sina.com", port: 465, secure: true },
    imap: { host: "imap.sina.com", port: 993, secure: true },
  },
  {
    label: "搜狐邮箱",
    domains: ["sohu.com"],
    smtp: { host: "smtp.sohu.com", port: 465, secure: true },
    imap: { host: "imap.sohu.com", port: 993, secure: true },
  },
  {
    label: "中国移动 139 邮箱",
    domains: ["139.com"],
    smtp: { host: "smtp.139.com", port: 465, secure: true },
    imap: { host: "imap.139.com", port: 993, secure: true },
  },
  {
    label: "中国电信 189 邮箱",
    domains: ["189.cn"],
    smtp: { host: "smtp.189.cn", port: 465, secure: true },
    imap: { host: "imap.189.cn", port: 993, secure: true },
  },
  {
    label: "Zoho 邮箱",
    domains: ["zoho.com"],
    smtp: { host: "smtp.zoho.com", port: 465, secure: true },
    imap: { host: "imap.zoho.com", port: 993, secure: true },
  },
  {
    label: "Fastmail",
    domains: ["fastmail.com"],
    smtp: { host: "smtp.fastmail.com", port: 465, secure: true },
    imap: { host: "imap.fastmail.com", port: 993, secure: true },
  },
  {
    label: "GMX 邮箱",
    domains: ["gmx.com", "gmx.net"],
    smtp: { host: "smtp.gmx.com", port: 587, secure: false },
    imap: { host: "imap.gmx.com", port: 993, secure: true },
  },
];

const PRESETS_BY_DOMAIN = new Map<string, MailServerPreset>(
  MAIL_SERVER_RULES.flatMap(({ domains, label, smtp, imap }) =>
    domains.map((domain) => [domain, { label, smtp, imap }] as const),
  ),
);

/**
 * 邮箱格式校验：本地部分 + @ + 至少带一个点的域名。
 *
 * 只拦明显的半截输入（缺 @、缺域名、带空格），不追求 RFC 5322 全覆盖——
 * 真正的归属由「测试连接」验证。空串不算合法，由调用方决定空值是否允许。
 */
export function isValidEmailAddress(address: string): boolean {
  const trimmed = address.trim();
  if (trimmed === "" || trimmed.length > 254) return false;
  if (/\s/.test(trimmed)) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@")) return false;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.length > 64) return false;
  if (domain.length > 253 || !domain.includes(".")) return false;
  return domain
    .split(".")
    .every((label) => label !== "" && !label.startsWith("-") && !label.endsWith("-"));
}

/** 邮箱的域名（小写）；格式不合法时返回 null。 */
export function emailDomain(address: string): string | null {
  if (!isValidEmailAddress(address)) return null;
  const trimmed = address.trim();
  return trimmed.slice(trimmed.lastIndexOf("@") + 1).toLowerCase();
}

/** 按发信邮箱查服务商预设；域名不在表里时返回 null（不乱填）。 */
export function mailServerPreset(address: string): MailServerPreset | null {
  const domain = emailDomain(address);
  if (domain === null) return null;
  return PRESETS_BY_DOMAIN.get(domain) ?? null;
}
