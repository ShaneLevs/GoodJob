import fs from "node:fs";
import path from "node:path";

/**
 * 测试实例的新手引导处理。
 *
 * 隔离实例每次都是「首次启动」，新手引导弹窗会盖住截图与被点击的控件，
 * 让不相关的 UI 走查莫名失败。这里给两种入口：
 *
 * - `markOnboardingDone(dataDir)`：启动应用**之前**写完成标记（自建 home 的脚本用）；
 * - `dismissOnboarding(evaluate, sleep)`：连上已在跑的实例后关掉已经弹出的引导
 *   （attach 型脚本用，也兜住「标记写晚了」的情况）。
 *
 * 引导的关闭仍然走界面路径（连点「跳过」到最后一页），这样弹窗是真的被 React 收起，
 * 而不是留一个遮罩在 DOM 里。
 */

const DIALOG_MATCH = `(() => {
  const node = [...document.querySelectorAll('[role="dialog"]')].find((item) =>
    (item.textContent ?? "").includes("GoodJob 新手引导"),
  );
  return node !== undefined && node !== null;
})()`;

const CLICK_SKIP = `(() => {
  const node = [...document.querySelectorAll('[role="dialog"]')].find((item) =>
    (item.textContent ?? "").includes("GoodJob 新手引导"),
  );
  if (node === undefined || node === null) return false;
  const buttons = [...node.querySelectorAll("button")];
  const next =
    buttons.find((item) => (item.textContent ?? "").trim() === "跳过") ??
    buttons.find((item) => (item.textContent ?? "").trim() === "完成");
  if (next === undefined) return true;
  next.click();
  return true;
})()`;

/**
 * 在隔离数据目录里写好「新手引导已看过」，保留 preferences.json 里已有字段
 * （主题、字号、托盘偏好等）。返回写入的文件路径。
 */
export function markOnboardingDone(dataDir) {
  const file = path.join(dataDir, "preferences.json");
  let doc = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed === "object" && parsed !== null) doc = parsed;
  } catch {
    // 没有偏好文件（新建的隔离目录）就从空文档开始。
  }
  const previous =
    typeof doc.onboarding === "object" && doc.onboarding !== null ? doc.onboarding : {};
  doc.version = typeof doc.version === "number" ? doc.version : 1;
  doc.onboarding = {
    version: 1,
    completed: true,
    completedAt: typeof previous.completedAt === "string" ? previous.completedAt : new Date().toISOString(),
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  // 已存在的文件不会被 mode 改权限，显式收敛成 0600（和模型 / 语音配置一致）。
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows 上 chmod 语义有限，写成功就够了。
  }
  return file;
}

/**
 * 关掉已经弹出的新手引导，返回 "closed"（关掉了）/ "absent"（本来就没弹）。
 * 连点「跳过」最多 8 次（四步 + 余量），剩下还开着就抛错，免得遮罩悄悄拦掉后续点击。
 */
export async function dismissOnboarding(evaluate, sleep) {
  let api = false;
  for (let i = 0; i < 50 && !api; i++) {
    api = await evaluate("Boolean(window.goodjob && window.goodjob.onboarding)").catch(() => false);
    if (!api) await sleep(200);
  }
  if (!api) return "absent";

  let open = await evaluate(DIALOG_MATCH);
  if (!open) {
    const state = await evaluate("window.goodjob.onboarding.get()");
    if (state === null || state === undefined || state.completed === true) return "absent";
    // 首次启动：引导可能还没挂载，等它出现。
    for (let i = 0; i < 32 && !open; i++) {
      await sleep(250);
      open = await evaluate(DIALOG_MATCH);
    }
  }
  if (!open) {
    // 等不到弹窗（例如连上时已经被关掉）：把标记补上，下次启动不再弹。
    await evaluate("window.goodjob.onboarding.save({ completed: true })");
    return "absent";
  }

  for (let i = 0; i < 8; i++) {
    const stillOpen = await evaluate(CLICK_SKIP);
    if (!stillOpen) return "closed";
    await sleep(250);
  }
  throw new Error("新手引导关不掉：点了 8 次「跳过」弹窗仍在");
}
