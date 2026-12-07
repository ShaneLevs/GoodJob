/**
 * P3 M3 通知冒烟（jiti 直跑 src/main TS 源码，不启动 Electron 窗口，全程无网络）：
 * - NotifyStore：notifications.json 读写（0600 / 密码密文落盘搜不到明文 / undefined 保持
 *   / null 清除 / 校验错误 / 工作区切换重读）与 resolveTestAccount 的密码合成。
 * - NotifyService 确认门状态机（假 mailer + 假时钟 + 假 IMAP 客户端）：
 *   sent →（回信 In-Reply-To / Subject token 匹配，内容不限）⇒ approved；
 *   10min 无回信 ⇒ reminded（提醒邮件）→ 再 10min ⇒ timeout；abort 立即取消；
 *   寄给自己的原信（自带我们的 Message-ID）不会被当成回信。
 * - 分钟级 tick 的日报调度：到点发起一次 Agent 运行、当日不重发、失败也记账。
 *
 * 运行：node scripts/p3-notify-service-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { NotifyStore } = await jiti.import("../src/main/stores/notify.ts");
const { NotifyService, isDigestDue } = await jiti.import("../src/main/services/notify.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-notify-smoke-"));
// 设置是全局的：NotifyStore 拿根目录路径表；工作区只用来验证「切换不影响设置」。
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });
const paths = workspacePaths(tmp, "ws_smoke0000");
ensureWorkspaceDirs(paths);

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const MINUTE = 60_000;
const WINDOW = 10 * MINUTE;

// ———————————————— NotifyStore：默认配置 ————————————————

const store = new NotifyStore(root);
const initial = await store.toPublic();
assert.equal(initial.canStorePassword, true);
assert.equal(initial.smtp.port, 465);
assert.equal(initial.smtp.hasPassword, false);
assert.equal(initial.imap.port, 993);
assert.equal(initial.digest.daily.enabled, false);
assert.equal(initial.digest.weekly.weekday, 1);

// ———————————————— NotifyService：未配置即报错，不伪造 ————————————————

// 假 mailer + 假 IMAP 客户端从构造注入，全程无网络。
function fakeMailer() {
  const sent = [];
  return {
    sent,
    async sendMail(options) {
      sent.push(options);
      return { messageId: options.messageId ?? `<fake-${sent.length}@goodjob.local>` };
    },
  };
}
const mailer = fakeMailer();

let nowMs = Date.now();
const service = new NotifyService({ store, now: () => nowMs, mailer });
// 确认门会尝试接 IMAP：给个空壳客户端，fetch 不产出任何邮件（回信直接走 matchReplies）。
// 门结算后服务会收掉长连接（closeImap），所以每个新门之前要重新装上。
const stubImap = {
  usable: true,
  async *fetch() {},
  async logout() {},
  close() {},
};
const rearmImap = () => {
  service.imapClient = stubImap;
};
rearmImap();

await assert.rejects(service.sendNotification("hi"), /SMTP/, "未配置 SMTP 不伪造发送");
await assert.rejects(
  service.requestConfirmation("主题", "正文"),
  /SMTP/,
  "确认门同样要求先配置",
);

// 只配 SMTP 不配 IMAP：确认门收不了回信，必须拒绝。
await store.save({
  recipient: "me@personal.example",
  fromAddress: "me@example.com",
  smtp: { host: "smtp.example.com", port: 587, secure: false, user: "me@example.com", password: "s3cret-密码" },
});
await assert.rejects(
  service.requestConfirmation("主题", "正文"),
  /IMAP/,
  "确认门还需要 IMAP 收信配置",
);

await store.save({
  imap: { host: "imap.example.com", port: 993, secure: true, user: "me@example.com", password: "imap-密码" },
  digest: { daily: { enabled: true, time: "09:30" } },
});

// ———————————————— 配置落盘：0600 / 密文 / 三态密码 ————————————————

const file = root.notifications;
assert.equal(fs.statSync(file).mode & 0o777, 0o600, "notifications.json 必须 0600");
const raw = fs.readFileSync(file, "utf8");
assert.ok(!raw.includes("s3cret-密码"), "明文密码不得落盘");
assert.ok(!raw.includes("imap-密码"), "明文密码不得落盘");
assert.ok(raw.includes("passwordEncrypted"), "密码以密文字段保存");

const publicNow = await store.toPublic();
assert.equal(publicNow.recipient, "me@personal.example");
assert.equal(publicNow.smtp.hasPassword, true);
assert.equal(publicNow.smtp.port, 587);
assert.equal(publicNow.smtp.secure, false);
assert.equal(publicNow.digest.daily.enabled, true);
assert.equal(publicNow.digest.daily.time, "09:30");

// 已解密配置只在 main 侧可见。
const smtp = await store.resolveSmtp();
assert.equal(smtp.host, "smtp.example.com");
assert.equal(smtp.password, "s3cret-密码");
assert.equal((await store.resolveImap()).password, "imap-密码");

// 省略 password = 保持；null = 清除；坏端口 / 坏时刻要抛错。
await store.save({ smtp: { host: "smtp.example.com", port: 587, secure: false, user: "me@example.com" } });
assert.equal((await store.toPublic()).smtp.hasPassword, true, "省略密码应保持已存密码");
await store.save({ imap: { host: "imap.example.com", port: 993, secure: true, user: "me@example.com", password: null } });
assert.equal((await store.toPublic()).imap.hasPassword, false, "null 应清除密码");
await store.save({ imap: { host: "imap.example.com", port: 993, secure: true, user: "me@example.com", password: "imap-密码" } });
await assert.rejects(
  store.save({ smtp: { host: "h", port: 70000, secure: true, user: "u" } }),
  /端口/,
);
await assert.rejects(store.save({ digest: { daily: { time: "25:00" } } }), /时刻/);

// resolveTestAccount：表单密码三态（undefined 用已存 / null 空 / 字符串用新值）。
assert.equal((await store.resolveTestAccount("smtp", { host: "h", port: 465, secure: true, user: "u" })).password, "s3cret-密码");
assert.equal((await store.resolveTestAccount("smtp", { host: "h", port: 465, secure: true, user: "u", password: null })).password, null);
assert.equal(
  (await store.resolveTestAccount("smtp", { host: "h", port: 465, secure: true, user: "u", password: " pending " })).password,
  "pending",
);
assert.equal(await store.resolveTestAccount("imap", { host: "", port: 993, secure: true, user: "" }), null, "没填 host 不可测");

// 设置是全局的：换工作区（只换数据目录）不影响通知配置，重开 store 才重读同一份文件。
const paths2 = workspacePaths(tmp, "ws_other00000");
ensureWorkspaceDirs(paths2);
const reopened = new NotifyStore(root);
assert.equal((await reopened.toPublic()).smtp.host, (await store.toPublic()).smtp.host);
assert.equal((await reopened.toPublic()).smtp.hasPassword, true, "设置不跟工作区走，重读仍是同一份");

// ———————————————— 邮箱格式校验（渲染层与 main 同一套规则） ————————————————

const { isValidEmailAddress, emailDomain, mailServerPreset } = await jiti.import(
  "../src/shared/types/mail-server.ts",
);

for (const good of [
  "me@qq.com",
  "first.last+tag@163.com",
  "a@sub.example.co.uk",
  "  me@gmail.com  ",
]) {
  assert.equal(isValidEmailAddress(good), true, `合法地址：${good}`);
}
for (const bad of [
  "",
  "   ",
  "me",
  "me@",
  "@qq.com",
  "me@qq",
  "me@@qq.com",
  "me qq@qq.com",
  "me@qq..com",
  "me@-qq.com",
  "me@qq.com.",
]) {
  assert.equal(isValidEmailAddress(bad), false, `非法地址：${JSON.stringify(bad)}`);
}
assert.equal(emailDomain("Me@QQ.com"), "qq.com", "域名统一小写");
assert.equal(emailDomain("nope"), null);

// 域名映射：常见服务商给对服务器与端口 / 加密方式；未知域名不乱填。
const qq = mailServerPreset("user@qq.com");
assert.equal(qq.label, "QQ 邮箱");
assert.deepEqual(qq.smtp, { host: "smtp.qq.com", port: 465, secure: true });
assert.deepEqual(qq.imap, { host: "imap.qq.com", port: 993, secure: true });
assert.equal(mailServerPreset("user@163.com").smtp.host, "smtp.163.com");
assert.equal(mailServerPreset("USER@GMAIL.COM").imap.host, "imap.gmail.com");
const outlook = mailServerPreset("user@outlook.com");
assert.deepEqual(outlook.smtp, { host: "smtp-mail.outlook.com", port: 587, secure: false }, "Outlook 的 SMTP 走 587 + STARTTLS");
assert.deepEqual(outlook.imap, { host: "outlook.office365.com", port: 993, secure: true });
assert.equal(mailServerPreset("user@foxmail.com").label, "QQ 邮箱", "别名域名归到同一服务商");
assert.equal(mailServerPreset("user@my-company.example"), null, "没有映射的域名不乱填");
assert.equal(mailServerPreset("half@qq"), null, "不完整地址不给预设");

// main 侧兜底：新写进来的非法邮箱不落盘，历史值原样再存不拦。
const beforeBad = await store.toPublic();
await assert.rejects(
  store.save({ recipient: "not-an-email" }),
  /接收邮箱格式不对/,
  "非法接收邮箱不落盘",
);
assert.equal((await store.toPublic()).recipient, beforeBad.recipient, "拒绝后配置不变");
await assert.rejects(
  store.save({ smtp: { host: "smtp.example.com", port: 465, secure: true, user: "bad@@example.com" } }),
  /账户格式不对/,
  "非法发信账户不落盘",
);
assert.equal((await store.toPublic()).smtp.user, "me@example.com", "拒绝后账户不变");

// 历史配置里存着手填的非标准地址：改别的字段时不该被它锁死，也不该被它清掉。
// 这种值已经没法从 save() 写进去（新值会被拦），直接把文件摆出来模拟旧版本落盘的配置。
const legacyRoot = rootPaths(fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-notify-legacy-")));
fs.mkdirSync(legacyRoot.workspaces, { recursive: true });
fs.writeFileSync(
  legacyRoot.notifications,
  JSON.stringify({
    version: 1,
    recipient: "also-legacy",
    fromAddress: "",
    smtp: { host: "smtp.legacy.example", port: 465, secure: true, user: "legacy-box", passwordEncrypted: null },
    imap: { host: "imap.legacy.example", port: 993, secure: true, user: "legacy-box", passwordEncrypted: null },
    digest: {
      daily: { enabled: false, time: "09:00" },
      weekly: { enabled: false, time: "09:00", weekday: 1 },
      lastDigest: { daily: null, weekly: null },
    },
  }),
);
const legacy = new NotifyStore(legacyRoot);
assert.equal((await legacy.toPublic()).smtp.user, "legacy-box", "旧配置原样读出");
await legacy.save({
  smtp: { host: "smtp.legacy.example", port: 465, secure: true, user: "legacy-box" },
  digest: { daily: { time: "08:15" } },
});
assert.equal((await legacy.toPublic()).digest.daily.time, "08:15", "历史账户值不挡住其他字段的保存");
assert.equal((await legacy.toPublic()).smtp.user, "legacy-box", "历史账户值不被悄悄改掉");
await assert.rejects(
  legacy.save({ smtp: { host: "smtp.legacy.example", port: 465, secure: true, user: "still-wrong" } }),
  /账户格式不对/,
  "改成另一个非法值仍然要拦",
);
await legacy.save({ smtp: { host: "h.example", port: 465, secure: true, user: "me@example.com" } });
assert.equal((await legacy.toPublic()).smtp.user, "me@example.com", "改成合法地址可以保存");
fs.rmSync(legacyRoot.root, { recursive: true, force: true });

// 收件人 = 接收邮箱；发件人显示地址传给了 mailer；正文同时有 HTML 与纯文本。
const notice = await service.sendNotification("## 今日进展\n\n- 投递 **2** 份\n\n<script>alert(1)</script>");
const noticeMail = mailer.sent.at(-1);
assert.equal(noticeMail.to, "me@personal.example", "通知发到接收邮箱");
assert.equal(noticeMail.from, "me@example.com", "有发件人地址时用它");
assert.match(notice, /me@personal\.example/);
assert.match(noticeMail.subject, /^GoodJob 通知 · \d{4}-\d{2}-\d{2}$/);
assert.match(noticeMail.text, /今日进展/);
assert.match(noticeMail.html, /你的求职通知|来自 GoodJob 的通知/);
assert.match(noticeMail.html, /<h2 style=/, "Markdown 标题要渲染成带样式的 HTML");
assert.ok(noticeMail.html.includes("&lt;script&gt;"), "模型输出里的原始 HTML 必须转义");
assert.ok(!noticeMail.html.includes("<script>"), "不得输出可执行脚本");

// 日报 / 周报有各自的标题与主题。
await service.sendNotification("## 日报正文", undefined, "daily");
assert.match(mailer.sent.at(-1).subject, /^GoodJob 日报 · \d{4}-\d{2}-\d{2}$/);
assert.match(mailer.sent.at(-1).html, /你的求职日报/);
await service.sendNotification("## 周报正文", undefined, "weekly");
assert.match(mailer.sent.at(-1).subject, /^GoodJob 周报 · \d{4}-\d{2}-\d{2}$/);
assert.match(mailer.sent.at(-1).html, /你的求职周报/);

// 只填显示名时拼上发信账户，避免 From 变成没有 @ 的非法地址。
await store.save({ fromAddress: "GoodJob" });
await service.sendNotification("显示名");
assert.equal(mailer.sent.at(-1).from, '"GoodJob" <me@example.com>', "显示名要拼成合法 From");
await store.save({ fromAddress: "me@example.com" });

// 没填接收邮箱时回退到已配置账户（这里 IMAP 优先）。
await store.save({ recipient: "" });
await service.sendNotification("回退");
assert.equal(mailer.sent.at(-1).to, "me@example.com", "未填接收邮箱时回退到账户");
await store.save({ recipient: "me@personal.example" });
mailer.sent.length = 0; // 确认门断言从「本段第一封」起算

// 关掉日报再跑确认门：gate 的 tick 会顺带跑 digestTick，别让它在门测试期间记账。
await store.save({ digest: { daily: { enabled: false } } });

// ———————————————— 确认门：token 落 Message-ID / Subject，回信即放行 ————————————————

const gateA = service.requestConfirmation("自动投递确认", "准备投递「前端工程师」，回复即同意。");
await flush();
assert.equal(mailer.sent.length, 1);
assert.equal(mailer.sent[0].to, "me@personal.example", "确认邮件也发到接收邮箱");
assert.equal(mailer.sent[0].replyTo, "me@example.com", "回信地址固定为发信账户");
assert.match(mailer.sent[0].subject, /自动投递确认/);
assert.match(mailer.sent[0].subject, /【确认码 [0-9A-F]{12}】/, "Subject 必须带唯一 token");
assert.match(mailer.sent[0].messageId, /^<gj-confirm-[0-9a-f]{12}@goodjob\.local>$/, "Message-ID 必须带唯一 token");
assert.equal(service.gates.size, 1);

const gateAToken = mailer.sent[0].subject.match(/【确认码 ([0-9A-F]{12})】/)[1];

// 寄给自己的原信落进 INBOX：Message-ID 是我们自己的 → 不算回信。
service.matchReplies({
  messageId: mailer.sent[0].messageId,
  inReplyTo: null,
  references: null,
  subject: mailer.sent[0].subject,
});
await flush();
assert.equal(service.gates.size, 1, "原信不得被当成回信");

// 不相关的邮件也不放行。
service.matchReplies({ messageId: "<other@a.b>", inReplyTo: null, references: null, subject: "双十一大促" });
await flush();
assert.equal(service.gates.size, 1);

// 用户回信（In-Reply-To 指向我们的确认邮件）：任何内容都算放行。
service.matchReplies({
  messageId: "<reply-1@user.example.com>",
  inReplyTo: mailer.sent[0].messageId,
  references: mailer.sent[0].messageId,
  subject: "Re: 自动投递确认",
});
assert.equal(await gateA, "approved", "回信即 approved");
assert.equal(service.gates.size, 0);

// Subject token 也能匹配（客户端丢了 In-Reply-To 的兜底）。
rearmImap();
const gateB = service.requestConfirmation("查询授权", "允许读取招聘平台消息吗？");
await flush();
const gateBToken = mailer.sent.at(-1).subject.match(/【确认码 ([0-9A-F]{12})】/)[1];
service.matchReplies({
  messageId: "<reply-2@user.example.com>",
  inReplyTo: null,
  references: null,
  subject: `re: 查询授权【确认码 ${gateBToken}】`,
});
assert.equal(await gateB, "approved", "Subject 里的 token 也能放行");

// ———————————————— 确认门：sent → reminded → timeout ————————————————

rearmImap();
const gateC = service.requestConfirmation("第三封确认", "正文 C");
await flush();
const cBase = mailer.sent.length;
assert.equal(service.gates.size, 1);

nowMs += WINDOW - 1;
await service.tick();
assert.equal(mailer.sent.length, cBase, "10 分钟内不发提醒");

nowMs += 1;
await service.tick();
// 提醒是 tick 里发起的异步发送（不阻塞状态机）：等它落进假 mailer 再断言。
await flush();
assert.equal(mailer.sent.length, cBase + 1, "到 10 分钟发提醒");
assert.match(mailer.sent.at(-1).subject, /【提醒】/);
assert.ok(service.gates.size === 1, "提醒后仍等待回信");

// 提醒邮件本身也是「我们的原信」，落 INBOX 不算回信。
service.matchReplies({
  messageId: mailer.sent.at(-1).messageId,
  inReplyTo: null,
  references: null,
  subject: mailer.sent.at(-1).subject,
});
await flush();
assert.equal(service.gates.size, 1);

nowMs += WINDOW - 1;
await service.tick();
assert.ok(service.gates.size === 1, "第二窗口内不判超时");
nowMs += 1;
await service.tick();
assert.equal(await gateC, "timeout", "两个窗口无回信 ⇒ timeout（未放行）");
assert.equal(service.gates.size, 0);

// ———————————————— 确认门：abort 立即取消 ————————————————

rearmImap();
const controller = new AbortController();
const gateD = service.requestConfirmation("会被取消的确认", "正文 D", controller.signal);
await flush();
assert.equal(service.gates.size, 1);
controller.abort();
await assert.rejects(gateD, /取消/, "abort 后确认门立即拒绝");
assert.equal(service.gates.size, 0);

// ———————————————— 日报 / 周报调度：到点一次，当日不重发 ————————————————

await store.save({ digest: { daily: { enabled: true, time: "00:00" } } });
const digestRuns = [];
service.setDigestRunner(async (kind) => {
  digestRuns.push(kind);
});

// 今天 12:00：00:00 已过 → 到点。
const noon = new Date();
noon.setHours(12, 0, 0, 0);
nowMs = noon.getTime();
await service.tick();
assert.deepEqual(digestRuns, ["daily"], "到点发起一次日报运行");
await service.tick();
assert.deepEqual(digestRuns, ["daily"], "当日不重发（到点即记账）");

// runDigest 失败也记账：不让一次失败变成整点风暴。
service.setDigestRunner(async () => {
  digestRuns.push("daily");
  throw new Error("模型没配");
});
await store.markDigestRun("daily", "2000-01-01"); // 重置记账日，模拟第二天
await service.tick();
assert.equal(digestRuns.length, 2, "失败后当日不再自动重试");

// isDigestDue 单元：weekly 的星期不对不到点；时刻未到不到点。
const today = new Date(nowMs);
const wrongWeekday = (today.getDay() + 2) % 7;
assert.equal(isDigestDue({ enabled: true, time: "00:00", weekday: wrongWeekday }, "weekly", nowMs), false);
assert.equal(isDigestDue({ enabled: true, time: "00:00", weekday: today.getDay() }, "weekly", nowMs), true);
assert.equal(isDigestDue({ enabled: true, time: "23:59" }, "daily", nowMs), false, "时刻未到");
assert.equal(isDigestDue({ enabled: false, time: "00:00" }, "daily", nowMs), false);

// stopAll：等待中的门按取消处理。
rearmImap();
const gateE = service.requestConfirmation("停止时的确认", "正文 E");
await flush();
assert.equal(service.gates.size, 1);
service.stopAll();
await assert.rejects(gateE, /停止/, "stopAll 取消所有等待中的门");
assert.equal(service.gates.size, 0);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(
  "notify-service smoke OK（配置读写 / 密文落盘 / 确认门 approved·reminded·timeout·abort / 自邮件排除 / 日报调度 / stopAll）",
);
process.exit(0);
