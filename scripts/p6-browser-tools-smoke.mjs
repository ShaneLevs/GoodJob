/**
 * P6-F 浏览器工具面冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，无网络）。
 *
 * 覆盖浏览器工具面的四个断言点：
 * 1. 主 Agent（agent）走 EGO 官方 skill 脚本模式：拿到 ego_skill / ego_run，
 *    不再有动作白名单 browser_read / browser_act / browser_tab / browser_submit；
 * 2. 子 agent 只拿到只读面（browser_read / browser_tab），绝不进 browser_act /
 *    browser_submit——AI SDK 的子 agent 没有 toolApproval，写动作会绕过审批门；
 * 3. 技能索引：主会话与子 agent 的指令里都有 ego-browser（否则模型不知道有这套流程）；
 * 4. 子 agent 的浏览器任务 key 与模块会话分开，且每次任务不同（并行不抢锁）。
 *
 * 运行：node scripts/p6-browser-tools-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const raw = path.join(here, "p3-smoke-raw-stub.mjs");
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
    // Node 26 + jiti 不认 Vite 的 `?raw`（`.md` 会被当 ESM 解析）：技能正文
    // 与工具注册无关，映射成空串模块。
    "./SKILL.md?raw": raw,
    "./references/workflow.md?raw": raw,
    "./references/troubleshooting.md?raw": raw,
    "./references/interview-strategy.md?raw": raw,
    "./references/section-checklist.md?raw": raw,
    "./references/jd-analysis.md?raw": raw,
    "./references/matching-diagnosis.md?raw": raw,
    "./references/scoring-rubric.md?raw": raw,
    "./references/writing-standards.md?raw": raw,
  },
});

const { toolsFor, subagentToolsFor, subagentSkillIndex } = await jiti.import(
  "../src/main/agent/tools/index.ts",
);
const { buildInstructions } = await jiti.import("../src/main/agent/instructions.ts");
const { subagentBrowserKey, subagentConversationKey, WorkflowService } = await jiti.import(
  "../src/main/agent/workflow.ts",
);
const { skillsFor, scenarioOf } = await jiti.import("../src/main/agent/skills/index.ts");
const { workspacePaths, rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-browser-tools-smoke-"));
const paths = workspacePaths(tmp, "ws_smoke0000");
const logs = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-browser-tools-logs-"));

/** 最小 AgentDeps：只为装配工具集，工具本身不会被调用。 */
const deps = {
  models: {},
  conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
  resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
  memory: { read: () => "" },
  companies: { list: () => [] },
  jobs: { list: () => [], get: () => null },
  jobSearch: { get: () => null },
  pipeline: {},
  interviews: { list: () => [] },
  tasks: {},
  notify: {},
  browser: {
    isEnabled: () => true,
    currentHost: () => "",
      currentHostFor: () => "",
    status: () => ({ running: false, key: null }),
    execute: async () => {
      throw new Error("冒烟不应该真的执行浏览器动作");
    },
    endTask: () => {},
    closeTaskSpace: () => {},
  },
  browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
  logsDir: () => logs,
  uploadDir: () => paths.uploads,
  workflow: {},
};

const BROWSER_WRITE = ["browser_act", "browser_submit"];
const BROWSER_ACTIONS = ["browser_read", "browser_act", "browser_tab", "browser_submit"];

// ———————————————— 1. 主会话走 EGO 脚本模式 ————————————————

{
  const tools = toolsFor(deps, "agent", () => Date.now());
  const names = Object.keys(tools);
  for (const name of ["ego_skill", "ego_run"]) {
    assert.ok(names.includes(name), `GoodJob 主会话应有 ${name}（实际：${names.join(", ")}）`);
  }
  for (const name of BROWSER_ACTIONS) {
    assert.ok(!names.includes(name), `主会话不再有动作白名单工具 ${name}`);
  }
  assert.ok(names.includes("skill_read"), "主会话要有 skill_read 才能读 ego-browser 技能");
  assert.ok(names.includes("subagent_run"), "主会话的派发工具仍在");
  console.log("  ✓ agent 用 ego_skill / ego_run 脚本模式，不再挂 browser_* 动作工具");
}

// ———————————————— 2. 只有主 Agent（agent）拿到 EGO 脚本工具 ————————————————

{
  const names = Object.keys(toolsFor(deps, "agent", () => Date.now()));
  for (const name of ["ego_skill", "ego_run"]) {
    assert.ok(names.includes(name), `agent 会话应有 ${name}`);
  }
  console.log("  ✓ 只有 agent 会话有 EGO 脚本工具");
}

// ———————————————— 3. 没有浏览器的会话不挂 ————————————————

{
  // job:<id> 只是子 agent 内部 key，渲染层不可用；即便被 toolsFor 撞上也不该拿到浏览器能力。
  const legacy = Object.keys(toolsFor(deps, "job:job_aaaaaaaaaaaa", () => Date.now()));
  assert.ok(
    !legacy.some((name) => name.startsWith("browser_") || name === "ego_run"),
    "非主会话不挂浏览器工具",
  );
  const interview = Object.keys(toolsFor(deps, "interview:iv_aaaaaaaaaaaa", () => Date.now()));
  assert.ok(!interview.some((name) => name.startsWith("browser_")), "模拟面试不给浏览器");
  assert.ok(!interview.includes("ego_run"), "模拟面试不给 EGO 脚本工具");
  console.log("  ✓ 模拟面试 / 旧工作台 key 不挂浏览器工具");
}

// ———————————————— 4. 浏览器关掉时：子 agent 整组消失，主 Agent 执行时提示开启 ————————————————

{
  const off = { ...deps, browser: { ...deps.browser, isEnabled: () => false } };
  const names = Object.keys(toolsFor(off, "agent", () => Date.now()));
  assert.ok(!names.some((name) => name.startsWith("browser_")), "浏览器停用时不该留动作工具");
  assert.ok(names.includes("subagent_run"), "其他工具不受影响");
  // 主 Agent 的 ego_* 工具按场景始终注册，由 execute 入口在停用时报错引导，不静默失败。
  const message = await toolsFor(off, "agent", () => Date.now()).ego_skill.execute({}, {});
  assert.match(String(message), /浏览器自动化已在设置里停用/);
  for (const role of ["resume", "companies", "jobs", "job"]) {
    const targetId = role === "job" ? "job_aaaaaaaaaaaa" : null;
    const subNames = Object.keys(
      subagentToolsFor(off, role, targetId, subagentBrowserKey(role, targetId)),
    );
    assert.ok(
      !subNames.some((name) => name.startsWith("browser_")),
      `${role} 子 agent 浏览器停用时不该留只读浏览器工具`,
    );
  }
  console.log("  ✓ 浏览器停用时子 agent 不挂只读面；主 Agent 调 ego_skill 得到明确停用提示");
}

// ———————————————— 5. 子 agent 只有只读面 ————————————————

for (const role of ["resume", "companies", "jobs", "job"]) {
  const targetId = role === "job" ? "job_aaaaaaaaaaaa" : null;
  const names = Object.keys(
    subagentToolsFor(deps, role, targetId, subagentBrowserKey(role, targetId)),
  );
  assert.ok(names.includes("browser_read"), `${role} 子 agent 应有 browser_read`);
  assert.ok(names.includes("browser_tab"), `${role} 子 agent 应有 browser_tab`);
  for (const write of BROWSER_WRITE) {
    assert.ok(
      !names.includes(write),
      `${role} 子 agent 不能有 ${write}（AI SDK 子 agent 没有 toolApproval，会绕过审批门）`,
    );
  }
  assert.ok(names.includes("skill_read"), `${role} 子 agent 要能读技能`);
  console.log(`  ✓ subagent:${role} 只有只读浏览器面`);
}

// ———————————————— 6. 技能索引 ————————————————

{
  const mainAgent = buildInstructions(deps, "agent", null, "");
  assert.match(mainAgent, /# 技能库/, "主会话要有技能索引");
  assert.match(mainAgent, /ego-browser/, "主会话的技能索引要有 ego-browser");
  assert.match(mainAgent, /ego_skill/, "主会话指令要讲清 ego_skill / ego_run 工具");
  assert.match(mainAgent, /ego_run/, "主会话指令要讲清 ego_skill / ego_run 工具");
  console.log("  ✓ 主会话指令含 ego-browser 技能与 EGO 脚本工具说明");

  // 简历会话没有浏览器工具，技能索引里不该出现 ego-browser。
  const resume = buildInstructions(deps, "resume", null, "");
  assert.doesNotMatch(resume, /ego-browser/, "简历会话没有浏览器工具，不该挂这个技能");
  console.log("  ✓ 简历会话不挂 ego-browser（它没有浏览器工具）");

  // 子 agent：每个角色都追加，且简历 / 岗位工作台这两个场景技能为空集合的角色也带上。
  for (const role of ["resume", "companies", "jobs", "job", "agent"]) {
    const index = subagentSkillIndex(role);
    assert.match(index, /ego-browser/, `子 agent（${role}）的技能索引应有 ego-browser`);
  }
  // 岗位工作台的子 agent 不能因为追加浏览器技能而丢掉原有的场景技能。
  const jobIndex = subagentSkillIndex("job");
  for (const name of ["resume-writing", "resume-review", "interview-prep", "ego-browser"]) {
    assert.match(jobIndex, new RegExp(name), `job 子 agent 的技能索引应保留 ${name}`);
  }
  assert.doesNotMatch(
    subagentSkillIndex("companies"),
    /resume-writing/,
    "公司子 agent 不该拿到简历写作技能（场景过滤仍在）",
  );
  console.log("  ✓ 所有子 agent 角色都能看到 ego-browser 技能，且场景技能没被挤掉");
}

// ———————————————— 7. 技能场景表 ————————————————

{
  assert.equal(scenarioOf("agent"), "agent", "主 Agent 有自己的场景");
  assert.equal(scenarioOf("agent#thread-1"), "agent", "线程后缀不影响场景");
  assert.ok(
    skillsFor("agent").some((skill) => skill.name === "ego-browser"),
    "agent 场景要有 ego-browser",
  );
  for (const scenario of ["resume", "companies", "jobs", "job"]) {
    // 子 agent 的 ego-browser 由 subagentSkills 显式追加（上一节验过）；
    // 场景表本身只给主 Agent 挂浏览器技能。
    assert.ok(
      !skillsFor(scenario).some((skill) => skill.name === "ego-browser"),
      `${scenario} 场景不直接挂 ego-browser（子 agent 靠追加）`,
    );
  }
  console.log("  ✓ 技能场景表与工具面一致");
}

// ———————————————— 8. 子 agent 的浏览器 key ————————————————

{
  const first = subagentBrowserKey("companies", null);
  const second = subagentBrowserKey("companies", null);
  assert.equal(first, second, "同一角色复用一把锁（上一轮停放的任务空间能被下一轮恢复）");
  assert.notEqual(first, subagentConversationKey("companies", null), "与模块会话 key 分开");
  assert.match(first, /^companies#subagent$/, "key 形状可读");
  const jobKey = subagentBrowserKey("job", "job_aaaaaaaaaaaa");
  assert.match(jobKey, /^job:job_aaaaaaaaaaaa#subagent$/, "job 角色带岗位 id");
  assert.notEqual(jobKey, subagentBrowserKey("job", "job_bbbbbbbbbbbb"), "不同岗位各一把");
  console.log("  ✓ 子 agent 的浏览器任务 key 独立且按角色稳定");
}

// ———————————————— 8.5 子 agent 结束释放浏览器锁 ————————————————

{
  const closed = [];
  const workflowDeps = {
    ...deps,
    models: {
      resolveActive: async () => ({
        providerName: "stub",
        protocol: "openai-compatible",
        baseURL: "http://127.0.0.1:1",
        apiKey: "x",
        modelId: "stub",
        modelName: "stub",
        contextWindow: 8000,
        maxOutputTokens: 1000,
        reasoning: false,
        vision: false,
        missingApiKey: false,
      }),
      resolveSubagentChain: async () => [],
      get: () => null,
    },
    modelSessions: { chainFor: async () => [], commit() {} },
    browser: { ...deps.browser, closeTaskSpace: (key) => closed.push(key) },
  };
  const wf = new WorkflowService(workflowDeps, paths, () => {});
  // 模型调用必然失败（没有真实网关），但 finally 里的收尾必须照样执行。
  await wf.runSubagent({ key: "agent", agent: "companies", title: "t", instruction: "查一下" }).catch(() => {});
  assert.deepEqual(
    closed,
    [subagentBrowserKey("companies", null)],
    "子 agent 结束（含失败）要关闭自己的浏览器任务空间",
  );
  console.log("  ✓ 子 agent 结束关闭自己的任务空间（成功与失败都走 finally）");
}

// ———————————————— 9. ref 归一（EGO LITE 的 [ref=12] 必须能直接回填） ————————————————

{
  const { browserActActionSchema, browserReadActionSchema } = await jiti.import(
    "../src/main/browser/automation/actions.ts",
  );
  const cases = [
    ["12", "12"],
    ["@12", "12"],
    ["[ref=12]", "12"],
    ["ref=12", "12"],
    ["@e12", "e12"],
  ];
  for (const [input, expected] of cases) {
    const parsed = browserActActionSchema.safeParse({ kind: "click", ref: input });
    assert.ok(parsed.success, `ref「${input}」应被接受`);
    assert.equal(parsed.data.ref, expected, `ref「${input}」应归一成 ${expected}`);
  }
  for (const bad of ["--flag", "-x", "", "a b", "ref=abc"]) {
    assert.equal(
      browserActActionSchema.safeParse({ kind: "click", ref: bad }).success,
      false,
      `ref「${bad}」应被拒绝（旗标 / 空格 / 非法形态）`,
    );
  }
  // 只读面用同一套 ref（is / scrollintoview / get 的 selector 旁路不受影响）。
  const isOk = browserReadActionSchema.safeParse({ kind: "is", what: "visible", ref: "[ref=3]" });
  assert.ok(isOk.success && isOk.data.ref === "3", "browser_read 的 ref 也归一");
  console.log("  ✓ ref 兼容 EGO LITE 的 [ref=12] 与 @e12 写法，且拒绝旗标注入");
}

// ———————————————— 9. browser_tab 的 schema 能被构造且可校验 ————————————————

{
  // 回归：tabActionSchema 曾经用 kind 当 discriminator，四个分支的 kind 都是 "tab"，
  // zod 抛 Duplicate discriminator value，browser_tab 第一次被调用就失败。
  const { tabActionSchema } = await jiti.import("../src/main/browser/automation/actions.ts");
  for (const action of [
    { kind: "tab", op: "list" },
    { kind: "tab", op: "new", url: "https://example.com" },
    { kind: "tab", op: "switch", target: "tab_abcd12" },
    { kind: "tab", op: "close", target: "tab_abcd12" },
  ]) {
    assert.ok(tabActionSchema.safeParse(action).success, `tab 动作应通过校验：${action.op}`);
  }
  assert.equal(
    tabActionSchema.safeParse({ kind: "tab", op: "bogus" }).success,
    false,
    "未知 tab op 应被拒绝",
  );
  // 工具面那一层还要过 AI SDK 的 jsonSchema：根级必须是 object（见 shared.ts 的注释）。
  // 主 Agent 已不再挂 browser_tab，只读面在子 agent 上。
  const tab = subagentToolsFor(deps, "resume", null, subagentBrowserKey("resume", null)).browser_tab;
  assert.ok(tab !== undefined, "子 agent 只读面应有 browser_tab");
  assert.equal(tab.inputSchema.jsonSchema?.type, "object", "browser_tab 入参根级是 object");
  assert.ok(
    (await tab.inputSchema.validate?.({ kind: "tab", op: "list" }))?.success === true,
    "browser_tab 能校验 { kind: 'tab', op: 'list' }",
  );
  console.log("  ✓ browser_tab 的 schema 可构造、可校验（不再撞重复 discriminator）");
}

// ———————————————— 10. 主 Agent 的 ego_run schema 根级也是 object ————————————————

{
  const egoRun = toolsFor(deps, "agent", () => Date.now()).ego_run;
  assert.ok(egoRun !== undefined, "主 Agent 应有 ego_run");
  assert.equal(
    await egoRun.inputSchema.validate?.({ code: "console.log(1)" }),
    true,
    "ego_run 能校验 { code }",
  );
  assert.equal(await egoRun.inputSchema.validate?.({}), false, "ego_run 拒绝缺少 code 的入参");
  const egoSkill = toolsFor(deps, "agent", () => Date.now()).ego_skill;
  assert.ok(egoSkill !== undefined, "主 Agent 应有 ego_skill");
  assert.equal(await egoSkill.inputSchema.validate?.({}), true, "ego_skill 接受空对象入参");
  console.log("  ✓ ego_skill / ego_run 的 schema 可构造、可校验");
}

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(logs, { recursive: true, force: true });
// rootPaths 只是被引用过，确保它没被写坏（防止顺手 import 出来却没用）。
assert.ok(typeof rootPaths(tmp) === "object");
console.log("browser-tools smoke OK（主会话完整面 / 子 agent 只读面 / 技能索引 / 任务 key）");
process.exit(0);
