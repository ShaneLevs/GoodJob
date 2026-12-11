/*
 * P2 渲染层冒烟测试（一次性脚本，不入构建）：
 * 通过 CDP（--remote-debugging-port=9223，仅隔离测试实例）驱动 UI：
 * 截图各模块页（浅 / 深两态）、用 preload API 造数、点开弹窗。
 *
 * P8 之后：简历 / 岗位 / 公司都在右栏数据面板里（页签条 + 「+」下拉），
 * 左栏只剩 GoodJob / 求职偏好 / 面试。本脚本先确保右栏开着，再用页签切面板。
 *
 * 用法：node scripts/p2-ui-smoke.mjs <mode light|dark> <tag>
 */
import { writeFileSync } from "node:fs";
import { dismissOnboarding } from "./lib/test-home.mjs";

const PORT = 9223;
const mode = process.argv[2] ?? "light";
const tag = process.argv[3] ?? mode;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === "page" && t.url.includes("index.html"));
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
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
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
    throw new Error(`eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 400)}\n${expression.slice(0, 200)}`);
  }
  return result.result.value;
}

async function shot(name) {
  await sleep(600);
  const data = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`/tmp/p2ui-${tag}-${name}.png`, Buffer.from(data.data, "base64"));
  console.log(`shot ${name}`);
}

async function clickByText(selector, text) {
  const ok = await evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((n) => n.textContent.includes(${JSON.stringify(text)}));
    if (!el) return false;
    window.__tap(el);
    return true;
  })()`);
  if (!ok) throw new Error(`click target not found: ${selector} ${text}`);
}

const TAP_SETUP = `(() => {
  window.__tap = (el) => {
    // Radix 触发器吃 pointerdown，普通按钮吃 click：补全一整套指针序列。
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

await evaluate(TAP_SETUP);

const TABS = {
  resume: { tabLabel: "简历", menuText: "简历" },
  jobs: { tabLabel: "岗位", menuText: "岗位列表" },
  companies: { tabLabel: "公司", menuText: "公司列表" },
};

/**
 * 右栏停在某个列表页签上（P8：左栏不再有简历 / 岗位 / 公司）。
 * 先确保右栏开着；页签已存在就直接切过去，否则用页签条右侧的「+」新开一个。
 */
async function ensurePanelTab({ tabLabel, menuText }) {
  const open = await evaluate(`(() => {
    if (window.__panel.root() !== null) return true;
    const button = [...document.querySelectorAll("button")].find((node) =>
      (node.getAttribute("aria-label") ?? "").startsWith("展开数据面板"));
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
  if (!open) throw new Error("右栏数据面板打不开");
  await sleep(350);

  for (let attempt = 0; attempt < 2; attempt++) {
    if (await evaluate(`window.__panel.tapTab(${JSON.stringify(tabLabel)})`)) {
      await sleep(650);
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
    await sleep(650);
  }
  throw new Error(`右栏页签里找不到「${tabLabel}」`);
}

/** 轮询到条件成立（页签标题是异步取的数据，短暂显示兜底名）。 */
async function waitFor(expression, timeoutMs = 4000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
}

/** 点岗位列表里的一行，打开 `job:<id>` 详情面板（行是 li 里的 button，没有 tr / 行菜单）。 */
async function openJobRow(title) {
  await ensurePanelTab(TABS.jobs);
  const ok = await evaluate(`(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    const row = [...root.querySelectorAll("li button")]
      .find((node) => (node.textContent ?? "").includes(${JSON.stringify(title)}));
    if (row === undefined) return false;
    window.__tap(row);
    return true;
  })()`);
  if (!ok) throw new Error(`岗位列表里找不到「${title}」这一行`);
  await sleep(500);
  // 页签标题来自异步拉的岗位表，先等它从「岗位」变成真实标题。
  await waitFor(
    `window.__panel.activeLabel().includes(${JSON.stringify(title)})`,
    5000,
    `job 页签标题变成「${title}」`,
  );
  const header = await evaluate(`(() => {
    const root = window.__panel.root();
    const h2 = root === null ? null : root.querySelector("h2");
    return h2 === null ? "" : (h2.textContent ?? "").trim();
  })()`);
  if (!header.includes(title)) throw new Error(`详情面板头没有标题「${title}」（${header}）`);
}

/** 点公司列表里的一行，打开 `company:<id>` 面板。 */
async function openCompanyRow(name) {
  await ensurePanelTab(TABS.companies);
  const ok = await evaluate(`(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    const row = [...root.querySelectorAll("li button")]
      .find((node) => (node.textContent ?? "").includes(${JSON.stringify(name)}));
    if (row === undefined) return false;
    window.__tap(row);
    return true;
  })()`);
  if (!ok) throw new Error(`公司列表里找不到「${name}」这一行`);
  await sleep(500);
  await waitFor(
    `window.__panel.activeLabel().includes(${JSON.stringify(name)})`,
    5000,
    `company 页签标题变成「${name}」`,
  );
}

await send("Runtime.enable");
await send("Page.enable");
// 隔离实例首次启动会弹新手引导，先关掉，否则遮罩挡住右栏与左栏的点击。
await dismissOnboarding(evaluate, sleep);
// 等 React 挂载 + 首屏数据到位：窗口刚打开时 CDP 已经能连上，但 DOM 还是空的。
await waitFor(
  `typeof window.goodjob === "object" &&
   (document.querySelector('section[aria-label="数据面板"]') !== null ||
    [...document.querySelectorAll("button")].some((node) =>
      (node.getAttribute("aria-label") ?? "").includes("数据面板")))`,
  20000,
  "应用首屏挂载",
);
await sleep(800);

// 0. 首页（右栏默认停着主简历面板，回归）
await ensurePanelTab(TABS.resume);
await shot("0-resume");

// 1. 造数（走 preload API，与真实用户操作同一通道）
const seed = await evaluate(`(async () => {
  const g = window.goodjob;
  const jobs = await g.jobs.list();
  const co = (await g.companies.list()).find((c) => c.name === "字节跳动")
    ?? (await g.companies.create({ name: "字节跳动", industry: "互联网", city: "北京", scale: "10000+ 人", source: "官网" }));
  const co2 = (await g.companies.list()).find((c) => c.name === "蔚来汽车")
    ?? (await g.companies.create({ name: "蔚来汽车", industry: "智能汽车", city: "上海", scale: "20000+ 人", source: "招聘平台" }));
  await g.companies.update(co.id, { research: "## 调研\\n- 视频化业务为主，海外增长快（来源：官网，2026-10）" });
  // jobs.create 是判重入口（P6-B）：返回 { job, created, duplicateOf }。
  // 重复跑时直接复用已有记录，并把时间线补齐（上次跑到一半失败会留下半成品）。
  const ensureJob = async (patch) => {
    const hit = (await g.jobs.list()).find((j) => j.title === patch.title);
    if (hit !== undefined) return hit;
    const { job } = await g.jobs.create(patch);
    return job;
  };
  const job = await ensureJob({ title: "资深前端工程师", companyId: co.id, salaryBand: "35-60k·15薪", jd: "## 职责\\n- 负责跨端编辑器\\n## 要求\\n- 5 年以上前端经验", note: "官网投递" });
  const job2 = await ensureJob({ title: "前端架构师", companyId: co2.id, salaryBand: "45-70k", jd: "负责基础设施", note: "内推" });
  const stages = (await g.pipeline.get()).stages.map((s) => s.name);
  const jobFresh = (await g.jobs.list()).find((x) => x.id === job.id);
  if (jobFresh.timeline.length === 0) {
    await g.jobs.advance(job.id, stages[0], "官网");
    await g.jobs.advance(job.id, stages[1] ?? stages[0], "HR 电话");
  }
  const job2Fresh = (await g.jobs.list()).find((x) => x.id === job2.id);
  if (job2Fresh.timeline.length === 0) await g.jobs.advance(job2.id, stages[0], "内推人小王");
  await g.jobs.update(job2.id, { offer: { salary: "50k·16薪", equity: "RSU $120k", note: "月底给答复" } });
  await g.resume.scripts.save(job.id, "# 自我介绍\\n五年前端，做过编辑器。");
  await g.resume.scripts.finalize(job.id);
  return "seeded";
})()`);
console.log(seed);

// 2. 公司列表（右栏）+ 新建公司弹窗 + 公司详情面板
await ensurePanelTab(TABS.companies);
const companyRows = await evaluate(`window.__panel.root().querySelectorAll("li button").length`);
if (companyRows < 2) throw new Error(`公司列表应有 ≥ 2 行，实际 ${companyRows}`);
await shot("1-companies");
// 新建公司弹窗
await evaluate(`(() => {
  const root = window.__panel.root();
  const button = [...root.querySelectorAll("button")]
    .find((node) => (node.textContent ?? "").trim().includes("新建公司"));
  if (button === undefined) throw new Error("新建公司按钮不在公司面板里");
  window.__tap(button);
  return true;
})()`);
await shot("2-company-dialog");
await closeDialog();
// 点行 → company:<id> 详情面板（不再是行菜单 + 弹窗）
await ensurePanelTab(TABS.companies);
await openCompanyRow("字节跳动");
await shot("3-company-detail");

// 3. 岗位列表（右栏，有数据 + 排序）：chip 只有「最近更新 / 匹配度 / 投递」
await ensurePanelTab(TABS.jobs);
const jobRows = await evaluate(`window.__panel.root().querySelectorAll("li button").length`);
if (jobRows < 2) throw new Error(`岗位列表应有 ≥ 2 行，实际 ${jobRows}`);
const sortChip = `(() => {
  const root = window.__panel.root();
  const chip = [...root.querySelectorAll("button")]
    .find((node) => (node.textContent ?? "").trim().startsWith("匹配度"));
  return chip === undefined ? null : chip.textContent.trim();
})()`;
const beforeSort = await evaluate(sortChip);
if (beforeSort === null) throw new Error("岗位列表工具条里找不到「匹配度」排序 chip");
const tapChip = `(() => {
  const root = window.__panel.root();
  const chip = [...root.querySelectorAll("button")]
    .find((node) => (node.textContent ?? "").trim().startsWith("匹配度"));
  if (chip === undefined) return false;
  window.__tap(chip);
  return true;
})()`;
await evaluate(tapChip);
await sleep(300);
const sortedAsc = await evaluate(sortChip);
if (!sortedAsc.includes("↑")) throw new Error(`点击「匹配度」后没有按升序激活（${sortedAsc}）`);
await evaluate(tapChip);
await sleep(300);
const sortedDesc = await evaluate(sortChip);
if (!sortedDesc.includes("↓")) throw new Error(`再点一次没有切到降序（${sortedDesc}）`);
await shot("4-jobs");

// 话术管理弹窗（资深前端那条话术已定稿）：详情面板头部按钮，直接按文本点
await focusJobDetail("资深前端");
await shot("4a-job-detail");
/**
 * 关弹窗：用 Radix 自带的 X（`[data-slot=dialog-close]`），不要按 Esc——
 * PanelDock 的 Esc 兜底会把右栏整体收起来，后续步骤就找不到面板了。
 */
async function closeDialog() {
  const closed = await evaluate(`(() => {
    const button = document.querySelector('[data-slot="dialog-content"] [data-slot="dialog-close"]');
    if (button === null) return false;
    window.__tap(button);
    return true;
  })()`);
  await sleep(400);
  return closed;
}

/** 右栏停在某份岗位详情上：已经在看它就直接用，否则回列表点行。 */
async function focusJobDetail(title) {
  const already = await evaluate(`(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    const h2 = root.querySelector("h2");
    return h2 !== null && (h2.textContent ?? "").includes(${JSON.stringify(title)});
  })()`);
  if (already) return;
  await openJobRow(title);
}

const tappedScript = await evaluate(`window.__panel.tapByText("button", "话术")`);
if (!tappedScript) throw new Error("详情面板里找不到「话术」按钮");
await shot("4b-script");
await closeDialog();
await shot("5-job-detail");

// 4. 推进弹窗（面板头部的「推进」；没投过时按钮叫「标记投递」）+ 流水线弹窗（列表工具条）
await focusJobDetail("资深前端");
const tappedAdvance = await evaluate(`(() => {
  const root = window.__panel.root();
  if (root === null) return false;
  const button = [...root.querySelectorAll("button")].find((node) => {
    const text = (node.textContent ?? "").trim();
    return text === "推进" || text === "标记投递";
  });
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
if (!tappedAdvance) throw new Error("详情面板里找不到「推进 / 标记投递」按钮");
await shot("6-advance");
await closeDialog();
await ensurePanelTab(TABS.jobs);
const tappedPipeline = await evaluate(`window.__panel.tapByText("button", "流水线")`);
if (!tappedPipeline) throw new Error("岗位列表工具条里找不到「流水线」按钮");
await shot("7-pipeline");
await closeDialog();

// 5. Offer 勾选 + 对比：再补一条 Offer，重载后两条都可勾选
await evaluate(`(async () => {
  const jobs = await window.goodjob.jobs.list();
  const first = jobs.find((j) => j.offer === null);
  if (first) await window.goodjob.jobs.update(first.id, { offer: { salary: "38k·16薪", equity: "签字费 5 万", note: "要求两周内答复" } });
  return "ok";
})()`);
await send("Page.reload");
await sleep(1800);
await evaluate(TAP_SETUP);
await waitFor(
  `typeof window.goodjob === "object" &&
   [...document.querySelectorAll("button")].some((node) =>
     (node.getAttribute("aria-label") ?? "").includes("数据面板"))`,
  20000,
  "重载后应用挂载",
);
await ensurePanelTab(TABS.jobs);
await evaluate(`(() => {
  const boxes = [...window.__panel.root().querySelectorAll('input[type="checkbox"][aria-label*="对比"]')];
  if (boxes.length < 2) throw new Error("expected 2 offer checkboxes, got " + boxes.length);
  for (const box of boxes) window.__tap(box);
  return true;
})()`);
await sleep(300);
await clickByText("button", "对比 Offer");
await shot("8-offer-compare");
await closeDialog();

// 6. 岗位编辑弹窗（含投递备注 / Offer）：详情面板头部的「编辑」
await openJobRow("资深前端");
const tappedEdit = await evaluate(`window.__panel.tapByText("button", "编辑")`);
if (!tappedEdit) throw new Error("详情面板里找不到「编辑」按钮");
await shot("9-job-edit");
await closeDialog();

console.log("done", tag);
ws.close();
process.exit(0);
