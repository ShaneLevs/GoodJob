import type { BrowserAutomationBackend, BrowserBackendStatus } from "@shared/types";

/**
 * 顶栏右侧的浏览器入口形态。
 *
 * 入口必须指向 Agent 真正会用的后端：EGO LITE 可用时它是一枚只读状态胶囊
 * （浏览器任务在 EGO LITE 独立窗口里执行，本窗口的面板不是执行路径），
 * 未安装时才是打开内嵌浏览器面板的地球按钮。
 */
export type BrowserTopbarMode =
  /** 首次检测还没回来：不画按钮也不画胶囊，避免闪出一个指向错误后端的入口。 */
  | { kind: "probing" }
  /** 未检测到 EGO LITE：内嵌浏览器是唯一可见路径，保留地球按钮。 */
  | { kind: "embedded-entry" }
  /** EGO LITE 可用：不可点击的状态胶囊；running 是当前任务真实使用的后端。 */
  | {
      kind: "pill";
      backend: BrowserAutomationBackend;
      running: boolean;
      version: string | null;
      command: string | null;
    };

/**
 * 由 main 的检测结果与 `agent:step status.backend` 推导顶栏形态。
 *
 * 纯函数：状态矩阵固定，脚本可直接断言（scripts/p6-backend-badge-smoke.mjs）。
 * `runningBackend` 为 null 表示最近一次心跳是「没有任务」。
 */
export function resolveTopbarMode(input: {
  status: BrowserBackendStatus | null;
  runningBackend: BrowserAutomationBackend | null;
}): BrowserTopbarMode {
  const { status, runningBackend } = input;
  if (status === null) return { kind: "probing" };
  if (status.preferred === "embedded") return { kind: "embedded-entry" };

  const running = runningBackend !== null;
  // 不明来源的 runtime 按 ego-lite 处理（这是首选后端），但不能吞掉 running：
  // 否则一个异常值会让胶囊在任务进行中退回「已就绪」。
  const backend: BrowserAutomationBackend =
    runningBackend === "embedded" ? "embedded" : "ego-lite";
  return {
    kind: "pill",
    backend,
    running,
    version: status.egoLite.version ?? null,
    command: status.egoLite.command ?? null,
  };
}

/** 胶囊里的后端名：`ego-lite` → EGO LITE，`embedded` → 内嵌浏览器。 */
export function backendLabel(backend: BrowserAutomationBackend): string {
  return backend === "embedded" ? "内嵌浏览器" : "EGO LITE";
}

/** 胶囊里的运行态：运行中 → 执行中，否则 → 已就绪。 */
export function statusLabel(running: boolean): string {
  return running ? "执行中" : "已就绪";
}
