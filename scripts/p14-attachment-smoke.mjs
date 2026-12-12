/**
 * P14 附件上传冒烟（jiti 直跑 main 侧 TS，不启动 Electron、不联网）。
 *
 * 覆盖「投递附件简历」这条链路的三个安全断言：
 * 1. 附件只来自工作区 uploads/ 与 cache/exports/，带路径 / 软链接越界 / 非白名单后缀 /
 *    超过 20MB 一律拒绝；
 * 2. browser_act 的 upload 动作 schema：文件名不带路径才通过，mode 缺省按 chooser；
 * 3. 生成的 EGO 脚本确实走 setInputFiles + waitForFileChooser，且附件路径由 main 注入。
 *
 * 运行：node scripts/p14-attachment-smoke.mjs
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
    "./SKILL.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
  },
});

const { resolveAttachmentFile, exportsDir, ATTACHMENT_MAX_BYTES } = await jiti.import(
  "../src/main/browser/automation/attachments.ts",
);
const { browserActActionSchema } = await jiti.import(
  "../src/main/browser/automation/actions.ts",
);
const { buildEgoScript } = await jiti.import("../src/main/browser/automation/ego.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-attach-smoke-"));
const uploads = path.join(tmp, "uploads");
const cache = path.join(tmp, "cache");
const exports_ = path.join(cache, "exports");
for (const dir of [uploads, exports_]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const ok = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
};
const throws = (name, fn, needle) =>
  ok(name, () => assert.throws(fn, (error) => {
    assert.match(String(error?.message ?? error), needle);
    return true;
  }));

const dirs = { uploads, cache };
fs.writeFileSync(path.join(uploads, "我的简历.pdf"), "%PDF-1.4 stub");
fs.writeFileSync(path.join(exports_, "定制简历-job_1.pdf"), "%PDF-1.4 stub");
fs.writeFileSync(path.join(uploads, "notes.exe"), "MZ");

console.log("① 附件来源与白名单");
ok("uploads/ 里的 PDF 可解析", () => {
  const file = resolveAttachmentFile(dirs, "我的简历.pdf");
  assert.equal(path.basename(file), "我的简历.pdf");
  assert.ok(file.startsWith(fs.realpathSync(uploads)), "真实路径要落在 uploads/ 内");
});
ok("cache/exports/ 里的导出 PDF 可解析", () => {
  const file = resolveAttachmentFile(dirs, "定制简历-job_1.pdf");
  assert.ok(file.startsWith(fs.realpathSync(exports_)), "真实路径要落在 cache/exports/ 内");
});
throws("带路径的文件名被拒", () => resolveAttachmentFile(dirs, "../x.pdf"), /不带路径/);
throws("子目录形态被拒", () => resolveAttachmentFile(dirs, "sub/x.pdf"), /不带路径/);
throws("绝对路径被拒", () => resolveAttachmentFile(dirs, "/tmp/x.pdf"), /不带路径/);
throws("非白名单后缀被拒", () => resolveAttachmentFile(dirs, "notes.exe"), /只支持 PDF/);
throws("不存在的文件提示去看 upload_list", () => resolveAttachmentFile(dirs, "nope.pdf"), /没有「nope.pdf」/);
throws("空文件名被拒", () => resolveAttachmentFile(dirs, "   "), /file 是空的/);

console.log("② 软链接与体积上限");
const outside = path.join(tmp, "outside.pdf");
fs.writeFileSync(outside, "%PDF-1.4 outside");
fs.symlinkSync(outside, path.join(uploads, "link.pdf"));
throws("指向工作空间外的软链接被拒", () => resolveAttachmentFile(dirs, "link.pdf"), /不在工作空间/);
const big = path.join(uploads, "huge.pdf");
fs.writeFileSync(big, Buffer.alloc(ATTACHMENT_MAX_BYTES + 1024));
throws("超过 20MB 被拒", () => resolveAttachmentFile(dirs, "huge.pdf"), /超过 20MB/);

console.log("③ upload 动作 schema");
ok("合法 upload 通过，mode 可省", () => {
  const parsed = browserActActionSchema.parse({ kind: "upload", ref: "@12", file: "我的简历.pdf" });
  assert.equal(parsed.kind, "upload");
});
ok("mode=input 通过", () => {
  browserActActionSchema.parse({ kind: "upload", ref: "12", file: "a.pdf", mode: "input" });
});
throws("带路径的 file 在 schema 层被拒", () => {
  browserActActionSchema.parse({ kind: "upload", ref: "@12", file: "../a.pdf" });
}, /不带路径/);

console.log("④ EGO 脚本");
const script = buildEgoScript(
  {
    action: { kind: "upload", ref: "12", file: "我的简历.pdf" },
    spaceId: "1",
    pageLabel: "p1",
    attachmentPath: "/abs/uploads/我的简历.pdf",
  },
  null,
);
ok("脚本里有 setInputFiles 与 waitForFileChooser", () => {
  assert.match(script, /setInputFiles/);
  assert.match(script, /waitForFileChooser/);
});
ok("附件绝对路径由 main 注入进脚本", () => {
  assert.ok(script.includes("/abs/uploads/我的简历.pdf"), "路径要出现在 payload 里");
});
ok("脚本没有把模型文本拼成代码（file 只作为 JSON 值出现）", () => {
  assert.ok(!script.includes("eval("), "不允许 eval");
});


console.log("⑤ 上传不占投递额度");
const { emptyGuardState, SubmitGuard } = await jiti.import("../src/main/browser/automation/guard.ts");
ok("提交与上传各记各的", () => {
  const guard = new SubmitGuard(emptyGuardState(), () => 0.5);
  const now = new Date(2026, 11, 10, 10, 0, 0).getTime();
  const host = "www.zhipin.com";
  const first = guard.checkSubmit(host, now);
  assert.equal(first.allowed, true);
  guard.recordSubmit(host, now);
  const upload = guard.checkUpload(host, now);
  assert.equal(upload.allowed, true, "上传不该被提交额度挡住");
  guard.recordUpload(host, now);
  const usage = guard.toState().usage[host];
  assert.equal(usage.submissions, 1);
  assert.equal(usage.uploads, 1);
});
ok("投递额度用满后仍可上传（上传有自己的计数）", () => {
  const guard = new SubmitGuard(emptyGuardState(), () => 0.5);
  const now = new Date(2026, 11, 10, 10, 0, 0).getTime();
  const host = "www.zhipin.com";
  for (let index = 0; index < 10; index += 1) guard.recordSubmit(host, now);
  assert.equal(guard.checkSubmit(host, now).allowed, false, "提交额度已满");
  assert.equal(guard.checkUpload(host, now).allowed, true, "上传不该受影响");
});
ok("上传自己也有上限，不会无限传", () => {
  const guard = new SubmitGuard(emptyGuardState(), () => 0.5);
  const now = new Date(2026, 11, 10, 10, 0, 0).getTime();
  const host = "www.zhipin.com";
  for (let index = 0; index < 10; index += 1) guard.recordUpload(host, now);
  const decision = guard.checkUpload(host, now);
  assert.equal(decision.allowed, false);
  assert.match(String(decision.reason), /上传附件已达上限/);
  assert.equal(guard.toState().usage[host].submissions, 0, "上传不该记到提交上");
});
ok("熔断锁期间上传也被拒", () => {
  const guard = new SubmitGuard(emptyGuardState(), () => 0.5);
  const now = new Date(2026, 11, 10, 10, 0, 0).getTime();
  const host = "www.zhipin.com";
  guard.lock("测试锁定", now + 60_000);
  const decision = guard.checkUpload(host, now);
  assert.equal(decision.allowed, false);
  assert.match(String(decision.reason), /已锁定/);
});
console.log("\np14-attachment-smoke: 全部通过");