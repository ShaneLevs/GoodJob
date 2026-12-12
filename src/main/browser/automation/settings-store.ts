import fs from "node:fs";

import type {
  BrowserAgentSettings,
  BrowserAgentSettingsDraft,
  BrowserGuardStatus,
} from "@shared/types";

import { ensureDir, writeJsonFile, type RootPaths } from "../../workspace/paths";
import {
  emptyGuardState,
  reviveGuardState,
  SubmitGuard,
  type GuardState,
} from "./guard";

/**
 * 浏览器自动化设置（P4）：`~/.goodjob/agent-browser.json`（0600），全局一份，不跟工作空间走。
 * 这里只有开关与限速参数，没有凭据；单站提交的每日记账也存这里——重启应用
 * 不重置「单站每日 ≤N 单」的口径（按本地日历日重置）。
 *
 * 投递护栏（P6-A）的规则、失败熔断与今日用量同住这个文件：它们跨重启生效
 * （BossHunter 的 platform_safety_state 同义），所以不能只放在内存里。
 *
 * 投递平台适配模板（browser-playbooks.md）是用户手编文件：首次用到时落一份
 * 带占位说明的默认模板，之后原样读。
 */

const VERSION = 2;

export const DEFAULT_DAILY_LIMIT_PER_SITE = 10;
export const DEFAULT_MIN_INTERVAL_SECONDS = 90;
const LIMIT_RANGE = { min: 1, max: 50 } as const;
const INTERVAL_RANGE = { min: 0, max: 3600 } as const;

/** 单站提交记账（旧字段，v1 文件升级时合并进 guard.usage）。 */
interface SiteUsage {
  date: string;
  count: number;
  lastAtMs: number | null;
}

interface StoredSettings {
  version: number;
  enabled: boolean;
  /** 自动通过所有需要审批的工具（浏览器动作 + 外发邮件）。 */
  autoApprove: boolean;
  /** 永久允许浏览器操作（外发邮件仍然审批）。审批卡片的「永久允许」按钮会打开它。 */
  autoApproveBrowser: boolean;
  submit: { dailyLimitPerSite: number; minIntervalSeconds: number };
  /** P6-A 护栏：规则 + 熔断 + 今日用量（v1 的 usage 迁进这里）。 */
  guard: GuardState;
}

/** 限速检查的结果：allowed=false 时 reason 直接给人看。 */
export interface RateCheck {
  allowed: boolean;
  /** 需要等待的毫秒数（allowed=true 且上次提交太近时 > 0）。 */
  waitMs: number;
  reason: string | null;
}

export class BrowserAgentSettingsStore {
  private readonly root: RootPaths;
  private doc: StoredSettings;
  /** 护栏逻辑（纯函数，时钟由调用方给）；状态与 doc.guard 是同一份引用。 */
  private readonly guard: SubmitGuard;

  constructor(root: RootPaths) {
    this.root = root;
    this.doc = this.read();
    this.guard = new SubmitGuard(this.doc.guard);
  }

  toPublic(): BrowserAgentSettings {
    return {
      enabled: this.doc.enabled,
      autoApprove: this.doc.autoApprove,
      autoApproveBrowser: this.doc.autoApproveBrowser,
      submit: {
        dailyLimitPerSite: this.doc.submit.dailyLimitPerSite,
        minIntervalSeconds: this.doc.submit.minIntervalSeconds,
      },
      playbooksPath: this.root.browserPlaybooks,
      guard: this.guard.status(Date.now(), null),
    };
  }

  /** 护栏的可提交性 / 用量（不带规则，给设置页刷新用）。 */
  guardStatus(nowMs: number, currentHost: string | null): BrowserGuardStatus {
    this.guard.prune(nowMs);
    return this.guard.status(nowMs, currentHost);
  }

  /** 唯一提交入口的检查（`controller.ts` 调用）：与 guard 同一份状态。 */
  checkSubmit(host: string, nowMs: number): ReturnType<SubmitGuard["checkSubmit"]> {
    this.guard.prune(nowMs);
    const decision = this.guard.checkSubmit(host, nowMs);
    this.syncGuard();
    return decision;
  }

  recordSubmit(host: string, nowMs: number): void {
    this.guard.recordSubmit(host, nowMs);
    this.syncGuard();
  }

  /** 附件上传的检查（与提交分开计数）：`controller.ts` 唯一入口调用。 */
  checkUpload(host: string, nowMs: number): ReturnType<SubmitGuard["checkUpload"]> {
    this.guard.prune(nowMs);
    const decision = this.guard.checkUpload(host, nowMs);
    this.syncGuard();
    return decision;
  }

  recordUpload(host: string, nowMs: number): void {
    this.guard.recordUpload(host, nowMs);
    this.syncGuard();
  }

  checkNavigate(host: string, nowMs: number): ReturnType<SubmitGuard["checkNavigate"]> {
    this.guard.prune(nowMs);
    const decision = this.guard.checkNavigate(host, nowMs);
    this.syncGuard();
    return decision;
  }

  recordNavigate(host: string, nowMs: number): void {
    this.guard.recordNavigate(host, nowMs);
    this.syncGuard();
  }

  recordGuardError(nowMs: number): { backoffMs: number; locked: boolean } {
    const outcome = this.guard.recordError(nowMs);
    this.syncGuard();
    return outcome;
  }

  recordGuardSuccess(): void {
    this.guard.recordSuccess();
    this.syncGuard();
  }

  /** 页面出现安全验证：冻结该站到今天结束（跨重启生效）。 */
  recordChallenge(host: string, nowMs: number): { untilMs: number } {
    const outcome = this.guard.recordChallenge(host, nowMs);
    this.syncGuard();
    return outcome;
  }

  /** 页面结构对不上：连续 3 次暂停该站的写动作（**不走**网络退避阶梯）。 */
  recordStructureError(host: string, nowMs: number): { count: number; blockedUntil: number | null } {
    const outcome = this.guard.recordStructureError(host, nowMs);
    this.syncGuard();
    return outcome;
  }

  /** 写动作成功：该站的结构连败清零（只有真清了才落盘——点击很频繁）。 */
  recordActionSuccess(host: string): void {
    if (this.guard.recordActionSuccess(host)) this.syncGuard();
  }

  /**
   * 写动作的看门（验证码冻结 / 风控锁 / 结构暂停）：`controller.ts` 调用。
   * 只读判定，不落盘：过期字段由下一次 record* 顺手写回。
   */
  checkAction(host: string, nowMs: number): { allowed: boolean; reason: string | null } {
    this.guard.prune(nowMs);
    return this.guard.checkAction(host, nowMs);
  }

  unlockGuard(): BrowserGuardStatus {
    this.guard.unlock();
    this.syncGuard();
    return this.guard.status(Date.now(), null);
  }

  /** 护栏状态变化后立即落盘：熔断锁跨重启生效的前提。 */
  private syncGuard(): void {
    this.doc.guard = this.guard.toState();
    this.persist();
  }

  isEnabled(): boolean {
    return this.doc.enabled;
  }

  /** 自动通过所有审批（设置页的「自动通过所有请求」）。 */
  isAutoApprove(): boolean {
    return this.doc.autoApprove;
  }

  /** 永久允许浏览器操作（审批卡片的「永久允许」/ 设置页的「永久允许浏览器操作」）。 */
  isAutoApproveBrowser(): boolean {
    return this.doc.autoApproveBrowser;
  }

  save(draft: BrowserAgentSettingsDraft): BrowserAgentSettings {
    if (draft.enabled !== undefined) this.doc.enabled = draft.enabled === true;
    if (draft.autoApprove !== undefined) this.doc.autoApprove = draft.autoApprove === true;
    if (draft.autoApproveBrowser !== undefined) {
      this.doc.autoApproveBrowser = draft.autoApproveBrowser === true;
    }
    if (draft.submit !== undefined) {
      if (draft.submit.dailyLimitPerSite !== undefined) {
        this.doc.submit.dailyLimitPerSite = clampInt(
          draft.submit.dailyLimitPerSite,
          LIMIT_RANGE,
          DEFAULT_DAILY_LIMIT_PER_SITE,
        );
      }
      if (draft.submit.minIntervalSeconds !== undefined) {
        this.doc.submit.minIntervalSeconds = clampInt(
          draft.submit.minIntervalSeconds,
          INTERVAL_RANGE,
          DEFAULT_MIN_INTERVAL_SECONDS,
        );
      }
    }
    if (draft.guard !== undefined) {
      // 时段非法时这里会抛错：调用方（IPC）把错误带回设置页，用户看得见。
      // 先改规则再同步引用——updateRules 会换成新的 state 对象。
      this.guard.updateRules(draft.guard);
      this.doc.guard = this.guard.toState();
      // 老字段（submit.*）与护栏规则要保持同一口径：设置页只编辑这一份。
      this.doc.submit.dailyLimitPerSite = this.guard.rules.dailyLimitPerSite;
      this.doc.submit.minIntervalSeconds = this.guard.rules.minIntervalSeconds;
    }
    this.persist();
    return this.toPublic();
  }

  /**
   * 提交前的限速检查（不记账）：规则见 `guard.ts`。
   *
   * 保留这个名字是给旧调用方（工具层）平滑过渡用的——**新代码一律走
   * `checkSubmit`**，由 controller 在执行入口统一检查。工具层不再自己判限速。
   */
  checkSubmitRate(host: string, nowMs: number): RateCheck {
    const decision = this.checkSubmit(host, nowMs);
    return { allowed: decision.allowed, waitMs: decision.waitMs, reason: decision.reason };
  }

  // ———————————— 平台适配模板（browser-playbooks.md） ————————————

  /** 首次调用时落一份默认模板，之后原样返回内容（用户可能已改过）。 */
  ensurePlaybooks(): string {
    try {
      const existing = fs.readFileSync(this.root.browserPlaybooks, "utf8");
      if (existing.trim() !== "") return existing;
    } catch {
      // 还没有文件，落默认模板。
    }
    fs.writeFileSync(this.root.browserPlaybooks, DEFAULT_PLAYBOOKS, { mode: 0o600 });
    return DEFAULT_PLAYBOOKS;
  }

  // ———————————————————— 内部 ————————————————————

  private read(): StoredSettings {
    const fallback: StoredSettings = {
      version: VERSION,
      enabled: true,
      autoApprove: false,
      autoApproveBrowser: false,
      submit: {
        dailyLimitPerSite: DEFAULT_DAILY_LIMIT_PER_SITE,
        minIntervalSeconds: DEFAULT_MIN_INTERVAL_SECONDS,
      },
      guard: emptyGuardState(),
    };
    try {
      const raw = JSON.parse(fs.readFileSync(this.root.agentBrowser, "utf8")) as Record<string, unknown>;
      const submit = (raw.submit ?? {}) as Record<string, unknown>;
      const guard = reviveGuardState(raw.guard);
      // v1 → v2：旧的 usage（{date,count,lastAtMs}）并进 guard.usage，跨版本不丢额度。
      if (raw.usage !== undefined && raw.guard === undefined) {
        const legacy = raw.usage as Record<string, Partial<SiteUsage>>;
        for (const [host, item] of Object.entries(legacy)) {
          if (item === undefined || typeof item !== "object") continue;
          if (typeof item.date !== "string" || item.date === "") continue;
          guard.usage[host] = {
            date: item.date,
            submissions: typeof item.count === "number" ? item.count : 0,
            navigations: 0,
            // 旧版没有上传计数：迁移过来一律从 0 起（不把历史提交算成上传）。
            uploads: 0,
            lastAtMs: typeof item.lastAtMs === "number" ? item.lastAtMs : null,
            recentSubmitMs: [],
            // 旧版没有验证码冻结 / 结构计数：迁移过来一律清零。
            challengedUntil: null,
            structureErrors: 0,
            structureBlockedUntil: null,
          };
        }
      }
      return {
        version: VERSION,
        // 首次启用是默认开的：没写过这个字段不等于「用户关掉了」。
        enabled: raw.enabled !== false,
        autoApprove: raw.autoApprove === true,
        autoApproveBrowser: raw.autoApproveBrowser === true,
        submit: {
          dailyLimitPerSite: clampInt(
            typeof submit.dailyLimitPerSite === "number" ? submit.dailyLimitPerSite : undefined,
            LIMIT_RANGE,
            DEFAULT_DAILY_LIMIT_PER_SITE,
          ),
          minIntervalSeconds: clampInt(
            typeof submit.minIntervalSeconds === "number" ? submit.minIntervalSeconds : undefined,
            INTERVAL_RANGE,
            DEFAULT_MIN_INTERVAL_SECONDS,
          ),
        },
        guard,
      };
    } catch {
      return fallback;
    }
  }

  private persist(): void {
    ensureDir(this.root.root);
    writeJsonFile(this.root.agentBrowser, this.doc);
  }
}

function clampInt(value: number | undefined, range: { min: number; max: number }, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/** 默认平台适配模板：只给结构与安全口径，具体站点选择器由用户按平台补。 */
const DEFAULT_PLAYBOOKS = `# 投递平台适配指令（模板）

> 这是给 Agent 看的平台适配说明，用户可以直接编辑本文件。Agent 在投递会话里
> 投递前会读取这里的内容；某个平台没写就按「通用规则」保守执行。

## 通用规则（对任何平台生效）

- 浏览器任务只在 EGO LITE 中执行；未安装 EGO LITE 时任务无法进行，先让用户安装。
- EGO LITE 用的是用户自己的浏览器资料：登录、扫码、验证码一律交回用户，不要尝试绕过。
- 只投递用户明确指定的岗位；搜索场景绝不点击投递 / 沟通 / 收藏这类改变平台状态的按钮。
- 搜岗位时偏好和站内筛选一起用：先读求职偏好，把城市 / 薪资 / 经验 / 学历 / 公司规模 / 行业 / 招聘者活跃度映射到平台自带的搜索筛选，再补关键词；站内筛不了的（排除词、外包、双休、最晚下班、劳动争议）留给抓取后的本地预筛。
- 表单里写不准的字段（期望薪资、到岗时间）宁可留空问用户，不要替用户编。
- 遇到验证码 / 扫码登录 / 人机校验：立即停下，把页面情况告诉用户，交回人工。
- 提交前必须先展示「将要提交的内容摘要」，经用户确认后再执行提交脚本。
- 脚本只做页面操作：不读本机其他文件、不发网络请求、不跑 shell；附件只从
  process.env.GOODJOB_UPLOADS_DIR 与 process.env.GOODJOB_EXPORTS_DIR 取。

## 平台：BOSS 直聘（示例占位，请按实际页面补充）

- 登录方式：手机验证码，Agent 不处理登录，交给用户登录后继续。
- 沟通话术入口：职位卡「立即沟通」→ 打开聊天窗（注意：这算主动触达，提交前必须确认）。
- 简历附件：支持 PDF（≤20MB，也可 DOC/DOCX/JPG/PNG）。路径：简历页「附件管理」右侧「+」→ 菜单选「上传简历」→ 弹窗里点「上传附件简历」→ 选文件 →「确定添加」。
  脚本步骤：waitForFileChooser() → 点「上传附件简历」→ chooser.setFiles(process.env.GOODJOB_EXPORTS_DIR + "/" + resume_pdf_export 返回的文件名)；上传成功后附件管理里会出现「文件名 · 大小 · 更新时间」。
- 发送附件：聊天窗工具栏「发简历」→ 选「附件简历」→ 先给用户看摘要再提交。按钮是禁用态（unable）时说明对方不接受附件或额度不足：停下告诉用户，不要换入口重试。

### 在线简历（简历面板「写入 BOSS 直聘」）

- 入口：登录后「我的简历」→「在线简历」，是一个分区表单（求职意向 / 基本信息 /
  教育经历 / 工作经历 / 项目经历 / 专业技能 / 自我评价），每个分区各自保存。
- 写法：先 snapshot 看清分区与已有内容，一次只改一个分区，写完就保存并确认成功。
- 主简历里没有的字段留空；期望薪资、到岗时间这类账号级偏好不要替用户填。
- 只改在线简历的分区字段：不改隐私设置与简历公开状态，不在这个流程里顺手上传附件（上传附件走上面「简历附件」那条），不做与简历无关的操作。

## 平台：猎聘（示例占位）

- （待补充）

## 平台：智联招聘（示例占位）

- （待补充）

## 平台：LinkedIn（示例占位）

- （待补充）
`;
