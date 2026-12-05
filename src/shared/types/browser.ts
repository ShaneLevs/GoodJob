/**
 * 浏览器面板里的一个标签页（多标签）。id 由 main 生成、进程内唯一且不复用，
 * 是渲染层与 main 之间唯一的标签句柄；agent 侧另用 CDP targetId 对账（见
 * main/browser/automation/target.ts 的 resolveTargetId）。
 */
export interface BrowserTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  /** agent 正在这个标签上干活（工具条据此在标签上显示一个点）。 */
  agentBusy: boolean;
}

/**
 * 浏览器面板状态：活动标签的 URL / 导航能力 + 全部标签。
 * 地址栏与后退/前进只作用于活动标签，所以那几项留在顶层。
 */
export interface BrowserState {
  /** 活动标签；一个标签都没有时为 null（面板显示空白新建页）。 */
  activeId: string | null;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  tabs: BrowserTab[];
}

/*
 * —— 浏览器自动化（P4）——
 *
 * main 侧的 src/main/browser/automation/（agent-browser 四件套）驱动内嵌浏览器；每一步 CLI
 * 都是一条受控动作（actions.ts 白名单），审计 = 工作区 logs/agent.log（不含页面正文）。
 * 渲染层只消费 AgentStep / 状态事件，拼不了命令。
 */

/** 一步浏览器动作的审计记录（agent:step 事件与 logs/agent.log 共用形状）。 */
export interface AgentStep {
  id: string;
  /** 发起会话（ConversationKey）；系统动作（tab 锁定 / 中止）为 null。 */
  key: string | null;
  /** 动作名：browser_read.open / browser_act.click / agent.lock-target / agent.abort。 */
  action: string;
  /** 实际执行的完整 argv（含 --session / --cdp 全局旗标），审计可复查。 */
  command: string[];
  ok: boolean;
  /** 结果摘要（不含页面正文）。 */
  summary: string;
  error: string | null;
  durationMs: number;
  at: string;
}

/**
 * agent:step 的载荷：step 是新的一步；status 是当前运行后端的心跳。
 *
 * `backend` 由 push 的 service 自己声明（EGO LITE 的 pushStatus 写 ego-lite，
 * 内嵌 runner 写 embedded），而只有被 `BrowserAutomationService` 选中的那个
 * service 会 push——所以这个字段不会撒谎，渲染层可以据此显示真实执行路径。
 */
export type AgentStepEvent =
  | { type: "step"; step: AgentStep }
  | {
      type: "status";
      running: boolean;
      key: string | null;
      /**
       * 这个心跳来自哪个后端。`running: false` 时表示「刚从这个后端结束」
       * （后端仍要声明，渲染层据此清 running 标记）。
       */
      backend: BrowserAutomationBackend;
    };

/** 浏览器自动化设置（<workspace>/agent-browser.json 的公开投影）。 */
export interface BrowserAgentSettings {
  /** 总开关：关闭时 companies / jobs 会话不注册浏览器工具。默认开启。 */
  enabled: boolean;
  /**
   * 自动通过所有需要审批的工具（浏览器写动作、提交、外发邮件）。默认关闭：
   * 打开后 Agent 不再弹确认卡片，重要账号不建议开。
   */
  autoApprove: boolean;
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
  /** 今日已导航（open / reload / back / forward）次数。 */
  navigations: number;
  /** 今日最后一次提交时刻（ISO）；没有提交为 null。 */
  lastSubmitAt: string | null;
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
 * 浏览器自动化后端状态。
 *
 * EGO LITE 是本机独立安装的 Chromium 浏览器；检测到可用的 `ego-browser`
 * 命令行时，Agent 优先在 EGO LITE 里完成任务，避免内嵌浏览器（及其 CDP
 * 会话）触发招聘平台的风控。未检测到时回落到现有内嵌浏览器。
 */
export type BrowserAutomationBackend = "ego-lite" | "embedded";

export interface BrowserBackendStatus {
  /** 下一次浏览器任务会使用的后端。 */
  preferred: BrowserAutomationBackend;
  /** 当前正在执行的任务实际使用的后端；没有任务时为 null。 */
  activeTaskBackend: BrowserAutomationBackend | null;
  egoLite: {
    installed: boolean;
    version: string | null;
    command: string | null;
    error: string | null;
    /** 用户未安装时的官方介绍 / 下载页。 */
    installUrl: string;
  };
  embedded: {
    available: boolean;
  };
}

/** 保存浏览器自动化设置：只传要改的部分，数值由 main 夹紧。 */
export interface BrowserAgentSettingsDraft {
  enabled?: boolean;
  autoApprove?: boolean;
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

/**
 * agent:pane-open 的载荷：main 侧（浏览器任务开场等）请求渲染层把浏览器铺满内容区。
 * 右栏工作台已删除，这是该通道唯一剩下的用途。
 */
export type AgentPaneOpenEvent = { pane: "browser" };
