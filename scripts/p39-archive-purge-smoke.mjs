/**
 * P39 归档记录「全部删除」后端冒烟（纯 Node + jiti，不启动 Electron）。
 * 覆盖：removeArchived 只删归档对话、保留未归档对话与磁盘文件、清索引、防晚到 sync 复活、
 * 多次调用幂等、重新加载后状态一致。
 * 用法：node scripts/p39-archive-purge-smoke.mjs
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

const smokeHome = path.join(here, "..", ".tmp", "p39-archive-purge-smoke-home");
fs.rmSync(smokeHome, { recursive: true, force: true });
const paths = workspacePaths(smokeHome, "ws_p39archive0");
ensureWorkspaceDirs(paths);

const message = (id, text) => [{ id, role: "user", parts: [{ type: "text", text }] }];
const fileOf = (key) => path.join(paths.conversations, `${encodeURIComponent(key)}.json`);

const store = new ConversationsStore(paths);
const live = store.create("agent");
const archivedA = store.create("agent");
const archivedB = store.create("agent");
const archivedInterview = store.create("interview:iv_archive0001");

store.updateMessages(live.key, message("m-live", "保留的未归档对话"));
store.updateMessages(archivedA.key, message("m-a", "第一条归档对话"));
store.updateMessages(archivedB.key, message("m-b", "第二条归档对话"));
store.updateMessages(archivedInterview.key, message("m-iv", "归档的面试对话"));

store.archive(archivedA.key);
store.archive(archivedB.key);
store.archive(archivedInterview.key);

// 归档态的列表与普通列表分开。
assert.equal(store.listArchived().length, 3, "归档列表含全部三条（跨 scope）");
assert.deepEqual(
  store.list("agent").map((thread) => thread.key),
  [live.key],
  "普通列表只留未归档对话",
);
for (const key of [archivedA.key, archivedB.key, archivedInterview.key]) {
  assert.ok(fs.existsSync(fileOf(key)), "归档文件在删除前存在");
}

const removed = store.removeArchived();
assert.equal(removed, 3, "返回实际删除的归档条数");
assert.equal(store.listArchived().length, 0, "归档列表清空");
assert.deepEqual(
  store.list("agent").map((thread) => thread.key),
  [live.key],
  "未归档对话不受影响",
);
assert.ok(fs.existsSync(fileOf(live.key)), "未归档文件保留在磁盘");
for (const key of [archivedA.key, archivedB.key, archivedInterview.key]) {
  assert.ok(!fs.existsSync(fileOf(key)), `归档文件已删除：${key}`);
  assert.deepEqual(store.get(key).messages, [], "已删对话内存里读成空文档");
}

// 页面卸载 / run 收尾的晚到 sync 不能让归档文件复活。
store.updateMessages(archivedA.key, message("m-late", "晚到同步"));
assert.ok(!fs.existsSync(fileOf(archivedA.key)), "已删归档不会被晚到 sync 写回");
assert.equal(store.listArchived().length, 0);
assert.equal(store.removeArchived(), 0, "重复调用幂等");

// 索引与磁盘一致：重新加载后只剩未归档对话。
const reloaded = new ConversationsStore(paths);
assert.equal(reloaded.listArchived().length, 0, "重建索引后已归档全部消失");
assert.deepEqual(
  reloaded.list("agent").map((thread) => thread.key),
  [live.key],
  "重新加载后未归档对话仍在",
);
const index = JSON.parse(fs.readFileSync(path.join(paths.conversations, "threads.json"), "utf8"));
assert.equal(index.threads.length, 1, "threads.json 索引只剩未归档对话");
assert.equal(index.threads[0].key, live.key);

console.log("p39-archive-purge-smoke: ok（归档全部删除 / 保留未归档 / 清理索引 / 防复活）");
