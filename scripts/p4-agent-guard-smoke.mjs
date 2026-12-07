/**
 * P4 浏览器动作 schema 冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，全程无网络）。
 *
 * 内嵌 agent-browser 后端下线后，原来覆盖 tab 锁定 / argv 组装 / 审计摘要的那几段
 * 已随 `target.ts` / `runner.ts` / `buildArgv` 一起删除。这里保留仍然有效的部分：
 * - keyboard 文本参数与其他位置参数一样拒绝以 - 开头；
 * - wait 的 text 是选择器值而非旗标，仍接受以 - 开头；
 * - fill 的位置参数文本拒绝以 - 开头；
 * - tab 动作的目标必须是 list 返回的标签 id；
 * - 枚举之外的动作（cookies / eval 等）在类型层构造不出来。
 *
 * 运行：node scripts/p4-agent-guard-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { browserActActionSchema, browserReadActionSchema, tabActionSchema } = await jiti.import(
  "../src/main/browser/automation/actions.ts",
);

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("① 文本参数");

check("keyboard.text 不能以 - 开头（会被当成旗标）", () => {
  assert.equal(
    browserActActionSchema.safeParse({ kind: "keyboard", op: "inserttext", text: "--session x" }).success,
    false,
  );
});

check("keyboard 正常文本通过", () => {
  assert.equal(
    browserActActionSchema.safeParse({ kind: "keyboard", op: "inserttext", text: "王小明的求职意向" }).success,
    true,
  );
});

check("wait.text 是选择器值，仍接受以 - 开头", () => {
  assert.equal(browserReadActionSchema.safeParse({ kind: "wait", text: "-已报名-" }).success, true);
});

check("fill.text 拒绝以 - 开头", () => {
  assert.equal(browserActActionSchema.safeParse({ kind: "fill", ref: "@e1", text: "-x" }).success, false);
});

console.log("② ref 与标签");

check("ref 兼容 EGO LITE 的 [ref=12] 形态", () => {
  const parsed = browserReadActionSchema.safeParse({ kind: "scrollintoview", ref: "[ref=3]" });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.ref, "3");
});

check("tab 的四个 op 都通过校验", () => {
  for (const action of [
    { kind: "tab", op: "list" },
    { kind: "tab", op: "new", url: "https://example.com" },
    { kind: "tab", op: "switch", target: "tab_abcd1234" },
    { kind: "tab", op: "close", target: "tab_abcd1234" },
  ]) {
    assert.ok(tabActionSchema.safeParse(action).success, `tab 动作应通过校验：${action.op}`);
  }
});

check("tab.target 必须是我们自己的标签 id", () => {
  assert.equal(tabActionSchema.safeParse({ kind: "tab", op: "switch", target: "e12" }).success, false);
  assert.equal(tabActionSchema.safeParse({ kind: "tab", op: "bogus" }).success, false);
});

check("只允许 http(s) 链接", () => {
  assert.equal(browserReadActionSchema.safeParse({ kind: "open", url: "file:///etc/passwd" }).success, false);
  assert.equal(browserReadActionSchema.safeParse({ kind: "open", url: "https://example.com" }).success, true);
});

console.log(`\np4-agent-guard-smoke: ${checks} 项全部通过`);
