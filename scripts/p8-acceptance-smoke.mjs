/**
 * P8 收尾验收（纯函数级，jiti 直跑 main 侧 TS，不启动 Electron、不调模型）。
 *
 * 覆盖 P8 §15 里两条没法靠界面走查客观断言、但可以在 main 侧验的验收项：
 *
 * 1. **上传按对话分割**：每个对话一个 `uploads/<对话 key>/` 子目录（互不可见），旧版平铺文件
 *    按会话消息引用迁入；PPTX / XLSX 进白名单并可抽成纯文本；
 * 2. **长 JD 走上传文件**：`subagent_dispatch` 的 instruction 上限是 12000 字符——
 *    12000 以内接受、超过就拒绝，避免把整段 JD 塞进 instruction；
 * 3. **简历配图查找**：`ResumeStore.readPhotoDataUrl` 依次找 `resumes/<id>/upload/`、工作区
 *    `uploads/` 根与各对话子目录；两级都做 realpath 越界校验，正文写法的 `upload/<name>`
 *    一个字符不改。图片解码由 `p3-smoke-electron-stub.mjs` 的 `nativeImage` 桩代替
 *    （同步读文件、判空、走 320px 收缩分支），断言到 data URL 的字节来源；
 * 4. **主简历单份 + 定稿版本**：旧版多简历索引启动时收敛为一条（其余文件夹留在磁盘不展示）；
 *    定稿生成不可变 v1/v2、重复定稿不新增、定稿后改当前稿不影响最新定稿、对外基准取最新定稿；
 *    简历显示名与 PDF 默认文件名跟随正文姓名 + 导出日期。
 *
 * 运行：node scripts/p8-acceptance-smoke.mjs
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

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p8-accept-"));
const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");
const resumeNameModule = await jiti.import("../src/shared/resume-name.ts");
const { saveUploadFile, saveUploadBytes, listUploadFiles, readUploadFile } = await jiti.import(
  "../src/main/workspace/uploads.ts",
);
const paths = workspacePaths(tmp, "ws_p8accept000");
fs.mkdirSync(paths.uploads, { recursive: true });

console.log("P8 收尾验收（纯函数级）");

// ———————————————— 1. 上传单一落点 ————————————————

console.log("① 上传只有单一落点");
{
  const src = path.join(tmp, "长 JD.txt");
  const jd = `## 岗位职责\n${"负责核心交易链路的设计与实现，推动跨团队协作落地。\n".repeat(600)}`;
  fs.writeFileSync(src, `${jd}\n## 任职要求\n- 8 年以上后端经验\n`);

  const saved = saveUploadFile(paths.uploads, src);
  check("文件落进工作区 uploads/", () => {
    assert(fs.existsSync(path.join(paths.uploads, saved.fileName)), "落盘文件名是 saved.fileName");
    assert.equal(saved.size, fs.statSync(path.join(paths.uploads, saved.fileName)).size);
  });

  const readBack = await readUploadFile(paths.uploads, saved.fileName);
  check("写入的正文超过 12000 字符（长 JD 场景）", () => {
    assert.equal(readBack.kind, "text");
    assert(readBack.text.length > 12_000, `实际 ${readBack.text.length} 字符`);
    assert(readBack.text.includes("任职要求"), "读回的是原文");
  });

  check("upload_list 看到的就是这一份清单", () => {
    const names = listUploadFiles(paths.uploads).map((entry) => entry.fileName);
    assert(names.includes(saved.fileName), `清单：${names.join(", ")}`);
  });

  check("工作区里没有第二个上传目录被创建", () => {
    for (const gone of ["companies/upload", "jobs/upload", "interviews/upload"]) {
      assert(!fs.existsSync(path.join(tmp, gone)), `${gone} 不该存在`);
    }
  });
}

// ———————————————— 1b. 粘贴落盘与「+」上传同一套规则 ————————————————

console.log("①b 粘贴进输入框的文件与「+」上传共用白名单 / 落点 / 上限");
{
  const pasted = saveUploadBytes(paths.uploads, "截图.png", new Uint8Array([1, 2, 3]));
  check("粘贴的文件落进同一个 uploads/", () => {
    assert(fs.existsSync(path.join(paths.uploads, pasted.fileName)), "落盘文件名是回执里的");
    assert.equal(pasted.size, 3);
  });

  check("同名粘贴不覆盖，自动加序号", () => {
    const again = saveUploadBytes(paths.uploads, "截图.png", new Uint8Array([4]));
    assert.equal(again.fileName, "截图-2.png");
  });

  check("白名单外的格式被拒（选择框与粘贴同一套）", () => {
    assert.throws(() => saveUploadBytes(paths.uploads, "安装包.exe", new Uint8Array([1])), /只收/);
    const exeSrc = path.join(tmp, "安装包2.exe");
    fs.writeFileSync(exeSrc, "x");
    assert.throws(() => saveUploadFile(paths.uploads, exeSrc), /只收/);
  });

  const { MAX_UPLOAD_FILES, UPLOAD_FILE_LIMIT_HINT } = await jiti.import(
    "../src/shared/types/chat.ts",
  );
  check("一条消息最多 5 个附件（选择框与粘贴共用）", () => {
    assert.equal(MAX_UPLOAD_FILES, 5);
    assert(UPLOAD_FILE_LIMIT_HINT.includes("5"), "提示文案带上了限值");
  });

  check("超过 50MB 被拒（两条路径一致）", () => {
    assert.throws(
      () => saveUploadBytes(paths.uploads, "大文件.pdf", new Uint8Array(50 * 1024 * 1024 + 1)),
      /50MB/,
    );
  });
}

// ———————————————— 2. instruction 上限 12000 ————————————————

console.log("② 子任务 instruction 上限");
{
  const { toolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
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
      execute: async () => {},
      endTask: () => {},
      closeTaskSpace: () => {},
    },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => tmp,
    uploadDir: () => paths.uploads,
    workflow: { dispatchSubagent: async () => "t", dispatchWorkflow: async () => "w" },
    openPanel: () => {},
    closePanel: () => {},
  };

  const dispatch = toolsFor(deps, "agent", () => Date.now()).subagent_dispatch;
  const dispatchAgain = toolsFor(deps, "agent", () => Date.now()).workflow_dispatch;

  // AI SDK v7 的 inputSchema 在 jiti 下是 zod v4 的原始 schema（`def.shape`）：
  // 直接看字段在 12000 边界上的接受 / 拒绝，比去读 `.max()` 的 checks 更稳。
  const shapeOf = (schema) => schema?.def?.shape ?? schema?._def?.shape ?? {};
  const capAt = (schema, limit) => {
    assert.equal(schema.safeParse("a".repeat(limit)).success, true, `${limit} 字符应接受`);
    assert.equal(schema.safeParse("a".repeat(limit + 1)).success, false, `${limit + 1} 字符应拒绝`);
  };

  const dispatchShape = shapeOf(dispatch.inputSchema);
  const workflowShape = shapeOf(dispatchAgain.inputSchema);

  check("subagent_dispatch 的 instruction 上限是 12000 字符", () => {
    capAt(dispatchShape.instruction, 12_000);
  });
  check("workflow_dispatch 的任务 instruction 同口径", () => {
    const tasks = workflowShape.tasks;
    const item = tasks?.def?.element ?? tasks?._def?.element;
    assert(item !== undefined, "tasks 是数组，元素 schema 在 def.element");
    capAt(shapeOf(item).instruction, 12_000);
  });

  // job 角色漏填 targetId 以前要到执行层才失败（派发成功、任务跑一半报错）。
  // 现在在工具入参校验就拒绝，模型当场能看到字段级报错。
  const dispatchSchema = dispatch.inputSchema;
  const workflowSchema = dispatchAgain.inputSchema;
  check("job 角色漏填 targetId 在入参校验就被拒绝", () => {
    const missing = dispatchSchema.safeParse({ agent: "job", title: "t", instruction: "i" });
    assert.equal(missing.success, false, "job 角色没有 targetId 应被拒绝");
    const issue = missing.error?.issues?.find((item) => item.path.at(-1) === "targetId");
    assert(issue !== undefined, "报错应指向 targetId 字段");
  });
  check("job 带 targetId / 其他角色不带 targetId 都接受", () => {
    assert.equal(
      dispatchSchema.safeParse({ agent: "job", title: "t", instruction: "i", targetId: "job_1" })
        .success,
      true,
    );
    assert.equal(
      dispatchSchema.safeParse({ agent: "resume", title: "t", instruction: "i" }).success,
      true,
    );
  });
  check("workflow_dispatch 里 job 任务的 targetId 同口径", () => {
    const parsed = workflowSchema.safeParse({
      title: "w",
      tasks: [
        { id: "a", agent: "job", title: "t", instruction: "i" },
        { id: "b", agent: "resume", title: "t", instruction: "i" },
      ],
    });
    assert.equal(parsed.success, false, "任务列表里 job 缺 targetId 应被拒绝");
  });
}

// ———————————————— 3. 简历配图两级查找 ————————————————

console.log("③ 简历配图两级查找");
{
  const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
  const store = new ResumeStore(paths, () => {});
  store.useWorkspace(paths);

  // 拿到当前唯一主简历的 id 与目录。
  const currentId = store.list().currentId;
  check("拿到当前主简历 id", () => assert(typeof currentId === "string" && currentId !== ""));

  const resumeUpload = path.join(paths.resumes, currentId, "upload");
  fs.mkdirSync(resumeUpload, { recursive: true });

  // 只写 1x1 PNG 的字节；nativeImage 在桩里不解码像素，但会读文件、判空、
  // 走 320px 收缩分支，所以这里验的是"找文件 + 出 data URL"这一层。
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  fs.writeFileSync(path.join(resumeUpload, "旧照片.png"), pngBytes);
  fs.writeFileSync(path.join(paths.uploads, "新照片.png"), pngBytes);

  const decoded = (dataUrl) => Buffer.from(dataUrl.split(",")[1], "base64");

  check("第一级：resumes/<id>/upload/ 命中", () => {
    const url = store.readPhotoDataUrl("upload/旧照片.png");
    assert(typeof url === "string" && url.startsWith("data:image/png;base64,"), String(url));
    assert.deepEqual(decoded(url), pngBytes, "读到的就是第一级目录里的那张图");
  });
  check("第二级：工作区 uploads/ 命中", () => {
    const url = store.readPhotoDataUrl("upload/新照片.png");
    assert(typeof url === "string" && url.startsWith("data:image/png;base64,"), String(url));
    assert.deepEqual(decoded(url), pngBytes);
  });
  check("正文写法不变：只认 upload/<name>", () => {
    assert.equal(store.readPhotoDataUrl("旧照片.png"), null, "缺 upload/ 前缀不认");
    assert.equal(store.readPhotoDataUrl("upload/a/b.png"), null, "带子目录不认");
    assert.equal(store.readPhotoDataUrl("upload/../secret.png"), null, "越界写法不认");
    assert.equal(store.readPhotoDataUrl("upload/不存在.png"), null, "两级都找不到返回 null");
  });
  check("非 PNG / JPEG 后缀不送解码", () => {
    fs.writeFileSync(path.join(paths.uploads, "伪装.txt"), pngBytes);
    assert.equal(store.readPhotoDataUrl("upload/伪装.txt"), null);
  });
  check("两级目录同时存在同名文件时第一级优先", () => {
    const localBytes = Buffer.concat([pngBytes, Buffer.from("local")]);
    const workspaceBytes = Buffer.concat([pngBytes, Buffer.from("workspace")]);
    fs.writeFileSync(path.join(resumeUpload, "两处都有.png"), localBytes);
    fs.writeFileSync(path.join(paths.uploads, "两处都有.png"), workspaceBytes);
    const url = store.readPhotoDataUrl("upload/两处都有.png");
    assert.deepEqual(decoded(url), localBytes, "命中的是 resumes/<id>/upload/ 版本");
  });
  check("符号链接指到目录外被拒", () => {
    const outside = path.join(tmp, "outside.png");
    fs.writeFileSync(outside, pngBytes);
    const link = path.join(paths.uploads, "外链.png");
    fs.symlinkSync(outside, link);
    assert.equal(store.readPhotoDataUrl("upload/外链.png"), null);
  });

  check("主简历名字默认跟随正文姓名，PDF 默认名 = 姓名 + 导出日期", () => {
    const resumeA = `<table>
<tr><td style="font-size: 1.8em;"><strong>张三</strong></td><td>求职意向：前端</td></tr>
</table>

- 第一版经历`;
    store.save({ kind: "main" }, resumeA);
    assert.equal(store.list().items[0]?.name, "张三", "索引显示名取正文姓名");
    const { resumePdfBaseName } = resumeNameModule;
    assert.equal(
      resumePdfBaseName(resumeA, "我的简历", null, new Date("2026-12-21T08:00:00")),
      "张三-2026-12-21",
    );
    assert.equal(
      resumePdfBaseName(resumeA, "我的简历", 2, new Date("2026-12-21T08:00:00")),
      "张三-v2-2026-12-21",
    );
  });
}

// ———————————————— 3b. 主简历定稿版本 ————————————————

console.log("③b 主简历定稿版本");
{
  const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
  const store = new ResumeStore(paths, () => {});
  store.useWorkspace(paths);
  const resumeA = `<table>
<tr><td style="font-size: 1.8em;"><strong>张三</strong></td><td>求职意向：前端</td></tr>
</table>

- 第一版经历`;
  const resumeB = resumeA.replace("第一版经历", "第二版经历");
  store.save({ kind: "main" }, resumeA);

  check("定稿抽出不可变 v1", () => {
    const result = store.finalizeMain();
    assert.equal(result.created, true);
    assert.equal(result.version?.version, 1);
    assert.equal(store.list().versions.length, 1);
    assert.equal(store.list().modifiedSinceFinal, false);
    assert.equal(store.readVersion(1), resumeA);
  });
  check("内容与最新定稿一致时不重复生成", () => {
    const result = store.finalizeMain();
    assert.equal(result.created, false);
    assert.equal(result.version?.version, 1);
    assert.equal(store.list().versions.length, 1);
  });
  check("定稿后修改只改当前稿，基准仍是最新定稿", () => {
    store.save({ kind: "main" }, resumeB);
    const state = store.list();
    assert.equal(state.modifiedSinceFinal, true);
    assert.equal(store.read({ kind: "main" })?.content, resumeB, "当前稿是新的");
    assert.deepEqual(store.readBaseline(), { content: resumeA, version: 1 }, "对外基准是 v1");
    assert.equal(store.read({ kind: "baseline" })?.content, resumeA);
    assert.equal(store.readVersion(1), resumeA, "v1 没被改");
  });
  check("再次定稿生成 v2 并切换对外基准", () => {
    const result = store.finalizeMain();
    assert.equal(result.created, true);
    assert.equal(result.version?.version, 2);
    const state = store.list();
    assert.equal(state.versions.length, 2);
    assert.equal(state.modifiedSinceFinal, false);
    assert.deepEqual(store.readBaseline(), { content: resumeB, version: 2 });
    assert.equal(store.readVersion(1), resumeA, "旧定稿保留");
  });
  check("定稿版本只读，且定稿透传未保存草稿", () => {
    assert.throws(() => store.save({ kind: "finalized", version: 1 }, "x"), /只读/);
    const resumeC = resumeB.replace("第二版经历", "第三版草稿");
    const result = store.finalizeMain(resumeC);
    assert.equal(result.created, true);
    assert.equal(result.version?.version, 3);
    assert.equal(store.read({ kind: "main" })?.content, resumeC);
    assert.equal(store.readVersion(3), resumeC);
  });
  store.dispose();
}

// ———————————————— 3c. 旧多简历索引收敛为单主简历 ————————————————

console.log("③c 旧多简历索引收敛");
{
  const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
  const legacyPaths = workspacePaths(tmp, "ws_p8legacy000");
  fs.mkdirSync(legacyPaths.resumes, { recursive: true });
  const keepId = "rs_keep00000001";
  const hiddenId = "rs_hidden000001";
  for (const id of [keepId, hiddenId]) {
    fs.mkdirSync(path.join(legacyPaths.resumes, id), { recursive: true });
    fs.writeFileSync(path.join(legacyPaths.resumes, id, "resume.md"), `# ${id}\n`, { mode: 0o600 });
  }
  fs.writeFileSync(
    path.join(legacyPaths.resumes, "index.json"),
    JSON.stringify({
      items: [
        { id: keepId, name: "保留", createdAt: new Date().toISOString() },
        { id: hiddenId, name: "隐藏", createdAt: new Date().toISOString() },
      ],
      currentId: keepId,
    }),
    { mode: 0o600 },
  );
  const store = new ResumeStore(legacyPaths, () => {});
  const state = store.list();
  check("启动只保留当前主简历，隐藏旧文件夹且不删磁盘数据", () => {
    assert.deepEqual(state.items.map((item) => item.id), [keepId]);
    assert.equal(state.currentId, keepId);
    assert.equal(fs.existsSync(path.join(legacyPaths.resumes, hiddenId, "resume.md")), true);
    const persisted = JSON.parse(fs.readFileSync(path.join(legacyPaths.resumes, "index.json"), "utf8"));
    assert.deepEqual(persisted.items.map((item) => item.id), [keepId]);
  });
  store.dispose();
}

// ———————————————— 4. 旧模块页已下线 ————————————————

console.log("④ 旧模块页下线");
{
  const root = path.join(here, "..", "src", "renderer", "src", "components", "modules");
  for (const gone of [
    "resume/ResumePage.tsx",
    "jobs/JobsPage.tsx",
    "jobs/JobWorkbenchPage.tsx",
    "jobs/JobDetailDialog.tsx",
    "companies/CompaniesPage.tsx",
    "companies/CompanyDetailDialog.tsx",
    "orchestrator/OrchestratorPage.tsx",
  ]) {
    check(`${gone} 已删除`, () => assert(!fs.existsSync(path.join(root, gone))));
  }
  for (const present of [
    "resume/ResumePanel.tsx",
    "jobs/JobsPanel.tsx",
    "jobs/JobPanel.tsx",
    "companies/CompaniesPanel.tsx",
    "orchestrator/AgentPage.tsx",
  ]) {
    check(`${present} 存在`, () => assert(fs.existsSync(path.join(root, present))));
  }
}

// ———————————————— 5. 上传按对话分割 + PowerPoint / Excel 解析 ————————————————

console.log("⑤ 上传按对话分割 + PowerPoint / Excel 解析");
{
  const uploadsModule = await jiti.import("../src/main/workspace/uploads.ts");
  const {
    conversationUploadDir,
    migrateConversationUploads,
    saveUploadFile: saveFile,
    listUploadFiles: listFiles,
    readUploadFile: readFile,
  } = uploadsModule;

  const uploadRoot = path.join(tmp, "ws-conv", "uploads");
  const conversationsDir = path.join(tmp, "ws-conv", "conversations");
  fs.mkdirSync(uploadRoot, { recursive: true });
  fs.mkdirSync(conversationsDir, { recursive: true });

  check("不同对话的上传目录彼此隔离", () => {
    const dirA = conversationUploadDir(uploadRoot, "agent#thr_a");
    const dirB = conversationUploadDir(uploadRoot, "agent#thr_b");
    assert.notEqual(dirA, dirB);
    assert(msgIncludes(dirA, uploadRoot));
    const src = path.join(tmp, "参考.txt");
    fs.writeFileSync(src, "内容");
    const saved = saveFile(dirA, src);
    assert(listFiles(dirA).some((item) => item.fileName === saved.fileName));
    assert.equal(listFiles(dirB).length, 0, "另一个对话看不到");
  });

  function msgIncludes(value, needle) {
    return value.includes(needle);
  }

  const legacyFile = path.join(uploadRoot, "旧简历.pdf");
  const orphanFile = path.join(uploadRoot, "未引用.txt");
  fs.writeFileSync(legacyFile, "old");
  fs.writeFileSync(orphanFile, "orphan");
  fs.writeFileSync(
    path.join(conversationsDir, `${encodeURIComponent("agent#thr_a")}.json`),
    JSON.stringify({
      key: "agent#thr_a",
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [
            { type: "text", text: "看看这份" },
            { type: "data-upload", data: { fileName: "旧简历.pdf", size: 3 } },
          ],
        },
      ],
    }),
  );
  migrateConversationUploads(uploadRoot, conversationsDir);
  check("旧版平铺文件按消息引用迁进对应对话目录", () => {
    const dirA = conversationUploadDir(uploadRoot, "agent#thr_a");
    assert(fs.existsSync(path.join(dirA, "旧简历.pdf")));
    assert(!fs.existsSync(legacyFile));
    assert(fs.existsSync(orphanFile), "没被引用的根文件留在原处");
  });

  const ExcelJS = (await import("exceljs")).default;
  const JSZip = (await import("jszip")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("岗位表");
  sheet.addRow(["公司", "薪资", "备注"]);
  sheet.addRow(["字节跳动", 30000, "双休"]);
  const xlsxPath = path.join(tmp, "岗位表.xlsx");
  fs.writeFileSync(xlsxPath, Buffer.from(await workbook.xlsx.writeBuffer()));

  const zip = new JSZip();
  zip.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0"?><p:sld xmlns:a="a"><a:p><a:r><a:t>项目经历 &amp; 成果</a:t></a:r></a:p><a:p><a:r><a:t>第二行</a:t></a:r></a:p></p:sld>`,
  );
  zip.file(
    "ppt/slides/slide2.xml",
    `<?xml version="1.0"?><p:sld xmlns:a="a"><a:p><a:r><a:t>Q4 复盘</a:t></a:r></a:p></p:sld>`,
  );
  const pptxPath = path.join(tmp, "路演.pptx");
  fs.writeFileSync(pptxPath, await zip.generateAsync({ type: "nodebuffer" }));

  const sharedChat = await jiti.import("../src/shared/types/chat.ts");
  check("pptx / xlsx 进入上传白名单", () => {
    assert(sharedChat.isSupportedUploadName("路演.pptx"));
    assert(sharedChat.isSupportedUploadName("岗位表.xlsx"));
    assert(sharedChat.UPLOAD_FORMAT_HINT.includes("PowerPoint"));
    assert(sharedChat.UPLOAD_FORMAT_HINT.includes("Excel"));
  });

  const pptRead = await readFile(path.dirname(pptxPath), "路演.pptx");
  check("PPTX 解析出逐页文字", () => {
    assert.equal(pptRead.kind, "pptx");
    assert(pptRead.text.includes("第 1 张幻灯片"));
    assert(pptRead.text.includes("项目经历 & 成果"));
    assert(pptRead.text.includes("第二行"));
    assert(pptRead.text.includes("第 2 张幻灯片"));
    assert(pptRead.text.includes("Q4 复盘"));
  });

  const xlsxRead = await readFile(path.dirname(xlsxPath), "岗位表.xlsx");
  check("XLSX 解析出工作表与单元格", () => {
    assert.equal(xlsxRead.kind, "xlsx");
    assert(xlsxRead.text.includes("工作表：岗位表"));
    assert(xlsxRead.text.includes("公司\t薪资\t备注"));
    assert(xlsxRead.text.includes("字节跳动\t30000\t双休"));
  });
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\np8-acceptance-smoke: 全部通过（${passed} 项）`);
process.exit(0);
