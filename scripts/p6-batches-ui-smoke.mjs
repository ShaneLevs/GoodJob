/*
 * P6 B/C/D/E + §9 界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 求职偏好（左栏独立页）：填屏蔽公司 → 落盘 → 切模块后仍在；
 * 2. 岗位判重：同链接带追踪参数建两次 → 命中原记录；
 * 3. 预筛跳过：走真实 job-match 硬筛写回，列表行「已跳过」+ hover tooltip 里的跳过原因与调整入口，
 *    岗位详情只出现「强制重跑」与「只对本次忽略硬筛」说明；
 * 4. 漏斗：按阶段位置计数；
 * 5. 投递文案弹窗：紧凑入口、双字段页签、未保存确认、生成同步、锁定与 CAS；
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
import http from "node:http";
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

// Isolated test instance: always point the mock model at this local server so p6 never calls a real model.
const mockModel = { introVersion: 0, prompts: [] };
const mockModelServer = http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {}
    const promptText = JSON.stringify(body);
    mockModel.prompts.push(promptText);
    if (!promptText.includes("岗位定制的自我介绍")) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { message: "p6 mock 只处理 dialog 的自我介绍生成" } }));
      return;
    }
    mockModel.introVersion += 1;
    const content = JSON.stringify({
      text: `我是有五年经验的前端工程师，负责支付与检索项目。这是第 ${mockModel.introVersion} 版 AI 自我介绍。`,
    });
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        id: `chatcmpl-p6-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? "p6-model",
        choices: [
          { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
      }),
    );
  });
});
await new Promise((resolve) => mockModelServer.listen(0, "127.0.0.1", resolve));
const mockModelPort = mockModelServer.address().port;
const modelsBefore = await evaluate(`window.goodjob.models.get()`);
await evaluate(`window.goodjob.models.save({
  providers: [{
    id: "mock-p6", name: "P6 Mock", protocol: "openai-chat",
    baseURL: "http://127.0.0.1:${mockModelPort}/v1", enabled: true, apiKey: "test-key",
    models: [{
      id: "p6-model", name: "P6 Model", enabled: true,
      contextWindow: 128000, maxOutputTokens: 8192,
      toolCall: false, structuredOutput: false
    }]
  }],
  defaultModel: { providerId: "mock-p6", modelId: "p6-model" },
  autoFallback: false
})`);
await sleep(250);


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
// 同一实例重复跑会累积岗位：只要求「简历通过」计数 ≥ 1 且格式正确。
await ensurePanelTab("岗位", "岗位列表");
const funnel = await evaluate(`(() => {
  const root = window.__panel.root();
  if (root === null) return null;
  // FunnelLine 是 hidden ... xl:inline-flex，宽度不够时不可见；用 textContent 读，不强求可见。
  const span = [...root.querySelectorAll("span")].find((node) =>
    (node.textContent ?? "").trim().startsWith("已投递 "));
  if (span === undefined) return null;
  const hit = /简历通过 (\\d+)/.exec(span.textContent);
  return hit === null ? null : Number(hit[1]);
})()`);
assert(typeof funnel === "number" && funnel >= 1, `漏斗显示「简历通过 ${funnel}」（≥1）`);

// ———————————————— 4. 投递文案弹窗 ————————————————

async function waitForCopy(expression, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await sleep(150);
  }
  throw new Error(`等待超时：${label}`);
}

console.log("④ 投递文案弹窗");
await openJobRow(title);
await shot("detail");
const compactInfo = await evaluate(`(() => {
  const root = window.__panel.root();
  if (root === null) return null;
  const visible = (el) => el.getClientRects().length > 0;
  const text = root.innerText;
  const buttons = [...root.querySelectorAll("button")].filter(visible);
  return {
    text,
    visibleTextareas: [...root.querySelectorAll("textarea")].filter(visible).length,
    inlineActions: buttons.filter((b) =>
      ["生成草稿", "重新生成", "确认这版", "保存修改", "保存草稿"].includes((b.textContent ?? "").trim()),
    ).length,
    openButton: buttons.some((b) => (b.textContent ?? "").trim() === "打开投递文案"),
  };
})()`);
assert(compactInfo !== null, "详情面板可读");
assert(compactInfo.text.includes("投递文案"), "详情面板有「投递文案」摘要区");
assert(
  compactInfo.text.includes("招呼语") && compactInfo.text.includes("自我介绍"),
  "摘要区同时显示招呼语与自我介绍",
);
assert(compactInfo.text.includes("未生成"), "未生成字段显示「未生成」");
assert(compactInfo.openButton, "摘要区提供「打开投递文案」入口");
assert(compactInfo.visibleTextareas === 0, "详情页不再内联大编辑框（没有可见 textarea）");
assert(compactInfo.inlineActions === 0, "详情页不再内联生成 / 确认等操作按钮");
const openCopyDialog = async () => {
  const opened = await evaluate(`(() => {
    const root = window.__panel.root();
    const button = [...root.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").trim() === "打开投递文案");
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
  assert(opened, "点击「打开投递文案」");
  await waitForCopy(
    `(() => {
      const dlg = document.querySelector('[data-slot="dialog-content"]');
      return dlg !== null && dlg.getClientRects().length > 0 && dlg.innerText.includes("· 投递文案");
    })()`,
    "投递文案弹窗打开",
  );
};
const clickDialogButton = (text) =>
  evaluate(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return false;
    const button = [...dlg.querySelectorAll("button")].find((b) =>
      b.getClientRects().length > 0 && (b.textContent ?? "").trim() === ${JSON.stringify(text)});
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
const clickCopyTab = async (label) => {
  const field = label === "招呼语" ? "greeting" : "selfIntro";
  const ok = await evaluate(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return false;
    const tab = [...dlg.querySelectorAll('[role="tab"]')].find((b) =>
      (b.textContent ?? "").trim() === ${JSON.stringify(label)});
    if (tab === undefined) return false;
    window.__tap(tab);
    return true;
  })()`);
  assert(ok, `切到投递文案「${label}」页签`);
  await waitForCopy(
    `(() => {
      const dlg = document.querySelector('[data-slot="dialog-content"]');
      if (dlg === null) return false;
      const fields = [...dlg.querySelectorAll("[data-copy-field]")];
      return fields.some((f) =>
        f.getAttribute("data-copy-field") === ${JSON.stringify(field)} && f.getClientRects().length > 0);
    })()`,
    `「${label}」页签显示`,
  );
};
const visibleCopyTextarea = () =>
  evaluate(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return null;
    const ta = [...dlg.querySelectorAll("textarea")].find((el) => el.getClientRects().length > 0);
    if (ta === undefined) return null;
    return { label: ta.getAttribute("aria-label") ?? "", value: ta.value, placeholder: ta.getAttribute("placeholder") ?? "" };
  })()`);
const setCopyTextarea = async (value) => {
  const ok = await evaluate(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return false;
    const ta = [...dlg.querySelectorAll("textarea")].find((el) => el.getClientRects().length > 0);
    if (ta === undefined) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(value)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  assert(ok, "能编辑当前页签的投递文案输入框");
};
const setCopyRequirement = async (value) => {
  const ok = await evaluate(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return false;
    const input = [...dlg.querySelectorAll("input")].find((el) =>
      el.getClientRects().length > 0 && (el.getAttribute("aria-label") ?? "").endsWith("额外要求"));
    if (input === undefined) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  assert(ok, "能填写当前页签的「额外要求」输入框");
};
const currentCopyJobId = `(await window.goodjob.jobs.list()).find((job) => job.title === ${JSON.stringify(title)})?.id`;
await openCopyDialog();
const dialogBasics = await evaluate(`(() => {
  const dlg = document.querySelector('[data-slot="dialog-content"]');
  if (dlg === null) return null;
  const visible = (el) => el.getClientRects().length > 0;
  return {
    text: dlg.innerText,
    tabs: [...dlg.querySelectorAll('[role="tab"]')].filter(visible).map((el) => (el.textContent ?? "").trim()),
    textareas: [...dlg.querySelectorAll("textarea")].filter(visible).map((el) => ({
      label: el.getAttribute("aria-label") ?? "",
      value: el.value,
      placeholder: el.getAttribute("placeholder") ?? "",
    })),
    inputs: [...dlg.querySelectorAll("input")].filter(visible).map((el) => ({
      label: el.getAttribute("aria-label") ?? "",
      placeholder: el.getAttribute("placeholder") ?? "",
      disabled: el.disabled === true,
    })),
  };
})()`);
assert(dialogBasics !== null, "投递文案弹窗可读");
assert(dialogBasics.text.includes(`${title} · 投递文案`), "弹窗标题包含岗位名与「投递文案」");
assert(
  dialogBasics.tabs.includes("招呼语") && dialogBasics.tabs.includes("自我介绍"),
  "弹窗有招呼语 / 自我介绍两个页签",
);
assert(dialogBasics.textareas.length === 1, "同一时间只显示当前页签的输入框");
assert(
  dialogBasics.textareas[0].label === "招呼语正文" && dialogBasics.text.includes("还没有生成"),
  "默认招呼语页签显示未生成状态与正文输入框",
);
assert(
  dialogBasics.inputs.some((input) => input.label === "招呼语额外要求") &&
    dialogBasics.text.includes("额外要求（可选）"),
  "招呼语页签提供「额外要求（可选）」输入框",
);

await setCopyTextarea("临时未保存的招呼语草稿");
await clickCopyTab("自我介绍");
const selfIntroInitial = await visibleCopyTextarea();
assert(
  selfIntroInitial !== null && selfIntroInitial.label === "自我介绍正文",
  "自我介绍页签显示自己的正文输入框",
);
assert(
  selfIntroInitial.placeholder.includes("自我介绍") &&
    (await evaluate(`document.querySelector('[data-copy-field="selfIntro"]').innerText.includes("还没有生成")`)),
  "未生成的自我介绍页签显示输入框占位与「还没有生成」状态",
);
assert(
  await evaluate(`(() => {
    const input = document.querySelector('[data-copy-field="selfIntro"] input[aria-label="自我介绍额外要求"]');
    return input !== null && input.getClientRects().length > 0;
  })()`),
  "自我介绍页签提供自己的「额外要求（可选）」输入框",
);
await setCopyTextarea("临时未保存的自我介绍草稿");
await clickCopyTab("招呼语");
let draftAfterSwitch = await visibleCopyTextarea();
assert(
  draftAfterSwitch !== null && draftAfterSwitch.value === "临时未保存的招呼语草稿",
  "切到自我介绍再切回，招呼语未保存草稿仍在",
);
await clickCopyTab("自我介绍");
draftAfterSwitch = await visibleCopyTextarea();
assert(
  draftAfterSwitch !== null && draftAfterSwitch.value === "临时未保存的自我介绍草稿",
  "切换页签后自我介绍未保存草稿仍在",
);
await shot("copy-dialog-draft");
assert(await clickDialogButton("关闭"), "有未保存草稿时点「关闭」");
await waitForCopy(
  `(() => {
    const alert = document.querySelector('[data-slot="alert-dialog-content"]');
    return alert !== null && alert.getClientRects().length > 0 && alert.innerText.includes("有未保存的修改");
  })()`,
  "先弹未保存确认",
);
assert(
  await evaluate(`(() => {
    const alert = document.querySelector('[data-slot="alert-dialog-content"]');
    const text = alert?.innerText ?? "";
    return text.includes("继续编辑") && text.includes("放弃并关闭");
  })()`),
  "未保存确认提供「继续编辑」与「放弃并关闭」",
);
let tapped = await evaluate(`(() => {
  const alert = document.querySelector('[data-slot="alert-dialog-content"]');
  const button = [...alert.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "继续编辑");
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
assert(tapped, "点「继续编辑」");
await waitForCopy(
  `document.querySelector('[data-slot="alert-dialog-content"]') === null`,
  "未保存确认收起",
);
draftAfterSwitch = await visibleCopyTextarea();
assert(
  draftAfterSwitch !== null && draftAfterSwitch.value === "临时未保存的自我介绍草稿",
  "继续编辑后未保存草稿仍在",
);
assert(await clickDialogButton("关闭"), "再次点「关闭」");
await waitForCopy(
  `(() => {
    const alert = document.querySelector('[data-slot="alert-dialog-content"]');
    return alert !== null && alert.getClientRects().length > 0;
  })()`,
  "再次出现未保存确认",
);
tapped = await evaluate(`(() => {
  const alert = document.querySelector('[data-slot="alert-dialog-content"]');
  const button = [...alert.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "放弃并关闭");
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
assert(tapped, "点「放弃并关闭」");
await waitForCopy(
  `document.querySelector('[data-slot="dialog-content"]') === null`,
  "弹窗关闭",
);
const afterDiscard = await evaluate(`(() => {
  const root = window.__panel.root();
  return root === null ? "" : root.innerText;
})()`);
assert(!afterDiscard.includes("临时未保存"), "放弃并关闭后没有保存临时草稿");
assert(
  await evaluate(`(() => {
    const root = window.__panel.root();
    return [...root.querySelectorAll("textarea")].every((el) => el.getClientRects().length === 0);
  })()`),
  "关闭弹窗后回到紧凑摘要（没有可见编辑框）",
);
// 招呼语保持原保存 / 确认 / CAS；弹窗同步并锁定。
await openCopyDialog();
const greeting = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  if (!jobId) return null;
  await window.goodjob.jobGreeting.save(jobId, {
    text: "您好，我有五年 B 端系统经验，做过招聘平台的检索与投递链路。",
    source: "manual",
    confirm: true,
  });
  return (await window.goodjob.jobs.list()).find((item) => item.id === jobId).greeting;
})()`);
assert(greeting !== null && greeting.confirmedAt !== null, "招呼语保存并确认（confirmedAt 非空）");
console.log(`    质量提醒：${JSON.stringify(greeting.styleNotes)}`);
await waitForCopy(
  `(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (dlg === null) return false;
    const field = dlg.querySelector('[data-copy-field="greeting"]');
    const ta = field?.querySelector("textarea");
    return field !== null && field.getClientRects().length > 0
      && field.innerText.includes("已确认 ·")
      && ta?.value === ${JSON.stringify(greeting.text)};
  })()`,
  "后台保存招呼语后弹窗同步确认状态与正文",
);
const greetingLocked = await evaluate(`(() => {
  const field = document.querySelector('[data-copy-field="greeting"]');
  if (field === null) return null;
  const buttons = [...field.querySelectorAll("button")];
  const regen = buttons.find((b) => ["重新生成", "生成草稿"].includes((b.textContent ?? "").trim()));
  const saveEdit = buttons.find((b) => (b.textContent ?? "").trim() === "保存修改");
  const requirements = field.querySelector('input[aria-label="招呼语额外要求"]');
  return {
    regenDisabled: regen?.disabled === true,
    regenTitle: regen?.getAttribute("title") ?? "",
    hasSaveEdit: saveEdit !== undefined,
    noSaveDraft: !buttons.some((b) => (b.textContent ?? "").trim() === "保存草稿"),
    requirementsDisabled: requirements?.disabled === true,
  };
})()`);
assert(
  greetingLocked !== null && greetingLocked.regenDisabled && greetingLocked.regenTitle.includes("已人工确认"),
  "招呼语已确认：重新生成按钮禁用并说明已锁定",
);
assert(
  greetingLocked.hasSaveEdit && greetingLocked.noSaveDraft,
  "招呼语已确认：保存修改按钮可用且不再显示保存草稿",
);
assert(greetingLocked.requirementsDisabled, "招呼语已确认：「额外要求」输入框禁用");
await shot("copy-dialog-greeting-confirmed");
assert(await clickDialogButton("关闭"), "关闭已确认的招呼语弹窗（无未保存修改）");
await waitForCopy(
  `document.querySelector('[data-slot="dialog-content"]') === null`,
  "已确认招呼语弹窗关闭",
);

const casRejected = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  try {
    await window.goodjob.jobGreeting.save(jobId, { text: "覆盖尝试", source: "ai", expectedText: "旧文本" });
    return "accepted";
  } catch (error) {
    return String(error.message ?? error);
  }
})()`);
assert(casRejected.includes("改过了"), "招呼语 CAS 冲突被拒绝（不静默覆盖）");
// 自我介绍：独立 AI 生成、编辑时新版到达提示、重新载入、复制、确认锁定、CAS。
await openCopyDialog();
await clickCopyTab("自我介绍");
const selfIntroBefore = await evaluate(`(() => {
  const field = document.querySelector('[data-copy-field="selfIntro"]');
  return field === null ? null : {
    visible: field.getClientRects().length > 0,
    text: field.innerText,
    generate: [...field.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim() === "生成草稿"),
  };
})()`);
assert(
  selfIntroBefore !== null && selfIntroBefore.visible &&
    selfIntroBefore.text.includes("还没有生成") && selfIntroBefore.generate,
  "自我介绍未生成：显示「生成草稿」且可操作",
);
const SELF_INTRO_REQ = "重点讲支付稳定性，控制在 250 字以内";
await setCopyRequirement(SELF_INTRO_REQ);
const clickedGenerate = await evaluate(`(() => {
  const field = document.querySelector('[data-copy-field="selfIntro"]');
  if (field === null) return false;
  const button = [...field.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "生成草稿");
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
assert(clickedGenerate, "点击自我介绍「生成草稿」提交 job-self-intro 任务");
const aiIntro1 = "我是有五年经验的前端工程师，负责支付与检索项目。这是第 1 版 AI 自我介绍。";
await waitForCopy(
  `(() => {
    const field = document.querySelector('[data-copy-field="selfIntro"]');
    const ta = field?.querySelector("textarea");
    return field !== null && ta?.value === ${JSON.stringify(aiIntro1)}
      && field.innerText.includes("草稿（待确认）") && field.innerText.includes("AI 生成");
  })()`,
  "后台生成完成：自我介绍弹窗自动同步 AI 草稿、待确认与 AI 生成徽标",
  12000,
);
assert(
  mockModel.prompts.some((prompt) => prompt.includes(SELF_INTRO_REQ)),
  "自我介绍生成把「额外要求」传进模型提示词",
);
const afterAi = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  const job = (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
  return { selfIntro: job.selfIntro, greeting: job.greeting };
})()`);
assert(
  afterAi.selfIntro !== null && afterAi.selfIntro.text === aiIntro1 && afterAi.selfIntro.confirmedAt === null,
  "AI 草稿落库且未确认",
);
assert(
  afterAi.greeting.text === greeting.text && afterAi.greeting.confirmedAt === greeting.confirmedAt,
  "生成自我介绍没有改动已确认的招呼语",
);
await shot("copy-dialog-ai-draft");
await setCopyTextarea("我在编辑中的本地自我介绍草稿");
const REGEN_REQ = "更口语化，突出检索项目";
await setCopyRequirement(REGEN_REQ);
const clickedRegen = await evaluate(`(() => {
  const field = document.querySelector('[data-copy-field="selfIntro"]');
  if (field === null) return false;
  const button = [...field.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "重新生成");
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
assert(clickedRegen, "本地有未保存编辑时点击「重新生成」");
const aiIntro2 = "我是有五年经验的前端工程师，负责支付与检索项目。这是第 2 版 AI 自我介绍。";
await waitForCopy(
  `(() => {
    const field = document.querySelector('[data-copy-field="selfIntro"]');
    const ta = field?.querySelector("textarea");
    const status = field?.querySelector('[role="status"]');
    return field !== null && ta?.value === "我在编辑中的本地自我介绍草稿"
      && status !== null && status !== undefined && status.innerText.includes("有新版到了")
      && field.innerText.includes("重新载入新版");
  })()`,
  "新版到达且本地有编辑：不覆盖草稿，提示新版已到并可重新载入",
  12000,
);
assert(
  mockModel.prompts.some((prompt) => prompt.includes(REGEN_REQ)),
  "重新生成时把新填写的「额外要求」传进模型提示词",
);
const incomingJob = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  const job = (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
  return job.selfIntro;
})()`);
assert(
  incomingJob !== null && incomingJob.text === aiIntro2 && incomingJob.confirmedAt === null,
  "新版已落库但未覆盖界面里正在编辑的本地草稿",
);
await shot("copy-dialog-incoming");
const clickedReload = await evaluate(`(() => {
  const field = document.querySelector('[data-copy-field="selfIntro"]');
  if (field === null) return false;
  const button = [...field.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "重新载入新版");
  if (button === undefined) return false;
  window.__tap(button);
  return true;
})()`);
assert(clickedReload, "点「重新载入新版」");
await waitForCopy(
  `(() => {
    const field = document.querySelector('[data-copy-field="selfIntro"]');
    const ta = field?.querySelector("textarea");
    const status = field?.querySelector('[role="status"]');
    return field !== null && ta?.value === ${JSON.stringify(aiIntro2)}
      && (status === null || status === undefined);
  })()`,
  "重新载入新版后输入框显示最新 AI 草稿且提示收起",
);
const introConfirmed = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  const before = (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
  await window.goodjob.jobSelfIntro.save(jobId, {
    text: ${JSON.stringify(aiIntro2)},
    source: "manual",
    confirm: true,
    expectedText: ${JSON.stringify(aiIntro2)},
    expectedConfirmedAt: null,
  });
  const after = (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
  return { selfIntro: after.selfIntro, greeting: after.greeting, beforeGreeting: before.greeting };
})()`);
assert(
  introConfirmed.selfIntro.confirmedAt !== null && introConfirmed.selfIntro.text === aiIntro2,
  "自我介绍独立保存并确认（confirmedAt 非空）",
);
assert(
  introConfirmed.greeting.text === greeting.text &&
    introConfirmed.greeting.confirmedAt === greeting.confirmedAt,
  "确认自我介绍不改已确认的招呼语",
);
await waitForCopy(
  `(() => {
    const field = document.querySelector('[data-copy-field="selfIntro"]');
    if (field === null) return false;
    return field.innerText.includes("已确认 ·")
      && [...field.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim() === "保存修改");
  })()`,
  "确认后弹窗自我介绍页签显示已确认与保存修改",
);
const copied = await evaluate(`(async () => {
  const clipboard = navigator.clipboard;
  const original = clipboard.writeText.bind(clipboard);
  window.__p6Copied = null;
  clipboard.writeText = (text) => {
    window.__p6Copied = text;
    return original(text).catch(() => undefined);
  };
  const field = document.querySelector('[data-copy-field="selfIntro"]');
  const button = [...field.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "复制");
  if (button === undefined) return null;
  window.__tap(button);
  for (let i = 0; i < 30 && window.__p6Copied === null; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  let label = "";
  for (let i = 0; i < 30; i += 1) {
    const fresh = [...field.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "已复制");
    if (fresh !== undefined) {
      label = "已复制";
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { text: window.__p6Copied, label };
})()`);
assert(copied !== null && copied.text === aiIntro2, "自我介绍「复制」交出当前看到的最新正文");
assert(copied.label === "已复制", "复制后按钮显示「已复制」反馈");
await shot("copy-dialog-selfintro-confirmed");
const introCasRejected = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  try {
    await window.goodjob.jobSelfIntro.save(jobId, {
      text: "覆盖尝试",
      source: "ai",
      expectedText: "不是当前正文",
    });
    return "accepted";
  } catch (error) {
    return String(error.message ?? error);
  }
})()`);
assert(
  introCasRejected.includes("自我介绍") && introCasRejected.includes("改过了"),
  "自我介绍 CAS 冲突被拒绝，错误文案指明自我介绍且不静默覆盖",
);
const afterCas = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  return (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
})()`);
assert(
  afterCas.selfIntro.text === aiIntro2 && afterCas.greeting.text === greeting.text,
  "CAS 冲突后自我介绍与招呼语正文都未被覆盖",
);

const editedConfirmed = await evaluate(`(async () => {
  const jobId = ${currentCopyJobId};
  await window.goodjob.jobSelfIntro.save(jobId, {
    text: ${JSON.stringify(aiIntro2 + " 补充一句。")},
    source: "manual",
    confirm: true,
    expectedText: ${JSON.stringify(aiIntro2)},
    expectedConfirmedAt: ${JSON.stringify(introConfirmed.selfIntro.confirmedAt)},
  });
  const after = (await window.goodjob.jobs.list()).find((item) => item.id === jobId);
  return { selfIntro: after.selfIntro, greeting: after.greeting };
})()`);
assert(
  editedConfirmed.selfIntro.text === aiIntro2 + " 补充一句。",
  "已确认的自我介绍仍可手动改稿",
);
assert(
  editedConfirmed.selfIntro.confirmedAt === introConfirmed.selfIntro.confirmedAt,
  "已确认后的手动编辑保留原 confirmedAt",
);
assert(
  editedConfirmed.greeting.text === greeting.text &&
    editedConfirmed.greeting.confirmedAt === greeting.confirmedAt,
  "手动改自我介绍不改招呼语",
);
await waitForCopy(
  `(() => {
    const field = document.querySelector('[data-copy-field="selfIntro"]');
    const ta = field?.querySelector("textarea");
    return field !== null && ta?.value === ${JSON.stringify(aiIntro2 + " 补充一句。")} && field.innerText.includes("已确认 ·");
  })()`,
  "手动改稿后弹窗同步最新正文并保持已确认",
);
assert(await clickDialogButton("关闭"), "关闭自我介绍弹窗（无未保存修改）");
await waitForCopy(
  `document.querySelector('[data-slot="dialog-content"]') === null`,
  "自我介绍弹窗关闭",
);
const summaryAfter = await evaluate(`(() => {
  const root = window.__panel.root();
  return root === null ? null : { text: root.innerText, visibleTextareas: [...root.querySelectorAll("textarea")].filter((el) => el.getClientRects().length > 0).length };
})()`);
assert(
  summaryAfter !== null &&
    (summaryAfter.text.match(/已确认 ·/g) ?? []).length >= 2 &&
    summaryAfter.visibleTextareas === 0,
  "确认后紧凑摘要同时显示两个字段「已确认 · 时间」且没有展开编辑框",
);
await shot("copy-summary-confirmed");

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
await evaluate(
  `window.goodjob.models.save({ providers: [], defaultModel: null, subagentModel: null, autoFallback: ${modelsBefore.autoFallback === true} })`,
);
await new Promise((resolve) => {
  mockModelServer.closeAllConnections?.();
  mockModelServer.close(() => resolve());
});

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
