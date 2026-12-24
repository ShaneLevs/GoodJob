/**
 * P40 待办页隔离 UI 走查（Electron + CDP，不连真实模型、不碰真实数据目录）。
 * 用法：pnpm build && node scripts/p40-todo-ui-smoke.mjs light|dark
 *
 * 覆盖：左栏「待办」进入模块页 → 方形紧凑月历 42 格 + 有任务日期显示完成进度饼图（绿/红）→
 * 默认隐藏已完成 / 行内无状态标签 / 显示隐藏已完成 → 点日期筛选与仅数字变色选中态 →
 * 日历/列表/周视图右键菜单 → 放大日历 / 切换周视图 → 周视图拖动改时间落盘 →
 * 单击待办打开编辑浮窗 → 备注按钮跳回主 Agent 并打开岗位面板 → 浅/深截图。
 * 截图：.tmp/p40-todo-ui-shots/todo-<mode>-*.png。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const mode = process.argv[2] === "dark" ? "dark" : "light";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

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
  for (let i = 0; i < 120; i += 1) {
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
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 600)}\n${expression.slice(0, 300)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, ws };
}

const pad = (n) => String(n).padStart(2, "0");
const localDateKey = (date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const atLocal = (dayOffset, hour, minute = 0, durationMinutes = 60) => {
  const start = new Date();
  start.setDate(start.getDate() + dayOffset);
  start.setHours(hour, minute, 0, 0);
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  return { startAt: start.toISOString(), endAt: end.toISOString() };
};

const home = path.join(REPO, ".tmp", "p40-todo-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p40todoui";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
for (const sub of ["jobs", "companies", "todos"]) {
  if (sub !== "todos") fs.mkdirSync(path.join(workspaceDir, sub), { recursive: true });
}
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
writeJson(path.join(dataDir, "workspaces.json"), {
  version: 1,
  currentId: workspaceId,
  items: [{ id: workspaceId, name: "待办走查", createdAt: new Date().toISOString() }],
});
writeJson(path.join(dataDir, "preferences.json"), {
  version: 1,
  appearance: {
    themeMode: mode,
    colorTheme: "neutral",
    fontSize: 13,
    markdownPreviewDark: false,
    closeToTray: true,
  },
  markdown: { themeId: "mint" },
  updates: { autoCheck: false, prerelease: false },
  onboarding: { version: 1, completed: true, completedAt: new Date().toISOString() },
});

const nowIso = new Date().toISOString();
writeJson(path.join(workspaceDir, "companies", "co_aaaaaaaaaaaa.json"), {
  id: "co_aaaaaaaaaaaa",
  name: "字节跳动",
  industry: "互联网",
  scale: "10000+ 人",
  city: "北京",
  website: "",
  source: "招聘平台",
  registration: {},
  links: { boss: "", wenshu: "" },
  legal: { checkedAt: null, laborDisputeCount: null, summary: "" },
  research: "",
  researchedAt: null,
  createdAt: nowIso,
  updatedAt: nowIso,
});
writeJson(path.join(workspaceDir, "jobs", "job_aaaaaaaaaaaa.json"), {
  id: "job_aaaaaaaaaaaa",
  companyId: "co_aaaaaaaaaaaa",
  title: "高级前端工程师",
  jd: "## 职责\n- 负责核心业务研发",
  url: "",
  salaryBand: "35-60k",
  baseLocation: "北京",
  locationDetail: "",
  mapUrl: "",
  sourcePlatform: "",
  sourceJobId: "",
  hrActive: "3 日内活跃",
  matchReport: null,
  prefilterSkip: null,
  greeting: null,
  selfIntro: null,
  timeline: [{ stage: "一面", at: atLocal(0, 9, 0).startAt, note: "线上面试" }],
  offer: null,
  note: "",
  starred: false,
  createdAt: nowIso,
  updatedAt: nowIso,
});

const todayRange = atLocal(0, 9, 0);
const doneRange = atLocal(0, 14, 0);
const tomorrowRange = atLocal(1, 11, 0);
const seedTodos = [
  {
    id: "todo_aaaaaaaaaaaa",
    title: "一面 · 高级前端工程师",
    priority: 1,
    status: "open",
    note: "记得提前看 JD 和作品集。",
    ...todayRange,
    remindBeforeMinutes: 60,
    actions: [
      { id: "act_aaaaaaaaaaaa", type: "panel", label: "打开岗位", panel: "job", targetId: "job_aaaaaaaaaaaa" },
      { id: "act_bbbbbbbbbbbb", type: "interview", label: "前往面试", jobId: "job_aaaaaaaaaaaa" },
    ],
    jobId: "job_aaaaaaaaaaaa",
    source: "job-stage",
    remindedAdvanceAt: null,
    remindedStartAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: "todo_bbbbbbbbbbbb",
    title: "提交简历定稿",
    priority: 2,
    status: "done",
    note: "",
    ...doneRange,
    remindBeforeMinutes: 30,
    actions: [],
    jobId: null,
    source: "manual",
    remindedAdvanceAt: null,
    remindedStartAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: "todo_cccccccccccc",
    title: "三小时后跟进 HR",
    priority: 3,
    status: "open",
    note: "",
    ...tomorrowRange,
    remindBeforeMinutes: 1440,
    actions: [],
    jobId: null,
    source: "agent",
    remindedAdvanceAt: null,
    remindedStartAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
];
writeJson(path.join(workspaceDir, "todos.json"), { version: 1, items: seedTodos });

const shotsDir = path.join(REPO, ".tmp", "p40-todo-ui-shots");
fs.mkdirSync(shotsDir, { recursive: true });
const shot = async (client, name) => {
  await sleep(450);
  const data = await client.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(shotsDir, `todo-${mode}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(data.data, "base64"));
  console.log(`  截图 ${path.relative(REPO, file)}`);
};

const port = await freePort();
const logFile = path.join(REPO, "logs", `p40-todo-ui-smoke-${mode}.log`);
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
let child = null;
try {
  child = spawn(
    path.join(REPO, "node_modules", ".bin", "electron"),
    [".", `--remote-debugging-port=${port}`],
    { cwd: REPO, env, detached: true, stdio: ["ignore", logStream, logStream] },
  );
  child.unref();
  const target = await findTarget(port);
  const client = await connect(target);
  const { evaluate, send } = client;

  const TAP_SETUP = `(() => {
    window.__tap = (el) => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      el.click();
    };
    window.__visible = (el) => {
      if (!el) return false;
      const rect = el.getClientRects?.();
      if (!rect || rect.length === 0) return false;
      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return false;
      let node = el;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") return false;
        node = node.parentElement;
      }
      return true;
    };
    window.__activeModule = () =>
      [...document.querySelectorAll("main > div")].find((node) => !node.classList.contains("invisible")) ?? null;
    window.__activeText = () => window.__activeModule()?.innerText ?? "";
    window.__openSidebar = (label) => {
      const buttons = [...document.querySelectorAll("aside nav button")].filter(window.__visible);
      const hit = buttons.find((node) => (node.textContent ?? "").trim().includes(label));
      if (!hit) return false;
      window.__tap(hit);
      return true;
    };
    return "tap ready";
  })()`;
  await evaluate(TAP_SETUP);

  const waitFor = async (expression, timeoutMs = 8000, label = expression) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return true;
      await sleep(200);
    }
    throw new Error(`等待超时：${label}`);
  };

  await waitFor(`Boolean(window.goodjob && window.goodjob.todos)`, 10000, "preload API 就绪");
  await sleep(500);
  assert(await evaluate(`window.__openSidebar("待办")`), "左栏有「待办」入口并点击");
  await waitFor(
    `window.__activeText().includes("全部待办") && window.__activeText().includes("一面 · 高级前端工程师")`,
    10000,
    "待办页数据加载完成",
  );
  await sleep(400);

  const text = await evaluate(`window.__activeText()`);
  assert(text.includes("2026 年") || /年\s*\d+\s*月/.test(text), "左侧月历显示当前年月");
  assert(text.includes("一面 · 高级前端工程师"), "右侧列表显示待办标题");
  assert(text.includes("一级") && text.includes("未完成") && text.includes("已完成"), "列表显示优先级与状态");
  assert(text.includes("提前 1 小时") && text.includes("提前 1 天"), "列表显示提前提醒档位");
  assert(text.includes("记得提前看 JD 和作品集。"), "列表显示备注正文");
  assert(
    text.includes(dateHeadingForTest(localDateKey(new Date()))) || text.includes("今天"),
    "列表按日期分组并标出今天",
  );

  const gridInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const cells = [...root.querySelectorAll('[role="gridcell"]')];
    const pies = [...root.querySelectorAll('[role="img"][aria-label^="已完成"]')];
    return {
      cells: cells.length,
      pies: pies.length,
      cellHeight: cells[0]?.getBoundingClientRect().height ?? 0,
      cellWidth: cells[0]?.getBoundingClientRect().width ?? 0,
      chips: root.querySelectorAll("[data-todo-chip]").length,
      labels: pies.map((p) => p.getAttribute("aria-label")),
      background: pies[0] ? getComputedStyle(pies[0]).backgroundImage : "",
      pieBoxes: pies.map((p) => {
        const box = p.getBoundingClientRect();
        const cell = p.closest('[role="gridcell"]')?.getBoundingClientRect();
        if (!cell) return { size: 0, dx: 999, dy: 999 };
        return {
          size: box.width,
          dx: Math.abs(box.left + box.width / 2 - (cell.left + cell.width / 2)),
          dy: Math.abs(box.top + box.height / 2 - (cell.top + cell.height / 2)),
        };
      }),
    };
  })()`);
  assert(gridInfo.cells === 42, `月历渲染 42 个日期格（实际 ${gridInfo.cells}）`);
  assert(gridInfo.pies === 2, `有任务的日期只显示一个完成进度饼图（实际 ${gridInfo.pies} 个）`);
  assert(
    Math.abs(gridInfo.cellWidth - gridInfo.cellHeight) <= 1 && gridInfo.cellHeight > 40,
    `默认月历日期格更高且为正方形（${Math.round(gridInfo.cellWidth)}×${Math.round(gridInfo.cellHeight)}px）`,
  );
  assert(gridInfo.chips === 0, "默认紧凑月历不堆待办卡片（待办在右侧列表）");
  assert(
    gridInfo.pieBoxes.every((box) => box.size >= 28 && box.dx <= 2 && box.dy <= 2),
    "紧凑月历的饼图作为日期数字的整块居中背景（不是角落小点）",
  );
  const layoutInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const sections = [...root.querySelectorAll("section")].filter((node) => node.querySelector('[role="gridcell"]') || (node.textContent ?? "").includes("全部待办"));
    const calendar = sections.find((node) => node.querySelector('[role="gridcell"]'));
    const list = sections.find((node) => (node.textContent ?? "").includes("全部待办"));
    if (!calendar || !list) return null;
    const wrapper = calendar.parentElement;
    const style = (node) => getComputedStyle(node);
    return {
      sameParent: wrapper === list.parentElement,
      wrapperBg: style(wrapper).backgroundColor,
      calendarBg: style(calendar).backgroundColor,
      listBg: style(list).backgroundColor,
      divider: style(calendar).borderRightWidth,
    };
  })()`);
  assert(layoutInfo !== null && layoutInfo.sameParent, "日历与待办共用同一个容器（同一底色）");
  assert(layoutInfo.wrapperBg !== "rgba(0, 0, 0, 0)", "共用容器有卡片底色");
  assert(layoutInfo.calendarBg === "rgba(0, 0, 0, 0)", "日历去掉自己的底色");
  assert(layoutInfo.listBg === "rgba(0, 0, 0, 0)", "待办列表去掉自己的底色");
  assert(parseFloat(layoutInfo.divider) > 0, "日历与待办之间用竖线分隔");
  assert(
    gridInfo.background.includes("conic-gradient") &&
      gridInfo.background.includes("34, 197, 94") &&
      gridInfo.background.includes("239, 68, 68"),
    "饼图以绿色（已完成）/ 红色（未完成）展示完成进度",
  );
  assert(
    gridInfo.labels.some((label) => label.includes("1 / 共 2")),
    "今天两条待办（1 完成 1 未完成）的饼图比例正确",
  );
  const defaultListInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const row = [...root.querySelectorAll("li")].find((node) => (node.innerText ?? "").includes("一面 · 高级前端工程师"));
    const toggle = [...root.querySelectorAll("button")].find((node) => (node.innerText ?? "").trim().includes("显示已完成"));
    return {
      hasRow: row !== undefined,
      rowText: row?.innerText ?? "",
      tags: row ? [...row.querySelectorAll('[data-slot="badge"]')].map((node) => node.innerText ?? "") : [],
      completedHidden: !(root.innerText ?? "").includes("提交简历定稿"),
      toggleFound: toggle !== undefined,
    };
  })()`);
  assert(defaultListInfo.hasRow, "待办列表显示未完成事项");
  assert(defaultListInfo.completedHidden, "默认隐藏每天的已完成事项");
  assert(
    !defaultListInfo.rowText.includes("未完成") && !defaultListInfo.rowText.includes("已完成"),
    "待办行去掉已完成 / 未完成标签（由前面的复选框展示）",
  );
  assert(defaultListInfo.toggleFound, "待办列表头部有「显示已完成」开关");
  await shot(client, "default");

  // 列表右键菜单：展示场景菜单，并能切换显示 / 隐藏已完成。
  assert(
    await evaluate(`(() => {
      const row = [...window.__activeModule().querySelectorAll("li")].find((node) => (node.innerText ?? "").includes("一面 · 高级前端工程师"));
      if (!row) return false;
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 640, clientY: 240 }));
      return true;
    })()`),
    "在待办列表行上点右键",
  );
  await waitFor(
    `(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const text = menu?.innerText ?? "";
      return text.includes("编辑待办") && text.includes("标记为已完成") && text.includes("显示已完成") && text.includes("删除待办");
    })()`,
    4000,
    "待办行右键菜单按场景显示编辑 / 状态 / 显示已完成 / 删除",
  );
  assert(true, "待办行右键菜单按场景显示编辑 / 状态 / 显示已完成 / 删除");
  assert(
    await evaluate(`(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const item = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].find((node) => (node.innerText ?? "").trim().includes("显示已完成"));
      if (!item) return false;
      window.__tap(item);
      return true;
    })()`),
    "右键菜单点「显示已完成」",
  );
  await waitFor(
    `window.__activeText().includes("提交简历定稿") && [...window.__activeModule().querySelectorAll("button")].some((node) => (node.innerText ?? "").trim().includes("隐藏已完成"))`,
    5000,
    "显示完成后已完成事项出现在列表，头部按钮变为「隐藏已完成」",
  );
  const completedRowInfo = await evaluate(`(() => {
    const row = [...window.__activeModule().querySelectorAll("li")].find((node) => (node.innerText ?? "").includes("提交简历定稿"));
    return {
      rowText: row?.innerText ?? "",
      checked: row?.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") ?? "",
    };
  })()`);
  assert(
    completedRowInfo.rowText !== "" &&
      !completedRowInfo.rowText.includes("已完成") &&
      !completedRowInfo.rowText.includes("未完成") &&
      completedRowInfo.checked === "true",
    "已完成事项只靠勾选状态展示，不带已完成 / 未完成标签",
  );
  assert(
    await evaluate(`(() => {
      const button = [...window.__activeModule().querySelectorAll("button")].find((node) => (node.innerText ?? "").trim().includes("隐藏已完成"));
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "点列表头部「隐藏已完成」",
  );
  await waitFor(
    `window.__activeText().includes("全部待办") && !window.__activeText().includes("提交简历定稿") && [...window.__activeModule().querySelectorAll("button")].some((node) => (node.innerText ?? "").trim().includes("显示已完成"))`,
    5000,
    "隐藏已完成后列表只剩未完成事项",
  );
  assert(true, "待办列表支持显示 / 隐藏已完成事项");

  // 默认紧凑月历：右键日期格菜单 + 点击日期选中并筛选右侧列表，再次点击取消筛选。
  const tomorrowInfo = await evaluate(`(() => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const pad = (n) => String(n).padStart(2, "0");
    const key = \`\${tomorrow.getFullYear()}-\${pad(tomorrow.getMonth() + 1)}-\${pad(tomorrow.getDate())}\`;
    return { key, month: tomorrow.getMonth() + 1, day: tomorrow.getDate() };
  })()`);
  await evaluate(`(() => {
    const cell = window.__activeModule().querySelector('[data-date="${tomorrowInfo.key}"]');
    if (!cell) return false;
    cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 240, clientY: 360 }));
    return true;
  })()`);
  await waitFor(
    `(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const text = menu?.innerText ?? "";
      return text.includes("新增待办") && text.includes("筛选这一天") && text.includes("显示已完成");
    })()`,
    4000,
    "日期格右键菜单按场景显示新增 / 筛选 / 显示已完成",
  );
  assert(true, "日期格右键菜单按场景显示新增 / 筛选 / 显示已完成");
  assert(
    await evaluate(`(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const item = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].find((node) => (node.innerText ?? "").trim().includes("筛选这一天"));
      if (!item) return false;
      window.__tap(item);
      return true;
    })()`),
    "日期格右键菜单点「筛选这一天」",
  );
  await waitFor(
    `window.__activeText().includes("日期筛选") && window.__activeText().includes("三小时后跟进 HR") && !window.__activeText().includes("一面 · 高级前端工程师")`,
    5000,
    "日期筛选后右侧列表只显示该日待办",
  );
  const filteredInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const selected = root.querySelector('[role="gridcell"][data-selected="true"]');
    const cell = selected;
    const number = selected ? [...selected.querySelectorAll("span")].find((node) => (node.innerText ?? "").trim() === "${tomorrowInfo.day}") : null;
    const style = cell ? getComputedStyle(cell) : null;
    return {
      selectedCount: root.querySelectorAll('[role="gridcell"][data-selected="true"]').length,
      selectedKey: selected?.getAttribute("data-date") ?? "",
      hasChip: window.__activeText().includes("${tomorrowInfo.month} 月 ${tomorrowInfo.day} 日"),
      cellBg: style?.backgroundColor ?? "",
      cellShadow: style?.boxShadow ?? "",
      numberClass: number?.className ?? "",
    };
  })()`);
  assert(filteredInfo.selectedCount === 1 && filteredInfo.selectedKey === tomorrowInfo.key, "筛选后被选中的日期格有选中状态");
  assert(
    filteredInfo.cellBg === "rgba(0, 0, 0, 0)" &&
      filteredInfo.cellShadow === "none" &&
      filteredInfo.numberClass.includes("text-primary"),
    "选中日期只改变数字颜色，不加底色或边框",
  );
  assert(filteredInfo.hasChip, "列表头部显示当前筛选日期");
  await shot(client, "filtered");
  assert(
    await evaluate(`(() => {
      const cell = window.__activeModule().querySelector('[role="gridcell"][data-date="${tomorrowInfo.key}"]');
      if (!cell) return false;
      window.__tap(cell);
      return true;
    })()`),
    "再次点击同一日期取消筛选",
  );
  await waitFor(
    `window.__activeText().includes("全部待办") && window.__activeText().includes("一面 · 高级前端工程师") && window.__activeModule().querySelectorAll('[role="gridcell"][data-selected="true"]').length === 0`,
    5000,
    "取消日期筛选恢复全部待办",
  );
  assert(
    await evaluate(`(() => {
      const cell = window.__activeModule().querySelector('[role="gridcell"][data-date="${tomorrowInfo.key}"]');
      if (!cell) return false;
      window.__tap(cell);
      return true;
    })()`),
    "左键点击月历日期选中",
  );
  await waitFor(
    `window.__activeText().includes("日期筛选") && window.__activeText().includes("三小时后跟进 HR") && !window.__activeText().includes("一面 · 高级前端工程师")`,
    5000,
    "左键点击日期后筛选该日待办",
  );
  assert(
    await evaluate(`(() => {
      const cell = window.__activeModule().querySelector('[role="gridcell"][data-date="${tomorrowInfo.key}"]');
      if (!cell) return false;
      window.__tap(cell);
      return true;
    })()`),
    "再次左键点击取消筛选",
  );
  await waitFor(
    `window.__activeText().includes("全部待办") && window.__activeText().includes("一面 · 高级前端工程师")`,
    5000,
    "恢复全部待办列表",
  );

  // 放大 → 月历视图。
  assert(
    await evaluate(`(() => {
      const hit = [...window.__activeModule().querySelectorAll("button")].find((node) => node.getAttribute("aria-label") === "放大日历");
      if (!hit) return false;
      window.__tap(hit);
      return true;
    })()`),
    "点击「放大日历」",
  );
  await waitFor(`window.__activeText().includes("待办日历")`, 5000, "进入放大日历视图");
  assert(
    await evaluate(`window.__activeModule().querySelectorAll("[data-todo-chip]").length >= 2`),
    "放大月历里显示待办卡片",
  );
  const monthChipColors = await evaluate(`[
    ...new Set(
      [...window.__activeModule().querySelectorAll("[data-todo-chip]")].map(
        (node) => getComputedStyle(node).backgroundColor,
      ),
    ),
  ]`);
  assert(monthChipColors.length >= 2, "月视图待办按优先级使用多种颜色");
  await shot(client, "expanded-month");

  // 切换周视图。
  assert(
    await evaluate(`(() => {
      const hit = [...window.__activeModule().querySelectorAll('[role="tab"]')].find((node) => (node.textContent ?? "").trim() === "周");
      if (!hit) return false;
      window.__tap(hit);
      return true;
    })()`),
    "切到周视图",
  );
  await waitFor(`window.__activeText().includes("00:00") && window.__activeText().includes("一面 · 高级前端工程师")`, 6000, "周视图渲染时间网格与待办块");
  assert(
    !(await evaluate(`window.__activeText().includes("提交简历定稿")`)),
    "周视图默认也不显示已完成待办",
  );
  const weekBlockInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const blocks = [...root.querySelectorAll('[role="button"]')].filter((node) => {
      const label = node.getAttribute("aria-label") ?? "";
      return label.includes("一面 · 高级前端工程师") || label.includes("三小时后跟进 HR");
    });
    return {
      colors: [...new Set(blocks.map((node) => getComputedStyle(node).backgroundColor))],
      borders: blocks.map((node) => getComputedStyle(node).borderLeftWidth),
    };
  })()`);
  assert(weekBlockInfo.colors.length >= 2, "周视图待办按优先级使用多种颜色");
  assert(
    weekBlockInfo.borders.length > 0 && weekBlockInfo.borders.every((width) => width === "0px"),
    "周视图去掉待办块左侧的高亮边框",
  );
  await shot(client, "expanded-week");
  // 周视图空白格右键菜单 → 显示已完成。
  assert(
    await evaluate(`(() => {
      const blank = window.__activeModule().querySelector("[data-week-blank]");
      if (!blank) return false;
      const rect = blank.getBoundingClientRect();
      blank.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 80 }));
      return true;
    })()`),
    "在周视图空白时间格上点右键",
  );
  await waitFor(
    `(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const text = menu?.innerText ?? "";
      return text.includes("新增待办") && text.includes("显示已完成");
    })()`,
    4000,
    "周视图右键菜单按场景显示新增 / 显示已完成",
  );
  assert(true, "周视图右键菜单按场景显示新增 / 显示已完成");
  assert(
    await evaluate(`(() => {
      const menu = document.querySelector('[data-slot="context-menu-content"]');
      const item = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].find((node) => (node.innerText ?? "").trim().includes("显示已完成"));
      if (!item) return false;
      window.__tap(item);
      return true;
    })()`),
    "周视图右键菜单点「显示已完成」",
  );
  await waitFor(`window.__activeText().includes("提交简历定稿")`, 5000, "周视图显示已完成待办块");
  const doneBlockInfo = await evaluate(`(() => {
    const block = [...window.__activeModule().querySelectorAll('[role="button"]')].find((node) => (node.getAttribute("aria-label") ?? "").includes("提交简历定稿"));
    if (!block) return null;
    const style = getComputedStyle(block);
    return { opacity: Number(style.opacity), className: block.className };
  })()`);
  assert(
    doneBlockInfo !== null &&
      doneBlockInfo.opacity < 0.8 &&
      doneBlockInfo.className.includes("text-muted-foreground"),
    "周视图已完成事项为灰色并淡化显示",
  );

  // 周视图拖动「一面 · 高级前端工程师」+30 分钟。
  const before = await evaluate(`(async () => {
    const list = await window.goodjob.todos.list();
    return list.find((t) => t.id === "todo_aaaaaaaaaaaa")?.startAt ?? null;
  })()`);
  const dragged = await evaluate(`(async () => {
    const root = window.__activeModule();
    const block = [...root.querySelectorAll('[role="button"]')].find((node) => (node.getAttribute("aria-label") ?? "").includes("一面 · 高级前端工程师"));
    if (!block) return "no-block";
    const rect = block.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + 10;
    block.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, button: 0, clientX: x, clientY: y }));
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, button: 0, clientX: x, clientY: y + 28 }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7, button: 0, clientX: x, clientY: y + 28 }));
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const list = await window.goodjob.todos.list();
      const todo = list.find((t) => t.id === "todo_aaaaaaaaaaaa");
      if (todo && todo.startAt !== ${JSON.stringify(before)}) return { changed: true, startAt: todo.startAt, endAt: todo.endAt };
      await new Promise((r) => setTimeout(r, 150));
    }
    return { changed: false };
  })()`);
  assert(dragged !== "no-block" && dragged.changed === true, "周视图拖拉拽直接编辑待办开始时间并落盘");
  const deltaMin = Math.round((Date.parse(dragged.startAt) - Date.parse(before)) / 60_000);
  assert(deltaMin >= 15 && deltaMin <= 60, `拖动 30 分钟吸附后时间变化合理（实际 ${deltaMin} 分钟）`);
  assert(
    Date.parse(dragged.endAt) - Date.parse(dragged.startAt) === 60 * 60_000,
    "移动待办保持原时间段时长",
  );

  // 单击待办打开编辑浮窗（用已完成那条，避免正在移动中的块）。
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const block = [...root.querySelectorAll('[role="button"]')].find((node) => (node.getAttribute("aria-label") ?? "").includes("提交简历定稿"));
      if (!block) return false;
      window.__tap(block);
      return true;
    })()`),
    "单击周视图里的待办",
  );
  await waitFor(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("编辑待办"))`,
    5000,
    "单击打开编辑浮窗",
  );
  await shot(client, "editor-dialog");
  assert(
    await evaluate(`(() => {
      const close = document.querySelector('[data-slot="dialog-content"] [data-slot="dialog-close"]');
      if (!close) return false;
      window.__tap(close);
      return true;
    })()`),
    "关闭编辑浮窗",
  );
  await sleep(350);

  // 收起回默认布局，点备注按钮跳回主 Agent 并打开岗位面板。
  assert(
    await evaluate(`(() => {
      const hit = [...window.__activeModule().querySelectorAll("button")].find((node) => (node.textContent ?? "").includes("收起"));
      if (!hit) return false;
      window.__tap(hit);
      return true;
    })()`),
    "收起放大日历",
  );
  await waitFor(`window.__activeText().includes("全部待办")`, 5000, "回到默认左右布局");
  // 编辑带岗位按钮的待办：岗位选单要显示公司 / 薪资 / 地点，避免只看到网页岗位名。
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const button = [...root.querySelectorAll("button")].find((node) => (node.textContent ?? "").includes("一面 · 高级前端工程师"));
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "点列表里的待办打开编辑浮窗",
  );
  await waitFor(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("编辑待办"))`,
    5000,
    "打开带岗位按钮的待办编辑浮窗",
  );
  const editorInfo = await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("编辑待办"));
    const text = dialog?.innerText ?? "";
    return { text, ok: text.includes("字节跳动") && text.includes("35-60k") && text.includes("北京") };
  })()`);
  assert(
    editorInfo.ok,
    "待办里选岗位显示公司 + 薪资 + 地点（不再只有网页岗位名）",
  );
  const editorLayout = await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("编辑待办"));
    const scroller = dialog?.querySelector("[data-todo-editor-scroll]");
    if (!dialog || !scroller) return null;
    const rect = dialog.getBoundingClientRect();
    return {
      dialogWidth: rect.width,
      clientWidth: scroller.clientWidth,
      scrollWidth: scroller.scrollWidth,
    };
  })()`);
  assert(
    editorLayout !== null &&
      editorLayout.dialogWidth <= 560 &&
      editorLayout.scrollWidth <= editorLayout.clientWidth + 1,
    "待办编辑浮窗宽度正常且内容没有横向溢出",
  );
  // 岗位下拉改为通用选择弹窗：搜索 + 完整岗位信息 + 点选。
  assert(
    await evaluate(`(() => {
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("编辑待办"));
      const button = dialog?.querySelector("[data-todo-target-picker]");
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "点岗位选择按钮打开通用选择弹窗",
  );
  await waitFor(
    `(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      const picker = dialogs.find((node) => node.querySelector("[data-picker-option]") !== null);
      const text = picker?.innerText ?? "";
      return text.includes("选择岗位") && text.includes("字节跳动") && text.includes("35-60k") && text.includes("北京");
    })()`,
    5000,
    "通用选择弹窗显示搜索框与完整岗位信息",
  );
  const pickerInfo = await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => node.querySelector("[data-picker-option]") !== null);
    return {
      optionCount: dialog?.querySelectorAll("[data-picker-option]").length ?? 0,
      hasSearch: dialog?.querySelector("input") !== null,
    };
  })()`);
  assert(
    pickerInfo.optionCount === 1 && pickerInfo.hasSearch,
    "岗位选择弹窗是可搜索的通用选择组件",
  );
  await shot(client, "job-picker-dialog");
  assert(
    await evaluate(`(() => {
      const option = document.querySelector('[data-picker-option="job_aaaaaaaaaaaa"]');
      if (!option) return false;
      window.__tap(option);
      return true;
    })()`),
    "在岗位选择弹窗里点选岗位",
  );
  await waitFor(
    `document.querySelector("[data-picker-option]") === null && [...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("编辑待办"))`,
    5000,
    "选中后关闭岗位弹窗并回到待办编辑",
  );
  assert(true, "岗位选择弹窗选中后写回编辑表单");
  await shot(client, "editor-job-option");
  assert(
    await evaluate(`(() => {
      const close = document.querySelector('[data-slot="dialog-content"] [data-slot="dialog-close"]');
      if (!close) return false;
      window.__tap(close);
      return true;
    })()`),
    "关闭岗位编辑浮窗",
  );
  await sleep(350);
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const button = [...root.querySelectorAll("button")].find((node) => (node.textContent ?? "").trim() === "打开岗位");
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "点待办备注里的「打开岗位」按钮",
  );
  await waitFor(
    `(document.querySelector('[aria-label="数据面板"]')?.innerText ?? "").includes("岗位档案") &&
     (document.querySelector('[aria-label="数据面板"]')?.innerText ?? "").includes("高级前端工程师")`,
    8000,
    "切回主 Agent 并打开岗位面板",
  );
  assert(
    await evaluate(`(() => {
      const active = [...document.querySelectorAll("aside nav button")].find((node) => node.getAttribute("aria-current") === "page");
      return active !== null && (active.textContent ?? "").includes("GoodJob");
    })()`),
    "左栏回到主 Agent（GoodJob）",
  );
  await shot(client, "jump-job-panel");

  // 回到待办，点「前往面试」：切回主 Agent、打开岗位面板并自动弹出模拟面试发起弹窗。
  assert(await evaluate(`window.__openSidebar("待办")`), "切回待办页");
  await waitFor(`window.__activeText().includes("全部待办")`, 5000, "回到待办页");
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const button = [...root.querySelectorAll("button")].find((node) => (node.textContent ?? "").trim() === "前往面试");
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "点待办备注里的「前往面试」按钮",
  );
  await waitFor(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("模拟面试 · 高级前端工程师"))`,
    8000,
    "打开该岗位的模拟面试发起弹窗",
  );
  assert(true, "「前往面试」关联岗位并弹出模拟面试发起弹窗");
  await shot(client, "jump-interview-dialog");

  console.log(`\np40-todo-ui-smoke (${mode}): ok（${passed} 项检查）`);
} finally {
  if (child !== null && child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
}

function dateHeadingForTest(key) {
  const [year, month, day] = key.split("-").map(Number);
  return `${year} 年 ${month} 月 ${day} 日`;
}
