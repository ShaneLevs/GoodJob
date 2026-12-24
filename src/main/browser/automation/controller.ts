import type { BrowserBackendStatus } from "@shared/types";

import { EgoBrowserService, EgoLiteDetector, type EgoLiteInfo, type EgoRawResult } from "./ego";
import { classifyBrowserError, detectChallengeSignature, sleepWithAbort } from "./guard";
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
 * 下一句接着用；子 agent 结束走 `closeTaskSpace` 直接关闭；应用退出 / 删除工作空间 /
 * 超过 TTL 才真正关闭。停放状态住在复用的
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

  /** 当前安装版本的官方指南（脚本模式的用法说明）。 */
  async guide(): Promise<string> {
    const service = await this.pickService();
    return service.guide();
  }

  /** 原始脚本模式：不经过护栏与动作翻译，整段交给 EGO 的 Node 运行时。 */
  async runScript(input: {
    key: string;
    workspaceId: string;
    script: string;
    uploadDir?: string;
    purpose?: string;
    signal?: AbortSignal;
  }): Promise<EgoRawResult> {
    const service = await this.pickService();
    return service.runScript(input);
  }

  async execute(input: ExecuteInput): Promise<Record<string, unknown>> {
    await this.enforceGuard(input);
    const service = await this.pickService();
    let result: Record<string, unknown>;
    try {
      result = await service.execute(input);
    } catch (error) {
      throw this.reportFailure(input, error);
    }
    const host = this.currentHostFor(input.key);
    if (input.tool === "browser_submit") this.deps.settings.recordGuardSuccess();
    // 写动作成功 = 页面是好的：清掉该站的结构连败，别让旧计数继续卡它。
    if (isWriteAction(input.action) && host !== "") this.deps.settings.recordActionSuccess(host);
    return this.withChallenge(input, result);
  }

  /**
   * 失败分类与记账：同一句报错在不同类别下要有不同的后果。
   *
   * - 验证码 → 冻结该站到今天结束（风控前兆）；
   * - 结构失败 → 只累 structureErrors，连续 3 次暂停写动作 10 分钟，并在报错里
   *   说清「别再重试同一个动作」；**不进** 60/120/1800 的退避阶梯，也不写风控锁；
   * - 网络失败 → 只有提交才累计熔断（旧行为），其余动作原样抛出；
   * - 用户中止 / 判不出来 → 什么都不记。
   */
  private reportFailure(input: ExecuteInput, error: unknown): Error {
    const message = error instanceof Error ? error.message : String(error);
    const kind = classifyBrowserError(message);
    const host = this.currentHostFor(input.key);

    if (kind === "challenge") this.freezeSite(host);

    if (kind === "structure") {
      if (host === "") return error instanceof Error ? error : new Error(message);
      const outcome = this.deps.settings.recordStructureError(host, Date.now());
      if (outcome.blockedUntil === null) return error instanceof Error ? error : new Error(message);
      const until = new Date(outcome.blockedUntil).toLocaleString();
      return new Error(
        message +
          "\n\n[main] 这已经是「" +
          host +
          "」连续第 " +
          String(outcome.count) +
          " 次页面结构对不上（元素找不到 / ref 失效），该站的写动作已暂停到 " +
          until +
          "。这不是网络问题，重试同一个动作只会重复失败：先用 browser_read snapshot 看页面现在长什么样；" +
          "确认平台改版就把情况告诉用户，让他更新设置里的平台适配模板（browser-playbooks.md）。",
      );
    }

    // 只有「提交动作真的失败」才累计熔断：页面结构变化 / 标签没了不该锁账号。
    if (input.tool === "browser_submit" && (kind === "network" || kind === "other")) {
      this.deps.settings.recordGuardError(Date.now());
    }
    return error instanceof Error ? error : new Error(message);
  }

  /**
   * 页面落到安全验证（滑块 / 人机校验）就**把该站冻结到今天结束**，并把结论塞回
   * 工具结果：模型未必意识得到自己已经不在岗位列表上了。
   *
   * 检测放在动作之后而不是之前：验证页通常是执行完某个动作才出现的，而且
   * `snapshot` 的正文里就能读到「请拖动滑块」这类字样。
   */
  private withChallenge(input: ExecuteInput, result: Record<string, unknown>): Record<string, unknown> {
    const signature = detectChallengeSignature({
      url: typeof result.url === "string" ? result.url : "",
      title: typeof result.title === "string" ? result.title : "",
      text: challengeText(result),
    });
    if (signature === null) return result;
    // 冻结按「动作之后所在的站点」记：open 之后的结果 URL 才是真正碰到风控的那一站。
    const host =
      safeHost(typeof result.url === "string" ? result.url : "") || this.currentHostFor(input.key);
    const frozen = this.freezeSite(host);
    if (frozen === null) return result;
    return {
      ...result,
      challenge: {
        host,
        until: new Date(frozen.untilMs).toISOString(),
        reason: signature,
        hint:
          "这是安全验证页（滑块 / 人机校验），通常是风控前兆。已把该站冻结到今天结束：" +
          "之后的提交、上传与导航都会被拒。立即停下，让用户在 EGO LITE 窗口里人工完成验证，" +
          "今天不要再对该站做写操作，也不要重试刚才这个动作。",
      },
    };
  }

  /** 记一次验证码冻结；读不到 host 时返回 null（记不了就别乱记）。 */
  private freezeSite(host: string): { untilMs: number } | null {
    if (host === "") return null;
    return this.deps.settings.recordChallenge(host, Date.now());
  }

  endTask(key: string): void {
    this.ego?.service.endTask(key);
  }

  /** 关掉某个会话自己的任务空间（子 agent 任务结束用；不保留页面）。 */
  closeTaskSpace(key: string): void {
    this.ego?.service.closeTaskSpace(key);
  }

  abort(): void {
    this.ego?.service.abort();
  }

  /** 只中止某条会话的浏览器任务（子 agent 停止 / 单条对话中止）。 */
  abortForKey(key: string): void {
    this.ego?.service.abort(key);
  }

  cleanup(): void {
    // 收掉任务空间（退出 / 删除工作空间）。
    this.ego?.service.cleanup();
    this.ego = null;
  }

  /** 删除某个工作空间：只收掉它名下的浏览器任务（其他空间继续跑）。 */
  abortWorkspace(workspaceId: string): void {
    this.ego?.service.abortWorkspace(workspaceId);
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

    // 写动作（点击 / 填写 / 按键…）的看门：验证码冻结、风控锁、结构暂停都要拦，
    // 否则模型可以在验证页上继续点，或对着改版页面无限重试。
    if (isWriteAction(input.action)) {
      const host = this.currentHostFor(input.key);
      if (host !== "") {
        const decision = this.deps.settings.checkAction(host, Date.now());
        if (!decision.allowed) throw new Error(decision.reason ?? "该站点的页面动作已暂停。");
      }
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
 * 会改变平台状态或依赖页面结构的动作（不发起新文档）。
 *
 * snapshot / get / is / wait / scroll / tab 这些读动作不在此列：页面改版时它们
 * 照样能跑，拦下来只会让模型没法自己看情况。upload 有独立看门（checkUpload）。
 */
function isWriteAction(action: ExecuteInput["action"]): boolean {
  switch (action.kind) {
    case "click":
    case "dblclick":
    case "fill":
    case "type":
    case "press":
    case "hover":
    case "focus":
    case "check":
    case "uncheck":
    case "select":
    case "keyboard":
    case "mouse":
    case "find":
      return true;
    default:
      return false;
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

/** 从工具结果里取能证明「这是验证页」的正文（快照 / 读取结果）。 */
function challengeText(result: Record<string, unknown>): string {
  let text = "";
  for (const key of ["snapshot", "text", "value"]) {
    const value = result[key];
    if (typeof value === "string") text += `\n${value}`;
  }
  return text;
}
