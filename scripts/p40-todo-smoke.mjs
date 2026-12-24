/**
 * P40 待办 / 面试阶段提醒冒烟（jiti 直跑 main 侧 TS，不启动 Electron、不联网）。
 *
 * 覆盖：
 * 1. 默认流水线「一面 / 二面 / 终面」+ 旧 pipeline.json「面试中」迁移 + 旧岗位时间线迁移；
 * 2. TodosStore 默认值 / 校验 / 动作按钮 / 落盘 0600 / 更新时间清空提醒标记 / 排序；
 * 3. 岗位推进到面试阶段且时间在未来时生成待办的入参（过去 / 非面试阶段不生成）；
 * 4. TodoReminderService：提前提醒与开始时间两个时刻各发一次系统通知 + 邮件，
 *    已完成跳过、重复 tick 不重发、邮件失败不阻止系统通知；
 * 5. 主 Agent todo_* 工具完整 CRUD（含备注按钮）。
 *
 * 运行：node scripts/p40-todo-smoke.mjs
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

const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { TodosStore, interviewStageTodoInput } = await jiti.import("../src/main/stores/todos.ts");
const { TodoReminderService } = await jiti.import("../src/main/services/todo-reminders.ts");
const { todoTools } = await jiti.import("../src/main/agent/tools/todos.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-todo-smoke-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });
const paths = workspacePaths(tmp, "ws_todosmoke");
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

try {
  console.log("① 流水线与旧状态迁移");
  const pipeline = new PipelineStore(paths);
  const names = pipeline.stageNames();
  ok(
    names.includes("一面") && names.includes("二面") && names.includes("终面"),
    "默认流水线含一面 / 二面 / 终面",
  );
  ok(!names.includes("面试中"), "默认流水线不再有面试中");

  // 旧 pipeline.json 迁移并落盘。
  fs.writeFileSync(
    paths.pipeline,
    JSON.stringify({
      stages: [
        { name: "已投递", final: false },
        { name: "简历通过", final: false },
        { name: "笔试", final: false },
        { name: "面试中", final: false },
        { name: "Offer", final: true },
        { name: "未通过", final: true },
      ],
    }),
  );
  const migrated = new PipelineStore(paths);
  const migratedNames = migrated.stageNames();
  const oldIndex = migratedNames.indexOf("已投递");
  const oneIndex = migratedNames.indexOf("一面");
  ok(
    oneIndex === oldIndex + 3 &&
      migratedNames.slice(oneIndex, oneIndex + 3).join(",") === "一面,二面,终面" &&
      !migratedNames.includes("面试中"),
    "旧「面试中」在原位置升级为一面 / 二面 / 终面",
  );
  ok(
    JSON.parse(fs.readFileSync(paths.pipeline, "utf8")).stages.some((s) => s.name === "二面"),
    "迁移后的流水线已写回 pipeline.json",
  );

  const companies = new CompaniesStore(paths);
  // 旧岗位时间线里的「面试中」创建 JobsStore 时迁到「一面」。
  const legacyJobFile = path.join(paths.jobs, "job_aaaaaaaaaaaa.json");
  fs.writeFileSync(
    legacyJobFile,
    JSON.stringify({
      id: "job_aaaaaaaaaaaa",
      title: "旧岗位",
      timeline: [{ stage: "面试中", at: "2026-12-01T02:00:00.000Z", note: "旧记录" }],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    }),
  );
  const jobs = new JobsStore(paths, companies, migrated);
  eq(jobs.get("job_aaaaaaaaaaaa")?.timeline[0]?.stage, "一面", "旧岗位时间线「面试中」迁到「一面」");

  console.log("② TodosStore 字段校验与持久化");
  const base = Date.parse("2026-12-20T10:00:00.000Z");
  const start = new Date(base + 2 * 60 * 60_000).toISOString();
  const store = new TodosStore(paths);
  const created = store.create({
    title: "一面 · 字节跳动",
    startAt: start,
    remindBeforeMinutes: 60,
    actions: [
      { type: "panel", panel: "job", targetId: "job_aaaaaaaaaaaa", label: "打开岗位" },
      { type: "interview", jobId: "job_aaaaaaaaaaaa" },
      { type: "panel", panel: "resume" },
    ],
  });
  eq(created.priority, 2, "优先级默认 2 级");
  eq(created.status, "open", "状态默认未完成");
  eq(created.remindBeforeMinutes, 60, "保留指定的提前提醒");
  eq(created.actions.length, 3, "备注按钮归一化");
  eq(created.actions[1]?.type, "interview", "interview 按钮保留类型");
  eq(created.actions[1]?.label, "前往面试", "省略 label 时给默认文案");
  eq(created.actions[2]?.label, "打开简历", "panel=resume 默认文案");
  eq(
    new Date(created.endAt).getTime() - new Date(created.startAt).getTime(),
    60 * 60_000,
    "省略结束时间默认 +1 小时",
  );
  eq(fs.statSync(paths.todos).mode & 0o777, 0o600, "todos.json 0600");

  const defaultRemind = store.create({
    title: "默认提醒",
    startAt: new Date(base + 3 * 60 * 60_000).toISOString(),
  });
  eq(defaultRemind.remindBeforeMinutes, 30, "提前提醒默认 30 分钟");

  const sorted = store.list().map((t) => t.title);
  eq(sorted[0], "一面 · 字节跳动", "list 按开始时间升序");
  eq(store.list().at(-1)?.title, "默认提醒", "较晚的排在后面");

  assert.throws(() => store.create({ title: "  ", startAt: start }), /标题/);
  assert.throws(
    () =>
      store.create({
        title: "倒挂",
        startAt: start,
        endAt: new Date(base).toISOString(),
      }),
    /不能早于/,
  );
  assert.throws(() => store.create({ title: "错提醒", startAt: start, remindBeforeMinutes: 45 }), /提前提醒/);
  assert.throws(
    () =>
      store.create({
        title: "缺岗位",
        startAt: start,
        actions: [{ type: "panel", panel: "job" }],
      }),
    /id/,
  );
  assert.throws(
    () =>
      store.create({
        title: "面试缺岗位",
        startAt: start,
        actions: [{ type: "interview" }],
      }),
    /岗位/,
  );

  store.markReminderFired(created.id, "advance", "2026-12-20T11:00:00.000Z");
  eq(store.get(created.id)?.remindedAdvanceAt, "2026-12-20T11:00:00.000Z", "提醒标记落盘");
  const moved = store.update(created.id, {
    startAt: new Date(base + 4 * 60 * 60_000).toISOString(),
    endAt: new Date(base + 5 * 60 * 60_000).toISOString(),
  });
  eq(moved.remindedAdvanceAt, null, "改开始时间后清空提前提醒标记");
  eq(moved.remindedStartAt, null, "改开始时间后清空开始提醒标记");
  const done = store.update(created.id, { status: "done" });
  eq(done.status, "done", "可标记已完成");
  store.remove(created.id);
  assert.equal(store.get(created.id), null, "可删除");
  ok(true, "删除后查不到");

  // 重开读盘一致。
  const reopened = new TodosStore(paths);
  ok(reopened.list().some((t) => t.title === "默认提醒"), "重开 TodosStore 读到已落盘待办");

  console.log("③ 岗位面试阶段自动生成待办入参");
  const future = interviewStageTodoInput(
    { id: "job_bbbbbbbbbbbb", title: "前端工程师" },
    "二面",
    new Date(base + 24 * 60 * 60_000).toISOString(),
    "线上面试",
    base,
  );
  ok(future !== null, "未来时间的二面生成待办");
  eq(future?.title, "二面 · 前端工程师", "自动待办标题带阶段与岗位");
  eq(future?.remindBeforeMinutes, 60, "自动待办提前 1 小时提醒");
  eq(future?.source, "job-stage", "标记来自岗位状态推进");
  eq(future?.actions.length, 2, "自动带打开岗位 / 前往面试按钮");
  eq(
    interviewStageTodoInput({ id: "job_x", title: "岗位" }, "一面", new Date(base - 1000).toISOString(), "", base),
    null,
    "过去时间不生成",
  );
  eq(
    interviewStageTodoInput({ id: "job_x", title: "岗位" }, "简历通过", new Date(base + 60_000).toISOString(), "", base),
    null,
    "非面试阶段不生成",
  );

  console.log("④ 定时提醒：提前提醒 / 开始时间 / 去重 / 邮件失败兜底");
  const makeWorkspace = (id) => {
    const ws = workspacePaths(tmp, id);
    fs.mkdirSync(path.join(ws.dir, ".."), { recursive: true });
    ensureWorkspaceDirs(ws);
    return { ws, store: new TodosStore(ws) };
  };
  const fixedNow = (value) => () => value;

  // a. 提前提醒：到点前不发，到点发一次系统通知 + 邮件，再 tick 不重复。
  {
    const { ws, store: s } = makeWorkspace("ws_remindadv");
    const todoStart = base + 2 * 60 * 60_000;
    const t = s.create({
      title: "准备面试",
      startAt: new Date(todoStart).toISOString(),
      remindBeforeMinutes: 30,
    });
    const system = [];
    const mail = [];
    const service = new TodoReminderService({
      workspaces: () => [{ id: "ws_remindadv", name: "提醒测试", createdAt: "x" }],
      todosFor: () => s,
      notify: { sendNotification: async (summary) => { mail.push(summary); return "ok"; } },
      systemNotify: (input) => { system.push(input); },
      now: fixedNow(base),
    });
    eq(await service.tick(base + 30 * 60_000), 0, "未到提前提醒时刻不发");
    eq(await service.tick(todoStart - 30 * 60_000), 1, "提前提醒时刻发一次");
    eq(system.length, 1, "系统通知 1 条");
    eq(system[0]?.force, true, "提醒系统通知绕过前台抑制（force）");
    ok(system[0]?.title.includes("即将开始"), "系统通知标题标明即将开始");
    eq(mail.length, 1, "邮件 1 封");
    ok(mail[0]?.includes("准备面试") && mail[0]?.includes("提前 1 小时") === false, "邮件正文含事项");
    ok(s.get(t.id)?.remindedAdvanceAt !== null, "提前提醒标记已写入");
    eq(await service.tick(todoStart - 30 * 60_000 + 1000), 0, "同一触发点不重发");
    void ws;
  }

  // b. 开始时间到：发开始提醒并同时把提前提醒标记收起。
  {
    const { store: s } = makeWorkspace("ws_remindstart");
    const t = s.create({
      title: "正式一面",
      startAt: new Date(base).toISOString(),
      endAt: new Date(base + 60 * 60_000).toISOString(),
      remindBeforeMinutes: 30,
    });
    const system = [];
    const mail = [];
    const service = new TodoReminderService({
      workspaces: () => [{ id: "ws_remindstart", name: "开始测试", createdAt: "x" }],
      todosFor: () => s,
      notify: { sendNotification: async (summary) => { mail.push(summary); return "ok"; } },
      systemNotify: (input) => { system.push(input); },
      now: fixedNow(base + 1000),
    });
    eq(await service.tick(base + 1000), 1, "开始时间到发一次");
    ok(system[0]?.title.includes("开始时间到了"), "系统通知是开始时间提醒");
    ok(mail[0]?.includes("正式一面"), "邮件含待办标题");
    const after = s.get(t.id);
    ok(
      after?.remindedStartAt !== null && after?.remindedAdvanceAt !== null,
      "开始提醒同时标记两个触发点，避免补发提前提醒",
    );
    eq(await service.tick(base + 2000), 0, "开始提醒不重复");
  }

  // c. 已完成跳过；d. 邮件失败仍发系统通知并记账。
  {
    const { store: s } = makeWorkspace("ws_reminddone");
    s.create({
      title: "已完成的事",
      startAt: new Date(base).toISOString(),
      status: "done",
    });
    const failed = s.create({
      title: "邮件挂了",
      startAt: new Date(base).toISOString(),
    });
    const system = [];
    const service = new TodoReminderService({
      workspaces: () => [{ id: "ws_reminddone", name: "兜底测试", createdAt: "x" }],
      todosFor: () => s,
      notify: {
        sendNotification: async () => {
          throw new Error("SMTP 未配置");
        },
      },
      systemNotify: (input) => { system.push(input); },
      now: fixedNow(base + 1000),
    });
    eq(await service.tick(base + 1000), 1, "已完成待办跳过、未完成照常发");
    eq(system.length, 1, "邮件失败不影响系统通知");
    ok(s.get(failed.id)?.remindedStartAt !== null, "邮件失败仍记账，不反复重试");
  }

  console.log("⑤ 主 Agent todo_* 工具完整读写");
  {
    const toolStore = new TodosStore(paths);
    const deps = { todos: toolStore };
    const tools = todoTools(deps);
    const callCtx = { toolCallId: "smoke", messages: [] };
    const createdByTool = await tools.todo_create.execute(
      {
        title: "三小时后投递",
        startAt: new Date(base + 3 * 60 * 60_000).toISOString(),
        priority: 1,
        remindBeforeMinutes: 120,
        note: "记得带作品集",
        actions: [
          { type: "panel", panel: "job", targetId: "job_aaaaaaaaaaaa", label: "打开岗位" },
          { type: "interview", jobId: "job_aaaaaaaaaaaa", label: "前往面试" },
        ],
        jobId: "job_aaaaaaaaaaaa",
      },
      callCtx,
    );
    eq(createdByTool.source, "agent", "Agent 创建标记 source=agent");
    eq(createdByTool.priority, 1, "Agent 可设优先级");
    const listed = await tools.todo_list.execute({}, callCtx);
    ok(typeof listed.now === "string" && !Number.isNaN(Date.parse(listed.now)), "todo_list 返回服务端当前时间");
    ok(listed.todos.some((t) => t.id === createdByTool.id), "todo_list 列出新建待办");
    const got = await tools.todo_get.execute({ id: createdByTool.id }, callCtx);
    eq(got.actions.length, 2, "todo_get 读到备注按钮");
    const updated = await tools.todo_update.execute(
      { id: createdByTool.id, status: "done", actions: [] },
      callCtx,
    );
    eq(updated.status, "done", "todo_update 可改状态");
    eq(updated.actions.length, 0, "actions 空数组清空按钮");
    const deleted = await tools.todo_delete.execute({ id: createdByTool.id }, callCtx);
    ok(typeof deleted === "string", "todo_delete 返回回执");
    assert.equal(toolStore.get(createdByTool.id), null, "删除后查不到");
    await assert.rejects(
      async () => tools.todo_get.execute({ id: "todo_missing" }, callCtx),
      /不存在/,
    );
    ok(true, "不存在的待办报错");
  }

  console.log(`\np40-todo-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
