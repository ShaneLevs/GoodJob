/**
 * P45 空对话不落历史（纯 Node + jiti，不启动 Electron）。
 * 覆盖：新建对话只给 key、不写文件不进索引；反复新建 / 切走不留空记录；
 * 首条消息落盘并进索引且推 created 事件；归档空对话等于丢弃；
 * 存量空文件在 list / listArchived 时清理，有消息或有清单的对话不受影响。
 * 用法：node scripts/p45-empty-conversation-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { ConversationsStore } = await jiti.import("../src/main/stores/conversations.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import("../src/main/workspace/paths.ts");

const smokeHome = path.join(here, "..", ".tmp", "p45-empty-conversation-smoke-home");
fs.rmSync(smokeHome, { recursive: true, force: true });
const paths = workspacePaths(smokeHome, "ws_p45empty00001");
ensureWorkspaceDirs(paths);

const fileOf = (key) => path.join(paths.conversations, `${encodeURIComponent(key)}.json`);
const userMsg = (id, text) => [{ id, role: "user", parts: [{ type: "text", text }] }];

const events = [];
const store = new ConversationsStore(paths);
store.onMetaChange = (event) => events.push(event);

// ① 新建空对话：只在内存里有 key，不落盘、不进历史列表。
const a = store.create("agent");
const b = store.create("agent");
assert.ok(a.key.startsWith("agent#thr_"), "新建 key 带线程 id");
assert.notEqual(a.key, b.key, "连续新建拿到不同 key");
assert.equal(store.list("agent").length, 0, "连续新建后历史列表仍为空");
assert.equal(store.listArchived().length, 0, "归档列表也为空");
assert.equal(fs.existsSync(fileOf(a.key)), false, "空对话没有落盘文件");
assert.equal(fs.existsSync(fileOf(b.key)), false, "第二个空对话也没有落盘文件");
const indexFile = path.join(paths.conversations, "threads.json");
assert.equal(
  JSON.parse(fs.readFileSync(indexFile, "utf8")).threads.length,
  0,
  "索引里没有任何对话",
);

// ② 切走 / 空同步都不把空对话写进历史。
store.updateMessages(a.key, []);
store.archive(b.key);
assert.equal(store.list("agent").length, 0, "空同步与归档空对话不产生历史记录");
assert.equal(store.listArchived().length, 0, "归档空对话不进归档记录");
assert.equal(fs.existsSync(fileOf(a.key)), false, "空同步不落盘");

// ③ 首条消息才正式落盘，并通知界面刷新历史列表。
store.updateMessages(a.key, userMsg("m-a", "我想找前端工作"));
assert.equal(fs.existsSync(fileOf(a.key)), true, "首条消息后对话文件落盘");
assert.equal(fs.statSync(fileOf(a.key)).mode & 0o777, 0o600, "对话文件权限 0600");
assert.deepEqual(
  store.list("agent").map((t) => t.key),
  [a.key],
  "首条消息后进入历史列表",
);
assert.equal(store.list("agent")[0].title, "我想找前端工作", "标题来自首条用户消息");
assert.deepEqual(events, [{ key: a.key, kind: "created" }], "首条消息推 created 事件");

// ④ 再建一条空对话并切走：历史里仍只有那条真正发过消息的。
const c = store.create("agent");
store.get(c.key);
assert.equal(store.list("agent").length, 1, "切走空对话不留下空记录");
assert.equal(fs.existsSync(fileOf(c.key)), false, "切走的空对话没有文件");

// ⑤ 存量空文件（旧版本留下的）在读取列表时清理；有消息 / 有清单的保留。
const legacyEmpty = "agent#thr_legacyempty";
const legacyWithMsg = "agent#thr_legacymsg";
const withPlan = "agent#thr_planonly";
fs.writeFileSync(
  fileOf(legacyEmpty),
  JSON.stringify({ key: legacyEmpty, messages: [], title: null, createdAt: new Date().toISOString() }),
);
fs.writeFileSync(
  fileOf(legacyWithMsg),
  JSON.stringify({ key: legacyWithMsg, messages: userMsg("m-leg", "老对话"), title: "老对话" }),
);
const oldIndex = JSON.parse(fs.readFileSync(path.join(paths.conversations, "threads.json"), "utf8"));
oldIndex.threads.push(
  { key: legacyEmpty, title: null, createdAt: new Date().toISOString(), updatedAt: null, messageCount: 0, archivedAt: null },
  { key: legacyWithMsg, title: "老对话", createdAt: new Date().toISOString(), updatedAt: null, messageCount: 1, archivedAt: null },
);
fs.writeFileSync(path.join(paths.conversations, "threads.json"), JSON.stringify(oldIndex));

const reloaded = new ConversationsStore(paths);
assert.deepEqual(
  reloaded.list("agent").map((t) => t.key).sort(),
  [a.key, legacyWithMsg].sort(),
  "存量空对话被清掉，有消息的保留",
);
assert.equal(fs.existsSync(fileOf(legacyEmpty)), false, "存量空文件已删除");
assert.equal(fs.existsSync(fileOf(legacyWithMsg)), true, "有消息文件保留");

// ⑥ 归档列表也清存量空文件。
const archivedEmpty = "agent#thr_archivedempty";
fs.writeFileSync(
  fileOf(archivedEmpty),
  JSON.stringify({ key: archivedEmpty, messages: [], archivedAt: new Date().toISOString() }),
);
const idx2 = JSON.parse(fs.readFileSync(path.join(paths.conversations, "threads.json"), "utf8"));
idx2.threads.push({
  key: archivedEmpty,
  title: null,
  createdAt: null,
  updatedAt: null,
  messageCount: 0,
  archivedAt: new Date().toISOString(),
});
fs.writeFileSync(path.join(paths.conversations, "threads.json"), JSON.stringify(idx2));
const reloaded2 = new ConversationsStore(paths);
assert.equal(reloaded2.listArchived().length, 0, "归档列表里的存量空对话也被清掉");
assert.equal(fs.existsSync(fileOf(archivedEmpty)), false, "归档空文件已删除");

console.log("p45-empty-conversation-smoke: ok（空对话不落历史 / 首条消息才落盘 / 存量清理）");
