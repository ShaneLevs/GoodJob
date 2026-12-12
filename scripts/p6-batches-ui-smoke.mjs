/*
 * P6 B/C/D/E + §9 界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 求职偏好（左栏独立页）：填屏蔽公司 → 落盘 → 切模块后仍在；
 * 2. 岗位判重：同链接带追踪参数建两次 → 命中原记录；
 * 3. 预筛跳过：列表行「已跳过」+ 跳过原因与调整入口；
 * 4. 漏斗：按阶段位置计数；
 * 5. 招呼语：保存确认后锁定、CAS 冲突被拒；
 * 6. 导出：工具条下拉出现两种格式。
 *
 * P8 之后：简历 / 岗位 / 公司都在右栏数据面板里（页签条 + 「+」下拉），
 * 左栏只剩 GoodJob / 求职偏好 / 模拟面试。岗位列表是 li>button 窄行，行内没有菜单。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-batches-ui-smoke.mjs light|dark
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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
await ensurePanelTab("岗位", "岗位列表");
await sleep(1500);
await shot("jobs-states");

const skippedRow = await evaluate(`(() => {
  const row = ${jobRowExpr(skippedTitle)};
  if (row === null) return null;
  // P8：跳过原因与「求职偏好」调整入口写在「已跳过」这枚文本的 title 里。
  // 取带 title 的那个 span：父级包裹 span 的文本同样是「已跳过」，但它是容器。
  const mark = [...row.querySelectorAll("span[title]")].find((node) =>
    (node.textContent ?? "").trim() === "已跳过");
  return mark === null || mark === undefined ? null : { title: mark.getAttribute("title") ?? "" };
})()`);
assert(skippedRow !== null, "岗位列表行里显示「已跳过」");
assert(skippedRow.title.includes(skipReason), "跳过原因在行上可读（title 属性）");
assert(skippedRow.title.includes("求职偏好"), "行上给出「求职偏好」调整入口");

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
// 预筛跳过的原因与调整入口挂在岗位列表行的「已跳过」title 上（详情面板本身不重复渲染）。
// 必须在列表页签激活时读：详情页签会顶替列表内容。
await ensurePanelTab("岗位", "岗位列表");
assert(
  await evaluate(`(() => {
    const row = ${jobRowExpr(skippedTitle)};
    const mark = row === null ? null : [...row.querySelectorAll("span[title]")]
      .find((node) => (node.textContent ?? "").trim() === "已跳过");
    const title = mark === null || mark === undefined ? "" : (mark.getAttribute("title") ?? "");
    return title.includes(${JSON.stringify(skipReason)}) && title.includes("求职偏好");
  })()`),
  "跳过行同时给出原因与「求职偏好」入口",
);

// 恢复偏好，避免影响后续人工使用。
await evaluate(`window.goodjob.jobSearch.save({ scoring: { minMatchScore: null } })`);

// ———————————————— 6. 导出 ————————————————

console.log("⑥ 导出");
await ensurePanelTab("岗位", "岗位列表");
// Radix 的菜单靠 pointerdown 打开，.click() 不够。
const dispatched = await evaluate(`(() => {
  const root = window.__panel.root();
  const button = [...root.querySelectorAll("button")].find((item) => (item.textContent ?? "").trim() === "导出");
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
