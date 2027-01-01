/**
 * P33 工具调用手册冒烟（jiti 直跑 main 侧 TS，不启动 Electron / 不联网）。
 *
 * 断言：
 * 1. 每个会话作用域（主 Agent / 面试官 / 四种子 Agent 角色 / 工作日志任务）的
 *    工具手册覆盖的工具名与真实挂载工具集一一对应，不漏不多；
 * 2. 浏览器停用时子 Agent 手册同步去掉 browser_read / browser_tab；
 * 3. 主 Agent / 面试官 / 子 Agent 的系统提示都只出现一份「工具调用手册（按类别）」，
 *    并且工具调用方式按类别集中在一起。
 *
 * 运行：node scripts/p33-tool-guide-smoke.mjs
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
    "./SKILL.md?raw": raw,
    "./references/interview-strategy.md?raw": raw,
    "./references/section-checklist.md?raw": raw,
    "./references/workflow.md?raw": raw,
    "./references/troubleshooting.md?raw": raw,
    "./references/jd-analysis.md?raw": raw,
    "./references/matching-diagnosis.md?raw": raw,
    "./references/scoring-rubric.md?raw": raw,
    "./references/writing-standards.md?raw": raw,
  },
});

const { toolsFor, subagentToolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { worklogTools } = await jiti.import("../src/main/agent/tools/shared.ts");
const { guideToolNames, toolGuideSection } = await jiti.import("../src/main/agent/tool-guide.ts");
const { buildInstructions } = await jiti.import("../src/main/agent/instructions.ts");

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}
function sameSet(actual, expected, label) {
  const a = [...actual].sort();
  const b = [...expected].sort();
  assert.deepEqual(a, b, `${label} 不一致：\n  手册：${a.join(", ")}\n  实际：${b.join(", ")}`);
  passed += 1;
  console.log(`  ✓ ${label}（${a.length} 个）`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-tool-guide-smoke-"));
let browserEnabled = true;
const deps = {
  workspaceId: "ws_smoke0000",
  workspaceName: () => "冒烟工作空间",
  appVersion: "1.0.0-smoke",
  models: {},
  conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
  resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
  memory: { read: () => "" },
  companies: { list: () => [] },
  jobs: { list: () => [], get: () => null },
  jobSearch: { get: () => null },
  pipeline: {},
  interviews: {
    list: () => [],
    get: () => ({
      id: "iv_aaaaaaaaaaaa",
      jobId: "job_aaaaaaaaaaaa",
      resumeRef: "main/resume.md",
      config: { mode: "text", focus: "" },
      rounds: [],
      review: null,
      reviewStatus: "idle",
      status: "running",
    }),
  },
  corpus: { list: () => [] },
  tasks: {},
  notify: {},
  browser: {
    isEnabled: () => browserEnabled,
    currentHost: () => "",
    currentHostFor: () => "",
    status: () => ({ running: false, key: null }),
    execute: async () => ({}),
    guide: async () => "",
    runScript: async () => ({ ok: true, durationMs: 1, stdout: "", stderr: "" }),
    endTask: () => {},
    closeTaskSpace: () => {},
  },
  browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
  exportSettings: { public: () => ({ folders: [], defaultKey: null }) },
  logsDir: () => tmp,
  uploadDir: () => path.join(tmp, "uploads"),
  workflow: {},
};

try {
  console.log("① 主 Agent：手册与真实工具集一一对应");
  const mainTools = toolsFor(deps, "agent", () => Date.now());
  sameSet(guideToolNames("agent"), Object.keys(mainTools), "主 Agent 工具");

  const mainInstructions = buildInstructions(deps, "agent", null, "");
  ok(
    (mainInstructions.match(/# 工具调用手册（按类别）/g) ?? []).length === 1,
    "主 Agent 系统提示只出现一份「工具调用手册（按类别）」",
  );
  ok(mainInstructions.includes("workspace_overview()"), "主 Agent 手册集中在按类别的调用签名里");
  ok(mainInstructions.includes("interview_get({ id, includeTranscript? })"), "面试记录只读工具按类别写清参数");
  ok(mainInstructions.includes("browser_read"), "主 Agent 手册说明子 Agent 只有只读 browser_read / browser_tab");
  ok(
    /# 当前环境[\s\S]*- 当前日期：\d{4}-\d{2}-\d{2}（周[一二三四五六日]）/.test(mainInstructions) &&
      mainInstructions.includes("运行平台：") &&
      mainInstructions.includes("GoodJob 版本：1.0.0-smoke") &&
      mainInstructions.includes("当前工作空间：《冒烟工作空间》（ws_smoke0000）"),
    "主 Agent 系统提示带当前环境（本地日期 / 平台 / 版本 / 工作空间）",
  );
  ok(
    mainInstructions.includes("# 回答风格（硬性）") && mainInstructions.includes("总分结构"),
    "主 Agent 系统提示带回答风格（总分结构 / 精简）",
  );

  console.log("② 面试官：只拿到面试会话手册，不混入主 Agent 工具");
  const interviewKey = "interview:iv_aaaaaaaaaaaa";
  const interviewTools = toolsFor(deps, interviewKey, () => Date.now());
  sameSet(guideToolNames("interview"), Object.keys(interviewTools), "面试官工具");
  const interviewInstructions = buildInstructions(deps, interviewKey, null, "");
  ok(!interviewInstructions.includes("# 当前环境"), "面试官系统提示不注入当前环境");
  ok(!interviewInstructions.includes("# 回答风格"), "面试官系统提示不注入回答风格（角色发言有自己的输出规则）");
  ok(
    (interviewInstructions.match(/# 工具调用手册（按类别）/g) ?? []).length === 1,
    "面试官系统提示只出现一份工具手册",
  );
  ok(
    interviewInstructions.includes("interview_round_log({ question, followUps?, answer? })") &&
      interviewInstructions.includes("interview_finish()"),
    "面试官手册把落账与收束工具放在同一类别",
  );
  ok(!interviewInstructions.includes("interview_list("), "面试官手册不混入主 Agent 的面试记录列表工具");

  console.log("③ 子 Agent 四个角色：按角色真实工具集过滤");
  for (const role of ["resume", "companies", "jobs", "job"]) {
    const targetId = role === "job" ? "job_aaaaaaaaaaaa" : null;
    const tools = subagentToolsFor(deps, role, targetId, `${role}#subagent`);
    sameSet(guideToolNames(role), Object.keys(tools), `${role} 子 Agent 工具`);
  }
  ok(guideToolNames("resume").includes("browser_read"), "浏览器启用时子 Agent 手册包含只读浏览器");
  ok(!guideToolNames("resume").includes("browser_act"), "子 Agent 手册不含写动作 browser_act");
  ok(
    !buildInstructions(deps, "resume", null, "").includes("ego-browser"),
    "简历作用域仍不挂 ego-browser 技能",
  );
  ok(
    buildInstructions(deps, "resume", null, "").includes("# 回答风格（硬性）") &&
      buildInstructions(deps, "job:job_aaaaaaaaaaaa", null, "").includes("# 回答风格（硬性）"),
    "子 Agent（含岗位工作台）系统提示都带回答风格",
  );

  console.log("④ 浏览器停用：子 Agent 手册同步去掉只读浏览器");
  browserEnabled = false;
  for (const role of ["resume", "companies", "jobs", "job"]) {
    const targetId = role === "job" ? "job_aaaaaaaaaaaa" : null;
    const tools = subagentToolsFor(deps, role, targetId, `${role}#subagent`);
    sameSet(
      guideToolNames(role, { browserEnabled: false }),
      Object.keys(tools),
      `${role} 子 Agent 工具（浏览器停用）`,
    );
  }
  ok(
    !toolGuideSection("resume", { browserEnabled: false }).includes("browser_read"),
    "浏览器停用时子 Agent 手册不含 browser_read",
  );
  browserEnabled = true;

  console.log("⑤ 工作日志任务：三个专用工具都有签名");
  const worklogToolNames = Object.keys(worklogTools({}, "2026-12-17"));
  sameSet(guideToolNames("worklog"), worklogToolNames, "工作日志任务工具");
  const worklogGuide = toolGuideSection("worklog");
  ok(
    worklogGuide.includes("system_log_read({ source?, keyword?, offset? })") &&
      worklogGuide.includes("worklog_write({ content })"),
    "工作日志手册按类别列出读取 / 读现状 / 写入",
  );

  console.log(`\np33-tool-guide-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
