/*
 * 求职偏好模块修复的端到端走查（一次性脚本，不入构建）。
 *
 * 覆盖本次修复：
 * 1. 薪资单边为空 = 那一边不设限（落盘保留 null，跨重启不变）；
 * 2. 数字框非法输入不落盘、越界值被 main 夹取后回填表单；
 * 3. 400ms 内跨分区连续改动不互相覆盖（整份快照保存）；
 * 4. 偏好保存后岗位页同步刷新（最低分警示色无需切模块重挂载）；
 * 5. Job.hrActive 落库（抓取岗位时带上的活跃度原文）。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-prefs-fix-smoke.mjs light|dark
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const PORT = Number(process.env.CDP_PORT ?? 9223);
const mode = process.argv[2] ?? "light";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("no page target");
}

const target = await findTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, (msg) =>
      msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result),
    );
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text + " " + (result.result?.description ?? ""));
  }
  return result.result?.value;
}
async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`logs/p6prefs-${mode}-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6prefs-${mode}-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const clickByText = (text) => `(() => {
  const nodes = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab]")];
  const hit = nodes.find((node) => (node.textContent ?? "").trim().includes(${JSON.stringify(text)}));
  if (!hit) return false;
  hit.click();
  return true;
})()`;

/** React 受控输入：走原型 setter + input 事件，否则 onChange 收不到。 */
const typeInto = (selector, value) => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

await send("Page.enable");
await send("Runtime.enable");

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(500);

// ———————————————— 0. 清空偏好，从默认值开始 ————————————————

await evaluate
  (`window.goodjob.jobSearch.save({ filters: { salary: null, hrActiveMaxDays: null, excludeCompanies: [], keywords: [], cities: [] }, scoring: { minMatchScore: null, secondReview: false } })`);
await sleep(300);
// 重载一次：页面只在挂载时读偏好，上一轮跑完留下的表单状态不该带进这一轮。
await send("Page.reload");
await sleep(2000);
await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);

// ———————————————— 1. 薪资单边为空 ————————————————

console.log("① 薪资单边");
assert(await evaluate(clickByText("求职偏好")), "左栏进入「求职偏好」");
await sleep(700);
assert(await evaluate(typeInto("#pref-salary-min", "30")), "只填期望下限 30");
// 400ms 防抖 + IPC
await sleep(1600);
const lowerOnly = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.salary))`,
);
assert(lowerOnly === JSON.stringify({ min: 30, max: null }), `下限保留、上限为「不限」（${lowerOnly}）`);

// 反过来：清掉下限、只填上限。
assert(await evaluate(typeInto("#pref-salary-min", "")), "清空下限");
assert(await evaluate(typeInto("#pref-salary-max", "40")), "只填期望上限 40");
await sleep(1600);
const upperOnly = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.salary))`,
);
assert(upperOnly === JSON.stringify({ min: null, max: 40 }), `上限保留、下限为「不限」（${upperOnly}）`);

// ———————————————— 2. 数字框：非法不落盘、越界回填 ————————————————

console.log("② 数字框");
assert(await evaluate(typeInto("#pref-hr-active", "30")), "活跃度上限填 30");
await sleep(1600);

await evaluate(typeInto("#pref-hr-active", "abc"));
await sleep(1600);
const afterInvalid = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.hrActiveMaxDays))`,
);
assert(afterInvalid === "30", `非法输入不落盘（磁盘仍是 ${afterInvalid}）`);

assert(await evaluate(typeInto("#pref-hr-active", "9000")), "活跃度填越界值 9000");
await sleep(1600);
const clamped = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.hrActiveMaxDays))`,
);
assert(clamped === "3650", `越界值被夹到 3650（${clamped}）`);
const refilled = await evaluate(`document.querySelector("#pref-hr-active").value`);
assert(refilled === "3650", `表单回填夹取后的值（${refilled}）`);

// 最低匹配分：同样夹到 0–100。
assert(await evaluate(typeInto("#pref-min-score", "250")), "最低分填 250");
await sleep(1600);
const scoreState = await evaluate(`(async () => {
  const prefs = await window.goodjob.jobSearch.get();
  return { saved: prefs.scoring.minMatchScore, shown: document.querySelector("#pref-min-score").value };
})()`);
assert(scoreState.saved === 100, `最低分夹到 100（${scoreState.saved}）`);
assert(scoreState.shown === "100", `最低分输入框回填 100（${scoreState.shown}）`);

// ———————————————— 3. 跨分区连续改动不互相覆盖 ————————————————

console.log("③ 跨分区连续改动");
await evaluate
  (`window.goodjob.jobSearch.save({ filters: { excludeCompanies: [] }, scoring: { minMatchScore: null } })`);
await sleep(800);

// 400ms 窗口内先改评分、再改排除条件：两份快照都必须是整份表单。
await evaluate(typeInto("#pref-min-score", "70"));
await sleep(120);
const tag = `跨分区${Date.now().toString(36)}`;
assert(
  await evaluate(`(() => {
    const input = document.querySelector("#pref-exclude-companies");
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(tag)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  })()`),
  "紧接着添加屏蔽公司",
);
await sleep(1800);
const both = await evaluate(`(async () => {
  const prefs = await window.goodjob.jobSearch.get();
  return { score: prefs.scoring.minMatchScore, companies: prefs.filters.excludeCompanies };
})()`);
assert(both.score === 70, `先改的最低分没被覆盖（${both.score}）`);
assert(both.companies.includes(tag), `后改的屏蔽公司也落盘（${both.companies.join("、")}）`);

// ———————————————— 4. 偏好保存后岗位页同步刷新 ————————————————

console.log("④ 岗位页同步");

// 造一个带匹配度报告的岗位：报告只有后台评分任务会写，这里直接落盘再重载工作区。
const runTag = Date.now().toString(36);
const jobTitle = `P6 偏好同步 ${runTag}`;
const seeded = await evaluate(`(async () => {
  const result = await window.goodjob.jobs.create({
    title: ${JSON.stringify(jobTitle)},
    url: "https://example.com/job/prefs-${runTag}",
    hrActive: "3日内活跃",
  });
  return { id: result.job.id, hrActive: result.job.hrActive };
})()`);
assert(seeded.hrActive === "3日内活跃", `岗位活跃度原文落库（${seeded.hrActive}）`);

const { workspaceDir } = await evaluate(`window.goodjob.app.info()`);
const jobFile = path.join(workspaceDir, "jobs", `${seeded.id}.json`);
const raw = JSON.parse(readFileSync(jobFile, "utf8"));
raw.matchReport = {
  score: 60,
  dimensions: [],
  conclusion: "测试用报告",
  evaluatedAt: new Date().toISOString(),
  trace: null,
};
writeFileSync(jobFile, JSON.stringify(raw, null, 2));

// 重载工作区让 store 读到这份报告；之后模块页常驻，不再重挂载。
const currentId = (await evaluate(`window.goodjob.workspace.get()`)).currentId;
await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(currentId)})`);
await sleep(1200);

// 最低分先清空（徽标不带警示色）。
await evaluate(`window.goodjob.jobSearch.save({ scoring: { minMatchScore: null } })`);
await sleep(400);

const badgeClass = `(() => {
  const row = [...document.querySelectorAll("tr")].find((item) => (item.textContent ?? "").includes(${JSON.stringify(jobTitle)}));
  if (!row) return "no-row";
  const badge = row.querySelector("[data-slot=badge]");
  return badge === null ? "no-badge" : String(badge.className);
})()`;

await evaluate(clickByText("岗位"));
await sleep(1500);
const before = await evaluate(badgeClass);
assert(before !== "no-row" && before !== "no-badge", `岗位行显示匹配度徽标（${before.slice(0, 24)}…）`);
assert(!before.includes("amber"), "最低分为空时徽标不带警示色");
await shot("jobs-before");

// 去偏好页把最低分设成 100（60 分低于它），再切回岗位页：必须已经跟着变。
await evaluate(clickByText("求职偏好"));
await sleep(600);
await evaluate(typeInto("#pref-min-score", "100"));
await sleep(1600);
await evaluate(clickByText("岗位"));
await sleep(1500);

const after = await evaluate(badgeClass);
assert(after.includes("amber"), `改完偏好后徽标立刻带警示色（${after.slice(0, 40)}…）`);
await shot("jobs-after");

// 反向验证：切回偏好页清空最低分，徽标恢复。
await evaluate(clickByText("求职偏好"));
await sleep(600);
await evaluate(typeInto("#pref-min-score", ""));
await sleep(1600);
await evaluate(clickByText("岗位"));
await sleep(1500);
assert(!(await evaluate(badgeClass)).includes("amber"), "清空最低分后警示色消失");

// 恢复偏好，避免影响后续人工使用。
await evaluate
  (`window.goodjob.jobSearch.save({ filters: { salary: null, hrActiveMaxDays: null, excludeCompanies: [], keywords: [], cities: [] }, scoring: { minMatchScore: null, secondReview: false } })`);
await sleep(600);

console.log(`p6-prefs-fix-smoke(${mode}): ok`);
ws.close();
