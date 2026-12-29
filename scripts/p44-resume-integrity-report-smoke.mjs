/**
 * P44 简历完整性报告读取冒烟（纯 Node + jiti，不启动 Electron、不联网）。
 *
 * 覆盖：
 * 1. HTML 报告 → Agent 可读纯文本：去脚本 / 样式，保留标题、表格依据、改写示例；
 * 2. 主 Agent / 简历子 Agent 都挂载 resume_integrity_report_read，只读且工具名在手册中；
 * 3. 有报告时优先返回最新一份：score / dimensions / createdAt / text 齐全；
 * 4. 没有报告时返回 available=false，提示先调用 resume_integrity_check；
 * 5. 旧版结构化报告（无 HTML）仍可读七维分，并明确标记 htmlAvailable=false。
 *
 * 运行：node scripts/p44-resume-integrity-report-smoke.mjs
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

const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
const { resumeTools, integrityHtmlToText } = await jiti.import(
  "../src/main/agent/tools/resume.ts",
);
const { toolsFor, subagentToolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { guideToolNames } = await jiti.import("../src/main/agent/tool-guide.ts");
const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p44-integrity-"));
const paths = workspacePaths(tmp, "ws_p44integrity");
fs.mkdirSync(paths.resumes, { recursive: true });
const store = new ResumeStore(paths, () => {});
store.useWorkspace(paths);

try {
  console.log("① HTML 报告转纯文本");
  const html = `<!doctype html><html><head><title>简历完整性评估报告</title>
    <style>body { color: #111; } .noise::after { content: "hidden"; }</style></head>
    <body>
      <h1>简历完整性评估报告</h1>
      <p>总分 <strong>82</strong> / 100，主要短板是<em>成果量化</em>。</p>
      <table>
        <tr><th>维度</th><th>得分</th><th>依据</th></tr>
        <tr><td>成果量化程度</td><td>19 / 25</td><td>补充场景化智能体的结果数据</td></tr>
      </table>
      <h2>改写示例</h2>
      <p>原句：&quot;负责产品方案&quot; &amp; 改写：&lt;主导产品方案&gt;</p>
      <script>alert("never run")</script>
    </body></html>`;
  const text = integrityHtmlToText(html);
  ok(text.includes("简历完整性评估报告"), "保留标题");
  ok(text.includes("总分 82 / 100"), "保留正文与数字");
  ok(text.includes("成果量化程度") && text.includes("19 / 25"), "表格维度和得分保留");
  ok(text.includes("补充场景化智能体的结果数据"), "表格依据保留");
  ok(text.includes('负责产品方案') && text.includes("主导产品方案"), "HTML 实体正确还原");
  ok(!text.includes("color: #111") && !text.includes("hidden"), "去掉 style 内容");
  ok(!text.includes("alert("), "去掉 script 内容");

  console.log("② 工具已挂载且只读");
  let integrityRuns = 0;
  const deps = {
    resumes: store,
    models: {},
    conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
    memory: { read: () => "" },
    companies: { list: () => [] },
    jobs: { list: () => [], get: () => null },
    jobSearch: { get: () => null },
    pipeline: {},
    interviews: { list: () => [] },
    tasks: {
      latest: () => null,
      run: async (type, target) => {
        integrityRuns += 1;
        return { id: "task_p44", type, target, status: "running" };
      },
      wait: async (id) => {
        const resumeId = store.list().currentId;
        assert.ok(resumeId, "评测目标简历存在");
        store.saveIntegrityReport(resumeId, {
          score: 74,
          html: "<!doctype html><html><body><h1>最新报告</h1><p>对话诊断写入</p></body></html>",
          dimensions: [{ name: "证据链与可追问性", score: 64, comment: "16/25 · 缺结果口径" }],
        });
        return {
          id,
          type: "resume-integrity",
          target: resumeId,
          status: "done",
          result: "完整性 74/100。报告在简历页的「评测」里可以看。",
        };
      },
    },
    notify: {},
    browser: { isEnabled: () => false, currentHost: () => "", currentHostFor: () => "" },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => tmp,
    uploadDir: () => paths.uploads,
    workflow: {},
  };
  const mainTools = toolsFor(deps, "agent", () => Date.now());
  const resumeSubTools = subagentToolsFor(deps, "resume", null, "resume#p44");
  ok(mainTools.resume_integrity_report_read !== undefined, "主 Agent 有 resume_integrity_report_read");
  ok(
    resumeSubTools.resume_integrity_report_read !== undefined,
    "简历子 Agent 有 resume_integrity_report_read",
  );
  ok(
    guideToolNames("agent").includes("resume_integrity_report_read") &&
      guideToolNames("resume").includes("resume_integrity_report_read"),
    "主 Agent 与简历子 Agent 手册都登记了该工具",
  );
  ok(
    !Object.keys(mainTools).some((name) => /integrity.*(write|save|update|delete)/.test(name)),
    "没有完整性报告写入工具",
  );
  const overview = await mainTools.workspace_overview.execute({}, { toolCallId: "t0", messages: [] });
  ok(overview.resumes.latestIntegrity === null, "workspace_overview 显示还没有完整性报告");

  console.log("③ 没有报告时给出明确引导");
  const empty = await mainTools.resume_integrity_report_read.execute({}, { toolCallId: "t1", messages: [] });
  ok(empty.available === false, "没有报告返回 available=false");
  ok(empty.message.includes("resume_integrity_check"), "提示先调用 resume_integrity_check");

  console.log("④ 读取最新报告");
  const resumeId = store.list().currentId;
  assert.ok(resumeId);
  store.saveIntegrityReport(resumeId, {
    score: 71,
    html: "<!doctype html><html><body><h1>旧报告</h1><p>旧短板</p></body></html>",
    dimensions: [{ name: "表达能力", score: 60, comment: "4/5 · 旧版" }],
  });
  store.saveIntegrityReport(resumeId, {
    score: 88,
    html,
    dimensions: [
      { name: "成果量化程度", score: 76, comment: "19/25 · 需要补结果" },
      { name: "表达能力", score: 80, comment: "4/5 · 结构清楚" },
    ],
  });
  const latest = await mainTools.resume_integrity_report_read.execute(
    {},
    { toolCallId: "t2", messages: [] },
  );
  ok(latest.available === true, "有报告返回 available=true");
  ok(latest.score === 88, "返回最新一份报告的总分（88）");
  ok(latest.dimensions.length === 2 && latest.dimensions[0].comment.includes("19/25"), "返回七维分与依据");
  ok(latest.text.includes("简历完整性评估报告") && latest.text.includes("改写示例"), "返回整页 HTML 的可读正文");
  ok(latest.htmlAvailable === true && typeof latest.file === "string", "带文件定位与 htmlAvailable 标记");
  const overviewWithReport = await mainTools.workspace_overview.execute(
    {},
    { toolCallId: "t2b", messages: [] },
  );
  ok(
    overviewWithReport.resumes.latestIntegrity?.score === 88 &&
      overviewWithReport.resumes.latestIntegrity?.createdAt === latest.createdAt,
    "workspace_overview 暴露最近完整性分数与时间",
  );

  console.log("④.5 对话诊断：resume_integrity_check 等待评测、写报告并回传最新报告");
  const checked = await mainTools.resume_integrity_check.execute(
    {},
    { toolCallId: "t2c", messages: [], abortSignal: new AbortController().signal },
  );
  ok(integrityRuns === 1, "诊断工具会发起一次 resume-integrity 任务");
  ok(checked.result?.includes("完整性 74/100"), "返回任务结果摘要");
  ok(
    checked.report?.available === true && checked.report.score === 74,
    "返回刚写入的最新报告（score=74）",
  );
  ok(
    checked.report?.text?.includes("最新报告") && checked.report.text.includes("对话诊断写入"),
    "返回报告可读正文，可直接用于对话诊断",
  );

  console.log("⑤ 旧版结构化报告兼容");
  const reportDir = path.join(paths.resumes, resumeId, "reports");
  for (const file of fs.readdirSync(reportDir)) fs.rmSync(path.join(reportDir, file));
  const legacy = JSON.stringify({
    score: 64,
    dimensions: [{ name: "基本信息完整性", score: 80, comment: "12/15" }],
    conclusion: "旧版结论",
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  fs.writeFileSync(path.join(reportDir, "20261201000000-integrity.json"), legacy, { mode: 0o600 });
  const old = await mainTools.resume_integrity_report_read.execute(
    {},
    { toolCallId: "t3", messages: [] },
  );
  ok(old.available === true && old.score === 64, "旧版报告仍返回总分");
  ok(old.htmlAvailable === false && old.text === "", "旧版报告标记没有 HTML 正文");
  ok(old.conclusion === "旧版结论" && old.dimensions.length === 1, "旧版结论与结构化维度保留");

  console.log(`\np44-resume-integrity-report-smoke: ok（${passed} 项断言）`);
} finally {
  store.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
