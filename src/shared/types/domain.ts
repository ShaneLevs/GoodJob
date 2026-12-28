/*
 * —— 领域实体（P2）——
 *
 * 一个实体一个 JSON 文件（`<集合目录>/<id>.json`，0600），ID 惯例 `co_` / `job_` / `app_`
 * + 12 位 hex。引用存名不存内容：删除公司不级联（悬空引用由渲染层提示）；
 * 删除岗位会连带清理只属于它的定制简历 / 话术 / 模拟面试。
 * 排序 / 过滤在渲染层做（内存排序），store 只保证数据可排：list 原样返回全量。
 */

/**
 * 会被 Agent 工具 / IPC 写入、需要让表格类页面重拉的集合。
 *
 * `job-search` 不是实体集合，但偏好保存后岗位表的最低分警示与漏斗要跟着变，
 * 所以复用它做「偏好已变更」的广播名——渲染层订阅方只关心「要不要重拉」。
 */
export type DomainEntity = "companies" | "jobs" | "interviews" | "job-search" | "corpus" | "todos";

/**
 * 领域集合变更事件：main 在任意一次写入（用户操作或 Agent 工具）之后广播，
 * 渲染层的表格据此重拉。只带集合名，不带内容——列表本来就该由 IPC 读。
 */
export interface DomainChangedEvent {
  entity: DomainEntity;
}

/**
 * 工商登记信息：BOSS 公司主页 / 国家企业信用信息公示系统上的原文摘录。
 * 全部按原文照录，不做推断；查不到就留空（界面显示「—」）。
 */
export interface CompanyRegistration {
  /** 营业执照上的工商全称。 */
  legalName: string;
  /** 统一社会信用代码。 */
  creditCode: string;
  /** 法定代表人。 */
  legalRepresentative: string;
  /** 注册资本（原文，如「1000 万元人民币」）。 */
  registeredCapital: string;
  /** 成立日期（原文，如 2012-03-15）。 */
  establishedAt: string;
  /** 经营状态（存续 / 在业 / 注销 / 迁出…）。 */
  status: string;
  /** 注册地址 / 注册地。 */
  registeredAddress: string;
  /** 经营范围（原文摘要）。 */
  businessScope: string;
}

/**
 * 外部入口：由 Agent 调研时记录真实链接，不要靠公司名拼搜索页。
 * 字段名 `boss` 是历史原因，存的是**招聘平台上的公司主页**（任何平台都用它）；
 * BOSS 直聘的形态是 `zhipin.com/gongsi/<id>.html`，`/gongsi/?query=` 只是搜索结果。
 */
export interface CompanyLinks {
  /** 招聘平台（BOSS 直聘 / 猎聘 / 智联招聘 …）上的公司主页真实链接。 */
  boss: string;
  /** 中国裁判文书网的检索入口 / 结果页。 */
  wenshu: string;
}

/** 司法风险摘要（中国裁判文书网检索结果，重点看与员工之间的纠纷）。 */
export interface CompanyLegal {
  /** 最近一次检索时间；没查过为 null。 */
  checkedAt: string | null;
  /** 与员工的劳动争议（劳动合同纠纷 / 劳动仲裁）案件数；查过没查到为 0，没查为 null。 */
  laborDisputeCount: number | null;
  /** 要点：案由、判决结果、是否集中出现；没查到就写「未检索到公开裁判文书」。 */
  summary: string;
}

/** 公司档案（`companies/<id>.json`）。 */
export interface Company {
  id: string;
  name: string;
  industry: string;
  scale: string;
  city: string;
  website: string;
  /** 怎么了解到这家公司的（内推 / 招聘平台 / 官网…）。 */
  source: string;
  /** 工商登记信息（注册资本、注册地、法定代表人等）。 */
  registration: CompanyRegistration;
  /** 外部入口：BOSS 公司主页、裁判文书网检索页。 */
  links: CompanyLinks;
  /** 劳动争议等司法风险摘要。 */
  legal: CompanyLegal;
  /** 调研快照（Markdown），由用户或 Agent 整理。 */
  research: string;
  /** 最近一次写入调研快照的时间；没有快照为 null。 */
  researchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 岗位的简历匹配度报告：后台任务（job-match）写入，Agent 工具不手改。 */
export interface JobMatchReport {
  /** 0–100 的总分。 */
  score: number;
  dimensions: JobMatchDimension[];
  /** 一段结论 / 建议。 */
  conclusion: string;
  /** 评分任务完成时间。 */
  evaluatedAt: string;
  /**
   * 结构化证据链（新版报告）。旧数据没有这个字段，仍按 score + dimensions 展示。
   * 五维分由 main 侧校验、求和并应用封顶，模型不能直接决定最终总分。
   */
  trace?: JobMatchTrace | null;
}

/**
 * 岗位匹配度的纯文本兜底结果：模型通过工具提交的结果两次都没通过结构与完整性校验时，
 * 保留最后一次尝试的原始内容供用户查看（不伪造分数、不写 matchReport）。
 */
export interface JobMatchFallback {
  /** 最后一次提交 / 输出的原文，界面按纯文本展示。 */
  text: string;
  evaluatedAt: string;
  resumeSource: "tailored" | "main";
  /** 为什么退回纯文本（给人看的一句话，如校验未通过的具体字段）。 */
  reason: string;
}

export interface JobMatchDimension {
  name: string;
  /** 0–100。 */
  score: number;
  comment: string;
}

/** 新版岗位匹配的结构化证据链；只保存经过白名单清洗的字段。 */
export interface JobMatchTrace {
  /** 结构版本，后续改字段时递增。 */
  version: 1;
  /** 岗位核心工作的简短概括。 */
  roleSummary: string;
  components: JobMatchComponents;
  /** 五维原始分之和，封顶前。 */
  rawScore: number;
  /** 应用硬缺口封顶后的最终分。 */
  finalScore: number;
  /** 命中的封顶规则及原因。 */
  caps: JobMatchCap[];
  /** 明确缺失或未体现的必备条件；只用于解释，不参与总分计算。 */
  hardGaps: string[];
  /** 最关键的匹配判断。 */
  summaryReason: string;
  /** 最关键的缺失；没有时为空字符串。 */
  missing: string;
  /** 评分材料与时间口径，方便复盘。 */
  resumeSource: "tailored" | "main";
  evaluatedAt: string;
  /** 是否走过二次复核（P6-D）：总分落 68–79 且用户开启时才为 true。 */
  reviewed?: boolean;
}

/** 五维固定分值；总和为 100。 */
export interface JobMatchComponents {
  /** 核心职责匹配：0–40。 */
  coreDuties: JobMatchComponent;
  /** 可迁移证据：0–25。 */
  transferableEvidence: JobMatchComponent;
  /** 硬性要求：0–15。 */
  hardRequirements: JobMatchComponent;
  /** 工具与行业：0–10。 */
  toolsIndustry: JobMatchComponent;
  /** 城市、薪资与工作方式等实际条件：0–10。 */
  practicalFit: JobMatchComponent;
}

export interface JobMatchComponent {
  /** 该项分值。 */
  score: number;
  /** 该项满分，由 main 侧固定，模型不能修改。 */
  maxScore: number;
  /** 引用 JD 与简历中的具体证据，不写空泛评价。 */
  evidence: string;
}

export type JobMatchCapKind =
  | "technical_required"
  | "sales_acquisition_core"
  | "weak_core_transfer";

export interface JobMatchCap {
  kind: JobMatchCapKind;
  /** 应用该封顶规则后的最高分。 */
  maxScore: number;
  /** 为什么触发该规则。 */
  reason: string;
}

/** 岗位状态时间线：只追加，历史不改写；空数组 = 尚未投递。 */
export interface JobTimelineEntry {
  /** 阶段名，必须出现在 pipeline 里（追加时校验）。 */
  stage: string;
  at: string;
  note: string;
}

/** Offer 信息（进入 Offer 终态后填写，供对比）。 */
export interface OfferInfo {
  salary: string;
  equity: string;
  note: string;
}

/**
 * 预筛不通过（P6-C）：后台评估在调模型之前被确定性规则拦下，不写 matchReport。
 * 存在这个标记就是「为什么没评估」的唯一事实来源，不依赖任务角标的历史。
 */
export interface JobPrefilterSkip {
  /** 给人看的原因，如「触发公司屏蔽：某外包」。 */
  reason: string;
  at: string;
}

/**
 * 招呼语（P6-E）：生成 → 人工确认 → 锁定。确认后重生成不覆盖（走 CAS 编辑）。
 * 本期只落草稿与确认，发送仍走 browser_submit 的门控。
 */
export interface JobGreeting {
  text: string;
  source: "ai" | "manual";
  /** 人工确认时间；非空即锁定，AI 不得覆盖。 */
  confirmedAt: string | null;
  /** 生成时的质量提醒（超长 / 开头重复等），只提示不改写。 */
  styleNotes: string[];
  generatedAt: string;
}

/**
 * 岗位定制的自我介绍（投递后与招聘方进一步沟通 / 填写平台自我介绍栏）。
 * 与招呼语是两个独立字段：各自生成、编辑、确认锁定与 CAS，互不覆盖。还没生成过为 null。
 */
export interface JobSelfIntro {
  text: string;
  source: "ai" | "manual";
  /** 人工确认时间；非空即锁定，AI 不得覆盖。 */
  confirmedAt: string | null;
  /** 质量提醒（偏长 / 空泛词 / 关键词等），只提示不改写、不截断。 */
  styleNotes: string[];
  generatedAt: string;
}

/** 岗位档案（`jobs/<id>.json`）：JD 与投递过程同一条记录。 */
export interface Job {
  id: string;
  /** 引用公司；被删的公司会成为悬空引用（渲染层提示），不阻止岗位本身。 */
  companyId: string | null;
  title: string;
  /** JD 原文（Markdown，用户粘贴或 Agent 整理）。 */
  jd: string;
  url: string;
  /** 薪资带（自由文本，如「25-40k·16 薪」）。 */
  salaryBand: string;
  /** Base地（工作城市，自由文本，如「杭州·余杭」；界面叫「Base地」，城市筛选只用它）。 */
  baseLocation: string;
  /**
   * 详细工作地点（比 Base地 更明确：区 / 街道 / 写字楼，如「杭州市余杭区文一西路 969 号」）。
   * 手填或从招聘页抄录；为空时界面只展示 Base地。
   */
  locationDetail: string;
  /**
   * 地图链接（招聘页自带的「查看地图 / 导航」地址，Agent 在百度地图搜到的 POI 详情页，
   * 或任何 https 地图 URL）。为空时界面用 locationDetail / Base地 生成百度地图搜索链接，
   * 所以这个字段只用于覆盖。
   */
  mapUrl: string;
  /**
   * 岗位来源（zhipin / zhaopin / liepin / 51job / lagou / … / official=企业官网）：
   * 带链接时默认由 host 推出（非招聘站的有效链接归为 official），也可手动指定；
   * 无链接的手工录入为空。与 sourceJobId 一起构成跨会话不变的岗位身份（P6-B）。
   */
  sourcePlatform: string;
  /** 平台内的岗位 id（能从链接提取才有）；与 sourcePlatform 一起判重。 */
  sourceJobId: string;
  /** 岗位内的招聘者活跃度原文（如「3 日内活跃」）：抓取时带上，供「招聘者活跃度上限」硬筛使用。 */
  hrActive: string;
  /** 匹配度报告；从未评估过为 null。 */
  matchReport: JobMatchReport | null;
  /** 结构化评分失败时保留的纯文本兜底；有新的结构化报告时清空。 */
  matchFallback: JobMatchFallback | null;
  /** 预筛跳过（P6-C）；null = 没有跳过记录。 */
  prefilterSkip: JobPrefilterSkip | null;
  /** 招呼语（P6-E）；还没生成过为 null。 */
  greeting: JobGreeting | null;
  /** 岗位定制的自我介绍（2026-12-17）；还没生成过为 null；旧记录缺省时 revive 成 null。 */
  selfIntro: JobSelfIntro | null;
  /** 投递状态时间线；空数组 = 只建了岗位、还没投。 */
  timeline: JobTimelineEntry[];
  /** Offer 信息；没有 Offer 为 null。 */
  offer: OfferInfo | null;
  /** 投递备注（渠道 / 内推人 / 结果等）。 */
  note: string;
  /**
   * 收藏星标：唯一作用是让这条岗位在列表里置顶（不参与评分 / 筛选 / 匹配）。
   * 老数据没有这个字段时按 false 读取。
   */
  starred: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 新建岗位的回执：created=false 表示命中已有岗位（不重复建档）。 */
export interface JobCreateResult {
  job: Job;
  created: boolean;
  /** 命中的判重依据（给人看的一句话）；新建时为 null。 */
  duplicateOf: string | null;
}

/** 创建 / 更新实体时传入的字段集：更新只传要改的，创建必填字段由 main 校验。 */
export interface CompanyPatch {
  name?: string;
  industry?: string;
  scale?: string;
  city?: string;
  website?: string;
  source?: string;
  /** 只传要改的工商字段；没传的保持原值。 */
  registration?: Partial<CompanyRegistration>;
  /** 只传要改的链接；空字符串表示清空。 */
  links?: Partial<CompanyLinks>;
  /** 司法风险摘要；写入 content 变化时 main 自动刷新 checkedAt。 */
  legal?: Partial<CompanyLegal>;
  research?: string;
}

export interface JobPatch {
  companyId?: string | null;
  title?: string;
  jd?: string;
  url?: string;
  salaryBand?: string;
  /** Base地（工作城市，自由文本；Agent 建档时可从 JD 或页面抄录）。 */
  baseLocation?: string;
  /** 详细工作地点（区 / 街道 / 写字楼，比 Base地 更明确）。 */
  locationDetail?: string;
  /** 地图链接（招聘页自带的地图 / 导航地址，https）。 */
  mapUrl?: string;
  /** 岗位来源（zhipin / zhaopin / liepin / 51job / … / official=企业官网）：通常由链接推出；显式传非空值可覆盖，空串表示按链接自动识别。 */
  sourcePlatform?: string;
  sourceJobId?: string;
  /** 招聘者活跃度原文（如「3 日内活跃」）：抓取岗位页时一并带上。 */
  hrActive?: string;
  timeline?: JobTimelineEntry[];
  offer?: OfferInfo | null;
  note?: string;
  /** 收藏置顶；只改这一项时不刷新 updatedAt（不改变「最近更新」顺序）。 */
  starred?: boolean;
}

/** 流水线阶段（`pipeline.json`）：有序 + 终态标记，工作空间级可配置。 */
export interface PipelineStage {
  name: string;
  /** 终态（Offer / 未通过…）：到达后不再顺流。保存时至少要有一个终态。 */
  final: boolean;
}

export interface PipelineConfig {
  stages: PipelineStage[];
}

/** 保存流水线时的入参（读取走 pipeline.get）。 */
export interface PipelineDraft {
  stages: PipelineStage[];
}

/*
 * —— 模拟面试（P3 M1：文本）——
 *
 * 一场面试一条记录（`interviews/<id>.json`，ID 惯例 `iv_` + 12 位 hex），
 * 绑定岗位 JD 与该岗位的定制简历（P2 的 1:1）。逐轮问答本体在会话
 * `interview:<id>` 里（UIMessage，与滚动会话同一渲染管线），这里的 rounds
 * 是面试官经工具写回的结构化轮次记录，供列表与逐轮时间线使用。
 */

export type InterviewMode = "text" | "voice";

/** 面试配置：发起时选定，进行中不可修改。 */
export interface InterviewConfig {
  mode: InterviewMode;
  /** 本次面试侧重点（选填，原样保存）；旧记录缺失按空字符串读取。 */
  focus: string;
}

/** 一题面试记录：主问题 + 追问（不限条数）+ 回答。 */
export interface InterviewRound {
  /** 题号（从 1 开始，由 store 按记录顺序分配，模型不能指定）。 */
  no: number;
  /** 本题主问题。 */
  question: string;
  /** 追问列表。 */
  followUps?: string[];
  /** 候选人的回答（要点）。 */
  answer: string;
  /** 本题表现小结（出总评时按题补写）。 */
  note?: string;
  /** 语音题标记（不存音频本体）。 */
  audioMark?: string;
}

/** 面试复盘四维：固定顺序为表达 / 深度 / 结构 / 岗位匹配。 */
export type InterviewReviewDimensionId = "expression" | "depth" | "structure" | "match";

/** 逐题复盘三档判定：表现突出 / 表现一般 / 待提升。 */
export type InterviewReviewVerdict = "strong" | "mixed" | "weak";

/** 复盘状态：进行中（未结束）/ 生成中 / 已完成 / 失败。 */
export type InterviewReviewStatus = "idle" | "generating" | "ready" | "failed";

/** 四维评语的原话证据：题号 + 候选人原话摘录（可截断用省略号，不改写）。 */
export interface InterviewReviewEvidence {
  /** 本场已记录的题号 / 轮次号。 */
  roundNo: number;
  /** 候选人原话摘录（可截断，用省略号，不得改写或编造）。 */
  quote: string;
  /** 必要的简短说明（可选）。 */
  note?: string;
}

/** 四维之一：表达 / 深度 / 结构 / 岗位匹配。 */
export interface InterviewReviewDimension {
  id: InterviewReviewDimensionId;
  /** 固定中文名：表达 / 深度 / 结构 / 岗位匹配。 */
  name: string;
  /** 维度分（0–100 整数）；证据不足 / 未考察到时为 null。 */
  score: number | null;
  /** 2–3 句评语；null 时如实写明未考察到 / 证据不足。 */
  comment: string;
  /** 原话证据；有分数的维度至少 1 条，未考察到可为空。 */
  evidence: InterviewReviewEvidence[];
}

/** 与 rounds 一一对应的逐题复盘。 */
export interface InterviewRoundAssessment {
  /** 对应 rounds[].no。 */
  roundNo: number;
  /** 三档判定。 */
  verdict: InterviewReviewVerdict;
  /** 一句话说清这题答得好 / 差在哪 + 下次怎么改；同步回写 rounds[].note。 */
  summary: string;
  /** 这题缺什么（可为空）。 */
  gaps: string[];
  /** 可选，只给关键失分题；必须标注「参考回答思路（不是标准答案）」。 */
  referenceAnswer?: string;
}

/**
 * 面试总评（向后兼容扩展）：
 * - 旧记录只有 score / overall / strengths / weaknesses / suggestions，按旧 Markdown 格式展示；
 * - 新流程 score 允许 null（没有任何可评价回答时），并带结构化 dimensions / roundAssessments。
 */
export interface InterviewReview {
  /** 综合参考分（0–100 整数）；没有任何可评价回答的新复盘为 null（界面显示「未评分」）。 */
  score: number | null;
  /** 总体结论（2–4 句或一小段 Markdown）；新流程不再放入四维分数表。 */
  overall: string;
  /** 亮点。 */
  strengths: string[];
  /** 风险与不足。 */
  weaknesses: string[];
  /** 逐条可执行的改进建议。 */
  suggestions: string[];
  /** 结构化四维（固定四项；旧记录缺失按旧格式展示）。 */
  dimensions?: InterviewReviewDimension[];
  /** 逐题复盘（与 rounds 一一对应；旧记录缺失按旧格式展示）。 */
  roundAssessments?: InterviewRoundAssessment[];
}

/**
 * 面试档案（`interviews/<id>.json`）。
 *
 * 绑定岗位 JD；基准简历在发起时固化：有定制稿时为 `tailored/<jobId>.md`，
 * 没有定制稿时以主简历为基准（`main/resume.md`）。
 */
export interface Interview {
  id: string;
  /** 绑定的岗位；删除岗位时这条面试记录（含面试对话）会一起级联删除。 */
  jobId: string;
  /** 基准简历：`tailored/<jobId>.md`（有定制稿）或 `main/resume.md`（主简历），发起时固化。 */
  resumeRef: string;
  config: InterviewConfig;
  rounds: InterviewRound[];
  /** 总评；未结束（或复盘还没生成）为 null。 */
  review: InterviewReview | null;
  /** 复盘状态：进行中 idle / 生成中 generating / 已完成 ready / 失败 failed。 */
  reviewStatus: InterviewReviewStatus;
  /** 复盘失败原因（人话）；非失败态为 null。 */
  reviewError: string | null;
  status: "running" | "finished";
  createdAt: string;
  finishedAt: string | null;
}

/** 发起面试的入参（渲染层弹窗 / 后续入口共用）。 */
export interface InterviewCreateInput {
  jobId: string;
  mode: InterviewMode;
  /** 本次面试侧重点（选填，原样保存）。 */
  focus?: string;
}

/*
 * —— 通知（P3 M3）——
 *
 * notifications.json 全局一份：所有工作空间共用同一个发信邮箱与接收邮箱。
 * SMTP / IMAP 密码是 safeStorage 密文，只在 main 侧解密——渲染层只看得到
 * 「有没有已存密码」，密码本身不进渲染层、不进日志。
 */

/**
 * 评分卡要展示的报告定位：岗位匹配度报告，或主简历完整性报告。
 * 报告本体在渲染层的 Dialog 里展示（岗位表点匹配度徽标 / 简历页点完整性报告）。
 */
export type ScorecardTarget =
  | { kind: "job"; jobId: string }
  | { kind: "integrity"; resumeId: string };
