/**
 * P6-B 岗位去重冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，无网络）。
 *
 * 覆盖 `stores/domain/job-identity.ts` 的纯函数与 `JobsStore.ensure` 的索引行为：
 * - 同一 URL 带不同追踪参数 → 同一身份；BOSS 的 `/job_detail/<id>.html` 与
 *   `?securityId=` 形态 → 同一个平台 id（securityId 每次会话重签，必须丢弃）；
 * - 手工录入（无链接）两条同名 → 不合并；
 * - 跨平台同名 → 不合并；
 * - `ensure` 命中返回原记录（created=false + duplicateOf），未命中才新建；
 * - 改链接后旧身份失效（不能留幽灵索引）；删除后索引同步；
 * - 旧数据（没有 sourcePlatform / sourceJobId 字段）靠链接现算，索引照样能建。
 *
 * 运行：node scripts/p6-dedupe-smoke.mjs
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

const identity = await jiti.import("../src/main/stores/domain/job-identity.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const { normalizeJobUrl, platformOfHost, platformJobId, jobIdentity, deriveSource } = identity;

// ———————————————— 平台识别 ————————————————

assert.equal(platformOfHost("www.zhipin.com"), "zhipin");
assert.equal(platformOfHost("jobs.51job.com"), "51job");
assert.equal(platformOfHost("www.linkedin.com"), "linkedin");
assert.equal(platformOfHost("example.com"), "", "未知站点不归为任何平台");
assert.equal(platformOfHost(""), "");

// ———————————————— URL 归一化 ————————————————

assert.equal(
  normalizeJobUrl("https://www.zhipin.com/job_detail/abc123.html?from=search&ka=title"),
  "zhipin.com/job_detail/abc123.html",
  "丢弃追踪参数、去 www 与尾部斜杠",
);
assert.equal(
  normalizeJobUrl("https://example.com/a/b?utm_source=x&b=2&a=1#frag"),
  "example.com/a/b?a=1&b=2",
  "参数按 key 排序，丢 utm_* 与 fragment",
);
assert.equal(normalizeJobUrl(""), "", "空串归一化为空");
assert.equal(normalizeJobUrl("not a url"), "", "非 URL 归一化为空");
assert.equal(
  normalizeJobUrl("zhipin.com/job_detail/x.html"),
  "zhipin.com/job_detail/x.html",
  "不带协议也能解析",
);

// ———————————————— 平台内 id ————————————————

assert.equal(
  platformJobId("https://www.zhipin.com/job_detail/abc123def.html", "zhipin"),
  "abc123def",
);
assert.equal(
  platformJobId("https://www.zhipin.com/job_detail/?securityId=XYZ&jobId=abc123def", "zhipin"),
  "abc123def",
  "路径没有 id 时从参数取，且优先 jobId",
);
assert.equal(platformJobId("https://www.liepin.com/job/1234567.shtml", "liepin"), "1234567");
assert.equal(platformJobId("https://jobs.51job.com/shanghai/12345678.html", "51job"), "12345678");
assert.equal(platformJobId("https://www.lagou.com/jobs/9876543.html", "lagou"), "9876543");
assert.equal(platformJobId("https://example.com/job/1", ""), "", "未知平台取不到 id");
assert.equal(platformJobId("", "zhipin"), "");

// ———————————————— 身份键 ————————————————

assert.deepEqual(
  jobIdentity({ url: "https://www.zhipin.com/job_detail/abc123def.html?from=x" }),
  { key: "url:zhipin.com/job_detail/abc123def.html", kind: "url" },
  "没有平台字段时退回链接",
);
assert.deepEqual(
  jobIdentity({
    url: "https://www.zhipin.com/job_detail/abc123def.html",
    sourcePlatform: "zhipin",
    sourceJobId: "abc123def",
  }),
  { key: "platform:zhipin:abc123def", kind: "platform" },
  "平台 + 平台内 id 优先",
);
assert.equal(jobIdentity({ url: "" }), null, "手工录入没有身份（永不判重）");

assert.deepEqual(deriveSource("https://www.zhipin.com/job_detail/abc123def.html"), {
  sourcePlatform: "zhipin",
  sourceJobId: "abc123def",
});
assert.deepEqual(
  deriveSource("https://example.com/job/1"),
  { sourcePlatform: "official", sourceJobId: "" },
  "非招聘站的有效链接归为企业官网",
);
assert.deepEqual(deriveSource(""), { sourcePlatform: "", sourceJobId: "" }, "无链接仍是手工录入");

// ———————————————— Store：ensure 判重 ————————————————

const root = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-dedupe-"));
const paths = workspacePaths(root, "ws_test0000001");
ensureWorkspaceDirs(paths);
const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);

const url = "https://www.zhipin.com/job_detail/abc123def.html";

const first = jobs.ensure({ title: "高级前端", url });
assert.equal(first.created, true, "首次建档");
assert.equal(first.duplicateOf, null);
assert.equal(first.job.sourcePlatform, "zhipin", "来源平台由链接推出");
assert.equal(first.job.sourceJobId, "abc123def");

// 同一链接带不同的追踪参数：仍然是同一条。
const same = jobs.ensure({
  title: "高级前端工程师（标题不同也该命中）",
  url: "https://www.zhipin.com/job_detail/abc123def.html?from=search&ka=title&securityId=AAA",
});
assert.equal(same.created, false, "同链接带追踪参数命中已有岗位");
assert.equal(same.job.id, first.job.id, "返回原记录");
assert.match(same.duplicateOf ?? "", /同一平台岗位/, "命中依据说明平台");

// 改链接：平台字段跟着重新推导（旧身份不能留）。
const withoutFields = jobs.update(first.job.id, { url });
assert.equal(withoutFields.sourcePlatform, "zhipin", "改链接时重新推导平台");
assert.equal(
  jobs.ensure({ title: "换个说法", url: `${url}?securityId=BBB` }).created,
  false,
  "平台字段为空时靠归一化链接命中",
);

// 企业官网链接：来源归 official；显式来源可覆盖（中文名也归一）。
const officialJob = jobs.ensure({
  title: "官网岗位",
  url: "https://careers.acme.example/job/1",
});
assert.equal(officialJob.job.sourcePlatform, "official");
const overriddenSource = jobs.update(officialJob.job.id, { sourcePlatform: "企业官网" });
assert.equal(overriddenSource.sourcePlatform, "official");
const manualSource = jobs.create({ title: "内推岗位", sourcePlatform: "智联招聘" });
assert.equal(manualSource.sourcePlatform, "zhaopin", "手动选择来源支持中文名归一");
const resetAuto = jobs.update(officialJob.job.id, { sourcePlatform: "" });
assert.equal(resetAuto.sourcePlatform, "official", "空串按链接自动识别");

// 手工录入（无链接）两条同名：不合并。
const manualA = jobs.ensure({ title: "前端工程师" });
const manualB = jobs.ensure({ title: "前端工程师" });
assert.equal(manualA.created, true);
assert.equal(manualB.created, true, "无链接的手工录入永不判重");
assert.notEqual(manualA.job.id, manualB.job.id);

// 跨平台同名：不合并。
const zhipin = jobs.ensure({ title: "前端工程师", url: "https://www.zhipin.com/job_detail/zzz111.html" });
const liepin = jobs.ensure({ title: "前端工程师", url: "https://www.liepin.com/job/7654321.shtml" });
assert.equal(zhipin.created, true);
assert.equal(liepin.created, true, "跨平台同名不合并");
assert.equal(liepin.job.sourcePlatform, "liepin");

// 改链接：旧身份失效，新身份生效。
jobs.update(liepin.job.id, { url: "https://www.liepin.com/job/8888888.shtml" });
assert.equal(
  jobs.ensure({ title: "新链接", url: "https://www.liepin.com/job/8888888.shtml" }).created,
  false,
  "新链接命中",
);
assert.equal(
  jobs.ensure({ title: "旧链接", url: "https://www.liepin.com/job/7654321.shtml" }).created,
  true,
  "旧链接不应再命中（没有幽灵索引）",
);

// 删除：索引同步清掉。
jobs.remove(first.job.id);
assert.equal(
  jobs.ensure({ title: "重新建", url }).created,
  true,
  "删除后同一链接可以重新建档",
);

// ———————————————— 跨「重启」：索引能重建 ————————————————

const before = jobs.list().length;
const reopened = new JobsStore(paths, companies, pipeline);
assert.equal(reopened.list().length, before, "重读磁盘条数一致");
assert.equal(
  reopened.ensure({ title: "重启后判重", url: "https://www.liepin.com/job/8888888.shtml" }).created,
  false,
  "重启后索引照样能建起来",
);

// ———————————————— 旧数据：没有来源字段也能判重 ————————————————

const legacyDir = path.join(paths.jobs, "job_000000000001.json");
fs.writeFileSync(
  legacyDir,
  JSON.stringify({
    title: "旧版岗位",
    jd: "",
    url: "https://www.zhaopin.com/jobdetail/CC999999999J0.htm?number=CC1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }),
);
const withLegacy = new JobsStore(paths, companies, pipeline);
const legacyHit = withLegacy.ensure({
  title: "同一条",
  url: "https://www.zhaopin.com/jobdetail/CC999999999J0.htm",
});
assert.equal(legacyHit.created, false, "旧记录靠链接现算身份，也能命中");
assert.equal(legacyHit.job.title, "旧版岗位");

fs.rmSync(root, { recursive: true, force: true });
console.log("p6-dedupe-smoke: ok");
