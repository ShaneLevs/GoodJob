import type {
  BrowserGuardRules,
  BrowserGuardSiteUsage,
  BrowserGuardStatus,
} from "@shared/types";

/**
 * 投递护栏（P6-A）：发送时段、单站额度、导航预算、失败熔断与随机节奏。
 *
 * 为什么单独一层：限速原来写 `agent/tools/shared.ts` 的 browser_submit 里，
 * 只有模型工具会走它——任何新入口（批投、招呼语、采集）都会绕过。现在唯一
 * 的检查点是 `controller.ts` 的 execute，工具层只负责「展示摘要」与在场判定。
 *
 * 本模块保持纯净（只依赖 @shared/types），时钟与随机数都从外面注入，便于冒烟。
 *
 * 规则值参考 BossHunter 的 throttle / sender 口径（高斯间隔、5% 犹豫、突发
 * 惩罚、60/120/1800 退避、10 分钟风控锁），按本项目的实体重新实现。
 *
 * 另外一层是**安全验证当日冻结**：页面出现滑块 / 人机校验时，该站当天剩下的提交、
 * 上传与导航全部拒绝（`recordChallenge`）。口径借自 ghost-job 的防封指南——验证
 * 出现本身就是风控前兆，继续点只会更近一步。
 */

export const DEFAULT_GUARD_RULES: BrowserGuardRules = {
  windowEnabled: false,
  sendWindows: ["09:00-21:00"],
  minIntervalSeconds: 90,
  dailyLimitPerSite: 10,
  navigateDailyLimit: 400,
};

const LIMIT_RANGE = { min: 1, max: 50 } as const;
const INTERVAL_RANGE = { min: 0, max: 3600 } as const;
const NAVIGATE_RANGE = { min: 0, max: 5000 } as const;

/** 退避阶梯（秒）：第 1/2/3 次连续失败。与 BossHunter 的 ProgressiveBackoff 一致。 */
const BACKOFF_SECONDS = [60, 120, 1800] as const;
/** 连续失败达到这个次数就写风控锁。 */
const LOCK_AFTER_ERRORS = 3;
const LOCK_MINUTES = 10;
/** 连续几次「页面结构对不上」就暂停该站的写动作（ghost-job 的口径：连续 3 张卡片点不开就收）。 */
const STRUCTURE_AFTER_ERRORS = 3;
/** 结构暂停时长（分钟）：够用户看一眼页面 / 改 playbook，也不至于卡死一整天。 */
const STRUCTURE_BLOCK_MINUTES = 10;
/** 突发判定窗口：最近 12 次提交里 45s 内 ≥6 次 / 15s 内 ≥3 次。 */
const BURST_WINDOW_MS = 45_000;
const BURST_WINDOW_SHORT_MS = 15_000;
const BURST_RECENT_MAX = 12;

/** 单站用量（`agent-browser.json` 的 usage[host]）；按本地日历日重置。 */
export interface GuardSiteUsage {
  date: string;
  submissions: number;
  navigations: number;
  /** 附件上传次数：独立计数，**不占** submissions 的每日额度。 */
  uploads: number;
  lastAtMs: number | null;
  /** 最近若干次提交时刻（突发惩罚用，最多 BURST_RECENT_MAX 条）。 */
  recentSubmitMs: number[];
  /**
   * 安全验证冻结的到期时刻（本地当天 24:00）；null = 未冻结。
   *
   * 挂在按日重置的用量行上：跨日时 `usageFor` 换一条新记录，冻结自动失效，
   * 不需要单独的清理路径。
   */
  challengedUntil: number | null;
  /**
   * 连续「页面结构对不上」的次数（元素找不到 / ref 失效 / 选择器不匹配）。
   *
   * 和 `safety.consecutiveErrors` 分开记：结构失败不是站点在限速，拿它去走
   * 60/120/1800 的退避阶梯只会对着改版页面反复重试，白送访问量。
   */
  structureErrors: number;
  /** 结构连败触发的写动作暂停到期时刻；null = 没暂停。 */
  structureBlockedUntil: number | null;
}

/** 熔断 / 退避状态；跨重启保留（BossHunter 的 platform_safety_state 同义）。 */
export interface GuardSafetyState {
  /** 风控锁到期时刻；null = 未锁。 */
  lockedUntil: number | null;
  lockedReason: string | null;
  /** 连续失败次数；成功一次即清零。 */
  consecutiveErrors: number;
  /** 退避期内不允许提交的截止时刻；null = 无退避。 */
  blockedUntil: number | null;
}

export interface GuardState {
  rules: BrowserGuardRules;
  safety: GuardSafetyState;
  usage: Record<string, GuardSiteUsage>;
}

/** checkSubmit 的判定结果；reason 直接给人看。 */
export interface GuardDecision {
  allowed: boolean;
  /** 允许提交时仍需等待的毫秒数（间隔 / 抖动 / 突发惩罚）。 */
  waitMs: number;
  reason: string | null;
  /** 今日已提交次数（含本次之前的所有尝试）。 */
  todayCount: number;
  /** 今日剩余可提交次数。 */
  remaining: number;
}

export function emptyGuardState(): GuardState {
  return {
    rules: { ...DEFAULT_GUARD_RULES },
    safety: { lockedUntil: null, lockedReason: null, consecutiveErrors: 0, blockedUntil: null },
    usage: {},
  };
}

// ———————————————————— 时段解析 ————————————————————

const WINDOW_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

interface ParsedWindow {
  start: number;
  end: number;
}

/**
 * 解析一条 `HH:MM-HH:MM`。不合法直接抛错——这里失败必须显式，不能静默退化成
 * 「全天可投」：安全配置写坏了要让人看见。
 */
export function parseSendWindow(text: string): ParsedWindow {
  const match = WINDOW_RE.exec(text.trim());
  if (match === null) {
    throw new Error(`发送时段格式不对：「${text}」。应写成 HH:MM-HH:MM，例如 09:00-21:00。`);
  }
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if (end <= start) {
    throw new Error(`发送时段不能跨午夜，也不能起止相同：「${text}」。`);
  }
  return { start, end };
}

/** 校验一组时段：格式、顺序、互不重叠（允许首尾相接）。返回规范化后的写法。 */
export function normalizeSendWindows(windows: string[]): string[] {
  const parsed = windows
    .map((text) => ({ text: text.trim(), ...parseSendWindow(text) }))
    .sort((a, b) => a.start - b.start);
  for (let index = 1; index < parsed.length; index += 1) {
    if (parsed[index]!.start < parsed[index - 1]!.end) {
      throw new Error(`发送时段重叠：「${parsed[index - 1]!.text}」与「${parsed[index]!.text}」。`);
    }
  }
  return parsed.map((item) => item.text);
}

/** 当前时刻是否落在任一时段内（半开区间 [start, end)）。 */
export function isWithinWindows(windows: string[], nowMs: number): boolean {
  const date = new Date(nowMs);
  const minutes = date.getHours() * 60 + date.getMinutes();
  return windows.some((text) => {
    const window = parseSendWindow(text);
    return minutes >= window.start && minutes < window.end;
  });
}

// ———————————————————— 规则归一 ————————————————————

/**
 * 合并用户 draft 与现有规则：数值夹紧、时段严格校验。
 * 时段非法时抛错（保存被拒），而不是保留旧值——用户得知道这次没存上。
 */
export function normalizeGuardRules(
  draft: Partial<BrowserGuardRules> | undefined,
  base: BrowserGuardRules,
): BrowserGuardRules {
  const next: BrowserGuardRules = { ...base };
  if (draft === undefined) return next;
  if (draft.windowEnabled !== undefined) next.windowEnabled = draft.windowEnabled === true;
  if (draft.sendWindows !== undefined) {
    if (draft.sendWindows.length === 0) {
      throw new Error("至少要有一个发送时段；不需要限制时间就关掉「发送时段」。");
    }
    next.sendWindows = normalizeSendWindows(draft.sendWindows);
  }
  if (draft.minIntervalSeconds !== undefined) {
    next.minIntervalSeconds = clampInt(
      draft.minIntervalSeconds,
      INTERVAL_RANGE,
      DEFAULT_GUARD_RULES.minIntervalSeconds,
    );
  }
  if (draft.dailyLimitPerSite !== undefined) {
    next.dailyLimitPerSite = clampInt(
      draft.dailyLimitPerSite,
      LIMIT_RANGE,
      DEFAULT_GUARD_RULES.dailyLimitPerSite,
    );
  }
  if (draft.navigateDailyLimit !== undefined) {
    next.navigateDailyLimit = clampInt(
      draft.navigateDailyLimit,
      NAVIGATE_RANGE,
      DEFAULT_GUARD_RULES.navigateDailyLimit,
    );
  }
  return next;
}

/** 从磁盘读到的规则：时段坏了就回退默认并保留其余字段（不让旧文件把应用弄崩）。 */
export function reviveGuardRules(raw: unknown): BrowserGuardRules {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_GUARD_RULES };
  const record = raw as Record<string, unknown>;
  let windows = DEFAULT_GUARD_RULES.sendWindows;
  if (Array.isArray(record.sendWindows)) {
    const texts = record.sendWindows.filter((item): item is string => typeof item === "string");
    if (texts.length > 0) {
      try {
        windows = normalizeSendWindows(texts);
      } catch {
        windows = DEFAULT_GUARD_RULES.sendWindows;
      }
    }
  }
  return {
    windowEnabled: record.windowEnabled === true,
    sendWindows: windows,
    minIntervalSeconds: clampInt(
      typeof record.minIntervalSeconds === "number" ? record.minIntervalSeconds : undefined,
      INTERVAL_RANGE,
      DEFAULT_GUARD_RULES.minIntervalSeconds,
    ),
    dailyLimitPerSite: clampInt(
      typeof record.dailyLimitPerSite === "number" ? record.dailyLimitPerSite : undefined,
      LIMIT_RANGE,
      DEFAULT_GUARD_RULES.dailyLimitPerSite,
    ),
    navigateDailyLimit: clampInt(
      typeof record.navigateDailyLimit === "number" ? record.navigateDailyLimit : undefined,
      NAVIGATE_RANGE,
      DEFAULT_GUARD_RULES.navigateDailyLimit,
    ),
  };
}

// ———————————————————— 护栏本体 ————————————————————

export class SubmitGuard {
  constructor(
    private state: GuardState,
    /** 注入随机数便于冒烟；生产用 Math.random。 */
    private readonly random: () => number = Math.random,
  ) {}

  get rules(): BrowserGuardRules {
    return this.state.rules;
  }

  toState(): GuardState {
    return this.state;
  }

  /** 改规则：时段非法时抛错（调用方据此拒绝保存）。 */
  updateRules(draft: Partial<BrowserGuardRules> | undefined): BrowserGuardRules {
    const next = normalizeGuardRules(draft, this.state.rules);
    this.state = { ...this.state, rules: next };
    return next;
  }

  /** 公开投影：规则 + 当前可提交性 + 今日用量。 */
  status(nowMs: number, currentHost: string | null): BrowserGuardStatus {
    const lock =
      this.state.safety.lockedUntil !== null && this.state.safety.lockedUntil > nowMs
        ? {
            until: new Date(this.state.safety.lockedUntil).toISOString(),
            reason: this.state.safety.lockedReason ?? "连续失败触发了风控锁。",
          }
        : null;
    const today = Object.entries(this.state.usage)
      .map(([host, usage]) => this.publicUsage(host, usage, nowMs))
      .filter((usage): usage is BrowserGuardSiteUsage => usage !== null)
      .sort((a, b) => b.submissions - a.submissions || b.navigations - a.navigations);
    return {
      rules: this.state.rules,
      windowOpen: this.windowOpen(nowMs),
      lock,
      consecutiveErrors: this.state.safety.consecutiveErrors,
      today,
      currentHost,
    };
  }

  /**
   * 提交前的完整判定，顺序：风控锁 → 退避 → 发送时段 → 日额度 → 最小间隔。
   * 前四项是硬拒绝；只有间隔会返回 waitMs（调用方睡完再提交）。
   */
  checkSubmit(host: string, nowMs: number): GuardDecision {
    const usage = this.usageFor(host, nowMs);
    const rules = this.state.rules;
    const remaining = Math.max(0, rules.dailyLimitPerSite - usage.submissions);

    const lock = this.activeLock(nowMs);
    if (lock !== null) {
      return {
        allowed: false,
        waitMs: 0,
        reason: `浏览器自动化已锁定：${lock.reason}。解锁时间 ${new Date(lock.untilMs).toLocaleString()}；确需提前解除，请到设置 → 浏览器点「解除锁定」。`,
        todayCount: usage.submissions,
        remaining,
      };
    }
    const challengeUntil = this.activeChallenge(usage, nowMs);
    if (challengeUntil > 0) {
      return {
        allowed: false,
        waitMs: 0,
        reason: this.challengeReason(host, challengeUntil),
        todayCount: usage.submissions,
        remaining,
      };
    }
    const structureUntil = this.structureBlock(usage, nowMs);
    if (structureUntil > 0) {
      return {
        allowed: false,
        waitMs: 0,
        reason: this.structureReason(host, structureUntil),
        todayCount: usage.submissions,
        remaining,
      };
    }
    const blockedUntil = this.state.safety.blockedUntil;
    if (blockedUntil !== null && blockedUntil > nowMs) {
      const seconds = Math.ceil((blockedUntil - nowMs) / 1000);
      return {
        allowed: false,
        waitMs: 0,
        reason: `连续失败后的退避还没结束（还需 ${seconds} 秒）。先确认页面状态，不要继续提交。`,
        todayCount: usage.submissions,
        remaining,
      };
    }
    if (!this.windowOpen(nowMs)) {
      return {
        allowed: false,
        waitMs: 0,
        reason: `当前不在发送时段（${rules.sendWindows.join(" / ")}）。等时段内再投，或到设置 → 浏览器里调整。`,
        todayCount: usage.submissions,
        remaining,
      };
    }
    if (usage.submissions >= rules.dailyLimitPerSite) {
      return {
        allowed: false,
        waitMs: 0,
        reason: `「${host}」今天的提交已达上限（${usage.submissions}/${rules.dailyLimitPerSite}）。明天再试，或者到设置 → 浏览器里降低该站的提交频率。`,
        todayCount: usage.submissions,
        remaining: 0,
      };
    }
    return {
      allowed: true,
      waitMs: this.nextGapMs(usage, nowMs),
      reason: null,
      todayCount: usage.submissions,
      remaining,
    };
  }

  /** 记一次提交（成功与否都算对平台的接触）。 */
  recordSubmit(host: string, nowMs: number): void {
    const usage = this.usageFor(host, nowMs);
    usage.submissions += 1;
    usage.lastAtMs = nowMs;
    usage.recentSubmitMs = [...usage.recentSubmitMs, nowMs].slice(-BURST_RECENT_MAX);
  }

  /**
   * 上传附件前的判定：风控锁 → 退避 → 单站每日上传数。
   *
   * 与提交**分开计数**：传附件不是对 HR 发起投递，占掉 submissions 会让「今天还能投
   * 几个」失真。也不套发送时段与最小间隔——它不产生对外触达，只动自己账号里的材料。
   * 仍然受锁与退避约束：熔断期间本来就不该再去碰平台。
   */
  checkUpload(host: string, nowMs: number): GuardDecision {
    const usage = this.usageFor(host, nowMs);
    const rules = this.state.rules;
    const remaining = Math.max(0, rules.dailyLimitPerSite - usage.uploads);

    const lock = this.activeLock(nowMs);
    if (lock !== null) {
      return {
        allowed: false,
        waitMs: 0,
        reason: `浏览器自动化已锁定：${lock.reason}。解锁时间 ${new Date(lock.untilMs).toLocaleString()}；确需提前解除，请到设置 → 浏览器点「解除锁定」。`,
        todayCount: usage.uploads,
        remaining,
      };
    }
    const challengeUntil = this.activeChallenge(usage, nowMs);
    if (challengeUntil > 0) {
      return {
        allowed: false,
        waitMs: 0,
        reason: this.challengeReason(host, challengeUntil),
        todayCount: usage.uploads,
        remaining,
      };
    }
    const structureUntil = this.structureBlock(usage, nowMs);
    if (structureUntil > 0) {
      return {
        allowed: false,
        waitMs: 0,
        reason: this.structureReason(host, structureUntil),
        todayCount: usage.uploads,
        remaining,
      };
    }
    const blockedUntil = this.state.safety.blockedUntil;
    if (blockedUntil !== null && blockedUntil > nowMs) {
      const seconds = Math.ceil((blockedUntil - nowMs) / 1000);
      return {
        allowed: false,
        waitMs: 0,
        reason: `连续失败后的退避还没结束（还需 ${seconds} 秒）。先确认页面状态，不要继续操作。`,
        todayCount: usage.uploads,
        remaining,
      };
    }
    if (usage.uploads >= rules.dailyLimitPerSite) {
      return {
        allowed: false,
        waitMs: 0,
        reason: `「${host}」今天上传附件已达上限（${usage.uploads}/${rules.dailyLimitPerSite}）。今天多半不需要再传了；确实还要传，请到设置 → 浏览器里调高上限。`,
        todayCount: usage.uploads,
        remaining: 0,
      };
    }
    return { allowed: true, waitMs: 0, reason: null, todayCount: usage.uploads, remaining };
  }

  /** 记一次附件上传（成功与否都算碰了一次平台）。 */
  recordUpload(host: string, nowMs: number): void {
    const usage = this.usageFor(host, nowMs);
    usage.uploads += 1;
  }

  /** 导航预算：0 = 不限制。80% 时 allowed 但仍返回提醒。 */
  checkNavigate(host: string, nowMs: number): { allowed: boolean; reason: string | null; warning: string | null } {
    const rules = this.state.rules;
    const lock = this.activeLock(nowMs);
    if (lock !== null) {
      return {
        allowed: false,
        reason: `浏览器自动化已锁定：${lock.reason}。`,
        warning: null,
      };
    }
    const usage = this.usageFor(host, nowMs);
    // 验证码冻结优先于「导航不限制」：被冻结的站点连翻页都不该再碰。
    const challengeUntil = this.activeChallenge(usage, nowMs);
    if (challengeUntil > 0) {
      return { allowed: false, reason: this.challengeReason(host, challengeUntil), warning: null };
    }
    if (rules.navigateDailyLimit === 0) return { allowed: true, reason: null, warning: null };
    if (usage.navigations >= rules.navigateDailyLimit) {
      return {
        allowed: false,
        reason: `「${host}」今天的页面访问已达上限（${usage.navigations}/${rules.navigateDailyLimit}）。换个站或明天再继续，不要靠反复刷新绕过。`,
        warning: null,
      };
    }
    const used = usage.navigations + 1;
    const warning =
      used >= Math.ceil(rules.navigateDailyLimit * 0.8)
        ? `「${host}」今天的页面访问已用到 ${used}/${rules.navigateDailyLimit}，接近上限。`
        : null;
    return { allowed: true, reason: null, warning };
  }

  recordNavigate(host: string, nowMs: number): void {
    const usage = this.usageFor(host, nowMs);
    usage.navigations += 1;
  }

  /**
   * 记一次提交失败：返回建议的退避毫秒数；连续 3 次写 10 分钟风控锁。
   * 页面坏掉与账号被盯上要分开——调用方只在「提交本身失败」时记这个，
   * 页面结构变化这类不该锁账号。
   */
  recordError(nowMs: number): { backoffMs: number; locked: boolean } {
    const errors = this.state.safety.consecutiveErrors + 1;
    const backoffSeconds = BACKOFF_SECONDS[Math.min(errors, BACKOFF_SECONDS.length) - 1]!;
    const locked = errors >= LOCK_AFTER_ERRORS;
    this.state = {
      ...this.state,
      safety: {
        ...this.state.safety,
        consecutiveErrors: errors,
        blockedUntil: locked ? null : nowMs + backoffSeconds * 1000,
        lockedUntil: locked ? nowMs + LOCK_MINUTES * 60_000 : this.state.safety.lockedUntil,
        lockedReason: locked ? `连续 ${errors} 次提交失败` : this.state.safety.lockedReason,
      },
    };
    return { backoffMs: locked ? 0 : backoffSeconds * 1000, locked };
  }

  recordSuccess(): void {
    if (this.state.safety.consecutiveErrors === 0 && this.state.safety.blockedUntil === null) return;
    this.state = {
      ...this.state,
      safety: { ...this.state.safety, consecutiveErrors: 0, blockedUntil: null },
    };
  }

  /**
   * 记一次「页面出现安全验证」：把该站冻结到**本地当天结束**（跨重启生效）。
   *
   * 滑块 / 点选 / 人机校验往往是封号的前兆（ghost-job 的防封指南与 BossHunter 的
   * 口径一致）：继续点只会把账号推得更近。冻结写在 `usage[host].challengedUntil`
   * 上，跟着按日重置的用量记录一起在第二天消失，没有额外的清理路径。
   *
   * 不自动累计 consecutiveErrors：这不是「提交失败」，而是账号层信号，两者混在
   * 一起会让「第 3 次失败写 10 分钟锁」这条口径失真。
   */
  recordChallenge(host: string, nowMs: number): { untilMs: number } {
    const usage = this.usageFor(host, nowMs);
    const untilMs = endOfLocalDay(nowMs);
    usage.challengedUntil = untilMs;
    return { untilMs };
  }

  /**
   * 记一次「页面结构对不上」：连续 3 次就把该站的写动作暂停 10 分钟。
   *
   * 和 `recordError` 的区别是**不碰 `safety`**：不改连败计数、不写 10 分钟风控锁、
   * 不进退避阶梯。招聘站改版是常态，这时候应该让人去看一眼页面 / 更新
   * `browser-playbooks.md`，而不是变慢重试。返回 count 与到期时刻给调用方拼提示。
   */
  recordStructureError(host: string, nowMs: number): { count: number; blockedUntil: number | null } {
    const usage = this.usageFor(host, nowMs);
    const count = usage.structureErrors + 1;
    const blocked = count >= STRUCTURE_AFTER_ERRORS;
    usage.structureErrors = Math.min(count, STRUCTURE_AFTER_ERRORS);
    if (blocked) usage.structureBlockedUntil = nowMs + STRUCTURE_BLOCK_MINUTES * 60_000;
    return { count: usage.structureErrors, blockedUntil: blocked ? usage.structureBlockedUntil : null };
  }

  /**
   * 写动作成功一次就把结构连败清零（页面确实是好的，别用旧计数继续卡它）。
   * 返回是否真的改了状态——调用方据此决定要不要落盘（点击很频繁，别每次都写文件）。
   */
  recordActionSuccess(host: string): boolean {
    const usage = this.state.usage[host];
    if (usage === undefined) return false;
    if (usage.structureErrors === 0 && usage.structureBlockedUntil === null) return false;
    usage.structureErrors = 0;
    usage.structureBlockedUntil = null;
    return true;
  }

  /**
   * 写动作（点击 / 填写 / 提交前的页面操作）的看门：验证码冻结 → 风控锁 → 结构暂停。
   *
   * 提交有自己的 `checkSubmit`（多了时段 / 额度 / 间隔），但结构暂停与验证码冻结
   * 这两条它也要受约束，所以判定逻辑拆在这里复用。
   */
  checkAction(host: string, nowMs: number): { allowed: boolean; reason: string | null } {
    const usage = this.usageFor(host, nowMs);
    const challengeUntil = this.activeChallenge(usage, nowMs);
    if (challengeUntil > 0) return { allowed: false, reason: this.challengeReason(host, challengeUntil) };
    const lock = this.activeLock(nowMs);
    if (lock !== null) return { allowed: false, reason: `浏览器自动化已锁定：${lock.reason}。` };
    const structureUntil = this.structureBlock(usage, nowMs);
    if (structureUntil > 0) return { allowed: false, reason: this.structureReason(host, structureUntil) };
    return { allowed: true, reason: null };
  }

  /** 该站当前是否被验证码冻结；返回到期时刻（0 = 没冻结）。 */
  private activeChallenge(usage: GuardSiteUsage, nowMs: number): number {
    const untilMs = usage.challengedUntil;
    return untilMs !== null && untilMs > nowMs ? untilMs : 0;
  }

  /** 该站当前是否被结构连败暂停；返回到期时刻（0 = 没暂停）。 */
  private structureBlock(usage: GuardSiteUsage, nowMs: number): number {
    const untilMs = usage.structureBlockedUntil;
    return untilMs !== null && untilMs > nowMs ? untilMs : 0;
  }

  /** 结构暂停的原因：明确说「别再重试同一个动作」，给出两条真正能推进的路。 */
  private structureReason(host: string, untilMs: number): string {
    return `「${host}」连续 ${STRUCTURE_AFTER_ERRORS} 次页面结构对不上（元素找不到 / ref 失效），写动作已暂停到 ${new Date(untilMs).toLocaleString()}。这不是网络问题，重试同一个动作只会重复失败：先用 browser_read snapshot 看页面现在长什么样，确认平台改版就告诉用户去更新设置里的平台适配模板；确需立即继续，可到设置 → 浏览器点「解除锁定」。`;
  }

  /** 冻结拒绝时给模型/设置页看的原因：说清「为什么停」和「怎么恢复」。 */
  private challengeReason(host: string, untilMs: number): string {
    return `「${host}」今天弹出过安全验证（滑块 / 人机校验），已当日冻结到 ${new Date(untilMs).toLocaleString()}：该站的提交、上传与导航都会被拒。这是风控前兆，今天不要再重试；请让用户在 EGO LITE 窗口里人工完成验证。确认已经处理完，可到设置 → 浏览器点「解除今日冻结」提前恢复。`;
  }

  lock(reason: string, untilMs: number): void {
    this.state = {
      ...this.state,
      safety: { ...this.state.safety, lockedUntil: untilMs, lockedReason: reason, blockedUntil: null },
    };
  }

  /** 解除熔断锁、退避与今日的验证码冻结（设置页的「解除锁定 / 解除今日冻结」）。 */
  unlock(): void {
    for (const usage of Object.values(this.state.usage)) {
      usage.challengedUntil = null;
      usage.structureErrors = 0;
      usage.structureBlockedUntil = null;
    }
    this.state = {
      ...this.state,
      safety: {
        ...this.state.safety,
        lockedUntil: null,
        lockedReason: null,
        blockedUntil: null,
        consecutiveErrors: 0,
      },
    };
  }

  /** 切工作区 / 跨天时清掉过期状态（用量按日期惰性重置，不必主动清）。 */
  prune(nowMs: number): void {
    for (const usage of Object.values(this.state.usage)) {
      if (usage.challengedUntil !== null && usage.challengedUntil <= nowMs) usage.challengedUntil = null;
      if (usage.structureBlockedUntil !== null && usage.structureBlockedUntil <= nowMs) {
        // 暂停到期就一起把计数清零：下一个失败重新从 1 数起。
        usage.structureBlockedUntil = null;
        usage.structureErrors = 0;
      }
    }
    const { lockedUntil, blockedUntil } = this.state.safety;
    const lockExpired = lockedUntil !== null && lockedUntil <= nowMs;
    const blockExpired = blockedUntil !== null && blockedUntil <= nowMs;
    if (!lockExpired && !blockExpired) return;
    this.state = {
      ...this.state,
      safety: {
        ...this.state.safety,
        lockedUntil: lockExpired ? null : lockedUntil,
        lockedReason: lockExpired ? null : this.state.safety.lockedReason,
        blockedUntil: blockExpired ? null : blockedUntil,
        consecutiveErrors: lockExpired ? 0 : this.state.safety.consecutiveErrors,
      },
    };
  }

  // ———————————————————— 内部 ————————————————————

  private windowOpen(nowMs: number): boolean {
    if (!this.state.rules.windowEnabled) return true;
    const windows = this.state.rules.sendWindows;
    if (windows.length === 0) return true;
    return isWithinWindows(windows, nowMs);
  }

  private activeLock(nowMs: number): { untilMs: number; reason: string } | null {
    const untilMs = this.state.safety.lockedUntil;
    if (untilMs === null || untilMs <= nowMs) return null;
    return { untilMs, reason: this.state.safety.lockedReason ?? "连续失败触发了风控锁。" };
  }

  /**
   * 下一次提交前应等待的时长：高斯间隔（μ = 配置间隔，σ = μ/4）+ 5% 犹豫
   * + 突发惩罚，再减掉「距上次提交已经过去的时间」。
   */
  private nextGapMs(usage: GuardSiteUsage, nowMs: number): number {
    const intervalMs = this.state.rules.minIntervalSeconds * 1000;
    let gap = intervalMs === 0 ? 0 : gaussian(this.random, intervalMs, intervalMs / 4);
    if (this.random() < 0.05) gap += 2000 + this.random() * 3000;
    gap += this.burstPenalty(usage, nowMs);
    const elapsed = usage.lastAtMs === null ? Number.POSITIVE_INFINITY : nowMs - usage.lastAtMs;
    return Math.max(0, Math.round(gap - elapsed));
  }

  private burstPenalty(usage: GuardSiteUsage, nowMs: number): number {
    const recent = usage.recentSubmitMs;
    if (recent.length === 0) return 0;
    const in45 = recent.filter((at) => nowMs - at <= BURST_WINDOW_MS).length;
    const in15 = recent.filter((at) => nowMs - at <= BURST_WINDOW_SHORT_MS).length;
    if (in45 >= 6) return 4000 + this.random() * 3000;
    if (in15 >= 3) return 1200 + this.random() * 1600;
    return 0;
  }

  /** 取某站今日用量；跨日惰性重置（本地日历日）。 */
  private usageFor(host: string, nowMs: number): GuardSiteUsage {
    const today = localDate(nowMs);
    const existing = this.state.usage[host];
    if (existing === undefined || existing.date !== today) {
      const fresh: GuardSiteUsage = {
        date: today,
        submissions: 0,
        navigations: 0,
        uploads: 0,
        lastAtMs: null,
        recentSubmitMs: [],
        challengedUntil: null,
        structureErrors: 0,
        structureBlockedUntil: null,
      };
      this.state.usage[host] = fresh;
      return fresh;
    }
    return existing;
  }

  private publicUsage(host: string, usage: GuardSiteUsage, nowMs: number): BrowserGuardSiteUsage | null {
    if (usage.date !== localDate(nowMs)) return null;
    const challenged = usage.challengedUntil !== null && usage.challengedUntil > nowMs;
    // 零用量但被冻结的站也要露面：设置页得能提示「今天这里弹过验证」。
    if (
      usage.submissions === 0 &&
      usage.navigations === 0 &&
      usage.uploads === 0 &&
      !challenged
    ) {
      return null;
    }
    return {
      host,
      submissions: usage.submissions,
      navigations: usage.navigations,
      uploads: usage.uploads,
      lastSubmitAt: usage.lastAtMs === null ? null : new Date(usage.lastAtMs).toISOString(),
      challengedUntil: challenged ? new Date(usage.challengedUntil as number).toISOString() : null,
    };
  }
}

/** 从磁盘恢复：字段缺失 / 类型不对一律回退默认（坏文件不能让应用起不来）。 */
export function reviveGuardState(raw: unknown): GuardState {
  const base = emptyGuardState();
  if (typeof raw !== "object" || raw === null) return base;
  const record = raw as Record<string, unknown>;
  const safety =
    typeof record.safety === "object" && record.safety !== null
      ? (record.safety as Record<string, unknown>)
      : {};
  const usage: Record<string, GuardSiteUsage> = {};
  if (typeof record.usage === "object" && record.usage !== null) {
    for (const [host, value] of Object.entries(record.usage as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) continue;
      const item = value as Record<string, unknown>;
      usage[host] = {
        date: typeof item.date === "string" ? item.date : "",
        submissions: nonNegative(item.submissions),
        navigations: nonNegative(item.navigations),
        uploads: nonNegative(item.uploads),
        lastAtMs: typeof item.lastAtMs === "number" ? item.lastAtMs : null,
        recentSubmitMs: Array.isArray(item.recentSubmitMs)
          ? item.recentSubmitMs.filter((at): at is number => typeof at === "number").slice(-BURST_RECENT_MAX)
          : [],
        // 旧文件没有这些字段：一律当成未冻结、无结构连败。
        challengedUntil: typeof item.challengedUntil === "number" ? item.challengedUntil : null,
        structureErrors: nonNegative(item.structureErrors),
        structureBlockedUntil:
          typeof item.structureBlockedUntil === "number" ? item.structureBlockedUntil : null,
      };
    }
  }
  return {
    rules: reviveGuardRules(record.rules),
    safety: {
      lockedUntil: typeof safety.lockedUntil === "number" ? safety.lockedUntil : null,
      lockedReason: typeof safety.lockedReason === "string" ? safety.lockedReason : null,
      consecutiveErrors: nonNegative(safety.consecutiveErrors),
      blockedUntil: typeof safety.blockedUntil === "number" ? safety.blockedUntil : null,
    },
    usage,
  };
}

/** 可中断的等待：abortSignal 触发时立刻拒绝，不留悬挂定时器。 */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("已取消（用户停止了本次运行或中止了浏览器任务）。"));
    };
    if (signal !== undefined) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

// ———————————————————— 工具函数 ————————————————————

/** Box-Muller 取一个正态样本（截到 0 以上；间隔不能为负）。 */
function gaussian(random: () => number, mean: number, stdDev: number): number {
  if (stdDev <= 0) return Math.max(0, mean);
  const u1 = Math.max(random(), Number.EPSILON);
  const u2 = random();
  const sample = mean + stdDev * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(0, sample);
}

function clampInt(value: number | undefined, range: { min: number; max: number }, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/**
 * 浏览器动作失败的原因分类。
 *
 * 为什么要分：网络失败该退避重试；**页面结构失败重试无意义**——招聘站改版后
 * ref / 选择器全变，继续重试只会重复失败、白占导航预算，还容易把「页面异常」
 * 误当成「账号被限速」去写风控锁。ghost-job 的做法是「连续 3 张卡片点不开就
 * 结束这一轮」，这里换成「连续 3 次结构失败就暂停该站的写动作」。
 */
export type BrowserErrorKind = "challenge" | "structure" | "network" | "aborted" | "other";

const STRUCTURE_ERROR_RE =
  /(not found|no element|no node|unable to (find|locate)|cannot find|element is not (visible|attached|enabled)|element to be|waiting for (element|locator|selector)|locator|selector|not visible|stale|detached|unknown ref|invalid ref|ref .*失效|找不到|无法定位|未找到|元素不存在)/i;
const NETWORK_ERROR_RE =
  /(net::err_|econn(reset|refused|aborted)|etimedout|eai_again|enotfound|socket hang up|navigation failed|page crashed|target (page|closed)|browser has been closed|tunnel connection failed|timed? ?out|超时)/i;
const ABORT_RE = /(已取消|aborted|user stop|手动终止)/i;
/**
 * 报错文案里的验证信号：从 main 自己的报错里出现「安全验证 / 验证码」就足以判定，
 * 不必像页面正文那样保守（正文里会出现「验证码已发送」这类正常文案）。
 */
const CHALLENGE_MESSAGE_RE = /(安全验证|人机验证|人机校验|滑块|captcha|验证码|扫码登录)/i;

/**
 * 判定一次浏览器动作失败属于哪一类；判不出来时返回 `other`（不计数，保持旧行为）。
 *
 * 顺序有意义：验证码 → 用户中止 → 结构 → 网络。「等待元素超时」这类文案同时带
 * 「超时」和「元素」，按结构处理更接近事实（页面确实没那个东西了）。
 */
export function classifyBrowserError(message: string): BrowserErrorKind {
  const text = message.trim();
  if (text === "") return "other";
  if (CHALLENGE_MESSAGE_RE.test(text)) return "challenge";
  if (ABORT_RE.test(text)) return "aborted";
  if (STRUCTURE_ERROR_RE.test(text)) return "structure";
  if (NETWORK_ERROR_RE.test(text)) return "network";
  return "other";
}

/** 本地当天结束的时刻（次日 00:00）：验证码冻结只到这一天为止。 */
export function endOfLocalDay(nowMs: number): number {
  const date = new Date(nowMs);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

/**
 * 安全验证页的特征。
 *
 * 招聘站点的滑块 / 点选 / 人机校验通常会换一种页面：URL 里带 captcha / verify、
 * 标题写「安全验证」，或者正文让人「拖动滑块」。**不认「验证码」这个词**——短信
 * 登录页也有验证码，那不是风控。检测必须保守：误判会把一个正常站点冻一整天。
 */
const CHALLENGE_URL_RE = /(captcha|\/verify(?:[?/.\/]|$)|security-check|safe\/verify|antibot|challenge-platform)/;
const CHALLENGE_TITLE_RE =
  /(安全验证|人机验证|人机校验|滑块验证|访问验证|无痕验证|just a moment|attention required|checking your browser)/i;
const CHALLENGE_TEXT_RE =
  /(请完成(?:下方)?(?:安全|人机)?验证|请完成下方滑块|拖动(?:下方)?滑块|请按住滑块|点击按钮开始验证|人机验证|滑块验证)/;

/**
 * 判断当前页面是不是安全验证页；返回一句人话的原因，正常页面返回 null。
 *
 * 纯函数（不碰时钟与状态），方便冒烟直接喂字符串。调用点在
 * `controller.execute` 每次动作之后——模型未必意识得到自己已经落到验证页。
 */
export function detectChallengeSignature(signal: {
  url?: string;
  title?: string;
  text?: string;
}): string | null {
  if (CHALLENGE_URL_RE.test((signal.url ?? "").toLowerCase())) return "安全验证页";
  if (CHALLENGE_TITLE_RE.test(signal.title ?? "")) return "安全验证页";
  if (CHALLENGE_TEXT_RE.test(signal.text ?? "")) return "安全验证（滑块 / 人机校验）";
  return null;
}

/** 本地日期（YYYY-MM-DD）：每日额度以本地日历日重置。 */
export function localDate(nowMs: number): string {
  const date = new Date(nowMs);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
