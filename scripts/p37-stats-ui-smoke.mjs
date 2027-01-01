/**
 * P37 数据统计仪表盘隔离 UI 走查（Electron + CDP，不连真实模型、不碰真实数据目录）。
 * 用法：pnpm build && node scripts/p37-stats-ui-smoke.mjs light|dark
 *
 * 覆盖：左栏出现「求职面板」并进入模块页 → 种子数据渲染出全部卡片（漏斗图 / 阶段分布
 * 环形图 / 匹配度雷达与城市筛选 / 投递材料 / 简历评分雷达 / 面试复盘与趋势 / 岗位来源 /
 * 公司调研 / 语料库 / 简历）→ 时间范围切换（近 7 天 / 全部）→ 浅色与深色截图。
 * 截图：.tmp/p37-stats-ui-shots/stats-<mode>-top.png / -materials.png / -mid.png / -bottom.png。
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
  return { send, evaluate, errors, ws };
}

function localDateKey(date) {
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

function dayAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

const home = path.join(REPO, ".tmp", "p37-stats-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p37statsui";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
for (const sub of ["jobs", "companies", "interviews", "resumes/rs_dddddddd0001/tailored", "resumes/rs_dddddddd0001/reports"]) {
  fs.mkdirSync(path.join(workspaceDir, sub), { recursive: true });
}
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
writeJson(path.join(dataDir, "workspaces.json"), {
  version: 1,
  currentId: workspaceId,
  items: [{ id: workspaceId, name: "统计走查", createdAt: new Date().toISOString() }],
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

const today = localDateKey(new Date());
const iso = (days) => dayAgo(days).toISOString();
const job = (id, title, extra) => ({
  id,
  companyId: null,
  title,
  jd: "负责核心业务研发。",
  url: "",
  salaryBand: "25-40k",
  baseLocation: "杭州·余杭",
  locationDetail: "",
  mapUrl: "",
  sourcePlatform: "zhipin",
  sourceJobId: "",
  hrActive: "3 日内活跃",
  matchReport: null,
  prefilterSkip: null,
  greeting: null,
  selfIntro: null,
  timeline: [],
  offer: null,
  note: "",
  starred: false,
  createdAt: iso(2),
  updatedAt: iso(2),
  ...extra,
});
writeJson(path.join(workspaceDir, "pipeline.json"), {
  stages: [
    { name: "已投递", final: false },
    { name: "面试中", final: false },
    { name: "Offer", final: true },
    { name: "未通过", final: true },
  ],
});
const radarDims = (base) => [
  { name: "核心职责匹配", score: base, comment: "" },
  { name: "可迁移证据", score: Math.min(100, base + 4), comment: "" },
  { name: "硬性要求", score: Math.max(0, base - 2), comment: "" },
  { name: "工具与行业", score: Math.min(100, base + 2), comment: "" },
  { name: "实际条件", score: Math.max(0, base - 6), comment: "" },
];
const jobs = [
  job("job_aaaaaaaa0001", "高级前端工程师", {
    baseLocation: "杭州·余杭",
    createdAt: iso(1),
    timeline: [{ stage: "面试中", at: iso(1), note: "" }],
    matchReport: { score: 82, dimensions: radarDims(82), conclusion: "匹配", evaluatedAt: iso(1) },
    greeting: { text: "您好，我想应聘……", source: "ai", confirmedAt: iso(1), styleNotes: [], generatedAt: iso(1) },
    selfIntro: { text: "我是……", source: "ai", confirmedAt: iso(1), styleNotes: [], generatedAt: iso(1) },
  }),
  job("job_aaaaaaaa0002", "前端开发工程师", {
    baseLocation: "上海-浦东",
    sourcePlatform: "",
    createdAt: iso(4),
    timeline: [{ stage: "已投递", at: iso(4), note: "" }],
    matchReport: { score: 71, dimensions: radarDims(71), conclusion: "较匹配", evaluatedAt: iso(4) },
    greeting: { text: "您好……", source: "ai", confirmedAt: null, styleNotes: [], generatedAt: iso(4) },
  }),
  job("job_aaaaaaaa0003", "测试开发工程师", {
    baseLocation: "北京",
    sourcePlatform: "liepin",
    createdAt: iso(9),
    prefilterSkip: { reason: "触发公司屏蔽：某外包公司", at: iso(9) },
  }),
  job("job_aaaaaaaa0004", "架构师", {
    baseLocation: "杭州·西湖",
    createdAt: iso(45),
    timeline: [{ stage: "Offer", at: iso(30), note: "" }],
    matchReport: { score: 55, dimensions: radarDims(55), conclusion: "偏弱", evaluatedAt: iso(45) },
    offer: { salary: "40k", equity: "", note: "" },
  }),
];
for (const item of jobs) writeJson(path.join(workspaceDir, "jobs", `${item.id}.json`), item);

const company = (id, name, extra) => ({
  id,
  name,
  industry: "互联网",
  scale: "100-499人",
  city: "杭州·余杭",
  website: "",
  source: "招聘平台",
  registration: {
    legalName: "",
    creditCode: "",
    legalRepresentative: "",
    registeredCapital: "",
    establishedAt: "",
    status: "",
    registeredAddress: "",
    businessScope: "",
  },
  links: { boss: "", wenshu: "" },
  legal: { checkedAt: null, laborDisputeCount: null, summary: "" },
  research: "",
  researchedAt: null,
  createdAt: iso(2),
  updatedAt: iso(2),
  ...extra,
});
const companies = [
  company("co_bbbbbbbb0001", "星海科技", {
    createdAt: iso(1),
    research: "## 调研\n- 业务稳定",
    researchedAt: iso(1),
    legal: { checkedAt: iso(1), laborDisputeCount: 1, summary: "一起劳动争议" },
  }),
  company("co_bbbbbbbb0002", "远山网络", { industry: "金融科技", city: "上海", scale: "500-999人", createdAt: iso(8) }),
  company("co_bbbbbbbb0003", "云端数据", { industry: "企业服务", city: "北京", scale: "20-99人", createdAt: iso(40) }),
];
for (const item of companies) writeJson(path.join(workspaceDir, "companies", `${item.id}.json`), item);

writeJson(path.join(workspaceDir, "corpus.json"), {
  version: 1,
  items: [
    {
      id: "cp_1",
      question: "请介绍一次性能优化经历。",
      answer: "我主导了首屏优化，从 2 秒降到 800 毫秒。",
      source: "interview",
      sourceInterviewId: "iv_cccccccc0001",
      sourceJobId: "job_aaaaaaaa0001",
      suggestion: {
        id: "sg_1",
        text: "可以补充指标口径。",
        generatedAt: iso(1),
        taskId: "task_1",
        source: { resumeUsed: true, jobIds: [], jobTitles: [], otherCount: 0 },
      },
      createdAt: iso(1),
      updatedAt: iso(1),
    },
    {
      id: "cp_2",
      question: "React 18 并发渲染解决什么问题？",
      answer: "",
      source: "manual",
      sourceInterviewId: null,
      sourceJobId: null,
      suggestion: null,
      createdAt: iso(2),
      updatedAt: iso(2),
    },
  ],
  importedInterviews: { iv_cccccccc0001: { importedAt: iso(1), count: 1 } },
});

const interview = (id, extra) => ({
  id,
  jobId: "job_aaaaaaaa0001",
  resumeRef: "main/resume.md",
  config: { mode: "text", focus: "" },
  rounds: [],
  review: null,
  reviewStatus: "idle",
  reviewError: null,
  status: "finished",
  createdAt: iso(1),
  finishedAt: iso(1),
  ...extra,
});
const interviews = [
  interview("iv_cccccccc0001", {
    reviewStatus: "ready",
    review: {
      score: 82,
      overall: "整体表现不错",
      strengths: ["结构清晰"],
      weaknesses: ["深度可加强"],
      suggestions: ["补充量化结果"],
      dimensions: [
        { id: "expression", name: "表达", score: 85, comment: "流畅", evidence: [] },
        { id: "depth", name: "深度", score: 76, comment: "可再深入", evidence: [] },
        { id: "structure", name: "结构", score: 88, comment: "有条理", evidence: [] },
        { id: "match", name: "岗位匹配", score: 80, comment: "匹配岗位", evidence: [] },
      ],
      roundAssessments: [
        { roundNo: 1, verdict: "strong", summary: "好", gaps: [] },
        { roundNo: 2, verdict: "mixed", summary: "一般", gaps: [] },
        { roundNo: 3, verdict: "weak", summary: "待提升", gaps: ["缺数据"] },
      ],
    },
  }),
  interview("iv_cccccccc0002", {
    config: { mode: "voice", focus: "项目深挖" },
    createdAt: iso(4),
    finishedAt: iso(4),
    reviewStatus: "ready",
    review: {
      score: 74,
      overall: "表现稳定",
      strengths: [],
      weaknesses: [],
      suggestions: [],
      dimensions: [
        { id: "expression", name: "表达", score: 78, comment: "", evidence: [] },
        { id: "depth", name: "深度", score: 70, comment: "", evidence: [] },
        { id: "structure", name: "结构", score: 72, comment: "", evidence: [] },
        { id: "match", name: "岗位匹配", score: 76, comment: "", evidence: [] },
      ],
      roundAssessments: [{ roundNo: 1, verdict: "mixed", summary: "", gaps: [] }],
    },
  }),
  interview("iv_cccccccc0003", {
    createdAt: iso(2),
    finishedAt: null,
    status: "running",
    reviewStatus: "generating",
  }),
];
for (const item of interviews) writeJson(path.join(workspaceDir, "interviews", `${item.id}.json`), item);

writeJson(path.join(workspaceDir, "activity.json"), {
  version: 1,
  days: [today, localDateKey(dayAgo(1)), localDateKey(dayAgo(2)), localDateKey(dayAgo(4)), localDateKey(dayAgo(5))],
});
writeJson(path.join(workspaceDir, "usage.json"), {
  version: 1,
  days: {
    [today]: {
      "DeepSeek\u0000deepseek-chat": {
        provider: "DeepSeek",
        model: "deepseek-chat",
        input: 120000,
        output: 30000,
        cache: 50000,
        requests: 6,
      },
    },
    [localDateKey(dayAgo(1))]: {
      "DeepSeek\u0000deepseek-chat": {
        provider: "DeepSeek",
        model: "deepseek-chat",
        input: 80000,
        output: 20000,
        cache: 20000,
        requests: 4,
      },
    },
    [localDateKey(dayAgo(10))]: {
      "OpenAI\u0000gpt-5": {
        provider: "OpenAI",
        model: "gpt-5",
        input: 40000,
        output: 10000,
        cache: 0,
        requests: 2,
      },
    },
  },
});

writeJson(path.join(workspaceDir, "resumes", "index.json"), {
  items: [{ id: "rs_dddddddd0001", name: "测试简历", createdAt: iso(30) }],
  currentId: "rs_dddddddd0001",
});
fs.writeFileSync(path.join(workspaceDir, "resumes", "rs_dddddddd0001", "resume.md"), "# 测试简历\n\n真实内容\n", {
  mode: 0o600,
});
fs.writeFileSync(path.join(workspaceDir, "resumes", "rs_dddddddd0001", "tailored", "job_1.md"), "# 定制稿\n", {
  mode: 0o600,
});
writeJson(path.join(workspaceDir, "resumes", "rs_dddddddd0001", "reports", "20261219120000-integrity.json"), {
  score: 86,
  html: "<p>完整性报告</p>",
  dimensions: [
    { name: "基本信息完整性", score: 80, comment: "12/15" },
    { name: "成果量化程度", score: 88, comment: "22/25" },
    { name: "专业深度与广度", score: 75, comment: "15/20" },
    { name: "工作经历质量", score: 80, comment: "16/20" },
    { name: "教育背景", score: 88, comment: "7/8" },
    { name: "个人影响力", score: 57, comment: "4/7" },
    { name: "表达能力", score: 80, comment: "4/5" },
  ],
  createdAt: iso(1),
});

const logDir = path.join(dataDir, "logs", today);
fs.mkdirSync(logDir, { recursive: true });
fs.writeFileSync(
  path.join(logDir, "runs.jsonl"),
  [
    { at: iso(1), source: "task", workspace: workspaceId, event: "task:start", type: "job-match" },
    { at: iso(1), source: "task", workspace: workspaceId, event: "task:finish", type: "job-match", status: "done" },
    { at: iso(1), source: "task", workspace: workspaceId, event: "task:finish", type: "job-greeting", status: "failed" },
    { at: iso(3), source: "task", workspace: workspaceId, event: "task:finish", type: "resume-integrity", status: "done" },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n") + "\n",
  { mode: 0o600 },
);

const shotsDir = path.join(REPO, ".tmp", "p37-stats-ui-shots");
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", `p37-stats-ui-smoke-${mode}.log`);
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
let child = null;
let client = null;
try {
  child = spawn(path.join(REPO, "node_modules", ".bin", "electron"), [".", `--remote-debugging-port=${port}`], {
    cwd: REPO,
    env,
    detached: true,
    stdio: ["ignore", logStream, logStream],
  });
  child.unref();

  const target = await findTarget(port);
  client = await connect(target);
  const { evaluate, send, errors } = client;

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

  await waitFor(`Boolean(window.goodjob && window.goodjob.workspace)`, 10000, "preload API 就绪");
  await sleep(500);
  assert(await evaluate(`window.__openSidebar("求职面板")`), "左栏有「求职面板」入口并点击");
  await waitFor(`window.__activeText().includes("求职漏斗") && window.__activeText().includes("简历评分雷达")`, 10000, "统计页数据加载完成");
  await sleep(500);

  const text = await evaluate(`window.__activeText()`);
  const requiredLabels = [
    "求职面板",
    "岗位总数",
    "已投递",
    "Offer",
    "模拟面试",
    "语料卡片",
    "公司档案",
    "定制简历",
    "求职漏斗",
    "当前阶段分布",
    "匹配度雷达",
    "匹配度分布",
    "投递材料覆盖",
    "简历评分雷达",
    "简历产出",
    "模拟面试复盘",
    "面试综合分趋势",
    "岗位来源与 Base 地",
    "公司档案与调研",
    "面试语料库",
  ];
  for (const label of requiredLabels) {
    assert(text.includes(label), `页面包含「${label}」`);
  }
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      return (
        root.querySelectorAll(".recharts-funnel-trapezoid").length > 0 &&
        root.querySelectorAll(".recharts-pie").length > 0 &&
        root.querySelectorAll(".recharts-radar").length >= 2
      );
    })()`),
    "求职漏斗用漏斗图、阶段分布用环形图、两张雷达图已渲染",
  );
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const card = [...root.querySelectorAll('[data-slot="card"]')].find((el) =>
        (el.querySelector('[data-slot="card-title"]')?.textContent ?? "").includes("投递材料覆盖"),
      );
      if (!card) return false;
      const bars = card.querySelectorAll(".recharts-bar-rectangle");
      return bars.length >= 5;
    })()`),
    "投递材料覆盖改用柱状图（5 根柱）",
  );
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const card = [...root.querySelectorAll('[data-slot="card"]')].find((el) =>
        (el.querySelector('[data-slot="card-title"]')?.textContent ?? "").includes("投递材料覆盖"),
      );
      if (!card) return false;
      return (
        card.querySelectorAll('.recharts-radial-bar-background, [role="progressbar"]').length === 0 &&
        card.querySelectorAll('[data-slot="data-bar-list"]').length === 0
      );
    })()`),
    "投递材料覆盖不再用进度条",
  );
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const card = [...root.querySelectorAll('[data-slot="card"]')].find((el) =>
        (el.querySelector('[data-slot="card-title"]')?.textContent ?? "").includes("投递材料覆盖"),
      );
      const text = card?.innerText ?? "";
      return !text.includes("已评估匹配度") && !text.includes("自我介绍已确认");
    })()`),
    "投递材料覆盖卡片底部不再重复数值明细列表",
  );
  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      return root.querySelectorAll(".recharts-bar").length >= 6;
    })()`),
    "匹配度分布 / 岗位来源 / 公司分布 / 材料覆盖都渲染为柱状图",
  );
  assert(!text.includes("Token 用量"), "顶部与卡片里不再展示 Token 用量");
  assert(!text.includes("活动热力图"), "不再展示活动热力图");
  assert(text.includes("高级前端工程师") === false, "统计页只展示聚合数字与分布，不罗列岗位标题");
  assert(text.includes("近 30 天新增 3"), "范围内新增数按时间范围计算");
  assert(text.includes("入流水线率 75%"), "求职漏斗目标入流水线率按岗位时间线计算");
  assert(text.includes("69.3"), "平均匹配分按三份报告聚合");
  assert(
    await evaluate(`window.__activeModule().querySelectorAll('[data-slot="card"]').length >= 12`),
    "统计页至少渲染 12 张卡片",
  );
  assert(text.includes("1 / 2") || text.includes("50%"), "语料库回答覆盖率按数据计算");
  assert(text.includes("deepseek-chat") === false, "主视图不堆模型明细");

  assert(
    await evaluate(`window.__activeModule().querySelector('[aria-label="城市筛选"]') !== null`),
    "匹配度雷达提供城市筛选下拉",
  );
  await sleep(500);
  const midShot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, `stats-${mode}-top.png`), Buffer.from(midShot.data, "base64"));

  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const heading = [...root.querySelectorAll('[data-slot="card-title"]')].find((el) => (el.textContent ?? "").includes("投递材料覆盖"));
      if (!heading) return false;
      heading.closest('[data-slot="card"]')?.scrollIntoView({ block: "start" });
      return true;
    })()`),
    "滚动到投递材料覆盖卡片",
  );
  await sleep(400);
  const materialsShot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, `stats-${mode}-materials.png`), Buffer.from(materialsShot.data, "base64"));

  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const heading = [...root.querySelectorAll('[data-slot="card-title"]')].find((el) => (el.textContent ?? "").includes("模拟面试复盘"));
      if (!heading) return false;
      heading.closest('[data-slot="card"]')?.scrollIntoView({ block: "start" });
      return true;
    })()`),
    "滚动到页面中段（面试复盘 / 趋势 / 岗位画像）",
  );
  await sleep(400);
  const carefulShot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, `stats-${mode}-mid.png`), Buffer.from(carefulShot.data, "base64"));

  assert(
    await evaluate(`(() => {
      const btn = [...window.__activeModule().querySelectorAll("button")].find((n) => (n.textContent ?? "").trim() === "近 7 天");
      if (!btn) return false;
      window.__tap(btn);
      return true;
    })()`),
    "点击「近 7 天」范围",
  );
  await sleep(300);
  assert(
    await evaluate(`(() => {
      const btn = [...window.__activeModule().querySelectorAll("button")].find((n) => (n.textContent ?? "").trim() === "近 7 天");
      return btn?.getAttribute("aria-pressed") === "true";
    })()`),
    "「近 7 天」按钮进入选中态",
  );
  const sevenText = await evaluate(`window.__activeText()`);
  assert(sevenText.includes("近 7 天"), "范围文案更新");
  assert(
    await evaluate(`(() => {
      const btn = [...window.__activeModule().querySelectorAll("button")].find((n) => (n.textContent ?? "").trim() === "全部");
      if (!btn) return false;
      window.__tap(btn);
      return true;
    })()`),
    "点击「全部」范围",
  );
  await sleep(300);
  assert(
    await evaluate(`(() => {
      const btn = [...window.__activeModule().querySelectorAll("button")].find((n) => (n.textContent ?? "").trim() === "全部");
      return btn?.getAttribute("aria-pressed") === "true";
    })()`),
    "「全部」按钮进入选中态",
  );

  assert(
    await evaluate(`(() => {
      const root = window.__activeModule();
      const scroller = [...root.querySelectorAll("div")].find((el) => el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY === "auto");
      if (!scroller) return false;
      scroller.scrollTop = scroller.scrollHeight;
      return true;
    })()`),
    "滚动到统计页底部",
  );
  await sleep(500);
  const bottomShot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, `stats-${mode}-bottom.png`), Buffer.from(bottomShot.data, "base64"));

  assert(errors.length === 0, `走查过程没有未捕获异常${errors.length > 0 ? `（${errors[0]}）` : ""}`);
  console.log(`\np37-stats-ui-smoke (${mode}): ok（${passed} 项检查）`);
  console.log(`截图：${shotsDir}`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  if (child !== null && child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
    await sleep(700);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
  try {
    fs.closeSync(logStream);
  } catch {}
  fs.rmSync(home, { recursive: true, force: true });
}
