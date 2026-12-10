import type { BrowserBackendStatus } from "@shared/types";

import { EgoBrowserService, EgoLiteDetector, type EgoLiteInfo } from "./ego";
import { sleepWithAbort } from "./guard";
import type { ExecuteInput } from "./actions";
import type { BrowserAgentSettingsStore } from "./settings-store";

export interface BrowserBackendDeps {
  detector: EgoLiteDetector;
  createEgo: (info: EgoLiteInfo) => EgoBrowserService;
  /** 护栏设置的唯一持有者：提交 / 导航的额度与熔断都在这里记账。 */
  settings: BrowserAgentSettingsStore;
}

/**
 * 浏览器任务入口 + **唯一的护栏执行点**（P6-A）。
 *
 * 执行路径只有一条：用户本机安装的 EGO LITE。旧的内嵌 WebContentsView +
 * agent-browser（CDP 附着到应用自己的窗口）已整体下线——招聘站点能识别那条
 * 连接并触发风控，未安装 EGO LITE 时任务直接失败并引导安装。
 *
 * 为什么护栏放在这一层而不是工具层：`browser_submit` 只是当前唯一的对外
 * 提交工具，以后加批投 / 招呼语 / 采集，都会从 `execute` 进来。limit 校验
 * 写在这里，新增入口默认被保护；写工具层则每个新入口都要记得补一次。
 *
 * 记账号的顺序：**先记账再执行**（接触即计数，失败也算一次提交尝试），
 * 执行结果只影响「连续失败熔断」。这样中途崩溃不会漏记。
 *
 * 任务空间的生命周期：一轮 run 结束（`endTask`）只是**停放**，页面留着给用户
 * 下一句接着用；应用退出 / 切工作区 / 超过 TTL 才真正关闭。停放状态住在复用的
 * `EgoBrowserService` 实例里，所以这里必须复用实例，不能每次任务新建一个。
 */
export class BrowserAutomationService {
  /**
   * 复用的 EGO 服务实例：它按会话 key 停放任务空间（每轮 run 结束不关页面，
   * 下一句接着用）。每次任务新建一个实例会把停放表一起丢掉，用户第二句就
   * 回到空白页。换过一次安装（升级 / 重装到别处）才新建，旧实例先清理。
   */
  private ego: { command: string; service: EgoBrowserService } | null = null;

  constructor(private readonly deps: BrowserBackendDeps) {}

  isEnabled(): boolean {
    return this.deps.settings.isEnabled();
  }

  currentHost(): string {
    return this.ego?.service.currentHost() ?? "";
  }

  /** 某条会话当前所在的站点（护栏按站限速用；多会话并存时不能取「最近那个」）。 */
  currentHostFor(key: string): string {
    return this.ego?.service.currentHostFor(key) ?? "";
  }

  status(): { running: boolean; key: string | null } {
    return this.ego?.service.status() ?? { running: false, key: null };
  }

  async execute(input: ExecuteInput): Promise<Record<string, unknown>> {
    await this.enforceGuard(input);
    const service = await this.pickService();
    let result: Record<string, unknown>;
    try {
      result = await service.execute(input);
    } catch (error) {
      // 只有「提交动作真的失败」才累计熔断：页面结构变化 / 标签没了不该锁账号。
      if (input.tool === "browser_submit") this.deps.settings.recordGuardError(Date.now());
      throw error;
    }
    if (input.tool === "browser_submit") this.deps.settings.recordGuardSuccess();
    return result;
  }

  endTask(key: string): void {
    this.ego?.service.endTask(key);
  }

  abort(): void {
    this.ego?.service.abort();
  }

  /** 只中止某条会话的浏览器任务（子 agent 停止 / 单条对话中止）。 */
  abortForKey(key: string): void {
    this.ego?.service.abort(key);
  }

  cleanup(): void {
    // 收掉任务空间（退出 / 换工作区）。
    this.ego?.service.cleanup();
    this.ego = null;
  }

  onWorkspaceSwitch(): void {
    // 停放的属于上一个工作区，换工作区后不再认领。
    this.ego?.service.onWorkspaceSwitch();
  }

  async backendStatus(force = false): Promise<BrowserBackendStatus> {
    return this.deps.detector.status(force);
  }

  /**
   * 护栏：提交走 checkSubmit（锁 / 退避 / 时段 / 额度 / 间隔），导航走
   * checkNavigate（访问预算）。读页面的其余动作（snapshot / get / 滚动）不记账——
   * 它们不产生新的页面请求。
   */
  private async enforceGuard(input: ExecuteInput): Promise<void> {
    // 上传附件（简历 PDF / 图片）走**独立**计数：它不是对 HR 发起投递，占掉
    // submissions 会让「今天还能投几个」失真。判定只看风控锁、连败退避与单站每日
    // 上传数；不套发送时段与最小间隔（上传不产生对外触达）。
    if (input.action.kind === "upload") {
      const host = this.currentHostFor(input.key);
      if (host === "") {
        throw new Error(
          "读不到当前页面的网址，无法按站记名额。先用 browser_read 打开目标页面，再上传附件。",
        );
      }
      const decision = this.deps.settings.checkUpload(host, Date.now());
      if (!decision.allowed) throw new Error(decision.reason ?? "已达每日上传上限，无法上传附件。");
      this.deps.settings.recordUpload(host, Date.now());
      return;
    }

    if (input.tool === "browser_submit") {
      const host = this.currentHostFor(input.key);
      if (host === "") {
        throw new Error(
          "读不到当前页面的网址，无法按站限速。先用 browser_read 打开并确认目标页面，再提交。",
        );
      }
      const decision = this.deps.settings.checkSubmit(host, Date.now());
      if (!decision.allowed) throw new Error(decision.reason ?? "已达提交限速，无法提交。");
      if (decision.waitMs > 0) await sleepWithAbort(decision.waitMs, input.signal);
      // 记账在看门之后、执行之前：无论成功与否都算一次接触。
      this.deps.settings.recordSubmit(host, Date.now());
      return;
    }

    if (!isNavigation(input.action)) return;
    const host = navigationHost(input, this.currentHostFor(input.key));
    if (host === "") return;
    const decision = this.deps.settings.checkNavigate(host, Date.now());
    if (!decision.allowed) throw new Error(decision.reason ?? "已达页面访问上限。");
    this.deps.settings.recordNavigate(host, Date.now());
  }

  private async pickService(): Promise<EgoBrowserService> {
    const info = await this.deps.detector.detect();
    if (!info.installed) {
      throw new Error(
        "没有检测到 EGO LITE，浏览器任务无法执行。请到设置 → 浏览器安装并重新检测。",
      );
    }
    return this.egoFor(info);
  }

  /**
   * 按安装路径复用 EGO 服务实例。路径没变就沿用（任务空间停放表跟着保留）；
   * 换过一次安装（升级 / 重装到别处）才新建，旧实例先清理。
   */
  private egoFor(info: EgoLiteInfo): EgoBrowserService {
    const command = info.command ?? "";
    if (this.ego !== null && this.ego.command === command) return this.ego.service;
    this.ego?.service.cleanup();
    const service = this.deps.createEgo(info);
    this.ego = { command, service };
    return service;
  }
}

/**
 * 会发起新文档请求的动作。snapshot / get / click / fill 等只作用于当前文档，
 * 不产生新页面，不占导航预算。
 */
function isNavigation(action: ExecuteInput["action"]): boolean {
  if (action.kind === "open" || action.kind === "reload") return true;
  if (action.kind === "back" || action.kind === "forward") return true;
  return action.kind === "tab" && action.op === "new" && action.url !== undefined;
}

/**
 * 导航目标站：open 与 tab new 用动作里的 URL（还没导航过去，当前锁定的标签
 * 仍是旧站）；back / forward / reload 用当前标签的 host。
 */
function navigationHost(input: ExecuteInput, currentHost: string): string {
  const action = input.action;
  if (action.kind === "open") return safeHost(action.url);
  if (action.kind === "tab" && action.op === "new" && action.url !== undefined) {
    return safeHost(action.url);
  }
  return currentHost;
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
