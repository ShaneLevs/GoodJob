/*
 * —— 浏览器自动化（P4 / P6）——
 *
 * main 侧 `src/main/browser/automation/` 驱动用户本机安装的 EGO LITE 浏览器；每一步都是
 * 一条受控动作（actions.ts 白名单），审计 = 工作空间 logs/agent.log（不含页面正文）。
 * 渲染层只消费 AgentStep / 状态事件，拼不了命令。
 */

/** 一步浏览器动作的审计记录（agent:step 事件与 logs/agent.log 共用形状）。 */
export interface AgentStep {
  id: string;
  /** 发起会话（ConversationKey）；系统动作（任务开场 / 中止）为 null。 */
  key: string | null;
  /** 动作名：ego.browser_read.open / ego.browser_act.click / agent.abort。 */
  action: string;
  /** 实际执行的命令摘要（审计可复查）。 */
  command: string[];
  ok: boolean;
  /** 结果摘要（不含页面正文）。 */
  summary: string;
  error: string | null;
  durationMs: number;
  at: string;
}

/** agent:step 的载荷：step 是新的一步；status 是当前运行状态的心跳。 */
export type AgentStepEvent =
  | { type: "step"; step: AgentStep; workspaceId: string }
  | {
      type: "status";
      running: boolean;
      key: string | null;
    };

/** 浏览器自动化设置（`<root>/agent-browser.json` 的公开投影）。 */
export interface BrowserAgentSettings {
  /** 总开关：关闭时 companies / jobs 会话不注册浏览器工具。默认开启。 */
  enabled: boolean;
  /**
   * 自动通过所有需要审批的工具（浏览器写动作、提交、外发邮件）。默认关闭：
   * 打开后 Agent 不再弹确认卡片，重要账号不建议开。
   */
  autoApprove: boolean;
  /**
   * 永久允许浏览器操作（ego_run / browser_act / browser_submit 不再弹确认卡片），
   * 外发邮件仍然要确认。默认关闭；审批卡片左侧的「永久允许」按钮会把它打开，
   * 设置 → 浏览器 里可以随时关掉。
   */
  autoApproveBrowser: boolean;
  submit: {
    /** 单站每日提交上限（默认 10）。 */
    dailyLimitPerSite: number;
    /** 两次提交之间的期望间隔秒数（默认 90，实际按高斯分布取值，不是固定间隔）。 */
    minIntervalSeconds: number;
  };
  /** 平台适配模板（browser-playbooks.md）的落盘路径，只读展示；用户直接编辑文件。 */
  playbooksPath: string;
  /** 投递护栏（P6-A）：发送时段、导航预算、熔断锁与今日用量。 */
  guard: BrowserGuardStatus;
}

/**
 * 投递护栏规则（`agent-browser.json` 的 guard.rules）。
 *
 * 执行入口只有一个：`browser/automation/controller.ts` 的 `execute`——工具层
 * 不再自己算限速，新增任何提交入口都绕不过去。规则值参考 BossHunter 的
 * throttle / sender 口径（高斯间隔、5% 犹豫、突发惩罚、60/120/1800 退避），
 * 按本项目的实体重新实现。
 */
export interface BrowserGuardRules {
  /** 发送时段开关：关闭时任何时间都能提交。默认关闭（保持既有行为）。 */
  windowEnabled: boolean;
  /**
   * 发送时段，`HH:MM-HH:MM` 半开区间 `[start, end)`，不跨午夜、互不重叠。
   * 类型是数组（为将来的多时段留位），设置页当前只编辑一条。
   */
  sendWindows: string[];
  /** 两次提交之间的期望间隔秒数（高斯分布的 μ）。 */
  minIntervalSeconds: number;
  /** 单站每日提交上限。 */
  dailyLimitPerSite: number;
  /** 单站每日页面导航上限（0 = 不限制；默认 400）。 */
  navigateDailyLimit: number;
}

/** 今日某站点的用量。 */
export interface BrowserGuardSiteUsage {
  host: string;
  /** 今日已提交次数。 */
  submissions: number;
  /** 今日附件上传次数：独立计数，不含在 submissions 里。 */
  uploads: number;
  /** 今日已导航（open / reload / back / forward）次数。 */
  navigations: number;
  /** 今日最后一次提交时刻（ISO）；没有提交为 null。 */
  lastSubmitAt: string | null;
  /**
   * 该站今天的「安全验证冻结」到期时刻（ISO）；null = 没被冻结。
   *
   * 页面出现滑块 / 人机校验时由 main 自动写入（`controller.execute` 每次动作后判一次），
   * 冻结到本地当天结束：该站的提交、附件上传与页面导航全部被拒。它挂在按日重置的
   * 用量记录上，所以第二天自然消失，不需要额外清理。
   */
  challengedUntil: string | null;
}

/** 护栏的公开投影：规则 + 当前是否可提交 + 今日用量。 */
export interface BrowserGuardStatus {
  rules: BrowserGuardRules;
  /** 当前是否在发送时段内；窗口关闭时恒为 true。 */
  windowOpen: boolean;
  /** 风控熔断锁；null = 未锁定。锁定时提交与导航都会被拒绝。 */
  lock: { until: string; reason: string } | null;
  /** 连续失败次数（达到 3 次会写熔断锁）。 */
  consecutiveErrors: number;
  /** 今日各站点的用量（按提交次数降序）。 */
  today: BrowserGuardSiteUsage[];
  /** 当前锁定标签的 host（用量表里高亮这一行）；没有任务时为 null。 */
  currentHost: string | null;
}

/**
 * 浏览器后端状态：浏览器任务只在用户本机安装的 EGO LITE 里执行。
 *
 * 检测到可用的 `ego-browser` 命令行时，Agent 在 EGO LITE 完成任务；未检测到时
 * 浏览器工具直接报错并引导安装——没有第二条执行路径。
 */
export interface BrowserBackendStatus {
  /** 本机是否装了可用的 EGO LITE。 */
  installed: boolean;
  version: string | null;
  command: string | null;
  /** `--version` 探测失败的原因；没试过为 null。 */
  error: string | null;
  /** 用户未安装时的官方介绍 / 下载页。 */
  installUrl: string;
}

/** 保存浏览器自动化设置：只传要改的部分，数值由 main 夹紧。 */
export interface BrowserAgentSettingsDraft {
  enabled?: boolean;
  autoApprove?: boolean;
  /** 永久允许浏览器操作（审批卡片「永久允许」按钮 / 设置页开关）。 */
  autoApproveBrowser?: boolean;
  submit?: {
    dailyLimitPerSite?: number;
    minIntervalSeconds?: number;
  };
  /**
   * 护栏规则（P6-A）。发送时段由 main 严格校验：格式不是 `HH:MM-HH:MM`、
   * 跨午夜或互相重叠时**直接抛错拒绝保存**，不会退化成「不限制」。
   */
  guard?: Partial<BrowserGuardRules>;
}

/** 解除熔断锁的入参：用户在设置页点「解除锁定」时调用。 */
export interface BrowserGuardUnlockInput {
  /** 留空表示解除当前锁；填 host 只解除该站的（当前实现整站共用一把锁，保留字段备用）。 */
  host?: string;
}
