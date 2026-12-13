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
 * P8 之后：岗位列表在右栏数据面板的页签里（li>button 窄行，徽标在行内），
 * 左栏只剩 GoodJob / 求职偏好 / 模拟面试。第 4 点因此变成「右栏停在岗位列表、
 * 中栏在求职偏好页改分」的实时刷新——右栏全程不切页签、不重挂载。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-prefs-fix-smoke.mjs light|dark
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
  writeFileSync(`logs/p6prefs-${mode}-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6prefs-${mode}-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

/** 按文案点按钮（Radix 的菜单项 / 触发器走 pointerdown，普通按钮补一整套指针序列）。 */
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

/** React 受控输入：走原型 setter + input 事件，否则 onChange 收不到。 */
const typeInto = (selector, value) => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function waitFor(expression, timeoutMs = 8000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(expression);
    if (value) return value;
    await sleep(300);
  }
  throw new Error(`等待超时：${label}`);
}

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
  if (!open) throw new Error("右栏数据面板打不开");
  await sleep(350);

  for (let attempt = 0; attempt < 2; attempt++) {
    if (await evaluate(`window.__panel.tapTab(${JSON.stringify(tabLabel)})`)) {
      await sleep(600);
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
    await sleep(600);
  }
  throw new Error(`右栏页签里找不到「${tabLabel}」`);
}

/** 让岗位列表重读 store：走 `jobs.update` → 写入广播，和 Agent 工具是同一条链路。 */
const nudgeJobs = `(async () => {
  const jobs = await window.goodjob.jobs.list();
  if (jobs.length > 0) await window.goodjob.jobs.update(jobs[0].id, {});
  return true;
})()`;

await send("Page.enable");
await send("Runtime.enable");
// 先关掉首次启动的新手引导弹窗，否则遮罩挡住左栏与右栏的点击。
await dismissOnboarding(evaluate, sleep);

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(500);

// ———————————————— 0. 清空偏好，从默认值开始 ————————————————

await evaluate
  (`window.goodjob.jobSearch.save({ filters: { job: { salary: null, hrActiveMaxDays: null, keywords: [], cities: [], matchCities: false }, company: { excludeCompanies: [], scale: null, weekend: "any", latestOffWork: null, maxLaborDisputes: null, allowUnknown: true } }, scoring: { minMatchScore: null, secondReview: false }, cityProfiles: [] })`);
await sleep(300);
// 重载一次：页面只在挂载时读偏好，上一轮跑完留下的表单状态不该带进这一轮。
await send("Page.reload");
await sleep(2000);
await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);
await evaluate(TAP_SETUP);

// ———————————————— 1. 薪资单边为空 ————————————————

console.log("① 薪资单边");
assert(await evaluate(navClick("求职偏好")), "左栏进入「求职偏好」");
await sleep(700);
assert(await evaluate(typeInto("#pref-salary-min", "30")), "只填期望下限 30");
// 400ms 防抖 + IPC
await sleep(1600);
const lowerOnly = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.job.salary))`,
);
assert(lowerOnly === JSON.stringify({ min: 30, max: null }), `下限保留、上限为「不限」（${lowerOnly}）`);

// 反过来：清掉下限、只填上限。
assert(await evaluate(typeInto("#pref-salary-min", "")), "清空下限");
assert(await evaluate(typeInto("#pref-salary-max", "40")), "只填期望上限 40");
await sleep(1600);
const upperOnly = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.job.salary))`,
);
assert(upperOnly === JSON.stringify({ min: null, max: 40 }), `上限保留、下限为「不限」（${upperOnly}）`);

// ———————————————— 2. 数字框：非法不落盘、越界回填 ————————————————

console.log("② 数字框");
assert(await evaluate(typeInto("#pref-hr-active", "30")), "活跃度上限填 30");
await sleep(1600);

await evaluate(typeInto("#pref-hr-active", "abc"));
await sleep(1600);
const afterInvalid = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.job.hrActiveMaxDays))`,
);
assert(afterInvalid === "30", `非法输入不落盘（磁盘仍是 ${afterInvalid}）`);

assert(await evaluate(typeInto("#pref-hr-active", "9000")), "活跃度填越界值 9000");
await sleep(1600);
const clamped = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify(p.filters.job.hrActiveMaxDays))`,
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

// ———————————————— 2.5 城市方案：默认 + 覆盖 ————————————————

console.log("②.5 城市方案");

const clickButton = (text, scope = "button") => `(() => {
  const hit = [...document.querySelectorAll(${JSON.stringify(scope)})].find(
    (node) => (node.textContent ?? "").trim() === ${JSON.stringify(text)},
  );
  if (hit === undefined) return false;
  window.__tap(hit);
  return true;
})()`;

assert(await evaluate(clickButton("添加城市")), "点「添加城市」");
await sleep(300);
assert(
  await evaluate(typeInto('input[placeholder="城市名，如：南昌"]', "杭州")),
  "填杭州",
);
assert(await evaluate(clickButton("添加")), "提交城市名");
await sleep(900);

let cityPrefs = await evaluate(
  `window.goodjob.jobSearch.get().then((p) => JSON.stringify({ profiles: p.cityProfiles, cities: p.filters.job.cities }))`,
);
let parsed = JSON.parse(cityPrefs);
assert(parsed.profiles.length === 1, "城市方案落盘");
assert(parsed.profiles[0].cities[0] === "杭州", "方案城市是杭州");
assert(parsed.cities.includes("杭州"), "城市同步进全局城市清单");

// 杭州：公司规模下限 1000；默认方案仍不限。
assert(await evaluate(typeInto("#pref-scale-min", "1000")), "杭州规模下限填 1000");
await sleep(1600);
cityPrefs = await evaluate(`(async () => {
  const p = await window.goodjob.jobSearch.get();
  return { plain: p.filters.company.scale, city: p.cityProfiles[0]?.company?.scale ?? null };
})()`);
assert(cityPrefs.plain === null, `默认方案规模仍不限（${JSON.stringify(cityPrefs.plain)}）`);
assert(
  JSON.stringify(cityPrefs.city) === JSON.stringify({ min: 1000, max: null }),
  "杭州只覆盖了公司规模",
);

// 默认方案改成 500：杭州覆盖不受影响。
assert(await evaluate(clickButton("默认方案")), "切到默认方案");
await sleep(300);
assert(await evaluate(typeInto("#pref-scale-min", "500")), "默认规模下限填 500");
await sleep(1600);
cityPrefs = await evaluate(`(async () => {
  const p = await window.goodjob.jobSearch.get();
  return { plain: p.filters.company.scale, city: p.cityProfiles[0]?.company?.scale ?? null };
})()`);
assert(
  JSON.stringify(cityPrefs.plain) === JSON.stringify({ min: 500, max: null }),
  "默认方案规模 500",
);
assert(
  JSON.stringify(cityPrefs.city) === JSON.stringify({ min: 1000, max: null }),
  "杭州覆盖不随默认方案变化",
);

// 切回杭州看到 1000；恢复默认后回到 500。
assert(await evaluate(clickButton("杭州")), "切回杭州方案");
await sleep(300);
assert(
  (await evaluate(`document.querySelector("#pref-scale-min").value`)) === "1000",
  "表单显示杭州覆盖值",
);
assert(await evaluate(clickButton("恢复默认")), "点「恢复默认」");
await sleep(1600);
cityPrefs = await evaluate(`(async () => {
  const p = await window.goodjob.jobSearch.get();
  return { profile: p.cityProfiles[0] ?? null, shown: document.querySelector("#pref-scale-min").value };
})()`);
assert(cityPrefs.profile?.company?.scale === undefined, "恢复默认后删掉规模覆盖");
assert(cityPrefs.shown === "500", "表单回到默认值 500");

// 删除方案：只删规则，默认方案保留。
assert(await evaluate(clickButton("删除这个方案")), "点「删除这个方案」");
await sleep(400);
assert(
  await evaluate(`(() => {
    const dialog = document.querySelector('[role="alertdialog"]');
    if (dialog === null) return false;
    const hit = [...dialog.querySelectorAll("button")].find(
      (node) => (node.textContent ?? "").trim() === "删除",
    );
    if (hit === undefined) return false;
    hit.click();
    return true;
  })()`),
  "确认删除城市方案",
);
await sleep(900);
cityPrefs = await evaluate(`(async () => {
  const p = await window.goodjob.jobSearch.get();
  return { count: p.cityProfiles.length, plain: p.filters.company.scale };
})()`);
assert(cityPrefs.count === 0, "城市方案已删除");
assert(
  JSON.stringify(cityPrefs.plain) === JSON.stringify({ min: 500, max: null }),
  "默认方案保留",
);

// 恢复基线：城市方案测试改过的规模 / 城市清单清掉，不干扰后面的岗位同步用例。
await evaluate(
  `window.goodjob.jobSearch.save({ filters: { company: { scale: null }, job: { cities: [] } } })`,
);
await sleep(500);

// ———————————————— 3. 跨分区连续改动不互相覆盖 ————————————————

console.log("③ 跨分区连续改动");
await evaluate
  (`window.goodjob.jobSearch.save({ filters: { company: { excludeCompanies: [] } }, scoring: { minMatchScore: null } })`);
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
  return { score: prefs.scoring.minMatchScore, companies: prefs.filters.company.excludeCompanies };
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

// 切一次工作区让 store 从磁盘重读这份报告；之后模块页常驻，不再重挂载。
const currentId = (await evaluate(`window.goodjob.workspace.get()`)).currentId;
await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(currentId)})`);
await sleep(1200);
// store 已重读、但右栏列表还拿着旧快照：用一次正式写入广播让它重拉（不切页签、不重挂载）。
await evaluate(nudgeJobs);
await sleep(600);

// 最低分先清空（徽标不带警示色）。
await evaluate(`window.goodjob.jobSearch.save({ scoring: { minMatchScore: null } })`);
await sleep(400);

// 徽标在岗位列表的行里（P8 是 li>button，MatchBadge 带 data-slot=badge）。
const badgeClass = `(() => {
  const root = window.__panel.root();
  if (root === null) return "no-panel";
  const row = [...root.querySelectorAll("li")].find((item) =>
    (item.textContent ?? "").includes(${JSON.stringify(jobTitle)}));
  if (row === undefined) return "no-row";
  const badge = row.querySelector("[data-slot=badge]");
  return badge === null ? "no-badge" : String(badge.className);
})()`;

await ensurePanelTab("岗位", "岗位列表");
await waitFor(
  `(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    return [...root.querySelectorAll("li")].some((item) =>
      (item.textContent ?? "").includes(${JSON.stringify(jobTitle)}));
  })()`,
  8000,
  "岗位列表里出现用例岗位",
);
const before = await evaluate(badgeClass);
assert(before !== "no-row" && before !== "no-badge", `岗位行显示匹配度徽标（${before.slice(0, 24)}…）`);
assert(!before.includes("amber"), "最低分为空时徽标不带警示色");
await shot("jobs-before");

/*
 * 核心：右栏只属于主 Agent，切到「求职偏好」时右栏会收起，回到 GoodJob 时恢复原页签
 * 且不重挂载面板。偏好广播（job-search:changed）绕过模块切换直接更新常驻的岗位列表，
 * 所以回来时徽标已经是警示色。
 */
await evaluate(navClick("求职偏好"));
await sleep(600);
const dockHiddenOnPrefs = await evaluate(`window.__panel.root() === null`);
assert(dockHiddenOnPrefs, "切到求职偏好时右栏不展示");
await evaluate(typeInto("#pref-min-score", "100"));
await sleep(1600);
await evaluate(navClick("GoodJob"));
await sleep(1200);
await ensurePanelTab("岗位", "岗位列表");

const after = await evaluate(badgeClass);
assert(after.includes("amber"), `改完偏好后徽标立刻带警示色（${after.slice(0, 40)}…）`);
await shot("jobs-after");

// 反向验证：清空最低分，徽标恢复。
await evaluate(navClick("求职偏好"));
await sleep(600);
await evaluate(typeInto("#pref-min-score", ""));
await sleep(1600);
await evaluate(navClick("GoodJob"));
await sleep(1200);
await ensurePanelTab("岗位", "岗位列表");
assert(!(await evaluate(badgeClass)).includes("amber"), "清空最低分后警示色消失");

// 恢复偏好，避免影响后续人工使用。
await evaluate
  (`window.goodjob.jobSearch.save({ filters: { job: { salary: null, hrActiveMaxDays: null, keywords: [], cities: [], matchCities: false }, company: { excludeCompanies: [], scale: null, weekend: "any", latestOffWork: null, maxLaborDisputes: null, allowUnknown: true } }, scoring: { minMatchScore: null, secondReview: false }, cityProfiles: [] })`);
await sleep(600);

console.log(`p6-prefs-fix-smoke(${mode}): ok`);
ws.close();
