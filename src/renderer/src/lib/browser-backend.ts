import type { AgentStepEvent, BrowserBackendStatus } from "@shared/types";

/**
 * 顶栏右侧的浏览器入口形态。
 *
 * 浏览器任务只在用户本机安装的 EGO LITE 里执行，所以这里是一枚**只读状态
 * 胶囊**：告诉用户 EGO LITE 是就绪、执行中还是未安装。它永远不是「打开面板」
 * 的入口——应用里没有内嵌浏览器了。
 */
export type BrowserTopbarMode =
  /** 首次检测还没回来：不画胶囊，避免闪一个「未安装」再换成「已就绪」。 */
  | { kind: "probing" }
  /** 已检测到 EGO LITE：显示版本与就绪 / 执行中。 */
  | {
      kind: "pill";
      installed: true;
      running: boolean;
      version: string | null;
      command: string | null;
    }
  /** 未安装：显示「未安装」并引导去设置安装。 */
  | { kind: "pill"; installed: false; running: boolean };

/**
 * 由 main 的检测结果与 `agent:step status.running` 推导顶栏形态。
 *
 * 纯函数：状态矩阵固定，脚本可直接断言（scripts/p6-backend-badge-smoke.mjs）。
 */
export function resolveTopbarMode(input: {
  status: BrowserBackendStatus | null;
  running: boolean;
}): BrowserTopbarMode {
  const { status, running } = input;
  if (status === null) return { kind: "probing" };
  if (!status.installed) return { kind: "pill", installed: false, running };
  return {
    kind: "pill",
    installed: true,
    running,
    version: status.version ?? null,
    command: status.command ?? null,
  };
}

/** 胶囊里的运行态：运行中 → 执行中，否则 → 已就绪。 */
export function statusLabel(running: boolean): string {
  return running ? "执行中" : "已就绪";
}

/**
 * `agent:step` 事件到胶囊运行态的归约：只有 `status` 心跳是真源。
 *
 * `step` 是审计记录，可能在收尾的 `status(false)` 之后才送达（`runRawScript`
 * 先 finish 推 false，再 record 推 step）；把任何 step 当运行中会把已结束的
 * 任务永久点亮为「执行中」。step 事件保持原状态不变。
 */
export function applyAgentStepEvent(running: boolean, event: AgentStepEvent): boolean {
  return event.type === "status" ? event.running : running;
}
