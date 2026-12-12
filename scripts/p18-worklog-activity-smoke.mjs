/**
 * 工作日志调度冒烟（jiti 直跑 main 侧 TS，不启动 Electron、不调模型）。
 *
 * 覆盖：
 * 1. `activity.json` 按空间记录当天有改动，重启后仍读得到；
 * 2. 没有改动的空间 / 日期不生成——直接拒绝，不加载模型；
 * 3. 全局调度遍历所有工作空间（不是只看当前活动空间），只为有改动的补日志；
 * 4. 昨天的补生成也走同一套「有改动」门槛。
 *
 * 运行：node scripts/p18-worklog-activity-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { WorkspaceActivity } = await jiti.import("../src/main/workspace/activity.ts");
const { WorklogService, isDue } = await jiti.import("../src/main/services/worklog.ts");
const { MemoryStore } = await jiti.import("../src/main/stores/memory.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

let passed = 0;
const ok = (message) => {
  passed += 1;
  console.log(`  ✓ ${message}`);
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p18-worklog-"));
const wsA = "ws_p18activitya";
const wsB = "ws_p18activityb";
for (const id of [wsA, wsB]) ensureWorkspaceDirs(workspacePaths(root, id));

const today = (() => {
  const date = new Date();
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, "0")}-${`${date.getDate()}`.padStart(2, "0")}`;
})();
const yesterday = (() => {
  const date = new Date(Date.now() - 24 * 60 * 60_000);
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, "0")}-${`${date.getDate()}`.padStart(2, "0")}`;
})();

console.log("P18 工作日志调度（纯函数级）");

// ———————————————— 1. 活动标记 ———————————————
{
  const activity = new WorkspaceActivity(root);
  assert.equal(activity.has(wsA, today), false, "没动过时不命中");
  activity.touch(wsA);
  assert.equal(activity.has(wsA, today), true, "touch 后当天命中");
  assert.equal(activity.has(wsB, today), false, "别的空间不受影响");

  const file = workspacePaths(root, wsA).activity;
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "activity.json 是 0600");
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(doc.days, [today], "当天日期落盘");

  const reopened = new WorkspaceActivity(root);
  assert.equal(reopened.has(wsA, today), true, "重启后仍能读到");
  ok("每个空间独立记录当天改动，并 0600 落盘");
}

// ———————————————— 2. 没改动就不生成 ———————————————
{
  let modelCalls = 0;
  const models = {
    async resolveActive() {
      modelCalls += 1;
      return null;
    },
  };
  const activity = new WorkspaceActivity(root);
  const memoryFor = (id) => new MemoryStore(workspacePaths(root, id));
  const service = new WorklogService({
    models,
    workspaces: () => [
      { id: wsA, name: "A", createdAt: "" },
      { id: wsB, name: "B", createdAt: "" },
    ],
    memoryFor,
    activity,
  });

  await assert.rejects(service.generate(wsB, today), /没有改动/, "没改动直接拒绝");
  assert.equal(modelCalls, 0, "拒绝发生在加载模型之前");

  // 有改动才走到模型检查：resolveActive 返回 null ⇒ llm_not_configured。
  await assert.rejects(service.generate(wsA, today), /没有可用的模型|llm_not_configured/);
  assert.equal(modelCalls, 1, "有改动才加载模型");
  ok("没有改动不调用模型；有改动才进入生成流程");
}

// ———————————————— 3. 全空间调度 ———————————————
{
  // 只给 A 写昨天的改动：B 今天 / 昨天都没有。
  const days = [yesterday];
  fs.writeFileSync(
    workspacePaths(root, wsA).activity,
    `${JSON.stringify({ version: 1, days }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.rmSync(workspacePaths(root, wsB).activity, { force: true });

  const activity = new WorkspaceActivity(root);
  const memories = [];
  const service = new WorklogService({
    models: { async resolveActive() { return null; } },
    workspaces: () => [
      { id: wsA, name: "A", createdAt: "" },
      { id: wsB, name: "B", createdAt: "" },
    ],
    memoryFor: (id) => {
      memories.push(id);
      return new MemoryStore(workspacePaths(root, id));
    },
    activity,
  });

  const generated = [];
  service.generate = async (workspaceId, date) => {
    generated.push([workspaceId, date]);
    return "";
  };
  await service.tick();

  assert(memories.includes(wsA) && memories.includes(wsB), "调度会遍历全部工作空间");
  assert(
    generated.some(([id, date]) => id === wsA && date === yesterday),
    "只为昨天有改动的 A 补生成",
  );
  assert(!generated.some(([id]) => id === wsB), "B 没有改动，不生成");
  ok("全局调度遍历所有空间，只补有改动的那一天");
}

// ———————————————— 4. 到点判断 ———————————————
{
  const late = new Date();
  late.setHours(23, 59, 0, 0);
  const early = new Date();
  early.setHours(8, 0, 0, 0);
  assert.equal(isDue(late), true, "23:59 已到点");
  assert.equal(isDue(early), false, "早上还没到点");
  ok("每日生成时刻仍然是本地 23:30 之后");
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\np18-worklog-activity-smoke: 全部通过（${passed} 项）`);
