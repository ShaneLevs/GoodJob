/*
 * P6 B/C/D/E + §9 界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 求职偏好（左栏独立页）：填屏蔽公司 → 落盘 → 切模块后仍在；
 * 2. 岗位判重：同链接带追踪参数建两次 → 命中原记录；
 * 3. 预筛跳过：走真实 job-match 硬筛写回，列表行「已跳过」+ hover tooltip 里的跳过原因与调整入口，
 *    岗位详情只出现「强制重跑」与「只对本次忽略硬筛」说明；
 * 4. 漏斗：按阶段位置计数；
 * 5. 招呼语：保存确认后锁定、CAS 冲突被拒；
 * 6. 导出：工具条导出按钮（固定 Excel，只导出当前列表看到的岗位）。
 *
 * P8 之后：简历 / 岗位 / 公司都在右栏数据面板里（页签条 + 「+」下拉），
 * 左栏只剩 GoodJob / 求职偏好 / 模拟面试。岗位列表是 li>button 窄行，行内没有菜单。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-batches-ui-smoke.mjs light|dark
 */
import { writeFileSync } from "node:fs";
import { dismissOnboarding } from "./lib/test-home.mjs";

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

/** 按文案点按钮 / 菜单项（Radix 的菜单项走 pointerdown；普通按钮补一整套指针序列）。 */
const tapScript = (scope, text) => `(() => {
  const nodes = [...document.querySelectorAll(${JSON.stringify(scope)})];
  const hit = nodes.find((node) => (node.textContent ?? "").trim().includes(${JSON.stringify(text)}));
  if (!hit) return false;
  hit.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
  hit.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  hit.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
  hit.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  hit.click();
  return true;
})()`;
/** 左栏导航（P8 只剩 GoodJob / 求职偏好 / 模拟面试）：只认 `aside nav button`。 */
const navClick = (text) => tapScript("aside nav button", text);

const TAP_SETUP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  /**
   * 右栏数据面板的共用工具（三个走查脚本注入同一份，避免同一实例里互相覆盖）：
   * 页签按钮只认页签条那一行（面板顶部 44px 内），列表行是 li>button。
   */
  window.__panel = {
    root: () => document.querySelector('section[aria-label="数据面板"]'),
    tabs: () => {
      const root = window.__panel.root();
      if (root === null) return [];
      const top = root.getBoundingClientRect().top;
      return [...root.querySelectorAll("button")].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.height > 0 && rect.top >= top - 1 && rect.bottom <= top + 46;
      });
    },
    activeLabel: () => {
      const root = window.__panel.root();
      const active = root === null ? null : root.querySelector('button[aria-current="page"]');
      return active === null ? "" : (active.textContent ?? "").trim();
    },
    tapTab: (label) => {
      const hit = window.__panel.tabs().find((node) => (node.textContent ?? "").trim() === label);
      if (hit === undefined) return false;
      window.__tap(hit);
      return true;
    },
    tapByText: (scope, text) => {
      const root = window.__panel.root();
      if (root === null) return false;
      const hit = [...root.querySelectorAll(scope)].find((node) =>
        (node.textContent ?? "").includes(text));
      if (hit === undefined) return false;
      window.__tap(hit);
      return true;
    },
    rowByTitle: (scope, text) => {
      const root = window.__panel.root();
      if (root === null) return null;
      return [...root.querySelectorAll(scope)].find((node) =>
        (node.textContent ?? "").includes(text)) ?? null;
    },
  };
  return "tap ready";
})()`;

/** 右栏停在某个列表页签上：右栏关着就点顶栏「展开数据面板」，页签不在就点「+」新开。 */
async function ensurePanelTab(tabLabel, menuText) {
  const open = await evaluate(`(() => {
    if (window.__panel.root() !== null) return true;
    const button = [...document.querySelectorAll("button")].find((node) =>
      (node.getAttribute("aria-label") ?? "").startsWith("展开数据面板"));
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
  if (!open) {
    // 右栏只在主 Agent 页展示：可能还停在求职偏好 / 模拟面试，先回 GoodJob。
    const back = await evaluate(navClick("GoodJob"));
    if (!back) throw new Error("右栏数据面板打不开（左栏也回不到 GoodJob）");
    await sleep(900);
  }
  await sleep(350);

  for (let attempt = 0; attempt < 2; attempt++) {
    if (await evaluate(`window.__panel.tapTab(${JSON.stringify(tabLabel)})`)) {
      await sleep(700);
      return;
    }
    if (attempt > 0) break;
    const opened = await evaluate(`(() => {
      const trigger = document.querySelector('button[aria-label="打开数据面板"]');
      if (trigger === null) return false;
      window.__tap(trigger);
      return true;
    })()`);
    if (!opened) throw new Error("找不到页签条上的「+」按钮");
    await sleep(350);
    const picked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')]
        .find((node) => (node.textContent ?? "").includes(${JSON.stringify(menuText)}));
      if (item === undefined) return false;
      window.__tap(item);
      return true;
    })()`);
    if (!picked) throw new Error(`「+」下拉里找不到「${menuText}」`);
    await sleep(700);
  }
  throw new Error(`右栏页签里找不到「${tabLabel}」`);
}

/** 岗位列表里存在这一行（li 的文本含标题），返回该行。 */
const jobRowExpr = (title) => `window.__panel.rowByTitle("li", ${JSON.stringify(title)})`;

/**
 * hover 列表行里的「已跳过」，读 Radix Tooltip 的真实内容。
 * P8 之后原因与「求职偏好」入口在 TooltipContent 里，不再写在 span 的 title 属性上。
 */
async function readSkipTooltip(title) {
  const pos = await evaluate(`(() => {
    const row = ${jobRowExpr(title)};
    if (row === null) return null;
    const mark = [...row.querySelectorAll("span")].find((node) =>
      (node.textContent ?? "").trim() === "已跳过");
    if (mark === undefined) return null;
    const rect = mark.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  if (pos === null) throw new Error(`找不到「${title}」的已跳过标记`);
  // 先在远处停一下，确保 React 收到一次新的 pointermove，再移到标记中心。
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 300, buttons: 0 });
  await sleep(250);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y, buttons: 0 });
  for (let i = 0; i < 12; i += 1) {
    await sleep(250);
    const tip = await evaluate(`(() => {
      const node = document.querySelector('[data-slot="tooltip-content"]');
      return node === null ? "" : node.innerText;
    })()`);
    if (tip !== "") return tip;
  }
  throw new Error(`hover「${title}」的已跳过标记后没有出现 tooltip`);
}

/** 轮询到条件成立（页签标题是异步取的数据，短暂显示兜底名）。 */
async function waitFor(expression, timeoutMs = 5000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
}

/** 点岗位列表的一行，打开 `job:<id>` 详情面板，并校验页签 / 面板头。 */
async function openJobRow(title) {
  await ensurePanelTab("岗位", "岗位列表");
  const opened = await evaluate(`(() => {
    const row = [...window.__panel.root().querySelectorAll("li button")]
      .find((node) => (node.textContent ?? "").includes(${JSON.stringify(title)}));
    if (row === undefined) return false;
    window.__tap(row);
    return true;
  })()`);
  assert(opened, `岗位列表里有「${title}」这一行`);
  await sleep(500);
  await waitFor(
    `window.__panel.activeLabel().includes(${JSON.stringify(title)})`,
    5000,
    `job 页签标题变成「${title}」`,
  );
  console.log(`  ✓ 点行后打开 job 页签（页签条显示「${title}」）`);
  const header = await evaluate(`(() => {
    const h2 = window.__panel.root()?.querySelector("h2");
    return h2 === null || h2 === undefined ? "" : (h2.textContent ?? "").trim();
  })()`);
  assert(header.includes(title), `详情面板头显示岗位标题（${header}）`);
}

await send("Page.enable");
await send("Runtime.enable");
// 先关掉首次启动的新手引导弹窗，否则遮罩挡住左栏与右栏的点击。
await dismissOnboarding(evaluate, sleep);

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);
await evaluate(TAP_SETUP);

// ———————————————— 1. 求职偏好 ————————————————

console.log("① 求职偏好页");
// 求职偏好是左栏独立一页（工作区级数据，属于求职流程）。
assert(await evaluate(navClick("求职偏好")), "左栏进入「求职偏好」页");
await sleep(600);
await shot("prefs");
assert(await evaluate(`document.body.innerText.includes("薪资期望")`), "偏好页渲染");
assert(
  await evaluate(`!document.body.innerText.includes("返回工作空间")`),
  "偏好页不在设置弹窗里",
);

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
// 自动保存是 400ms 防抖 + 一次 IPC 落盘：给足余量再断言。
await sleep(2000);

const saved = await evaluate(`(async () => JSON.stringify((await window.goodjob.jobSearch.get()).filters.company.excludeCompanies))()`);
assert(saved.includes(company), `屏蔽公司已落盘（${saved}）`);

// 切到「模拟面试」再回「求职偏好」：左栏模块切换后表单与落盘都不丢。
assert(await evaluate(navClick("模拟面试")), "切到「模拟面试」模块");
await sleep(600);
assert(await evaluate(navClick("求职偏好")), "切回「求职偏好」");
await sleep(600);
assert(await evaluate(`document.body.innerText.includes(${JSON.stringify(company)})`), "切模块回来后偏好仍在");

// 把偏好恢复成「全放行」，免得影响后面的用例。
await evaluate(`window.goodjob.jobSearch.save({ filters: { company: { excludeCompanies: [] } } })`);

// ———————————————— 2. 岗位判重 ————————————————

console.log("② 岗位判重");
// 岗位在右栏页签里（左栏没有岗位模块了）。
await ensurePanelTab("岗位", "岗位列表");
await sleep(900);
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
await sleep(1200); // 等岗位列表刷新（domain:changed 有 150ms 防抖）

// 预筛跳过由 main 的 job-match 任务写回（命中硬筛时不调模型）。这里给隔离实例临时配一个
// 本地模型占位，再走真实 tasks.run，让 store 自己写回并广播刷新；不再直接改磁盘再
// switchTo(同一工作区) 指望 store 重读：多工作空间之后会话常驻内存，切回同一工作区不会重读文件。
const modelsBefore = await evaluate(`window.goodjob.models.get()`);
const hasUsableModel = (modelsBefore.providers ?? []).some(
  (provider) =>
    provider.enabled === true && (provider.models ?? []).some((model) => model.enabled === true),
);
let mockModelInjected = false;
if (!hasUsableModel) {
  await evaluate(`window.goodjob.models.save({
    providers: [{
      id: "mock-p6", name: "P6 Mock", protocol: "openai-chat",
      baseURL: "http://127.0.0.1:9/v1", enabled: true, apiKey: "test-key",
      models: [{
        id: "p6-model", name: "P6 Model", enabled: true,
        contextWindow: 128000, maxOutputTokens: 8192,
        toolCall: true, structuredOutput: false
      }]
    }],
    defaultModel: { providerId: "mock-p6", modelId: "p6-model" },
    autoFallback: false
  })`);
  mockModelInjected = true;
  await sleep(250);
}

const skipKeyword = `外包测试${runTag}`;
await evaluate(`window.goodjob.jobSearch.save({ filters: { job: { excludeTitleWords: [${JSON.stringify(skipKeyword)}] } } })`);
const skippedTitle = `P6 跳过渲染 ${runTag} ${skipKeyword}`;
const skipReason = `触发标题排除词：${skipKeyword}`;
const skipTask = await evaluate(`(async () => {
  const job = await window.goodjob.jobs.create({
    title: ${JSON.stringify(skippedTitle)},
    url: "https://example.com/job/skip-render-${runTag}",
    jd: "JD",
  });
  const task = await window.goodjob.tasks.run("job-match", job.job.id);
  for (let i = 0; i < 100; i += 1) {
    const current = (await window.goodjob.tasks.list()).find((item) => item.id === task.id);
    if (current && current.status !== "running") {
      return { id: job.job.id, status: current.status, result: current.result, error: current.error };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { id: job.job.id, status: "timeout", result: null, error: null };
})()`);
assert(
  skipTask.status === "done",
  `预筛任务跑完（status=${skipTask.status}${skipTask.error ? `，${skipTask.error}` : ""}）`,
);
assert((skipTask.result ?? "").startsWith("已跳过："), `任务回执标明已跳过（${skipTask.result}）`);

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

await sleep(800);
await ensurePanelTab("岗位", "岗位列表");
await sleep(1500);
await shot("jobs-states");

const skippedRow = await evaluate(`(() => {
  const row = ${jobRowExpr(skippedTitle)};
  if (row === null) return null;
  const mark = [...row.querySelectorAll("span")].find((node) =>
    (node.textContent ?? "").trim() === "已跳过");
  return mark === null || mark === undefined ? null : { found: true };
})()`);
assert(skippedRow !== null, "岗位列表行里显示「已跳过」");
const skipTip = await readSkipTooltip(skippedTitle);
assert(skipTip.includes(skipReason), "跳过原因在行 tooltip 里可读");
assert(skipTip.includes("求职偏好"), "行 tooltip 给出「求职偏好」调整入口");
assert(skipTip.includes("强制重跑"), "行 tooltip 说明可在岗位详情点「强制重跑」");

// 详情面板里看到这条岗位（未评估 + 没有分数徽标）
await openJobRow(skippedTitle);
const skipDetail = await evaluate(`(() => {
  const root = window.__panel.root();
  return {
    text: (root?.innerText ?? "").replace(/\\s+/g, " "),
    badges: root === null ? -1 : root.querySelectorAll("[data-slot=badge]").length,
  };
})()`);
assert(skipDetail.text.includes("未评估"), "详情面板标出「未评估」");
assert(skipDetail.badges === 0, "详情面板没有匹配度徽标（跳过不写分数）");
await shot("skip-detail");

assert(skipDetail.text.includes("上次评估已跳过"), "详情面板显示上次跳过原因");
assert(skipDetail.text.includes("强制重跑"), "详情面板提供唯一的「强制重跑」入口");
assert(
  skipDetail.text.includes("点「强制重跑」只在本次忽略这条硬筛"),
  "详情面板说明只对本次忽略硬筛、不改求职偏好",
);
assert(!skipDetail.text.includes("简历评估"), "跳过态不再同时出现普通评估按钮");
// 同一实例重复跑会累积岗位：只要求「有回复」计数 ≥ 1 且格式正确。
await ensurePanelTab("岗位", "岗位列表");
const funnel = await evaluate(`(() => {
  const root = window.__panel.root();
  if (root === null) return null;
  // FunnelLine 是 hidden ... xl:inline-flex，宽度不够时不可见；用 textContent 读，不强求可见。
  const span = [...root.querySelectorAll("span")].find((node) =>
    (node.textContent ?? "").trim().startsWith("已投递 "));
  if (span === undefined) return null;
  const hit = /有回复 (\\d+)/.exec(span.textContent);
  return hit === null ? null : Number(hit[1]);
})()`);
assert(typeof funnel === "number" && funnel >= 1, `漏斗显示「有回复 ${funnel}」（≥1）`);

// ———————————————— 4. 招呼语 ————————————————

console.log("④ 招呼语");
await openJobRow(title);
await shot("detail");
assert(await evaluate(`window.__panel.root().innerText.includes("招呼语")`), "详情面板里有「招呼语」区块");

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

// 面板跟着 domain:changed 刷新：招呼语区块显示确认状态。
await sleep(1200);
const greetingShown = await evaluate(`window.__panel.root().innerText.includes("已确认")`);
assert(greetingShown, "详情面板显示招呼语「已确认」");
await shot("greeting-confirmed");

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

// ———————————————— 5. 跳过详情 ————————————————

console.log("⑤ 跳过详情");
// 预筛跳过的原因与调整入口挂在岗位列表行「已跳过」的 Tooltip 里（详情面板本身不重复渲染原因入口）。
// 必须在列表页签激活时读：详情页签会顶替列表内容。
await ensurePanelTab("岗位", "岗位列表");
const skipTipAgain = await readSkipTooltip(skippedTitle);
assert(
  skipTipAgain.includes(skipReason) && skipTipAgain.includes("求职偏好"),
  "跳过行 tooltip 同时给出原因与「求职偏好」入口",
);

// 恢复偏好与临时模型，避免影响后续人工使用。
await evaluate(
  `window.goodjob.jobSearch.save({ scoring: { minMatchScore: null }, filters: { job: { excludeTitleWords: [] } } })`,
);
if (mockModelInjected) {
  await evaluate(
    `window.goodjob.models.save({ providers: [], defaultModel: null, subagentModel: null, autoFallback: ${modelsBefore.autoFallback === true} })`,
  );
}

// ———————————————— 6. 导出 ————————————————

console.log("⑥ 导出");
await ensurePanelTab("岗位", "岗位列表");
// 导出已简化为固定 Excel，不再有下拉格式菜单；点按钮会弹系统保存对话框，脚本不能关，
// 所以这里只核对按钮存在、可用且说明仍为「导出当前看到的岗位到 Excel」，不实际点击。
const exportButton = await evaluate(`(() => {
  const root = window.__panel.root();
  const button = [...root.querySelectorAll("button")].find((item) =>
    (item.textContent ?? "").trim() === "导出");
  if (!button) return null;
  return {
    title: button.getAttribute("title") ?? "",
    disabled: button.disabled === true,
    haspopup: button.getAttribute("aria-haspopup"),
  };
})()`);
assert(exportButton !== null, "找到「导出」按钮");
assert(
  exportButton.title.includes("Excel") && exportButton.title.includes("当前看到的岗位"),
  "导出按钮说明为只导出当前列表看到的岗位到 Excel",
);
assert(!exportButton.disabled, "有岗位时导出按钮可用");
assert(exportButton.haspopup === null, "导出不再有下拉格式菜单（固定 Excel）");
await shot("export-button");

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
