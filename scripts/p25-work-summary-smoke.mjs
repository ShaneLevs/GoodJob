/**
 * P25 聊天「工作过程」标题摘要冒烟（纯函数级，jiti 直跑 src/renderer 源码，不启动 Electron）。
 *
 * 覆盖：
 * 1. 工具数 = 所有 tool-* part 个数（同一种工具调两次算 2）；
 * 2. 思考次数 = reasoning part 个数；steering-message 不进任何计数；
 * 3. 用时 = formatWorkDuration(elapsedMs)，elapsedMs 为 null 时省略那一段；
 * 4. 某类计数为 0 就省略那一段；
 * 5. 工具和思考都是 0 时退回「工作过程」（有用时则拼上用时），不出现 0 计数；
 * 6. 正文块（kind: "text"）不参与计数。
 *
 * 运行：node scripts/p25-work-summary-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    "@": path.join(here, "..", "src", "renderer", "src"),
  },
});

const { countWorkLoad, workTraceTitle } = await jiti.import(
  "../src/renderer/src/lib/work-summary.ts",
);

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

const traceGroup = (parts) => ({ kind: "trace", parts });
const textGroup = (text) => ({
  kind: "text",
  part: { type: "text", text },
});

console.log("P25 聊天工作过程标题摘要冒烟（纯函数级）");

console.log("① 计数：工具 / 思考 / steering");
{
  const groups = [
    traceGroup([
      { type: "reasoning" },
      { type: "tool-job_list", state: "output-available" },
      { type: "tool-job_list", state: "output-available" },
      { type: "steering-message" },
      { type: "tool-company_list" },
      { type: "reasoning" },
      { type: "tool-ego_run" },
      { type: "tool-notify" },
    ]),
    textGroup("中间正文"),
    traceGroup([{ type: "tool-resume_read" }, { type: "reasoning" }]),
  ];
  check("工具数按 part 计数不去重、思考数按 reasoning 计数、steering 不计数", () => {
    assert.deepEqual(countWorkLoad(groups), { toolCount: 6, reasoningCount: 3 });
  });

  const title = workTraceTitle(groups, 80_000);
  check("完整标题同时展示工具、思考与用时", () => {
    assert.equal(title, "调用了 6 个工具 · 思考了 3 次 · 用时 1 分 20 秒");
  });
}

console.log("② 省略为 0 的类别 / 缺省用时");
{
  const onlyTools = [traceGroup([{ type: "tool-job_list" }, { type: "tool-job_list" }])];
  check("只有工具时省略思考", () => {
    assert.equal(workTraceTitle(onlyTools, 12_000), "调用了 2 个工具 · 用时 12 秒");
  });
  check("elapsedMs 为 null 时省略用时", () => {
    assert.equal(workTraceTitle(onlyTools, null), "调用了 2 个工具");
  });

  const onlyReasoning = [traceGroup([{ type: "reasoning" }, { type: "reasoning" }])];
  check("只有思考时省略工具", () => {
    assert.equal(workTraceTitle(onlyReasoning, 40_000), "思考了 2 次 · 用时 40 秒");
  });
  check("只有思考且无用时", () => {
    assert.equal(workTraceTitle(onlyReasoning, null), "思考了 2 次");
  });
}

console.log("③ 零计数退回「工作过程」");
{
  const steeringOnly = [
    traceGroup([{ type: "steering-message" }, { type: "steering-message" }]),
    textGroup("子任务回执"),
  ];
  check("只有子任务回执、没有用时 → 工作过程", () => {
    assert.equal(workTraceTitle(steeringOnly, null), "工作过程");
  });
  check("只有子任务回执、有用时 → 工作过程 · 用时", () => {
    assert.equal(workTraceTitle(steeringOnly, 12_000), "工作过程 · 用时 12 秒");
  });
  check("空 groups、无用时 → 工作过程", () => {
    assert.equal(workTraceTitle([], null), "工作过程");
  });
  check("空 groups、有用时 → 工作过程 · 用时", () => {
    assert.equal(workTraceTitle([], 40_000), "工作过程 · 用时 40 秒");
  });
  check("正文块不参与计数", () => {
    const groups = [
      textGroup("一段正文"),
      traceGroup([{ type: "tool-job_list" }]),
      { kind: "text" },
    ];
    assert.deepEqual(countWorkLoad(groups), { toolCount: 1, reasoningCount: 0 });
  });
}

console.log(`\n全部 ${passed} 项断言通过`);
