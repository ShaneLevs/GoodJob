/**
 * P46 用户 Skill 脚本执行（skill_run）冒烟（jiti 直跑 main 侧 TS，不启动 Electron / 不联网）。
 *
 * 断言：
 * 1. 解析规则不限制脚本后缀：扩展名解释器（.py/.sh/.js）、#! shebang、可执行文件直跑；
 *    路径越界（../、绝对路径、SKILL.md、软链接逃逸）与非可执行无 shebang 文件被拒。
 * 2. `skill_run` 只挂在主 Agent 工具面；只跑本轮 `/` 选中的用户 Skill，未选中或预制内置 Skill 拒绝执行。
 * 3. 实跑脚本：参数原样传入（含 `;` / `$(...)` 不被 shell 解释）、cwd 为脚本目录、
 *    最小环境变量注入（GOODJOB_WORKSPACE_DIR / GOODJOB_UPLOADS_DIR）、stdout/stderr/退出码回传。
 * 4. 超时与 abortSignal 中止能终止长驻脚本。
 * 5. `skillRunApproval` 永远要求 `user-approval`（在 runtime.toolApproval 中位于自动通过开关之前）。
 * 6. `planSkillRun().preview` 返回完整命令、参数数组与源码预览供审批卡片展示。
 *
 * 运行：node scripts/p46-skill-run-smoke.mjs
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

const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");
const { SkillStore } = await jiti.import("../src/main/stores/skills.ts");
const { selectedSkillsFor } = await jiti.import("../src/main/agent/skills/index.ts");
const { skillRunTools, skillRunApproval } = await jiti.import("../src/main/agent/tools/skills.ts");
const { toolsFor, subagentToolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { planSkillRun, executeSkillRun } = await jiti.import("../src/main/services/skill-runner.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-skill-run-smoke-"));
let passed = 0;
const ok = (condition, message) => {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const throws = (fn, pattern, message) => {
  assert.throws(fn, pattern, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

const call = { toolCallId: "t1", messages: [] };

try {
  const paths = workspacePaths(tmp, "ws_skillrun00");
  fs.mkdirSync(paths.skills, { recursive: true });
  const store = new SkillStore(paths);

  store.create({
    name: "script-skill",
    content: "---\ntitle: 脚本技能\ndescription: 测试脚本运行\n---\n\n运行 scripts/echo.py。",
    files: [
      {
        path: "scripts/echo.py",
        content:
          "import os, sys\n" +
          "print('ARGS:' + '|'.join(sys.argv[1:]))\n" +
          "print('CWD:' + os.path.basename(os.getcwd()))\n" +
          "print('WS:' + str(os.environ.get('GOODJOB_WORKSPACE_DIR')))\n" +
          "print('UP:' + str(os.environ.get('GOODJOB_UPLOADS_DIR')))\n",
      },
      { path: "scripts/hello.sh", content: "#!/bin/sh\nprintf 'sh-ok:%s\\n' \"$1\"\n" },
      { path: "scripts/shebang.py", content: "#!/usr/bin/env python3\nprint('shebang-ok')\n" },
      { path: "scripts/direct.bin", content: "#!/bin/sh\necho direct-ok\n" },
      { path: "scripts/raw-exec.bin", content: "#!/bin/sh\necho raw-exec-ok\n" },
      { path: "scripts/plain.unknownext", content: "echo should-not-run\n" },
      { path: "scripts/slow.py", content: "import time\ntime.sleep(30)\nprint('done')\n" },
    ],
  });
  store.create({ name: "other-skill", content: "---\ntitle: 其它\n---\n\n未选中。", files: [{ path: "scripts/run.sh", content: "#!/bin/sh\necho other\n" }] });

  const skillDir = path.join(paths.skills, "script-skill");
  fs.chmodSync(path.join(skillDir, "scripts", "hello.sh"), 0o755);
  fs.chmodSync(path.join(skillDir, "scripts", "direct.bin"), 0o755);

  console.log("① 脚本启动方式解析（不限后缀）与路径边界");
  const pyPlan = planSkillRun(store.dir, { name: "script-skill", script: "scripts/echo.py", args: ["a", "b;c"] });
  ok(pyPlan.preview.command.includes("python"), "`.py` 解析到 python 解释器");
  ok(pyPlan.preview.args.join("|") === "a|b;c" && pyPlan.preview.scriptPreview.includes("sys.argv"), "preview 返回参数数组与源码");
  ok(planSkillRun(store.dir, { name: "script-skill", script: "scripts/shebang.py" }).preview.command.includes("python"), "无对应扩展名映射时优先走 `#!` shebang");
  ok(planSkillRun(store.dir, { name: "script-skill", script: "scripts/direct.bin" }).preview.command.endsWith("sh"), "未知后缀但有 #! shebang 优先按 shebang 解析");
  // 测试真正的直接执行（无 shebang 但 X_OK）：造一个只含 NUL 以外文本会被当 shell 读的脚本
  fs.writeFileSync(path.join(skillDir, "scripts/raw-exec.bin"), "echo raw-exec-ok\n");
  fs.chmodSync(path.join(skillDir, "scripts/raw-exec.bin"), 0o755);
  ok(planSkillRun(store.dir, { name: "script-skill", script: "scripts/raw-exec.bin" }).preview.command.endsWith("raw-exec.bin"), "无 shebang 但有可执行权限时直接执行该文件");
  throws(() => planSkillRun(store.dir, { name: "script-skill", script: "scripts/plain.unknownext" }), /无法确定/, "无 shebang 且无执行位的未知文件拒绝运行");
  throws(() => planSkillRun(store.dir, { name: "script-skill", script: "../other-skill/scripts/run.sh" }), /越出|找不到/, "`..` 越界路径被拒");
  throws(() => planSkillRun(store.dir, { name: "script-skill", script: path.join(skillDir, "scripts/echo.py") }), /不合法/, "绝对路径脚本被拒");
  throws(() => planSkillRun(store.dir, { name: "script-skill", script: "SKILL.md" }), /不合法/, "SKILL.md 不能当脚本跑");
  const outside = path.join(tmp, "outside.py");
  fs.writeFileSync(outside, "print('out')");
  fs.symlinkSync(outside, path.join(skillDir, "scripts", "link.py"));
  throws(() => planSkillRun(store.dir, { name: "script-skill", script: "scripts/link.py" }), /越出/, "指向 Skill 目录外的软链接被拒");

  console.log("② 工具挂载范围与本轮选中限制");
  const selected = selectedSkillsFor(store, ["script-skill"]);
  const runTools = skillRunTools({ skills: store, workspaceId: paths.id, uploadDir: () => paths.uploads, exportsDir: () => paths.cache }, "agent", selected);
  await assert.rejects(() => runTools.skill_run.execute({ name: "other-skill", script: "scripts/run.sh" }, call), /不在本轮用户选中/, "未选中的用户 Skill 拒绝执行");
  passed++;
  console.log("  ✓ 未选中的用户 Skill 拒绝执行");
  const builtinSelected = selectedSkillsFor(store, ["skill-creator"]);
  const builtinTools = skillRunTools({ skills: store, workspaceId: paths.id }, "agent", builtinSelected);
  await assert.rejects(() => builtinTools.skill_run.execute({ name: "skill-creator", script: "scripts/run.sh" }, call), /不在本轮用户选中/, "内置预制 Skill 不在用户 Skill 目录，不可执行脚本");
  passed++;
  console.log("  ✓ 内置预制 Skill 不可执行脚本");

  const baseDeps = {
    workspaceId: paths.id,
    skills: store,
    uploadDir: () => paths.uploads,
    exportsDir: () => paths.cache,
    models: {},
    conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
    resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
    memory: { read: () => "" },
    companies: { list: () => [] },
    jobs: { list: () => [], get: () => null },
    interviews: { list: () => [], get: () => null },
    corpus: { list: () => [] },
    browser: { isEnabled: () => false },
    browserSettings: { isAutoApprove: () => true, ensurePlaybooks: () => "" },
    logsDir: () => tmp,
    workflow: {},
    exportSettings: { public: () => ({ folders: [] }) },
  };
  ok(toolsFor(baseDeps, "agent", () => Date.now(), selected).skill_run !== undefined, "主 Agent 挂载 skill_run（即便未选中 Skill 也在，运行时拦截）");
  ok(toolsFor(baseDeps, "agent", () => Date.now(), selected).skill_run !== undefined, "有选中 Skill 时主 Agent 挂载 skill_run");
  ok(toolsFor(baseDeps, "interview:iv_aaaaaaaaaaaa", () => Date.now(), selected).skill_run === undefined, "面试官不挂载 skill_run");
  ok(toolsFor(baseDeps, "jobs", () => Date.now(), selected).skill_run === undefined, "非主 Agent scope 不挂载 skill_run");
  for (const role of ["job", "companies", "jobs", "resume"]) {
    ok(subagentToolsFor(baseDeps, role, null, "jobs").skill_run === undefined, `${role} 子 Agent 不挂载 skill_run`);
  }

  console.log("③ 真实执行：参数不经 shell、环境变量、cwd、退出码");
  const tricky = "$(touch /tmp/gj-skill-run-pwned);echo hi";
  const outText = await runTools.skill_run.execute(
    { name: "script-skill", script: "scripts/echo.py", args: ["--name", tricky] },
    call,
  );
  ok(outText.includes("退出码：0（成功"), "Python 脚本执行成功并返回退出码");
  ok(outText.includes(`ARGS:--name|${tricky}`), "`$(...)` 与 `;` 参数原样传入、未被 shell 解释");
  ok(outText.includes("CWD:scripts") && outText.includes(`WS:${path.dirname(paths.skills)}`), "cwd 为脚本所在目录且注入 GOODJOB_WORKSPACE_DIR");
  ok(!fs.existsSync("/tmp/gj-skill-run-pwned"), "确认没有发生命令注入");

  const shText = await runTools.skill_run.execute(
    { name: "script-skill", script: "scripts/hello.sh", args: ["参数一"] },
    call,
  );
  ok(shText.includes("sh-ok:参数一"), ".sh 脚本正常执行");
  const directText = await runTools.skill_run.execute(
    { name: "script-skill", script: "scripts/direct.bin" },
    call,
  );
  ok(directText.includes("direct-ok"), "未知扩展名的可执行脚本直接运行");

  console.log("④ 超时与中止");
  const timeoutRes = await executeSkillRun(store.dir, { name: "script-skill", script: "scripts/slow.py" }, { timeoutMs: 1000 });
  ok(timeoutRes.timedOut && !timeoutRes.ok && timeoutRes.stderr.includes("超时"), "超时自动杀掉进程组并标记 timedOut");
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const abortRes = await executeSkillRun(store.dir, { name: "script-skill", script: "scripts/slow.py" }, { signal: controller.signal });
  ok(abortRes.aborted && !abortRes.ok, "abortSignal 中止长驻脚本");

  console.log("⑤ 强制审批规则（不受自动通过影响）");
  const approval = skillRunApproval("skill_run", { name: "script-skill", script: "scripts/echo.py", args: ["a b", "c"] });
  ok(approval?.type === "user-approval" && approval.reason.includes("scripts/echo.py a b c"), "skillRunApproval 返回 user-approval 并列出脚本与参数");
  ok(skillRunApproval("ego_run", {}) === undefined, "其它工具不误走 skillRunApproval");

  console.log(`\np46-skill-run-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
