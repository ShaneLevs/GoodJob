/**
 * 发信邮箱自动填充走查（jiti 直跑渲染层的纯逻辑，不启动窗口）：
 * - 域名映射命中时 SMTP / IMAP 一起填好（服务器 + 端口 + 加密方式）；
 * - 手改过的字段不被后续域名覆盖，没手改的继续跟着换；
 * - 未映射域名把自动填过的地址清空、端口回默认，手填过的原样留着；
 * - 打字中途的半截域名（user@qq.c）不清空已有地址；
 * - 从磁盘读回的配置：与预设一致 / 空着的字段算自动，其余算手填。
 *
 * 运行：node scripts/p3-notify-mail-autofill-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: { "@shared": path.join(here, "..", "src", "shared") },
});

const { autofillServers, serverDraftFrom, serverDraftFromStored } = await jiti.import(
  "../src/renderer/src/lib/notify-mail.ts",
);
const { mailServerPreset } = await jiti.import("../src/shared/types/mail-server.ts");

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

const emptyPair = () => ({
  smtp: serverDraftFrom({ host: "", port: 465, secure: true }),
  imap: serverDraftFrom({ host: "", port: 993, secure: true }),
});

console.log("发信邮箱自动填充走查");

check("QQ 域名：两端服务器 / 端口 / TLS 一起填对", () => {
  const pair = autofillServers(emptyPair(), "me@qq.com");
  assert.deepEqual(pair.smtp, {
    host: "smtp.qq.com",
    port: "465",
    secure: true,
    manual: { host: false, port: false, secure: false },
  });
  assert.deepEqual(pair.imap, {
    host: "imap.qq.com",
    port: "993",
    secure: true,
    manual: { host: false, port: false, secure: false },
  });
});

check("Outlook：SMTP 587 + STARTTLS，IMAP 993 + TLS", () => {
  const pair = autofillServers(emptyPair(), "me@outlook.com");
  assert.equal(pair.smtp.host, "smtp-mail.outlook.com");
  assert.equal(pair.smtp.port, "587");
  assert.equal(pair.smtp.secure, false);
  assert.equal(pair.imap.host, "outlook.office365.com");
  assert.equal(pair.imap.port, "993");
  assert.equal(pair.imap.secure, true);
});

check("换到另一个已知域名：自动填的地址跟着更新", () => {
  const qqPair = autofillServers(emptyPair(), "me@qq.com");
  const gmailPair = autofillServers(qqPair, "me@gmail.com");
  assert.equal(gmailPair.smtp.host, "smtp.gmail.com");
  assert.equal(gmailPair.imap.host, "imap.gmail.com");
});

check("手改过服务器后换域名：手填的地址留着，另一头继续自动", () => {
  const pair = autofillServers(emptyPair(), "me@qq.com");
  const edited = {
    ...pair,
    smtp: { ...pair.smtp, host: "mail.internal.example", manual: { ...pair.smtp.manual, host: true } },
  };
  const switched = autofillServers(edited, "me@163.com");
  assert.equal(switched.smtp.host, "mail.internal.example", "手填的 SMTP 地址不被覆盖");
  assert.equal(switched.imap.host, "imap.163.com", "没手改的 IMAP 跟着新域名走");
});

check("手改端口 / TLS 也不会被预设置回", () => {
  const pair = autofillServers(emptyPair(), "me@qq.com");
  const edited = {
    ...pair,
    smtp: {
      ...pair.smtp,
      port: "2525",
      secure: false,
      manual: { ...pair.smtp.manual, port: true, secure: true },
    },
  };
  const switched = autofillServers(edited, "me@163.com");
  assert.equal(switched.smtp.host, "smtp.163.com", "服务器仍跟着域名");
  assert.equal(switched.smtp.port, "2525", "手填端口保留");
  assert.equal(switched.smtp.secure, false, "手选 TLS 保留");
});

check("未映射域名：自动填的地址清空、端口回默认，手填的留着", () => {
  const pair = autofillServers(emptyPair(), "me@qq.com");
  const custom = { ...pair, imap: { ...pair.imap, host: "imap.corp.example", manual: { ...pair.imap.manual, host: true } } };
  const switched = autofillServers(custom, "me@corp.example");
  assert.equal(switched.smtp.host, "", "没手改的自动地址被清空（不沿用上一家）");
  assert.equal(switched.smtp.port, "465");
  assert.equal(switched.imap.host, "imap.corp.example", "手填地址保留");
});

check("打字中途的半截域名不清空已有地址", () => {
  const pair = autofillServers(emptyPair(), "me@qq.com");
  const typing = autofillServers(pair, "me@qq.c");
  assert.equal(typing.smtp.host, "smtp.qq.com", "还没写完不动服务器框");
  const noAt = autofillServers(pair, "me@");
  assert.equal(noAt.smtp.host, "smtp.qq.com");
});

check("磁盘读回：与预设一致的字段算自动，其余算手填", () => {
  const preset = mailServerPreset("me@qq.com");
  const matched = serverDraftFromStored({ host: "smtp.qq.com", port: 465, secure: true }, preset.smtp);
  assert.deepEqual(matched.manual, { host: false, port: false, secure: false });

  const custom = serverDraftFromStored({ host: "smtp.mine.example", port: 587, secure: false }, preset.smtp);
  assert.equal(custom.host, "smtp.mine.example");
  assert.deepEqual(custom.manual, { host: true, port: true, secure: true });

  // 没有预设（未映射域名）：已经填了地址就算手填，换域名不清掉。
  const unknown = serverDraftFromStored({ host: "imap.corp.example", port: 993, secure: true }, null);
  assert.equal(unknown.manual.host, true);

  // 空 host 算自动：配好域名后可以直接填进来。
  const blank = serverDraftFromStored({ host: "  ", port: 465, secure: true }, null);
  assert.equal(blank.manual.host, false);
});

console.log(`\n通过：${checks} 项检查。`);
