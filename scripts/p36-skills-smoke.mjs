/**
 * P36 用户 Skill 库冒烟（jiti 直跑 main 侧 TS，不启动 Electron / 不联网）。
 *
 * 覆盖：
 * 1. SkillStore 在工作空间 skills/ 下新建 / 读取 / 更新 / 删除，frontmatter 提取标题与摘要，
 *    附加文件可读，二进制 / 隐藏 / 越界路径不受理；
 * 2. 导入文件夹（根部有 SKILL.md）按 frontmatter name 落盘，重名拒绝；内置名 / 非法名拒绝；
 * 3. `/` 选择框列表含预制 skill-creator + 用户 Skill；selectedSkillsFor 只解析选中项；
 * 4. 用户 Skill 未选中时不在主 Agent 的 skill_read 里，选中后才可读且指令出现「本次选中的 Skill」；
 * 5. 主 Agent 的 skill_list / skill_get / skill_create / skill_update / skill_delete 工具闭环。
 *
 * 运行：node scripts/p36-skills-smoke.mjs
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
const {
  commandSkillInfos,
  selectedSkillNamesFromMessages,
  selectedSkillsFor,
} = await jiti.import("../src/main/agent/skills/index.ts");
const { skillLibraryTools, skillManageTools } = await jiti.import(
  "../src/main/agent/tools/skills.ts",
);
const { toolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { buildInstructions } = await jiti.import("../src/main/agent/instructions.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-skills-smoke-"));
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

try {
  const paths = workspacePaths(tmp, "ws_skills000");
  fs.mkdirSync(paths.skills, { recursive: true });
  let changes = 0;
  const store = new SkillStore(paths, () => {
    changes += 1;
  });

  console.log("① SkillStore 增删改查与路径校验");
  ok(store.list().length === 0, "空目录列出空列表");
  const created = store.create({
    name: "weekly-report",
    content: [
      "---",
      "name: weekly-report",
      "title: 周报整理",
      "description: 用户说「整理这周进展」时用",
      "---",
      "",
      "# 周报整理",
      "",
      "先读岗位库，再输出三段式周报。",
    ].join("\n"),
    files: [{ path: "references/template.md", content: "# 模板\n- 本周做了什么" }],
  });
  ok(created.title === "周报整理", "frontmatter title 成为标题");
  ok(created.summary === "用户说「整理这周进展」时用", "frontmatter description 成为摘要");
  ok(created.files.some((file) => file.path === "SKILL.md"), "包含 SKILL.md");
  ok(
    created.files.some(
      (file) => file.path === "references/template.md" && file.content.includes("模板"),
    ),
    "附加 references 文件一起保存并可读",
  );
  ok((fs.statSync(path.join(paths.skills, "weekly-report", "SKILL.md")).mode & 0o777) === 0o600, "SKILL.md 权限 0600");
  ok(changes === 1, "create 触发变更通知");
  ok(store.get("weekly-report")?.files.length === 2, "get 读取同一个 Skill");

  const updated = store.update({
    name: "weekly-report",
    content: "---\ntitle: 周报（新版）\ndescription: 新版摘要\n---\n\n按周汇总。",
  });
  ok(updated.title === "周报（新版）" && updated.summary === "新版摘要", "update 覆盖 SKILL.md");
  ok(
    store.get("weekly-report")?.files.some((file) => file.path === "references/template.md"),
    "update 不传 files 时保留原有附加文件",
  );

  throws(() => store.create({ name: "skill-creator", content: "x" }), /内置 Skill/, "内置名禁止占用");
  throws(() => store.create({ name: "a/b", content: "x" }), /不合法/, "目录穿越名称被拒");
  throws(() => store.create({ name: "ok", content: "   " }), /不能为空/, "空 SKILL.md 被拒");
  throws(
    () =>
      store.create({
        name: "bad-file",
        content: "x",
        files: [{ path: "../escape.md", content: "x" }],
      }),
    /不合法/, "附加文件路径越界被拒");
  ok(!fs.existsSync(path.join(paths.skills, "bad-file")), "越界失败时清理整个新目录");
  ok(store.get("../x") === null, "get 非法名返回 null");

  const plain = store.create({ name: "plain-name", content: "# 简单 Skill\n\n第一段就是摘要。" });
  ok(plain.title === "简单 Skill", "没有 frontmatter 时从一级标题取标题");
  ok(plain.summary === "第一段就是摘要。", "没有 frontmatter 时从首段取摘要");

  console.log("② 导入文件夹");
  const src = path.join(tmp, "import-source");
  fs.mkdirSync(path.join(src, "references"), { recursive: true });
  fs.writeFileSync(
    path.join(src, "SKILL.md"),
    "---\nname: imported-skill\ntitle: 导入的 Skill\ndescription: 从文件夹导入\n---\n\n正文",
  );
  fs.writeFileSync(path.join(src, "references", "guide.md"), "指南");
  fs.writeFileSync(path.join(src, ".DS_Store"), "ignored");
  const imported = store.importFolder(src);
  ok(imported.name === "imported-skill", "导入优先使用 frontmatter name 作目录名");
  ok(imported.files.some((file) => file.path === "references/guide.md"), "导入递归复制子目录文件");
  ok(!fs.existsSync(path.join(paths.skills, "imported-skill", ".DS_Store")), "导入跳过隐藏文件");
  throws(() => store.importFolder(src), /已经存在/, "同名 Skill 导入被拒");
  const noMain = path.join(tmp, "no-main");
  fs.mkdirSync(noMain, { recursive: true });
  throws(() => store.importFolder(noMain), /没有 SKILL\.md/, "没有 SKILL.md 的文件夹被拒");

  console.log("③ `/` 选择框与选中解析");
  const selectable = commandSkillInfos(store.list());
  ok(
    selectable.some((skill) => skill.name === "skill-creator" && skill.builtin === true),
    "选择框含预制 skill-creator",
  );
  ok(selectable.some((skill) => skill.name === "weekly-report" && skill.builtin === false), "选择框列出用户 Skill");
  const names = selectedSkillNamesFromMessages([
    { id: "u1", role: "user", parts: [{ type: "text", text: "旧" }, { type: "data-skill", data: { name: "plain-name", title: "", summary: "" } }] },
    { id: "a1", role: "assistant", parts: [{ type: "text", text: "好" }] },
    { id: "u2", role: "user", parts: [{ type: "text", text: "新" }, { type: "data-skill", data: { name: "weekly-report", title: "周报", summary: "" } }, { type: "data-skill", data: { name: "weekly-report", title: "周报", summary: "" } }, { type: "data-skill", data: { name: "skill-creator" } }] },
  ]);
  ok(
    names.length === 2 && names[0] === "weekly-report" && names[1] === "skill-creator",
    "只读取最新一条用户消息里的 data-skill（按顺序去重）",
  );
  ok(
    selectedSkillNamesFromMessages([{ id: "u3", role: "user", parts: [{ type: "text", text: "没选" }] }]).length === 0,
    "没选 Skill 时为空",
  );
  const selected = selectedSkillsFor(store, ["weekly-report", "skill-creator", "missing"]);
  ok(selected.length === 2 && selected[0].name === "weekly-report" && selected[1].name === "skill-creator", "只解析存在且被选中的 Skill");
  ok(selected[0].files.some((file) => file.path === "SKILL.md"), "选中用户 Skill 带出全部文件");

  console.log("④ skill_read / 指令只对当轮选中的 Skill 生效");
  const withoutSelection = skillLibraryTools("agent");
  ok(withoutSelection.skill_read !== undefined, "主 Agent 始终有内置技能的 skill_read");
  await assert.rejects(
    async () => withoutSelection.skill_read.execute({ name: "weekly-report" }, { toolCallId: "t1", messages: [] }),
    /当前会话没有/,
    "未选中的用户 Skill 不能读取",
  );
  const selectedTools = skillLibraryTools("agent", selected);
  const content = await selectedTools.skill_read.execute(
    { name: "weekly-report" },
    { toolCallId: "t2", messages: [] },
  );
  ok(typeof content === "string" && content.includes("按周汇总"), "选中后 skill_read 能读用户 Skill");
  const extra = await selectedTools.skill_read.execute(
    { name: "weekly-report", file: "references/template.md" },
    { toolCallId: "t2b", messages: [] },
  );
  ok(typeof extra === "string" && extra.includes("模板"), "skill_read 能读用户 Skill 的附加文件");
  const creatorContent = await selectedTools.skill_read.execute(
    { name: "skill-creator" },
    { toolCallId: "t2c", messages: [] },
  );
  ok(typeof creatorContent === "string", "选中 skill-creator 后可读（冒烟 ?raw 为空串）");
  const interviewTools = skillLibraryTools("interview:iv_aaaaaaaaaaaa", selected);
  await assert.rejects(
    async () => interviewTools.skill_read.execute({ name: "weekly-report" }, { toolCallId: "t3", messages: [] }),
    /当前会话没有/,
    "面试官读不到用户 Skill",
  );

  const baseDeps = {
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
      get: () => ({ id: "iv_aaaaaaaaaaaa", jobId: "job_aaaaaaaaaaaa", resumeRef: "main/resume.md", config: { mode: "text", focus: "" }, rounds: [], review: null, reviewStatus: "idle", status: "running" }),
    },
    corpus: { list: () => [] },
    tasks: {},
    notify: {},
    browser: { isEnabled: () => false, currentHost: () => "", currentHostFor: () => "" },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => tmp,
    uploadDir: () => paths.uploads,
    workflow: {},
    skills: store,
  };
  const noSelectionInstructions = buildInstructions(baseDeps, "agent", null, "");
  ok(!noSelectionInstructions.includes("# 本次选中的 Skill"), "没选 Skill 时系统提示没有选中节");
  ok(!noSelectionInstructions.includes("/weekly-report"), "用户 Skill 不自动出现在系统提示");
  const selectedInstructions = buildInstructions(baseDeps, "agent", null, "", selected);
  ok(selectedInstructions.includes("# 本次选中的 Skill"), "选中后系统提示出现「本次选中的 Skill」节");
  ok(selectedInstructions.includes("/weekly-report"), "选中节列出被选中的 Skill");
  ok(
    !buildInstructions(baseDeps, "interview:iv_aaaaaaaaaaaa", null, "", selected).includes("# 本次选中的 Skill"),
    "面试会话不注入选中节",
  );

  console.log("⑤ 主 Agent Skill 管理工具闭环 + 工具面");
  const manage = skillManageTools(baseDeps);
  const call = { toolCallId: "m1", messages: [] };
  const listResult = await manage.skill_list.execute({}, call);
  ok(listResult.some((item) => item.name === "weekly-report"), "skill_list 列出用户 Skill");
  const getResult = await manage.skill_get.execute({ name: "weekly-report" }, call);
  ok(getResult.files.some((file) => file.path === "SKILL.md"), "skill_get 返回全部文件");
  const createResult = await manage.skill_create.execute(
    {
      name: "agent-made",
      content: "---\ntitle: Agent 新建\ndescription: 测试用\n---\n\n步骤一。",
      files: [{ path: "references/notes.md", content: "备注" }],
    },
    call,
  );
  ok(typeof createResult === "string" && createResult.includes("/agent-made"), "skill_create 创建并返回命令名");
  ok(store.get("agent-made")?.title === "Agent 新建", "skill_create 落盘可读");
  const updateResult = await manage.skill_update.execute(
    { name: "agent-made", content: "---\ntitle: Agent 改过\ndescription: 新摘要\n---\n\n新步骤。" },
    call,
  );
  ok(typeof updateResult === "string" && store.get("agent-made")?.title === "Agent 改过", "skill_update 更新 SKILL.md");
  const deleteResult = await manage.skill_delete.execute({ name: "agent-made" }, call);
  ok(typeof deleteResult === "string" && store.get("agent-made") === null, "skill_delete 删除整个 Skill 目录");

  const mainTools = toolsFor(baseDeps, "agent", () => Date.now());
  for (const toolName of ["skill_read", "skill_list", "skill_get", "skill_create", "skill_update", "skill_delete"]) {
    ok(mainTools[toolName] !== undefined, `主 Agent 工具面包含 ${toolName}`);
  }
  const interviewToolNames = Object.keys(toolsFor(baseDeps, "interview:iv_aaaaaaaaaaaa", () => Date.now()));
  ok(
    !interviewToolNames.some((name) => ["skill_list", "skill_get", "skill_create", "skill_update", "skill_delete"].includes(name)),
    "面试官没有用户 Skill 管理工具",
  );

  console.log("⑥ 删除");
  store.remove("weekly-report");
  ok(store.get("weekly-report") === null, "remove 删除目录后不可读");
  throws(() => store.remove("weekly-report"), /不存在/, "重复删除报不存在");
  ok(!fs.existsSync(path.join(paths.skills, "weekly-report")), "磁盘目录已移除");

  console.log(`\np36-skills-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
