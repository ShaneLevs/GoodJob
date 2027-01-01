/**
 * P49 本机文件只读读取（local_file_list / local_file_read）冒烟（jiti 直跑 main 侧 TS，不启动 Electron / 不联网）。
 *
 * 断言：
 * 1. 只读文本读取：offset / maxChars 分段、totalChars / truncated / nextOffset、总长度不丢内容；
 *    相对路径与 NUL 拒绝，目录 / 不存在 / 超限文件拒绝；二进制与图片只返回说明不乱码。
 * 2. 目录列表：文件 / 目录 / 大小 / 修改时间、按名排序、不是目录时报错。
 * 3. 工具挂载：只在主 Agent 工具面（子 Agent / 面试官没有，避免绕过审批门）。
 * 4. 强制审批：localFileApproval 对两个工具永远返回 user-approval（含解析后的真实路径），
 *    其它工具不误命中；approved 工具执行不修改原文件。
 * 5. 审批卡片展示：卡片 detail 用 main 给的 requestReason（解析后的真实路径），不是模型传的原始 path。
 *
 * 运行：node scripts/p49-local-file-smoke.mjs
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

const { readLocalFile, listLocalDirectory, describeLocalPath, LOCAL_READ_MAX_CHARS } = await jiti.import(
  "../src/main/services/local-files.ts",
);
const { localFileApproval } = await jiti.import("../src/main/agent/tools/local-files.ts");
const { toolsFor, subagentToolsFor } = await jiti.import("../src/main/agent/tools/index.ts");
const { viewOf } = await jiti.import("../src/renderer/src/components/chat/approval-view.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-local-file-smoke-"));
let passed = 0;
const ok = (condition, message) => {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const throwsAsync = async (fn, pattern, message) => {
  await assert.rejects(fn, pattern, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const throws = (fn, pattern, message) => {
  assert.throws(fn, pattern, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

try {
  console.log("① 只读文本读取与分段");
  const big = path.join(tmp, "big.json");
  const body = JSON.stringify({ pages: Array.from({ length: 100 }, (_, i) => ({ i, text: `第${i}页` })) }, null, 2);
  fs.writeFileSync(big, body, "utf8");
  const whole = await readLocalFile(big, { offset: 0, maxChars: body.length });
  ok(whole.kind === "json" && whole.text === body && whole.totalChars === body.length, "整读 JSON 原文一致");
  ok(!whole.truncated && whole.nextOffset === null, "读完时 truncated=false / nextOffset=null");

  const page1 = await readLocalFile(big, { offset: 0, maxChars: 100 });
  const page2 = await readLocalFile(big, { offset: page1.nextOffset, maxChars: 100 });
  ok(page1.text.length === 100 && page1.truncated && page1.nextOffset === 100, "第一段 100 字符并给出 nextOffset");
  ok(page1.text === body.slice(0, 100), "offset / maxChars 按字符切");
  ok((page1.text + page2.text).startsWith(body.slice(0, 200)), "按 nextOffset 翻页能续上原文");

  const bom = await readLocalFile(big, { offset: 0, maxChars: 1 }); // maxChars 允许小值
  ok(bom.text.length === 1 && bom.nextOffset === 1, "maxChars=1 合法");
  const clamped = await readLocalFile(big, { offset: 0, maxChars: LOCAL_READ_MAX_CHARS * 10 });
  ok(clamped.text.length === Math.min(body.length, LOCAL_READ_MAX_CHARS), "maxChars 超上限被夹到上限");
  const beyond = await readLocalFile(big, { offset: body.length + 5, maxChars: 100 });
  ok(beyond.text === "" && !beyond.truncated && beyond.nextOffset === null, "offset 超出总长度返回空文本");

  console.log("② 路径校验与二进制 / 图片说明");
  await throwsAsync(() => readLocalFile("relative/path.txt"), /绝对路径/, "相对路径被拒");
  await throwsAsync(() => readLocalFile(path.join(tmp, "nope.txt")), /不存在|无法访问/, "不存在的文件报错");
  await throwsAsync(() => readLocalFile(tmp), /是目录|local_file_list/, "目录被提示用 local_file_list");
  await throwsAsync(() => readLocalFile(`${tmp}\0evil`), /NUL/, "NUL 字符被拒");

  const bin = path.join(tmp, "blob.bin");
  fs.writeFileSync(bin, Buffer.from([0, 1, 2, 3, 255, 0, 9]));
  const binRes = await readLocalFile(bin);
  ok(binRes.kind === "binary" && binRes.text.includes("二进制文件"), "二进制文件只返回说明");
  const img = path.join(tmp, "pic.png");
  fs.writeFileSync(img, Buffer.from([0, 1, 2, 3]));
  const imgRes = await readLocalFile(img);
  ok(imgRes.kind === "image" && imgRes.text.includes("图片"), "图片只返回说明");
  const txt = path.join(tmp, "note.md");
  fs.writeFileSync(txt, "# 标题\n正文", "utf8");
  const txtRes = await readLocalFile(txt);
  ok(txtRes.kind === "markdown" && txtRes.text === "# 标题\n正文", "Markdown 按原文读取");

  const sym = path.join(tmp, "link.txt");
  fs.symlinkSync(txt, sym);
  const symRes = await readLocalFile(sym);
  ok(symRes.path === fs.realpathSync(txt), "软链接解析为真实路径");
  ok(describeLocalPath(sym) === fs.realpathSync(txt), "审批展示解析后的真实路径");

  console.log("③ 目录列表");
  const dir = path.join(tmp, "folder");
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(dir, "a.txt"), "hello");
  fs.writeFileSync(path.join(dir, "b.json"), "{}");
  const listed = listLocalDirectory(dir);
  ok(listed.path === fs.realpathSync(dir), "返回真实目录路径");
  ok(
    listed.entries.map((e) => e.name).join(",") === "a.txt,b.json,sub" &&
      listed.entries.find((e) => e.name === "a.txt").size === 5 &&
      listed.entries.find((e) => e.name === "sub").kind === "dir",
    "entries 含 name / kind / size 且按名排序",
  );
  ok(listed.total === 3 && !listed.truncated, "total 与 truncated 正确");
  throws(() => listLocalDirectory(big), /不是目录/, "对文件调用 list 报错提示 local_file_read");
  throws(() => listLocalDirectory(path.join(tmp, "nope-dir")), /不存在|无法访问/, "不存在的目录报错");

  console.log("④ 工具挂载范围（仅主 Agent）");
  const baseDeps = {
    workspaceId: "ws_smoke0000",
    skills: { dir: tmp, get: () => null, list: () => [] },
    uploadDir: () => path.join(tmp, "uploads"),
    exportsDir: () => path.join(tmp, "exports"),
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
  };
  const mainTools = toolsFor(baseDeps, "agent", () => Date.now());
  ok(mainTools.local_file_read !== undefined && mainTools.local_file_list !== undefined, "主 Agent 挂载 local_file_read / local_file_list");
  ok(
    toolsFor(baseDeps, "interview:iv_aaaaaaaaaaaa", () => Date.now()).local_file_read === undefined &&
      toolsFor(baseDeps, "resume", () => Date.now()).local_file_read === undefined,
    "面试官与残留 scope 不挂本机文件工具",
  );
  for (const role of ["resume", "companies", "jobs", "job"]) {
    const sub = subagentToolsFor(baseDeps, role, role === "job" ? "job_aaaaaaaaaaaa" : null, "jobs");
    ok(
      sub.local_file_read === undefined && sub.local_file_list === undefined,
      `${role} 子 Agent 不挂本机文件工具（没有 toolApproval，避免绕过审批门）`,
    );
  }

  console.log("⑤ 强制审批与只读执行");
  const readApproval = localFileApproval("local_file_read", { path: sym });
  ok(
    readApproval?.type === "user-approval" && readApproval.reason.includes(fs.realpathSync(txt)),
    "local_file_read 审批 reason 含解析后的真实路径",
  );
  const listApproval = localFileApproval("local_file_list", { path: dir });
  ok(
    listApproval?.type === "user-approval" && listApproval.reason.includes(fs.realpathSync(dir)),
    "local_file_list 审批 reason 含目录路径",
  );
  ok(localFileApproval("skill_run", { name: "x", script: "s.py" }) === undefined, "其它工具不误命中 localFileApproval");

  const call = { toolCallId: "t1", messages: [] };
  const before = fs.readFileSync(txt, "utf8");
  const readOut = await mainTools.local_file_read.execute({ path: txt, offset: 0, maxChars: 100 }, call);
  ok(readOut?.text === before && readOut.path === fs.realpathSync(txt), "local_file_read 工具返回文本且不改文件");
  const listOut = await mainTools.local_file_list.execute({ path: dir }, call);
  ok(Array.isArray(listOut?.entries) && listOut.entries.length === 3, "local_file_list 工具返回目录条目");
  ok(fs.readFileSync(txt, "utf8") === before, "读取后原文件未变");

  console.log("⑥ 审批卡片展示解析后的真实路径");
  const label = (name) => name;
  const cardRead = viewOf("local_file_read", { path: sym }, readApproval.reason, label);
  ok(
    cardRead.detail === readApproval.reason && cardRead.detail.includes(fs.realpathSync(txt)),
    "local_file_read 卡片 detail 是解析后的真实路径（不是符号链接本身）",
  );
  ok(cardRead.detail !== sym && cardRead.title.includes("读取"), "卡片不再展示模型传入的符号链接路径");
  const cardList = viewOf("local_file_list", { path: dir }, listApproval.reason, label);
  ok(
    cardList.detail === listApproval.reason && cardList.detail.includes(fs.realpathSync(dir)),
    "local_file_list 卡片 detail 是解析后的目录路径",
  );
  const cardFallback = viewOf("local_file_read", { path: sym }, undefined, label);
  ok(cardFallback.detail === sym, "没有 requestReason 时退回原始 path（离线预览 / 旧消息）");

  console.log(`\np49-local-file-smoke: ok（${passed} 项检查）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
