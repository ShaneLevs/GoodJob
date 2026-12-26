/**
 * P41 任务清单（To Do 清单）冒烟（jiti 直跑 main 侧 TS，不启动 Electron、不联网）。
 *
 * 覆盖：
 * 1. ConversationsStore 的 plan 字段：落盘 / 重读、旧对话文件无 plan 兼容、
 *    归档 / 删除跟着走、删除后 setPlan 不复活、updateMessages 不清掉清单；
 * 2. 归一规则：项数上限、单条裁剪、id 去重、最多保留一条 in_progress；
 * 3. 主 Agent plan_write / plan_read：新建、按内容沿用 id、整体替换、空数组清空、
 *    emitPlan 推送、返回摘要；
 * 4. 子 Agent 工具面不含 plan_*（清单由主 Agent 维护）。
 *
 * 运行：node scripts/p41-plan-smoke.mjs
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

const { ConversationsStore } = await jiti.import("../src/main/stores/conversations.ts");
const { planTools } = await jiti.import("../src/main/agent/tools/plan.ts");
const { subagentToolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-plan-smoke-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });
const paths = workspacePaths(tmp, "ws_plansmoke");
ensureWorkspaceDirs(paths);

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

const KEY = "agent#thr_plan";

try {
  console.log("① 清单落盘 / 重读 / 旧文件兼容");
  const conversations = new ConversationsStore(paths);
  const thread = conversations.create("agent");
  const key = thread.key;

  const toolWithEmit = (() => {
    const emitted = [];
    const deps = {
      conversations,
      emitPlan: (targetKey, plan) => emitted.push({ key: targetKey, plan }),
    };
    return { tools: planTools(deps, key), emitted };
  })();

  eq(conversations.get(key).plan ?? null, null, "新对话没有清单");
  const created = await toolWithEmit.tools.plan_write.execute({
    title: "批量整理岗位",
    items: [
      { content: "抓取 5 个岗位 JD", status: "in_progress" },
      { content: "写进岗位库", status: "pending" },
      { content: "回填匹配度报告", status: "pending" },
    ],
  });
  ok(created.saved === true, "plan_write 写入成功");
  eq(created.plan.items.length, 3, "清单包含 3 项");
  eq(created.plan.title, "批量整理岗位", "清单保留标题");
  ok(
    created.plan.items[0].id !== created.plan.items[1].id,
    "省略 id 时 main 为每项生成稳定 id",
  );
  eq(toolWithEmit.emitted.length, 1, "写入后推一次清单事件");
  ok(toolWithEmit.emitted[0].key === key, "事件带对话 key");

  // 落盘文件 0600，重启（新实例）重读仍在。
  const file = path.join(paths.conversations, `${encodeURIComponent(key)}.json`);
  eq(fs.statSync(file).mode & 0o777, 0o600, "对话文件权限 0600");
  const reloaded = new ConversationsStore(paths);
  eq(reloaded.get(key).plan.items.length, 3, "重开后清单从对话文件恢复");

  // 旧对话文件没有 plan 字段：读成 null，不抛。
  const legacyFile = path.join(paths.conversations, `${encodeURIComponent(KEY)}.json`);
  fs.writeFileSync(
    legacyFile,
    JSON.stringify({ key: KEY, messages: [], summarizedFrom: 0, summary: null, title: null }),
  );
  eq(reloaded.get(KEY).plan ?? null, null, "旧对话文件没有 plan 字段时读成 null");

  // updateMessages 不清掉清单；归档保留清单，删除后清掉且不复活。
  conversations.updateMessages(
    key,
    [{ id: "m1", role: "user", parts: [{ type: "text", text: "开始" }] }],
  );
  eq(conversations.get(key).plan.items.length, 3, "同步消息不覆盖清单");
  conversations.archive(key);
  ok(conversations.get(key).plan !== null, "归档对话保留清单");
  conversations.remove(key);
  eq(conversations.setPlan(key, { title: null, items: [{ id: "p1", content: "x", status: "pending" }], updatedAt: new Date().toISOString() }), null, "已删除的对话 setPlan 不复活");
  ok(!fs.existsSync(file), "删除对话同时删掉清单文件");

  console.log("② 归一规则（项数 / 裁剪 / id / 单一 in_progress）");
  const conv2 = conversations.create("agent");
  const key2 = conv2.key;
  const tools2 = planTools({ conversations, emitPlan: () => {} }, key2);
  const many = Array.from({ length: 40 }, (_, index) => ({
    content: `步骤 ${index + 1}`,
    status: "in_progress",
  }));
  const normalized = await tools2.plan_write.execute({ items: many });
  eq(normalized.plan.items.length, 30, "超过上限的项被裁掉（最多 30 项）");
  eq(
    normalized.plan.items.filter((item) => item.status === "in_progress").length,
    1,
    "最多保留一条 in_progress",
  );
  const longText = await tools2.plan_write.execute({
    items: [{ id: "dup", content: "甲".repeat(300), status: "pending" }, { id: "dup", content: "第二条", status: "pending" }],
  });
  ok(Array.from(longText.plan.items[0].content).length <= 160, "单条内容超长被截断");
  ok(longText.plan.items[0].id !== longText.plan.items[1].id, "重复 id 自动去重");

  console.log("③ 更新沿用 id / 整体替换 / 清空 / plan_read");
  await tools2.plan_write.execute({
    items: [{ content: "抓 JD", status: "pending" }, { content: "建档", status: "pending" }],
  });
  const idsBefore = conversations.get(key2).plan.items.map((item) => item.id);
  const updated = await tools2.plan_write.execute({
    items: [
      { content: "抓 JD", status: "done" },
      { content: "建档", status: "in_progress" },
      { content: "评级", status: "pending" },
    ],
  });
  eq(updated.summary.includes("1 已完成"), true, "摘要报已完成数量");
  eq(updated.plan.items[0].id, idsBefore[0], "按内容沿用旧 id");
  eq(updated.plan.items[1].id, idsBefore[1], "按内容沿用旧 id（第二项）");
  eq(updated.plan.title, null, "省略 title 且之前没有标题时为 null");
  ok(!updated.plan.items.some((item) => item.content === "回填"), "整体替换会删掉省略的旧条目");

  const read = await tools2.plan_read.execute();
  eq(read.plan.items.length, 3, "plan_read 返回当前清单");
  ok(read.summary.includes("建档"), "plan_read 摘要列出进行中项");

  const cleared = await tools2.plan_write.execute({ items: [] });
  ok(cleared.saved === false && cleared.plan === null, "空数组清空清单");
  eq(conversations.get(key2).plan ?? null, null, "清空后对话里的清单为 null");
  const readEmpty = await tools2.plan_read.execute();
  eq(readEmpty.plan, null, "清空后 plan_read 返回 null");

  console.log("④ 子 Agent 不挂 plan_* 工具");
  const deps = {
    workspaceId: "ws_plansmoke",
    workspaceName: () => "冒烟",
    appVersion: "0.0.0",
    isActiveWorkspace: () => true,
    isConversationRunning: () => false,
    models: {},
    modelSessions: {},
    conversations,
    resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
    memory: { read: () => "" },
    companies: { list: () => [] },
    jobs: { list: () => [] },
    interviews: { list: () => [] },
    corpus: { list: () => [] },
    skills: {},
    pipeline: {},
    todos: {},
    tasks: {},
    notify: {},
    jobSearch: { get: () => null },
    browser: {
      isEnabled: () => true,
      currentHostFor: () => "",
      execute: async () => ({}),
      guide: async () => "",
      runScript: async () => ({ ok: true, durationMs: 1, stdout: "", stderr: "" }),
      endTask: () => {},
      closeTaskSpace: () => {},
    },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    uploadDir: () => paths.uploads,
  };
  for (const role of ["resume", "companies", "jobs", "job"]) {
    const targetId = role === "job" ? "job_aaaaaaaaaaaa" : null;
    const tools = subagentToolsFor(deps, role, targetId, `${role}#subagent`);
    ok(
      !Object.keys(tools).some((name) => name.startsWith("plan_")),
      `${role} 子 Agent 不挂 plan_* 工具`,
    );
  }

  console.log(`\np41-plan-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
