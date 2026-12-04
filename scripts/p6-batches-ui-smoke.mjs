/*
 * P6 B/C/D/E + §9 界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 求职偏好：填屏蔽公司 → 落盘 → 切分区后仍在；
 * 2. 岗位判重：同链接带追踪参数建两次 → 命中原记录；
 * 3. 预筛跳过：表上「已跳过」+ 详情里原因与调整入口；
 * 4. 漏斗：按阶段位置计数；
 * 5. 招呼语：保存确认后锁定、CAS 冲突被拒；
 * 6. 导出：工具条下拉出现两种格式。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-batches-ui-smoke.mjs light|dark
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
  writeFileSync(`logs/p6b-${mode}-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6b-${mode}-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

/** 按文案点按钮 / 菜单项（Radix 的菜单项走 pointerdown，普通按钮 .click() 就行）。 */
const clickByText = (text) => `(() => {
  const nodes = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab]")];
  const hit = nodes.find((node) => (node.textContent ?? "").trim().includes(${JSON.stringify(text)}));
  if (!hit) return false;
  hit.click();
  return true;
})()`;

await send("Page.enable");
await send("Runtime.enable");

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);

// ———————————————— 1. 求职偏好 ————————————————

console.log("① 求职偏好设置");
const openedSettings = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll("button")];
  const labelled = buttons.find((b) => (b.getAttribute("aria-label") ?? "").includes("设置"));
  const gear = labelled ?? [...document.querySelectorAll("header button, [data-slot=header] button")].find((b) => b.querySelector("svg"));
  if (!gear) return false;
  gear.click();
  return true;
})()`);
assert(openedSettings, "打开设置");
await sleep(800);

assert(await evaluate(clickByText("求职偏好")), "进入「求职偏好」分区");
await sleep(600);
await shot("prefs");
assert(await evaluate(`document.body.innerText.includes("薪资期望")`), "偏好页渲染");

const company = `某某外包${Date.now().toString(36)}`;
const typed = await evaluate(`(() => {
  const input = document.querySelector("#pref-exclude-companies");
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(company)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return true;
})()`);
assert(typed, "输入屏蔽公司");
await sleep(900);

const saved = await evaluate(`(async () => JSON.stringify((await window.goodjob.jobSearch.get()).filters.excludeCompanies))()`);
assert(saved.includes(company), `屏蔽公司已落盘（${saved}）`);

await evaluate(clickByText("外观"));
await sleep(300);
await evaluate(clickByText("求职偏好"));
await sleep(500);
assert(await evaluate(`document.body.innerText.includes(${JSON.stringify(company)})`), "切分区后偏好仍在");

// 把偏好恢复成「全放行」，免得影响后面的用例。
await evaluate(`window.goodjob.jobSearch.save({ filters: { excludeCompanies: [] } })`);

// ———————————————— 2. 岗位判重 ————————————————

console.log("② 岗位判重");
await evaluate(clickByText("返回工作区"));
await sleep(500);
await evaluate(clickByText("岗位"));
await sleep(1200);
await shot("jobs");

// 每次跑用新 id：重复跑同一实例不会被上次的数据干扰。
const runTag = Date.now().toString(36);
const title = `P6 冒烟岗位 ${runTag}`;
const seeded = await evaluate(`(async () => {
  const url = "https://www.zhipin.com/job_detail/p6${runTag}.html";
  const first = await window.goodjob.jobs.create({ title: ${JSON.stringify(title)}, url, salaryBand: "25-40K" });
  const second = await window.goodjob.jobs.create({
    title: ${JSON.stringify(`${title}（重复）`)},
    url: url + "?from=search&ka=title&securityId=AAA",
  });
  return { first: first.created, second: second.created, sameId: first.job.id === second.job.id, dup: second.duplicateOf };
})()`);
assert(seeded.first === true, "首次建档 created=true");
assert(seeded.second === false, "同链接带追踪参数 created=false");
assert(seeded.sameId === true, "返回原记录");
console.log(`    判重依据：${seeded.dup}`);

// ———————————————— 3. 预筛跳过 ————————————————

console.log("③ 预筛跳过");
await sleep(1200); // 等岗位表刷新（domain:changed 有 150ms 防抖）

const { workspaceDir } = await evaluate(`window.goodjob.app.info()`);
// 预筛标记只有后台任务会写（会调模型），这里直接改磁盘再切一次工作区让 store 重读，
// 验证的是渲染层读取这个字段的行为。
const skippedTitle = `P6 跳过渲染 ${runTag}`;
const skippedId = await evaluate(`(async () => {
  const job = await window.goodjob.jobs.create({
    title: ${JSON.stringify(skippedTitle)},
    url: "https://example.com/job/skip-render-${runTag}",
    jd: "JD",
  });
  return job.job.id;
})()`);
const skipReason = "触发公司屏蔽：某某外包";
const jobFile = path.join(workspaceDir, "jobs", `${skippedId}.json`);
const raw = JSON.parse(readFileSync(jobFile, "utf8"));
raw.prefilterSkip = { reason: skipReason, at: new Date().toISOString() };
raw.matchReport = null;
writeFileSync(jobFile, JSON.stringify(raw, null, 2));

// 漏斗：推进两个阶段（已投递 → 简历通过）。
const funnelTitle = `P6 漏斗 ${runTag}`;
await evaluate(`(async () => {
  const job = await window.goodjob.jobs.create({
    title: ${JSON.stringify(funnelTitle)},
    url: "https://example.com/job/funnel-${runTag}",
  });
  await window.goodjob.jobs.advance(job.job.id, "已投递", "测试");
  await window.goodjob.jobs.advance(job.job.id, "简历通过", "测试");
})()`);

// 最低匹配分：写进偏好（用于验证分数徽标警示色，不改数据）。
await evaluate(`window.goodjob.jobSearch.save({ scoring: { minMatchScore: 75 } })`);

const currentId = (await evaluate(`window.goodjob.workspace.get()`)).currentId;
await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(currentId)})`);
await sleep(1200);
await evaluate(clickByText("岗位"));
await sleep(1500);
await shot("jobs-states");

assert(await evaluate(`document.body.innerText.includes("已跳过")`), "匹配度列显示「已跳过」");

// 同一实例重复跑会累积岗位：只要求「有回复」计数 ≥ 1 且格式正确。
const funnel = await evaluate(`(() => {
  const span = [...document.querySelectorAll("span")].find((node) =>
    (node.textContent ?? "").trim().startsWith("已投递 "),
  );
  if (!span) return null;
  const hit = /有回复 (\\d+)/.exec(span.textContent);
  return hit === null ? null : Number(hit[1]);
})()`);
assert(typeof funnel === "number" && funnel >= 1, `漏斗显示「有回复 ${funnel}」（≥1）`);

// ———————————————— 4. 招呼语 ————————————————

console.log("④ 招呼语");
const openedDetail = await evaluate(`(() => {
  const row = [...document.querySelectorAll("tr")].find((item) => (item.textContent ?? "").includes(${JSON.stringify(title)}));
  if (!row) return false;
  row.click();
  return true;
})()`);
assert(openedDetail, "打开岗位详情");
await sleep(700);
await shot("detail");
assert(await evaluate(`document.body.innerText.includes("招呼语")`), "详情里有「招呼语」区块");

const greeting = await evaluate(`(async () => {
  const jobId = (await window.goodjob.jobs.list()).find((job) => job.title === ${JSON.stringify(title)})?.id;
  if (!jobId) return "no job";
  await window.goodjob.jobGreeting.save(jobId, {
    text: "您好，我有五年 B 端系统经验，做过招聘平台的检索与投递链路。",
    source: "manual",
    confirm: true,
  });
  return (await window.goodjob.jobs.list()).find((item) => item.id === jobId).greeting;
})()`);
assert(greeting !== "no job" && greeting.confirmedAt !== null, "招呼语保存并确认（confirmedAt 非空）");
console.log(`    质量提醒：${JSON.stringify(greeting.styleNotes)}`);

const casRejected = await evaluate(`(async () => {
  const jobId = (await window.goodjob.jobs.list()).find((job) => job.title === ${JSON.stringify(title)})?.id;
  try {
    await window.goodjob.jobGreeting.save(jobId, { text: "覆盖尝试", source: "ai", expectedText: "旧文本" });
    return false;
  } catch (error) {
    return String(error.message ?? error).includes("改过");
  }
})()`);
assert(casRejected, "CAS 冲突被拒绝（不静默覆盖）");
await shot("greeting-confirmed");

// ———————————————— 5. 跳过详情 ————————————————

console.log("⑤ 跳过详情");
await evaluate(`document.querySelector("[data-slot=dialog-close]")?.click()`);
await sleep(400);
const openedSkip = await evaluate(`(() => {
  const row = [...document.querySelectorAll("tr")].find((item) => (item.textContent ?? "").includes(${JSON.stringify(skippedTitle)}));
  if (!row) return false;
  row.click();
  return true;
})()`);
assert(openedSkip, "打开跳过岗位的详情");
await sleep(700);
assert(await evaluate(`document.body.innerText.includes(${JSON.stringify(skipReason)})`), "详情里显示跳过原因");
assert(await evaluate(`document.body.innerText.includes("设置 → 求职偏好")`), "详情里给出调整入口");
await shot("skip-detail");
await evaluate(`document.querySelector("[data-slot=dialog-close]")?.click()`);
await sleep(400);

// 恢复偏好，避免影响后续人工使用。
await evaluate(`window.goodjob.jobSearch.save({ scoring: { minMatchScore: null } })`);

// ———————————————— 6. 导出 ————————————————

console.log("⑥ 导出");
// Radix 的菜单靠 pointerdown 打开，.click() 不够。
const dispatched = await evaluate(`(() => {
  const button = [...document.querySelectorAll("button")].find((item) => (item.textContent ?? "").trim() === "导出");
  if (!button) return "no button";
  const rect = button.getBoundingClientRect();
  const opts = {
    bubbles: true, cancelable: true, button: 0, buttons: 1,
    clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2,
    pointerId: 1, pointerType: "mouse", isPrimary: true,
  };
  button.dispatchEvent(new PointerEvent("pointerdown", opts));
  button.dispatchEvent(new PointerEvent("pointerup", opts));
  button.dispatchEvent(new MouseEvent("click", opts));
  return "ok";
})()`);
assert(dispatched === "ok", "找到「导出」按钮");
await sleep(700);
const menu = await evaluate(`(() => {
  const node = document.querySelector("[role=menu]");
  return node === null ? "" : node.innerText;
})()`);
assert(menu.includes("JSON") && menu.includes("CSV"), "下拉给出 JSON / CSV 两种格式");
await shot("export-menu");
// 不点具体项：那会切起系统保存对话框，脚本没法关。

await send("Page.reload");
await sleep(1500);
await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);
await shot("after-reload");

console.log(`p6-batches-ui-smoke(${mode}): ok`);
ws.close();
