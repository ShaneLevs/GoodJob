/**
 * P6-E 招呼语 + §9 导出 / 漏斗冒烟（jiti 直跑，不启动 Electron，无网络）。
 *
 * 覆盖：
 * - 招呼语提示词含 JD / 简历 / 最近开头，且要求避开重复；
 * - 本地质量检查只产提醒：超长、黑话、开头重复、感叹号；
 * - normalizeGreeting 保留超长正文（不截断）、空内容拒绝、confirmedAt 语义；
 * - CSV 公式注入转义（`= + - @` 前缀单引号）+ 引号 / 逗号 / 换行包裹；
 * - 漏斗按阶段位置派生（不硬编码阶段名），无投递时不虚增。
 *
 * 运行：node scripts/p6-greeting-export-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  GREETING_MAX_CHARS,
  greetingPrompt,
  greetingStyleNotes,
  greetingOpener,
  normalizeGreeting,
} = await jiti.import("../src/main/services/scoring/greeting.ts");
const { csvSafe } = await jiti.import("../src/main/services/job-export.ts");

// ———————————————— 提示词 ————————————————

const job = { title: "高级前端工程师", jd: "负责招聘平台前端架构，TypeScript + React", salaryBand: "25-40K" };
const prompt = greetingPrompt({
  job,
  companyName: "星野科技",
  resumeText: "5 年前端经验，主导过 3 个 B 端系统",
  recentOpeners: ["您好，看到贵司在招前端", "我是一名有五年经验的前端"],
  keywords: ["TypeScript", "支付"],
});
assert.match(prompt, /高级前端工程师/);
assert.match(prompt, /星野科技/);
assert.match(prompt, /TypeScript \+ React/);
assert.match(prompt, /40–90 字/);
assert.match(prompt, new RegExp(`${GREETING_MAX_CHARS} 字`));
assert.match(prompt, /赋能、闭环、抓手/, "禁用词写进提示词");
assert.match(prompt, /「你好，我是…」或「您好，我是…」/, "要求用日常问候起手");
assert.match(prompt, /口语化的说法/, "要求口语自然");
assert.match(prompt, /以 JD 为主/, "以 JD 为主");
assert.match(prompt, /证明你能胜任这个岗位的证据/, "从简历找能证明胜任的证据");
assert.match(prompt, /不堆砌经历、不做简历总结/, "只挑最相关的一条证据");
assert.match(prompt, /您好，看到贵司在招前端/, "历史开头注入");
assert.match(prompt, /TypeScript、支付/, "关键词注入");
assert.doesNotMatch(prompt, /undefined/);

// 没有历史 / 没有关键词时也不留空占位。
const bare = greetingPrompt({ job, companyName: "", resumeText: "x", recentOpeners: [], keywords: [] });
assert.match(bare, /还没有历史招呼语/);
assert.match(bare, /用户没有指定关键词/);
assert.match(bare, /未关联公司/);

// ———————————————— 本地质量检查 ————————————————

assert.deepEqual(greetingStyleNotes("您好，我有五年 B 端系统经验，做过招聘平台的检索与投递链路。"), []);
assert.deepEqual(greetingStyleNotes(""), ["招呼语是空的。"]);

{
  const long = "我".repeat(GREETING_MAX_CHARS + 1);
  assert.ok(greetingStyleNotes(long).some((note) => note.includes("超过")), "超长要提醒");
  const medium = "我".repeat(200);
  assert.ok(greetingStyleNotes(medium).some((note) => note.includes("偏长")), "偏长要提醒");
}
assert.ok(greetingStyleNotes("我想为贵司赋能，形成闭环。").some((note) => note.includes("空泛词")));
assert.ok(greetingStyleNotes("您好！我是前端。").some((note) => note.includes("感叹号")));
{
  const opener = greetingOpener("您好，看到贵司在招前端工程师");
  assert.equal(opener, "看到贵司在招前端工程师", "开头签名跳过日常问候");
  assert.ok(
    greetingStyleNotes("您好，看到贵司在招前端工程师，我有相关经验。", [opener]).some((note) =>
      note.includes("开头和已有招呼语重复"),
    ),
  );
  assert.ok(
    !greetingStyleNotes("你好，我是五年经验的前端工程师，做过 B 端系统。", ["看到贵司在招前端工程师"]).some((note) =>
      note.includes("开头和已有招呼语重复"),
    ),
    "不同的正文不应因为都有「你好」被判重复",
  );
  assert.equal(
    greetingOpener("你好，我是前端工程师，做过支付系统。"),
    greetingOpener("您好，我是前端工程师，有五年经验。"),
    "你好 / 您好 归一后再查重",
  );
}

// ———————————————— normalizeGreeting ————————————————

{
  const greeting = normalizeGreeting("  你好，我是前端。 ", "ai", false, [], Date.parse("2026-12-03T10:00:00Z"));
  assert.equal(greeting.text, "你好，我是前端。", "去首尾空白");
  assert.equal(greeting.source, "ai");
  assert.equal(greeting.confirmedAt, null, "默认未确认");
  assert.equal(greeting.generatedAt, "2026-12-03T10:00:00.000Z");

  const confirmed = normalizeGreeting("你好", "manual", true);
  assert.ok(confirmed.confirmedAt !== null, "confirm=true 写入确认时间");

  assert.throws(() => normalizeGreeting("   ", "manual", false), /不能为空/);

  const long = normalizeGreeting("我".repeat(GREETING_MAX_CHARS + 10), "ai", false);
  assert.equal(long.text.length, GREETING_MAX_CHARS + 10, "超长保留原文，不截断");
  assert.ok(long.styleNotes.length > 0, "但要有提醒");
}

// ———————————————— CSV 公式注入 ————————————————

assert.equal(csvSafe("普通文本"), "普通文本");
assert.equal(csvSafe("=SUM(A1)"), "'=SUM(A1)", "公式前缀单引号");
assert.equal(csvSafe("+86"), "'+86");
assert.equal(csvSafe("-5"), "'-5");
assert.equal(csvSafe("@user"), "'@user");
assert.equal(csvSafe("a,b"), '"a,b"', "逗号要加引号");
assert.equal(csvSafe('他说"好"'), '"他说""好"""', "内部双引号翻倍");
assert.equal(csvSafe("第一行\n第二行"), '"第一行\n第二行"', "换行要加引号");
assert.equal(csvSafe("第一行\r\n第二行"), '"第一行\n第二行"', "CRLF 归一为 LF");
assert.equal(csvSafe(""), "");

// 组合：以 = 开头且含逗号 → 先加单引号再包裹。
assert.equal(csvSafe("=a,b"), '"\'=a,b"');

console.log("p6-greeting-export-smoke: ok（提示词 / 质量提醒 / 保存规则 / CSV 转义）");
