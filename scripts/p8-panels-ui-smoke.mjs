/**
 * P8 单对话 + 数据面板走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例（自带 electron-profile 与数据目录），不调真模型。
 * 覆盖 P8 §15 验收清单里可以客观断言的部分：
 *
 * 1. 左栏只有 GoodJob / 求职偏好 / 模拟面试 / 记忆四项；简历 / 岗位 / 公司不在左栏。
 * 2. 右栏默认停着「简历」页签；顶栏按钮能收起 / 展开右栏。
 * 3. 「+」菜单能开岗位列表 / 公司列表页签；点岗位行新开 `job:<id>` 页签（不跳页）。
 * 4. 页签幂等：同一个岗位再点一次只切过去，不会出现第二个同名页签。
 * 5. 关页签不会关掉当前激活之外的那个；关掉激活页签会落回上一个页签（左边没有才用右边）。
 * 5-b. 鼠标中键点页签 = 关掉它；右键菜单能「关掉其他标签」/「关掉所有标签」。
 * 6. 拖宽手柄能改宽度、双击复位到默认 40/60；宽度与页签写进 `ui.json`，重启后恢复。
 * 7. `⤢` 放大时右栏占满主区、对话卡仍在 DOM（invisible 不卸载），缩回来还在。
 * 8. 岗位列表「导出」下拉给出 JSON / CSV 两项。
 * 9. `panel:open` 广播（main → 渲染层）能开面板、切到目标页签并只高亮一次
 *    （本脚本暂不直接注入 main 事件；页签交互与状态收敛在本脚本其余用例里覆盖）。
 * 10. `ui:save` 拒绝非法宽度 / 非法页签（revive 收敛），不把坏数据写进 ui.json。
 *
 * 用法：
 *   pnpm build
 *   node scripts/p8-panels-ui-smoke.mjs [light|dark]
 * 脚本自起隔离实例（`.tmp/p8-panels-<theme>`），跑完清理。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] ?? "light";
if (theme !== "light" && theme !== "dark") {
  console.error("用法：node scripts/p8-panels-ui-smoke.mjs [light|dark]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const assertEqual = (actual, expected, message) =>
  assert(actual === expected, `${message}（实际 ${JSON.stringify(actual)}）`);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function findTarget(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("没有找到应用页面 target（Electron 可能没起来）");
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description ?? "unknown exception");
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      errors.push(msg.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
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
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 400)}\n${expression.slice(0, 200)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `p8-panels-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p8panelssmoke";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "conversations"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "jobs"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "companies"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "面板走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
);

// 隔离实例每次都是首次启动：显式标记新手引导已完成，避免引导弹窗盖住面板截图与点击。
markOnboardingDone(dataDir);

/** 一家公司 + 两个岗位：列表与详情都需要真实行可点。 */
// 集合只认固定 id 惯例：前缀 + 12 位小写 hex。
const companyId = "co_0a1b2c3d4e5f";
const jobIds = ["job_0a1b2c3d4e01", "job_0a1b2c3d4e02"];
const now = new Date().toISOString();
fs.writeFileSync(
  path.join(workspaceDir, "companies", `${companyId}.json`),
  `${JSON.stringify(
    {
      id: companyId,
      name: "面板走查科技",
      industry: "互联网",
      scale: "500-1000 人",
      city: "上海",
      website: "https://example.com",
      source: "官网",
      registration: {
        legalName: "面板走查科技（上海）有限公司",
        creditCode: "91310000MA1SMOKE01",
        legalRepresentative: "走查",
        registeredCapital: "500 万元人民币",
        establishedAt: "2019-05-20",
        status: "存续",
        registeredAddress: "上海市徐汇区走查路 1 号",
        businessScope: "软件开发；信息技术咨询服务。",
      },
      links: {
        boss: "https://www.zhipin.com/gongsi/smoke0company0page.html",
        wenshu: "https://wenshu.court.gov.cn/",
      },
      legal: {
        checkedAt: now,
        laborDisputeCount: 1,
        summary: "1 起劳动合同纠纷，调解结案。",
      },
      research: "## 调研\n- 只读走查用（来源：脚本）",
      createdAt: now,
      updatedAt: now,
    },
    null,
    2,
  )}\n`,
);
const jobTitles = ["面板走查-后端工程师", "面板走查-前端工程师"];
jobIds.forEach((id, index) => {
  fs.writeFileSync(
    path.join(workspaceDir, "jobs", `${id}.json`),
    `${JSON.stringify(
      {
        id,
        title: jobTitles[index],
        companyId,
        url: "",
        salaryBand: "30-50k",
        baseLocation: "上海",
        hrActive: "",
        jd: "## 职责\n- 面板走查用 JD",
        note: "",
        timeline: [],
        offer: index === 0 ? { salary: "40k·15薪", equity: "0.05%", note: "" } : null,
        matchReport: null,
        prefilterSkip: null,
        greeting: null,
        sourcePlatform: "",
        sourceJobId: "",
        createdAt: now,
        updatedAt: now,
      },
      null,
      2,
    )}\n`,
  );
});

const port = await freePort();
const logFile = path.join(REPO, "logs", `p8-panels-${theme}.log`);
const logStream = fs.openSync(logFile, "w");

const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: {
      ...process.env,
      GOODJOB_HOME: home,
      GOODJOB_DATA_DIR: dataDir,
      GOODJOB_EGO_BROWSER: "/nonexistent",
    },
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

/** Radix 触发器吃 pointerdown；普通按钮吃 click。补一整套指针序列。 */
const TAP_SETUP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  return "tap ready";
})()`;

/** 页面里读当前布局快照：左栏 / 页签 / 激活页签 / 右栏开合 / 宽度。 */
const LAYOUT_EXPR = `(() => {
  const nav = document.querySelector("nav");
  const navLabels = nav
    ? [...nav.querySelectorAll("button")].map((node) => (node.textContent ?? "").trim()).filter(Boolean)
    : null;
  // 右栏页签条：是唯一一个带 aria-label「数据面板」的 section 里的第一条 toolbar 行。
  const dock = document.querySelector('section[aria-label="数据面板"]');
  const tabs = dock
    ? [...dock.querySelectorAll("[data-tab-id]")].map((node) => ({
        text: (node.querySelector("button span.truncate")?.textContent ?? "").trim(),
        current: node.querySelector('button[aria-current="page"]') !== null,
      }))
    : null;
  const grip = document.querySelector('[role="separator"][aria-label="调整面板宽度"]');
  const dockRect = dock === null ? null : dock.getBoundingClientRect();
  const row = dock === null ? null : dock.parentElement?.parentElement?.parentElement;
  const rowWidth = row === null ? 0 : row.getBoundingClientRect().width;
  return {
    navLabels,
    tabs,
    activeTab: tabs === null ? null : (tabs.find((tab) => tab.current)?.text ?? null),
    dockPresent: dock !== null,
    dockWidth: dockRect === null ? null : Math.round(dockRect.width),
    dockRatio: dockRect === null || rowWidth <= 0 ? null : dockRect.width / rowWidth,
    gripWidth: grip === null ? null : Number(grip.getAttribute("aria-valuenow")),
    gripPresent: grip !== null,
    chatTextareaPresent: document.querySelector("textarea") !== null,
  };
})()`;

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  // 等首屏渲染出来（左栏 + 一段对话容器）。
  for (let i = 0; i < 80; i++) {
    const ready = await evaluate(`document.querySelector("nav") !== null && document.querySelector("textarea") !== null`);
    if (ready) break;
    await sleep(400);
  }
  await evaluate(TAP_SETUP);
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(600);

  console.log(`P8 面板走查（theme=${theme}）`);

  // ———————————————— ① 左栏只有三项 ————————————————
  console.log("① 左栏裁剪");
  let layout = await evaluate(LAYOUT_EXPR);
  assert(layout.navLabels !== null, "左栏渲染出来了");
  assert(layout.navLabels.includes("GoodJob"), "左栏有 GoodJob 品牌位");
  assert(layout.navLabels.includes("求职偏好"), "左栏有 求职偏好");
  assert(layout.navLabels.includes("模拟面试"), "左栏有 模拟面试");
  assert(layout.navLabels.includes("记忆"), "左栏有 记忆");
  for (const gone of ["简历", "岗位", "公司"]) {
    assert(!layout.navLabels.includes(gone), `左栏不再有「${gone}」`);
  }

  // ———————————————— ② 右栏默认停着简历 ————————————————
  console.log("② 右栏默认状态");
  assert(layout.dockPresent, "右栏默认展开");
  assert(layout.tabs !== null && layout.tabs.length >= 1, "右栏至少有一个页签");
  assertEqual(layout.activeTab, "简历", "首启激活的是简历页签");
  assert(layout.gripPresent, "三栏模式有拖宽手柄");

  // ———————————————— ②-b 右栏只在主 Agent 页显示 ————————————————
  console.log("②-b 右栏只在主 Agent 页");
  const navClick = async (label) => {
    const ok = await evaluate(`(() => {
      const button = [...document.querySelectorAll("nav button")].find(
        (node) => (node.textContent ?? "").trim() === ${JSON.stringify("__LABEL__".replace("__LABEL__", label))},
      );
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`);
    assert(ok, `点左栏「${label}」`);
    await sleep(900);
  };
  for (const moduleLabel of ["求职偏好", "模拟面试", "记忆"]) {
    await navClick(moduleLabel);
    const hidden = await evaluate(`(() => ({
      dock: document.querySelector('section[aria-label="数据面板"]') !== null,
      toggle: document.querySelector('button[aria-label="收起数据面板"]') !== null ||
        document.querySelector('button[aria-label="展开数据面板"]') !== null,
      textarea: document.querySelector("textarea") !== null,
    }))()`);
    assert(!hidden.dock, `切到「${moduleLabel}」不显示右栏`);
    assert(!hidden.toggle, `切到「${moduleLabel}」顶栏没有面板按钮`);
  }
  await navClick("GoodJob");
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "简历", "回到 GoodJob 后页签原样恢复");
  assert(layout.gripPresent, "回到 GoodJob 后拖宽手柄回来");

  // ———————————————— ③ 从「+」开岗位列表，点行开 job 页签 ————————————————
  console.log("③ 开面板 + 岗位详情页签");
  const openedJobs = await evaluate(`(() => {
    const trigger = document.querySelector('button[aria-label="打开数据面板"]');
    if (!trigger) return "no trigger";
    window.__tap(trigger);
    return "ok";
  })()`);
  assertEqual(openedJobs, "ok", "找到右栏「+」按钮");
  await sleep(500);
  const pickedJobs = await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "岗位列表",
    );
    if (!item) return "no item";
    window.__tap(item);
    return "ok";
  })()`);
  assertEqual(pickedJobs, "ok", "「+」菜单里有岗位列表");
  await sleep(900);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "岗位", "岗位列表页签已激活");

  // ———————————————— ③-a Offer 行的「对比」勾选框 ————————————————
  console.log("③-a Offer 行的对比勾选框");
  const rowExpr = (extra) => `(() => {
    const row = [...document.querySelectorAll('section[aria-label="数据面板"] li')].find(
      (node) => (node.textContent ?? "").includes(${JSON.stringify(jobTitles[0])}),
    );
    if (!row) return null;
    ${extra}
  })()`;
  const checkboxInfo = await evaluate(
    rowExpr(`const box = row.querySelector('[data-slot="checkbox"]');
    return {
      native: row.querySelector('input[type="checkbox"]') !== null,
      tag: box === null ? "" : box.tagName,
      role: box === null ? "" : box.getAttribute("role"),
      checked: box === null ? "" : box.getAttribute("aria-checked"),
      boxes: document.querySelectorAll('section[aria-label="数据面板"] [data-slot="checkbox"]').length,
    };`),
  );
  assert(checkboxInfo !== null, "找到带 Offer 的岗位行");
  assert(checkboxInfo.native === false, "行里不再有原生 checkbox");
  assertEqual(checkboxInfo.tag, "BUTTON", "勾选框是 Radix 渲染的 button");
  assertEqual(checkboxInfo.role, "checkbox", "带 role=checkbox，辅助技术可读");
  assertEqual(checkboxInfo.checked, "false", "默认未勾选");
  assertEqual(checkboxInfo.boxes, 1, "只有带 Offer 的行才有勾选框");

  const toggleOnce = await evaluate(
    rowExpr(`const label = row.querySelector("label");
    if (!label) return "no label";
    window.__tap(label);
    return "ok";`),
  );
  assertEqual(toggleOnce, "ok", "点「对比」文字能切换勾选");
  await sleep(400);
  const afterToggle = await evaluate(
    rowExpr(`const box = row.querySelector('[data-slot="checkbox"]');
    return { checked: box === null ? "missing" : box.getAttribute("aria-checked") };`),
  );
  assertEqual(afterToggle.checked, "true", "勾选后 aria-checked=true");
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "岗位", "勾选不会顺手打开岗位详情页签");

  // 截图留档：勾选态下的岗位列表（Offer 行右侧多一个「对比」勾选框）。
  const shotsDirEarly = path.join(REPO, ".tmp", "p8-shots");
  fs.mkdirSync(shotsDirEarly, { recursive: true });
  const shotJobs = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(shotsDirEarly, `jobs-offer-${theme}.png`),
    Buffer.from(shotJobs.data, "base64"),
  );

  // 再点一次取消勾选，后面的用例从干净状态开始。
  await evaluate(
    rowExpr(`const label = row.querySelector("label");
    window.__tap(label);
    return "ok";`),
  );
  await sleep(400);
  const afterUntoggle = await evaluate(
    rowExpr(`const box = row.querySelector('[data-slot="checkbox"]');
    return { checked: box === null ? "missing" : box.getAttribute("aria-checked") };`),
  );
  assertEqual(afterUntoggle.checked, "false", "再点一次取消勾选");

  const jobRow = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] li button')].find(
      (node) => (node.textContent ?? "").includes(${JSON.stringify(jobTitles[0])}),
    );
    if (!button) return "no row";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(jobRow, "ok", "岗位列表里有走查岗位");
  await sleep(900);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, jobTitles[0], "点行后新开 job 页签并激活（不跳页）");
  assert(layout.tabs.some((tab) => tab.text === "岗位"), "列表页签仍在（页签叠加，不是替换）");

  // ———————————————— ③-b 公司档案：工商信息 / BOSS 链接 / 劳动争议 ————————————————
  console.log("③-b 公司档案");
  const openedPlusAgain = await evaluate(`(() => {
    const trigger = document.querySelector('button[aria-label="打开数据面板"]');
    if (!trigger) return "no trigger";
    window.__tap(trigger);
    return "ok";
  })()`);
  assertEqual(openedPlusAgain, "ok", "再次打开「+」菜单");
  await sleep(500);
  const pickedCompanies = await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "公司列表",
    );
    if (!item) return "no item";
    window.__tap(item);
    return "ok";
  })()`);
  assertEqual(pickedCompanies, "ok", "「+」菜单里有公司列表");
  await sleep(900);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "公司", "公司列表页签已激活");
  const companyRow = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] li button')].find(
      (node) => (node.textContent ?? "").includes("面板走查科技"),
    );
    if (!button) return "no row";
    if (!(button.textContent ?? "").includes("2 个岗位")) return "no count";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(companyRow, "ok", "公司列表里有走查公司且显示 2 个岗位");
  await sleep(900);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "面板走查科技", "点公司行新开 company 页签");
  const profileText = await evaluate(
    `(() => (document.querySelector('section[aria-label="数据面板"]')?.textContent ?? ""))()`,
  );
  for (const label of [
    "工商信息",
    "面板走查科技（上海）有限公司",
    "500 万元人民币",
    "注册地",
    "劳动争议",
    "1 件",
    "查看岗位（2）",
  ]) {
    assert(profileText.includes(label), `公司资料里有「${label}」`);
  }
  const bossLinkTitle = "https://www.zhipin.com/gongsi/smoke0company0page.html";
  const bossLinkShown = await evaluate(`(() => {
    return [...document.querySelectorAll('section[aria-label="数据面板"] button')]
      .some((node) => (node.getAttribute("title") ?? "") === ${JSON.stringify(bossLinkTitle)});
  })()`);
  assert(bossLinkShown, "资料页用的是记录下来的 BOSS 公司主页链接");
  const shotsDir = path.join(REPO, ".tmp", "p8-shots");
  fs.mkdirSync(shotsDir, { recursive: true });
  const shotProfile = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(shotsDir, `company-${theme}-profile.png`),
    Buffer.from(shotProfile.data, "base64"),
  );

  // 调研快照页签：按钮应显示「BOSS 公司页」，不再把搜索页当公司主页。
  const switchResearch = await evaluate(`(() => {
    const tab = [...document.querySelectorAll('section[aria-label="数据面板"] button[role="tab"]')].find(
      (node) => (node.textContent ?? "").trim() === "调研快照",
    );
    if (!tab) return "no tab";
    window.__tap(tab);
    return "ok";
  })()`);
  assertEqual(switchResearch, "ok", "能切到调研快照页签");
  await sleep(600);
  const researchButtons = await evaluate(`(() => {
    return [...document.querySelectorAll('section[aria-label="数据面板"] button')].map((node) => ({
      text: (node.textContent ?? "").trim(),
      title: node.getAttribute("title") ?? "",
    }));
  })()`);
  const bossButton = researchButtons.find((item) => item.text === "BOSS 公司页");
  assert(bossButton !== undefined, "调研页的按钮是「BOSS 公司页」");
  assertEqual(bossButton?.title, bossLinkTitle, "BOSS 按钮指向真实公司主页");
  assert(researchButtons.some((item) => item.text === "裁判文书网"), "调研页有裁判文书网入口");
  const shotResearch = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(shotsDir, `company-${theme}-research.png`),
    Buffer.from(shotResearch.data, "base64"),
  );

  // 编辑资料弹窗：工商信息 / 链接 / 劳动争议都要能回填。
  const openEdit = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
      (node) => (node.textContent ?? "").trim() === "编辑资料",
    );
    if (!button) return "no edit";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(openEdit, "ok", "能打开编辑资料弹窗");
  await sleep(600);
  const dialogText = await evaluate(
    `(() => (document.querySelector('[role="dialog"]')?.textContent ?? ""))()`,
  );
  for (const label of ["工商信息", "工商全称", "注册资本", "注册地", "劳动争议", "BOSS 公司主页"]) {
    assert(dialogText.includes(label), `编辑弹窗里有「${label}」`);
  }
  const filledCapital = await evaluate(`(() => {
    const input = document.querySelector("#company-reg-registeredCapital");
    return input ? input.value : null;
  })()`);
  assertEqual(filledCapital, "500 万元人民币", "编辑弹窗回填了注册资本");
  await evaluate(`(() => {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog) dialog.scrollTop = 520;
    return true;
  })()`);
  const shotEdit = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(shotsDir, `company-${theme}-edit.png`),
    Buffer.from(shotEdit.data, "base64"),
  );
  const closedEdit = await evaluate(`(() => {
    const cancel = [...document.querySelectorAll('[role="dialog"] button')].find(
      (node) => (node.textContent ?? "").trim() === "取消",
    );
    if (!cancel) return "no cancel";
    window.__tap(cancel);
    return "ok";
  })()`);
  assertEqual(closedEdit, "ok", "编辑弹窗能取消");
  await sleep(500);

  // 跳岗位：公司详情点「查看岗位」，切到岗位列表并把公司名筛进搜索框。
  console.log("③-c 公司详情跳岗位");
  const jumpedToJobs = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
      (node) => (node.textContent ?? "").trim().startsWith("查看岗位"),
    );
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(jumpedToJobs, "ok", "公司详情有「查看岗位」按钮");
  await sleep(700);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.activeTab, "岗位", "点「查看岗位」后切到岗位列表页签");
  const jumpedFilter = await evaluate(`(() => {
    const input = document.querySelector('section[aria-label="数据面板"] input[aria-label="搜岗位 / 公司 / JD"]');
    const rows = [...document.querySelectorAll('section[aria-label="数据面板"] li')];
    return {
      value: input ? input.value : null,
      rows: rows.length,
      text: rows.map((row) => row.textContent ?? "").join("|"),
    };
  })()`);
  assertEqual(jumpedFilter.value, "面板走查科技", "岗位搜索框里显示公司名");
  assertEqual(jumpedFilter.rows, 2, "岗位列表筛出这家公司的两个岗位");
  assert(
    jumpedFilter.text.includes("后端") && jumpedFilter.text.includes("前端"),
    "筛出来的正是这家公司的岗位",
  );

  // ———————————————— ④ 页签幂等 ————————————————
  console.log("④ 页签幂等");
  const openAgain = await evaluate(`(() => {
    const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [data-tab-id]')].find(
      (node) => (node.textContent ?? "").includes("岗位") && !(node.textContent ?? "").includes("走查"),
    );
    const button = tab?.querySelector("button");
    if (!button) return "no list tab";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(openAgain, "ok", "能切回岗位列表页签");
  await sleep(500);
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] li button')].find(
      (node) => (node.textContent ?? "").includes(${JSON.stringify(jobTitles[0])}),
    );
    if (button) window.__tap(button);
    return true;
  })()`);
  await sleep(700);
  layout = await evaluate(LAYOUT_EXPR);
  const sameTitleTabs = layout.tabs.filter((tab) => tab.text === jobTitles[0]).length;
  assertEqual(sameTitleTabs, 1, "同一个岗位只有一页签（幂等）");

  // ———————————————— ④-b 列表筛选跨页签保留 ————————————————
  console.log("④-b 列表筛选");
  const switchTab = async (text) => {
    const result = await evaluate(`(() => {
      const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [data-tab-id]')].find(
        (node) => (node.textContent ?? "").includes(${JSON.stringify("__TEXT__")}),
      );
      const button = tab?.querySelector("button");
      if (!button) return "no tab";
      window.__tap(button);
      return "ok";
    })()`.replace("__TEXT__", text));
    assertEqual(result, "ok", `切到「${text}」页签`);
    await sleep(500);
  };
  await switchTab("岗位");
  const filterTyped = await evaluate(`(() => {
    const input = document.querySelector('section[aria-label="数据面板"] input[aria-label="搜岗位 / 公司 / JD"]');
    if (!input) return "no input";
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "前端");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return "ok";
  })()`);
  assertEqual(filterTyped, "ok", "岗位搜索框可输入");
  await sleep(500);
  const filteredRows = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('section[aria-label="数据面板"] li')];
    return { count: rows.length, text: rows.map((row) => row.textContent ?? "").join("|") };
  })()`);
  assertEqual(filteredRows.count, 1, "搜索「前端」只留下一个岗位");
  assert(filteredRows.text.includes("前端"), "留下的是前端岗位");

  // 切到岗位详情再回来：筛选条件应该仍在（以前它住在 JobsPanel 里，卸载就丢）。
  await switchTab(jobTitles[0]);
  await switchTab("岗位");
  const filterKept = await evaluate(`(() => {
    const input = document.querySelector('section[aria-label="数据面板"] input[aria-label="搜岗位 / 公司 / JD"]');
    return {
      value: input ? input.value : null,
      rows: document.querySelectorAll('section[aria-label="数据面板"] li').length,
    };
  })()`);
  assertEqual(filterKept.value, "前端", "切页签回来后搜索词仍在");
  assertEqual(filterKept.rows, 1, "切页签回来后筛选结果仍在");
  const filterCleared = await evaluate(`(() => {
    const button = document.querySelector('section[aria-label="数据面板"] button[aria-label="清空搜索"]');
    if (!button) return "no clear";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(filterCleared, "ok", "搜索框有清空按钮");
  await sleep(500);
  const allRows = await evaluate(`document.querySelectorAll('section[aria-label="数据面板"] li').length`);
  assertEqual(allRows, jobTitles.length, "清空搜索后岗位全部回来");
  // ⑤ 要关掉岗位详情页签：先把焦点切回详情。
  await switchTab(jobTitles[0]);

  // ———————————————— ⑤ 关页签 ————————————————
  console.log("⑤ 关页签");
  layout = await evaluate(LAYOUT_EXPR);
  const tabIndexBeforeClose = layout.tabs.findIndex((tab) => tab.text === jobTitles[0]);
  const previousTab =
    tabIndexBeforeClose > 0
      ? layout.tabs[tabIndexBeforeClose - 1].text
      : layout.tabs[tabIndexBeforeClose + 1]?.text ?? null;
  const closed = await evaluate(`(() => {
    const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [data-tab-id]')].find(
      (node) => (node.textContent ?? "").includes(${JSON.stringify(jobTitles[0])}),
    );
    const close = tab?.querySelector('button[aria-label^="关闭"]');
    if (!close) return "no close";
    window.__tap(close);
    return "ok";
  })()`);
  assertEqual(closed, "ok", "页签有关闭按钮");
  await sleep(600);
  layout = await evaluate(LAYOUT_EXPR);
  assert(!layout.tabs.some((tab) => tab.text === jobTitles[0]), "关掉后页签消失");
  assert(layout.activeTab !== jobTitles[0], "关闭激活页签后落到剩下的页签");
  assertEqual(layout.activeTab, previousTab, "关闭激活页签后回到上一个页签（不是第一个）");

  // ———————————————— ⑤-b 页签的鼠标手势：中键关闭 + 右键菜单 ————————————————
  console.log("⑤-b 页签鼠标手势");
  const TABS_EXPR = `[...document.querySelectorAll('section[aria-label="数据面板"] [data-tab-id]')]`;
  const tabTexts = async () =>
    evaluate(`(${TABS_EXPR}).map((node) => (node.textContent ?? "").trim())`);
  const tabsNow = await tabTexts();
  assert(tabsNow.includes("公司"), "中键测试前停着公司列表页签");

  const middleClicked = await evaluate(`(() => {
    const tab = (${TABS_EXPR}).find((node) => (node.textContent ?? "").trim() === "公司");
    if (!tab) return "no tab";
    // 真的中键：auxclick 带 button 1，和 Chromium 在鼠标中键抬起时发的一致。
    tab.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    return "ok";
  })()`);
  assertEqual(middleClicked, "ok", "找到公司列表页签");
  await sleep(500);
  layout = await evaluate(LAYOUT_EXPR);
  assert(!layout.tabs.some((tab) => tab.text === "公司"), "鼠标中键点击关掉了该页签");
  assert(
    layout.tabs.some((tab) => tab.text === "面板走查科技"),
    "中键只关被点的那一个页签",
  );

  const contextMenuOpened = await evaluate(`(() => {
    const tab = (${TABS_EXPR}).find((node) => (node.textContent ?? "").trim() === "面板走查科技");
    if (!tab) return "no tab";
    const rect = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true,
      button: 2,
      clientX: rect.left + 8,
      clientY: rect.top + 8,
    }));
    return "ok";
  })()`);
  assertEqual(contextMenuOpened, "ok", "右键点在页签上");
  await sleep(600);
  const tabMenuText = await evaluate(`(() => {
    const menu = [...document.querySelectorAll('[role="menu"]')].pop();
    return menu === null ? "" : menu.innerText;
  })()`);
  assert(tabMenuText.includes("关掉其他标签"), "右键菜单有「关掉其他标签」");
  assert(tabMenuText.includes("关掉所有标签"), "右键菜单有「关掉所有标签」");

  const pickedCloseOthers = await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "关掉其他标签",
    );
    if (!item) return "no item";
    window.__tap(item);
    return "ok";
  })()`);
  assertEqual(pickedCloseOthers, "ok", "菜单项可点");
  await sleep(700);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(
    layout.tabs.map((tab) => tab.text).join("|"),
    "面板走查科技",
    "「关掉其他标签」只留右键点中的那个",
  );
  assertEqual(layout.activeTab, "面板走查科技", "留下的页签成为当前页签");

  // 再开两个页签，验「关掉所有标签」。
  for (const label of ["岗位列表", "公司列表"]) {
    await evaluate(`(() => {
      window.__tap(document.querySelector('button[aria-label="打开数据面板"]'));
      return true;
    })()`);
    await sleep(400);
    const picked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(
        (node) => (node.textContent ?? "").trim() === ${JSON.stringify(label)},
      );
      if (!item) return "no item";
      window.__tap(item);
      return "ok";
    })()`);
    assertEqual(picked, "ok", `「+」菜单能开${label}`);
    await sleep(700);
  }
  layout = await evaluate(LAYOUT_EXPR);
  assert(layout.tabs.length >= 3, "关掉所有标签前至少三个页签");

  const reopenedMenu = await evaluate(`(() => {
    const tab = (${TABS_EXPR})[0];
    if (!tab) return "no tab";
    const rect = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true,
      button: 2,
      clientX: rect.left + 8,
      clientY: rect.top + 8,
    }));
    return "ok";
  })()`);
  assertEqual(reopenedMenu, "ok", "再右键一次页签条");
  await sleep(600);
  const pickedCloseAll = await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "关掉所有标签",
    );
    if (!item) return "no item";
    window.__tap(item);
    return "ok";
  })()`);
  assertEqual(pickedCloseAll, "ok", "菜单里有「关掉所有标签」");
  await sleep(700);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.tabs.length, 0, "「关掉所有标签」清空页签条");
  assertEqual(layout.activeTab, null, "清空后没有当前页签");
  assert(layout.dockPresent, "页签清空后右栏仍在（空态引导）");
  const emptyHint = await evaluate(
    `(() => (document.querySelector('section[aria-label="数据面板"]')?.textContent ?? ""))()`,
  );
  assert(emptyHint.includes("用上面的「+」打开"), "空态给出开页签的引导");

  // 后面的持久化 / 放大 / 重载用例需要有页签：把简历开回来。
  await evaluate(`(() => {
    window.__tap(document.querySelector('button[aria-label="打开数据面板"]'));
    return true;
  })()`);
  await sleep(400);
  const reopenedResume = await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "简历",
    );
    if (!item) return "no item";
    window.__tap(item);
    return "ok";
  })()`);
  assertEqual(reopenedResume, "ok", "清空后还能从「+」继续开页签");
  await sleep(800);
  layout = await evaluate(LAYOUT_EXPR);
  assertEqual(layout.tabs.map((tab) => tab.text).join("|"), "简历", "重新打开简历页签");

  // ———————————————— ⑥ 拖宽 + 持久化 ————————————————
  console.log("⑥ 拖宽与持久化");
  const widthBefore = layout.dockWidth;
  assert(typeof widthBefore === "number" && widthBefore > 0, "读到右栏当前宽度");
  // 拖拽分两步：pointerdown 之后 React 要先提交 dragging 状态，window 上的
  // pointermove 监听才装上——同一 tick 里发 pointermove 会被丢掉。
  const dragStart = await evaluate(`(() => {
    const grip = document.querySelector('[role="separator"][aria-label="调整面板宽度"]');
    if (!grip) return "no grip";
    const rect = grip.getBoundingClientRect();
    window.__drag = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    grip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true, clientX: window.__drag.x, clientY: window.__drag.y }));
    return "ok";
  })()`);
  assertEqual(dragStart, "ok", "拖拽手柄可用");
  await sleep(200);
  const dragged = await evaluate(`(() => {
    const { x, y } = window.__drag;
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, isPrimary: true, clientX: x + 60, clientY: y }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true, clientX: x + 60, clientY: y }));
    return "ok";
  })()`);
  assertEqual(dragged, "ok", "拖拽事件已派发");
  await sleep(900);
  layout = await evaluate(LAYOUT_EXPR);
  assert(
    typeof layout.dockWidth === "number" && layout.dockWidth < widthBefore,
    `往左拖 60px 后右栏变窄（${widthBefore} → ${layout.dockWidth}）`,
  );
  // 宽度上限 / 下限：拖到极左 / 极右，宽度不越界。
  await evaluate(`(() => {
    const grip = document.querySelector('[role="separator"][aria-label="调整面板宽度"]');
    const rect = grip.getBoundingClientRect();
    window.__drag = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    grip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true, clientX: window.__drag.x, clientY: window.__drag.y }));
    return true;
  })()`);
  await sleep(200);
  const clamped = await evaluate(`(() => {
    const { y } = window.__drag;
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, isPrimary: true, clientX: -4000, clientY: y }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true, clientX: -4000, clientY: y }));
    return "ok";
  })()`);
  assertEqual(clamped, "ok", "拖到极左也不报错");
  await sleep(800);
  layout = await evaluate(LAYOUT_EXPR);
  assert(
    typeof layout.gripWidth === "number" && layout.gripWidth >= 750 && layout.gripWidth <= 760,
    `宽度钳在上限 760（实际 ${layout.gripWidth}）`,
  );
  // 双击复位 600。
  await evaluate(`(() => {
    const grip = document.querySelector('[role="separator"][aria-label="调整面板宽度"]');
    grip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    return true;
  })()`);
  await sleep(800);
  layout = await evaluate(LAYOUT_EXPR);
  assert(
    layout.dockRatio !== null && Math.abs(layout.dockRatio - 0.6) < 0.04,
    `双击手柄复位到默认 40/60（右栏占比 ${layout.dockRatio?.toFixed(3)}）`,
  );

  // 落盘：等节流（250ms）后读 ui.json。
  await sleep(1200);
  const uiFile = path.join(workspaceDir, "ui.json");
  assert(fs.existsSync(uiFile), "ui.json 已落盘");
  const savedUi = JSON.parse(fs.readFileSync(uiFile, "utf8"));
  assertEqual(savedUi.panelWidthAuto, true, "双击后回到比例排布");
  assertEqual(savedUi.panelWidth, 600, "ui.json 里的兜底宽度是 600");
  assert(Array.isArray(savedUi.panels) && savedUi.panels.length >= 1, "ui.json 里有页签");
  assert(
    savedUi.panels.every((panel) => typeof panel.id === "string" && typeof panel.kind === "string"),
    "ui.json 的页签结构完整",
  );

  // ———————————————— ⑦ ⤢ 放大不卸载对话 ————————————————
  console.log("⑦ ⤢ 放大");
  // 放大开关在顶栏，和面板开关并排；页签条上不再有第二个入口。
  const dockToggleCount = await evaluate(`(() => {
    const dock = document.querySelector('section[aria-label="数据面板"]');
    return dock === null
      ? -1
      : dock.querySelectorAll('button[aria-label="放大面板"], button[aria-label="退出放大"]').length;
  })()`);
  assertEqual(dockToggleCount, 0, "页签条里没有放大开关（统一在顶栏）");
  const expanded = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="放大面板"]');
    if (!button) return "no topbar button";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(expanded, "ok", "顶栏有「放大面板」按钮");
  await sleep(800);
  const expandedState = await evaluate(`(() => {
    const dock = document.querySelector('section[aria-label="数据面板"]');
    const main = document.querySelector("main");
    return {
      dockWidth: dock === null ? null : Math.round(dock.getBoundingClientRect().width),
      mainVisibility: main === null ? null : getComputedStyle(main).visibility,
      mainWidth: main === null ? null : Math.round(main.getBoundingClientRect().width),
      textareaPresent: document.querySelector("textarea") !== null,
      viewport: window.innerWidth,
    };
  })()`);
  assert(expandedState.textareaPresent, "放大时对话输入框仍在 DOM（invisible 不卸载）");
  assertEqual(expandedState.mainVisibility, "hidden", "放大时中栏 invisible");
  assert(
    expandedState.mainWidth > 400,
    `放大时中栏仍保留布局宽度（${expandedState.mainWidth}px）`,
  );
  const exitExpanded = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="退出放大"]');
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(exitExpanded, "ok", "有退出放大按钮");
  await sleep(700);
  const restored = await evaluate(`(() => {
    const main = document.querySelector("main");
    return {
      visibility: main === null ? null : getComputedStyle(main).visibility,
      textarea: document.querySelector("textarea") !== null,
    };
  })()`);
  assertEqual(restored.visibility, "visible", "退出放大后中栏复现");
  assert(restored.textarea, "退出放大后对话仍在");

  // ———————————————— ⑧ 导出菜单 ————————————————
  console.log("⑧ 岗位导出");
  await evaluate(`(() => {
    const trigger = document.querySelector('button[aria-label="打开数据面板"]');
    window.__tap(trigger);
    return true;
  })()`);
  await sleep(500);
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => (node.textContent ?? "").trim() === "岗位列表",
    );
    if (item) window.__tap(item);
    return true;
  })()`);
  await sleep(800);
  // 只保留一个「导出」按钮（固定 Excel）：点了会弹系统保存对话框，走查里不点，
  // 只断言它是普通按钮、没有下拉菜单。
  const exportButton = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
      (node) => (node.textContent ?? "").trim() === "导出",
    );
    if (!button) return "no button";
    return button.getAttribute("aria-haspopup") === null ? "ok" : "has menu";
  })()`);
  assertEqual(exportButton, "ok", "岗位列表只有一个「导出」按钮（无格式下拉）");
  // 收起前的页签快照：⑨ 要比对「收起 / 展开不丢页签」。
  const tabsBeforeCollapse = await evaluate(LAYOUT_EXPR);
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(500);

  // ———————————————— ⑨ Esc 收起 + 顶栏重新展开 ————————————————
  console.log("⑨ Esc 收起 / 顶栏展开");
  const afterEsc = await evaluate(LAYOUT_EXPR);
  assert(!afterEsc.dockPresent, "按 Esc 收起右栏");
  assert(afterEsc.chatTextareaPresent, "收起右栏后对话仍在");
  const reopen = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="展开数据面板"]');
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(reopen, "ok", "顶栏有「展开数据面板」按钮");
  await sleep(700);
  const reopened = await evaluate(LAYOUT_EXPR);
  assert(reopened.dockPresent, "顶栏按钮能重新展开右栏");
  assertEqual(
    reopened.tabs.map((tab) => tab.text).join("|"),
    tabsBeforeCollapse.tabs.map((tab) => tab.text).join("|"),
    "收起 / 展开不丢页签",
  );

  // ———————————————— ⑩ 重载后恢复页签与宽度 ————————————————
  console.log("⑩ 重载恢复");
  const beforeReload = await evaluate(LAYOUT_EXPR);
  await send("Page.reload");
  await sleep(2200);
  await evaluate(TAP_SETUP);
  for (let i = 0; i < 40; i++) {
    const ready = await evaluate(`document.querySelector("nav") !== null && document.querySelector("textarea") !== null`);
    if (ready) break;
    await sleep(400);
  }
  const afterReload = await evaluate(LAYOUT_EXPR);
  assertEqual(afterReload.activeTab, beforeReload.activeTab, "重载后激活页签一致");
  assertEqual(
    afterReload.tabs.map((tab) => tab.text).join("|"),
    beforeReload.tabs.map((tab) => tab.text).join("|"),
    "重载后页签列表一致",
  );
  assertEqual(afterReload.gripWidth, beforeReload.gripWidth, "重载后宽度一致");

  // ———————————————— ⑪ 坏状态收敛（ui:save 同一段 revive） ————————————————
  console.log("⑪ 坏状态收敛");
  // main 的 UiStore 读到的是内存快照，写文件再重载页不会重读；这里直接走 ui:save，
  // 验的是同一段 reviveWorkspaceUi：越界宽度、重复 / 非法页签、悬空 activePanelId。
  const sanitized = await evaluate(`(async () => {
    const saved = await window.goodjob.ui.save({
      sidebarOpen: true,
      panelOpen: true,
      panelExpanded: false,
      panelWidth: 99999,
      panels: [
        { id: "resume", kind: "resume" },
        { id: "resume", kind: "resume" },
        { id: "job:", kind: "job" },
        { id: "x", kind: "bogus" },
        "garbage",
      ],
      activePanelId: "does-not-exist",
    });
    return saved;
  })()`);
  assertEqual(sanitized.panelWidth, 760, "越界宽度收敛到上限 760");
  assertEqual(sanitized.panels.length, 1, "重复 / 非法 / 缺 targetId 的页签被丢掉");
  assertEqual(sanitized.panels[0].id, "resume", "合法页签保留");
  assertEqual(sanitized.activePanelId, "resume", "悬空 activePanelId 回落到第一个页签");
  const persisted = JSON.parse(fs.readFileSync(uiFile, "utf8"));
  assertEqual(persisted.panelWidth, 760, "收敛后的宽度已落盘");
  assertEqual(persisted.panels.length, 1, "落盘里没有多余页签");

  // ———————————————— ⑫ 窄窗：右栏变浮层抽屉 ————————————————
  console.log("⑫ 窄窗浮层抽屉");
  // 窗口本身 minWidth 是 1280，这里用设备指标模拟一个更窄的视口，
  // 验渲染层「窄于 1280 就改浮层抽屉」的分支。
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 800,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await sleep(900);
  const narrowState = await evaluate(`(() => {
    const dock = document.querySelector('section[aria-label="数据面板"]');
    const overlay = dock?.closest(".z-20");
    const main = document.querySelector("main");
    return {
      dockPresent: dock !== null,
      overlay: overlay !== null && overlay !== undefined,
      gripPresent: document.querySelector('[role="separator"][aria-label="调整面板宽度"]') !== null,
      mainWidth: main === null ? null : Math.round(main.getBoundingClientRect().width),
      viewport: window.innerWidth,
    };
  })()`);
  assert(narrowState.dockPresent, "窄窗下右栏仍在");
  assert(narrowState.overlay, "窄窗下右栏是浮层抽屉（盖在主区上）");
  assert(!narrowState.gripPresent, "浮层抽屉没有拖宽手柄");
  assert(
    narrowState.mainWidth !== null && narrowState.mainWidth > 700,
    `窄窗下对话列不被挤压（${narrowState.mainWidth}px / 视口 ${narrowState.viewport}）`,
  );
  // 点遮罩收起抽屉。
  const backdropClosed = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="关闭数据面板"]');
    if (!button) return "no backdrop";
    window.__tap(button);
    return "ok";
  })()`);
  assertEqual(backdropClosed, "ok", "浮层抽屉有背景遮罩");
  await sleep(600);
  const closeState = await evaluate(`document.querySelector('section[aria-label="数据面板"]') === null`);
  assert(closeState, "点遮罩收起抽屉");
  await send("Emulation.clearDeviceMetricsOverride");
  await sleep(800);

  assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  console.log(`\np8-panels-ui-smoke(${theme}): 全部通过（${passed} 项）`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await sleep(1200);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
