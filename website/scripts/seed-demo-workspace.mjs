/**
 * 给截图走查用的隔离实例准备一份「真实感」工作区。
 *
 * 只写数据文件，不调模型、不联网：
 *   <home>/data/workspaces.json
 *   <home>/data/preferences.json
 *   <home>/data/models.json          （本地 relay，不要求 Key）
 *   <home>/data/workspaces/<id>/…    公司 / 岗位 / 流水线 / 偏好 / 简历 / 会话 / 工作流 / ui.json
 *
 * 用法：node website/scripts/seed-demo-workspace.mjs <home>
 */
import fs from "node:fs";
import path from "node:path";

const home = path.resolve(process.argv[2] ?? "");
if (home === "" || !process.argv[2]) {
  console.error("用法：node website/scripts/seed-demo-workspace.mjs <home>");
  process.exit(2);
}

const DATA = path.join(home, "data");
const WS_ID = "ws_demo0000site";
const WS = path.join(DATA, "workspaces", WS_ID);

fs.rmSync(path.join(DATA, "workspaces", WS_ID), { recursive: true, force: true });
for (const dir of [
  "conversations",
  "resumes",
  "companies",
  "jobs",
  "interviews",
  "workflows",
  "uploads",
  "cache",
  "logs",
]) {
  fs.mkdirSync(path.join(WS, dir), { recursive: true });
}

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
};

const day = (n, hour = 10, minute = 0) => {
  const base = new Date("2026-12-08T00:00:00+08:00");
  base.setDate(base.getDate() - n);
  base.setHours(hour, minute, 0, 0);
  return base.toISOString();
};

const at = new Date("2026-12-08T21:30:00+08:00").toISOString();

write(path.join(DATA, "workspaces.json"), {
  version: 1,
  currentId: WS_ID,
  items: [
    { id: WS_ID, name: "后端 · 上海", createdAt: day(28, 9) },
    { id: "ws_side0000proj", name: "基础设施方向", createdAt: day(12, 15) },
  ],
});
fs.mkdirSync(path.join(DATA, "workspaces", "ws_side0000proj"), { recursive: true });

write(path.join(DATA, "preferences.json"), {
  version: 1,
  appearance: {
    themeMode: "light",
    fontSize: 13,
    markdownPreviewDark: true,
    colorTheme: "neutral",
  },
  markdown: { themeId: "mint" },
  updates: { autoCheck: true },
});

write(path.join(DATA, "models.json"), {
  version: 1,
  defaultModel: { providerId: "relay-local", modelId: "claude-sonnet-4-6" },
  providers: [
    {
      id: "relay-local",
      name: "中转站",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:18080/v1",
      enabled: true,
      apiKeyEncrypted: null,
      models: [
        {
          id: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          enabled: true,
          contextWindow: 200000,
          maxOutputTokens: 64000,
          vision: true,
          reasoning: true,
        },
        {
          id: "gpt-5.2",
          name: "GPT-5.2",
          enabled: true,
          contextWindow: 400000,
          maxOutputTokens: 32000,
          vision: true,
          reasoning: true,
        },
      ],
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:18080/v1",
      enabled: false,
      apiKeyEncrypted: null,
      models: [
        {
          id: "deepseek-v4",
          name: "DeepSeek V4",
          enabled: true,
          contextWindow: 128000,
          maxOutputTokens: 32000,
          reasoning: true,
        },
      ],
    },
  ],
});

/* ————————————————————————— 公司 ————————————————————————— */

const companies = [
  {
    id: "co_3f81a02c7b41",
    name: "观澜数据",
    industry: "数据基础设施",
    scale: "500-1000 人",
    city: "上海",
    website: "https://guanlan-data.example",
    source: "BOSS 直聘",
    registration: {
      legalName: "上海观澜数据科技有限公司",
      creditCode: "91310115MA1K3X2Q4W",
      legalRepresentative: "陈立",
      registeredCapital: "3000 万元人民币",
      establishedAt: "2018-06-12",
      status: "存续",
      registeredAddress: "上海市浦东新区张江路 88 号 3 号楼 5 层",
      businessScope: "数据处理和存储服务；软件开发；信息系统集成服务。",
    },
    links: {
      boss: "https://www.zhipin.com/gongsi/7b1f3d9a2c4e8f60gS1xR2wQ.html",
      wenshu: "https://wenshu.court.gov.cn/",
    },
    legal: {
      checkedAt: day(4, 20),
      laborDisputeCount: 0,
      summary: "未检索到公开裁判文书。",
    },
    research: `## 基础信息
- 工商全称：上海观澜数据科技有限公司
- 注册资本：3000 万元人民币
- 注册地：上海市浦东新区张江路 88 号 3 号楼 5 层
- 成立日期：2018-06-12 / 经营状态：存续

## 公司在做什么
- B 轮数据基础设施公司，主打实时数仓 + 指标平台，客户以零售与制造为主
- 技术栈 Go + Rust + ClickHouse，控制面已迁到 Kubernetes
- 工程博客里有两篇讲查询引擎剪枝的文章，质量不错

## 值得在面试里提的点
- 他们的「指标血缘」和我在上家的埋点治理项目很像
- 招聘 JD 强调「从 0 到 1 搭平台」，和他们的 B 轮阶段对得上`,
  },
  {
    id: "co_77b2c9d10e35",
    name: "栖木科技",
    industry: "跨境电商 SaaS",
    scale: "100-500 人",
    city: "杭州",
    website: "https://qimu-tech.example",
    source: "内推（前同事）",
    research: `## 公司在做什么
- 给跨境卖家做 ERP + 履约系统，日订单峰值 40 万
- 后端以 Java 为主，正在把订单中心拆成事件驱动的独立服务
- 团队 12 人，直属 leader 是前同事，做过分库分表

## 面试要问的
- 订单中心拆分的迁移方案：双写还是 CDC
- 大促压测怎么做，有没有现成的容量模型`,
  },
  {
    id: "co_1c4e8b53a907",
    name: "微澜智能",
    industry: "AI 应用",
    scale: "20-100 人",
    city: "上海",
    website: "https://weilan-ai.example",
    source: "猎聘",
    research: `## 公司在做什么
- 做面向客服团队的 AI 助手，接入了工单系统与知识库
- 小团队，后端两人，需要能独立扛模块的人
- 技术栈 Python + Postgres + Redis，模型调用走自建网关

## 风险
- 早期公司，融资信息不透明；面试时可以直接问 runway`,
  },
  {
    id: "co_9a0d22f6b18c",
    name: "北辰云",
    industry: "云服务",
    scale: "1000-5000 人",
    city: "北京",
    website: "https://beichen-cloud.example",
    source: "官网",
    research: `## 公司在做什么
- 公有云厂商的 PaaS 部门，做容器平台与可观测性
- 岗位在可观测性组，负责指标采集链路的稳定性
- 需要北京 onsite，目前优先级排在后面`,
  },
  {
    id: "co_5d63e19a4f20",
    name: "山海出行",
    industry: "出行平台",
    scale: "1000-5000 人",
    city: "上海",
    website: "https://shanhai-mobility.example",
    source: "BOSS 直聘",
    registration: {
      legalName: "山海出行科技（上海）有限公司",
      creditCode: "91310104MA1FR8NQ2T",
      legalRepresentative: "周航",
      registeredCapital: "1 亿元人民币",
      establishedAt: "2016-03-25",
      status: "存续",
      registeredAddress: "上海市徐汇区宜山路 700 号 B 座 12 层",
      businessScope: "网络预约出租汽车经营服务；软件开发；信息技术咨询服务。",
    },
    links: {
      boss: "https://www.zhipin.com/gongsi/2e9c4b7d1a5f3068hT3yK9pL.html",
      wenshu: "https://wenshu.court.gov.cn/",
    },
    legal: {
      checkedAt: day(4, 20),
      laborDisputeCount: 3,
      summary:
        "检索到 3 起劳动合同纠纷：2 起调解结案（加班费与解除赔偿），1 起一审员工败诉。集中出现在 2023 年架构调整期间，无群体性案件。",
    },
    research: `## 基础信息
- 工商全称：山海出行科技（上海）有限公司
- 注册资本：1 亿元人民币
- 注册地：上海市徐汇区宜山路 700 号 B 座 12 层
- 成立日期：2016-03-25 / 经营状态：存续

## 公司在做什么
- 城际出行平台，订单与定价系统是核心
- 后端 Go，服务拆分得比较细，有一套自研的 RPC 框架
- 最近在做定价引擎的规则下沉，和我的规则引擎经验匹配`,
  },
];

for (const company of companies) {
  write(path.join(WS, "companies", `${company.id}.json`), {
    ...company,
    researchedAt: day(4, 20),
    createdAt: day(21, 11),
    updatedAt: day(4, 20),
  });
}

/* ————————————————————————— 流水线 + 求职偏好 ————————————————————————— */

write(path.join(WS, "pipeline.json"), {
  stages: [
    { name: "已投递", final: false },
    { name: "简历通过", final: false },
    { name: "笔试", final: false },
    { name: "一面", final: false },
    { name: "二面", final: false },
    { name: "终面", final: false },
    { name: "Offer", final: true },
    { name: "未通过", final: true },
  ],
});

write(path.join(WS, "job-search.json"), {
  version: 3,
  filters: {
    job: {
      keywords: ["后端", "Go", "平台"],
      cities: ["上海", "杭州"],
      matchCities: true,
      salary: { min: 35, max: 55 },
      allowUnparsedSalary: true,
      allowInternship: false,
      allowOutsourcing: false,
      excludeTitleWords: ["驻场", "外包"],
      excludeJdWords: ["长期出差"],
      hrActiveMaxDays: 14,
    },
    company: {
      excludeCompanies: ["某某外包", "信息科技外包"],
      scale: null,
      weekend: "any",
      latestOffWork: null,
      maxLaborDisputes: null,
      allowUnknown: true,
    },
  },
  cityProfiles: [
    {
      id: "cp_hangzhou001",
      cities: ["杭州"],
      job: { salary: { min: 32, max: 50 } },
      company: { scale: { min: 100, max: null } },
    },
  ],
  scoring: { minMatchScore: 70, secondReview: true },
});

/* ————————————————————————— 岗位 ————————————————————————— */

const trace = (parts, caps = []) => {
  const rawScore = parts.reduce((sum, part) => sum + part.score, 0);
  const finalScore = caps.reduce((score, cap) => Math.min(score, cap.maxScore), rawScore);
  return { parts, rawScore, finalScore, caps };
};

const DIMS = [
  ["核心职责", 40, "coreDuties"],
  ["可迁移证据", 25, "transferableEvidence"],
  ["硬性要求", 15, "hardRequirements"],
  ["工具与行业", 10, "toolsIndustry"],
  ["实际条件", 10, "practicalFit"],
];

const jobs = [
  {
    id: "job_a10f7c3e9b21",
    companyId: "co_3f81a02c7b41",
    title: "高级后端工程师 · 数据平台",
    url: "https://www.zhipin.com/job_detail/a10f7c3e9b21.html",
    salaryBand: "40-60k·15 薪",
    baseLocation: "上海·徐汇",
    hrActive: "今日活跃",
    jd: `## 岗位职责
- 负责实时数仓查询引擎的元数据服务与调度，承接指标平台的后端接口
- 设计并落地指标口径服务：一处定义、多处引用，保证跨报表一致
- 与产品、算法同学一起把「指标血缘」做成可查询的能力

## 任职要求
- 5 年以上后端经验，Go 或 Java 至少一门熟练
- 熟悉 OLAP 引擎（ClickHouse / Doris / StarRocks 任一）
- 有平台类系统从 0 到 1 的经验，能独立负责一个子方向
- 加分：Kubernetes、服务网格、可观测性建设经验`,
    match: trace([
      { score: 36, maxScore: 40, evidence: "JD 里的元数据服务、指标口径、血缘查询，和我在上家做的埋点治理 + 指标服务几乎同构。" },
      { score: 21, maxScore: 25, evidence: "平台从 0 到 1 的经历可以直接引用：从单体报表服务拆出指标服务，接入 6 个业务线。" },
      { score: 13, maxScore: 15, evidence: "5 年后端、Go 熟练、ClickHouse 在上家做过查询优化，硬性要求都满足。" },
      { score: 7, maxScore: 10, evidence: "Kubernetes 只有使用经验，没有平台侧建设经验。" },
      { score: 8, maxScore: 10, evidence: "上海徐汇，通勤 40 分钟；薪资带落在期望区间上沿。" },
    ]),
    timeline: [
      { stage: "已投递", at: day(18, 11), note: "BOSS 直聘投递，附定制简历" },
      { stage: "简历通过", at: day(15, 16), note: "HR 约一面" },
      { stage: "一面", at: day(9, 14), note: "技术面通过" },
      { stage: "二面", at: day(6, 14), note: "二面（技术负责人）通过，等终面" },
    ],
    greeting: {
      text: "您好，我做过 5 年后端，上家负责埋点治理与指标服务，把 6 个业务线的口径收敛到一处，报表口径不一致的工单降了七成。看到贵司在做指标血缘，想聊聊。",
      source: "ai",
      confirmedAt: day(18, 10),
      styleNotes: [],
    },
    note: "三面约在下周三下午，准备一下他们查询引擎剪枝那两篇博客。",
    offer: null,
  },
  {
    id: "job_b28c4d61f0a3",
    companyId: "co_77b2c9d10e35",
    title: "后端工程师 · 订单中心",
    url: "https://www.liepin.com/job/b28c4d61f0a3.shtml",
    salaryBand: "35-50k·14 薪",
    baseLocation: "杭州·余杭",
    hrActive: "3 日内活跃",
    jd: `## 岗位职责
- 负责订单中心的领域建模与服务拆分，把单体订单模块拆成事件驱动的独立服务
- 设计大促期间的容量方案与降级策略，保障日订单峰值 40 万
- 与履约、支付团队对齐上下游契约

## 任职要求
- 3 年以上后端经验，Java 熟练，了解事件驱动架构
- 有分库分表、消息队列的实际落地经验
- 能写清楚设计文档，愿意做跨团队对齐`,
    match: trace(
      [
        { score: 33, maxScore: 40, evidence: "订单与履约的领域建模做过，但主语言是 Go，Java 生态需要时间适应。" },
        { score: 22, maxScore: 25, evidence: "分库分表 + Kafka 的实际落地都有，大促压测做过两轮。" },
        { score: 11, maxScore: 15, evidence: "经验 5 年满足要求；事件驱动架构有实践。" },
        { score: 8, maxScore: 10, evidence: "电商 SaaS 行业经验弱一些，但履约链路熟悉。" },
        { score: 7, maxScore: 10, evidence: "杭州余杭，需要 relocation；薪资略低于期望中位。" },
      ],
      [{ kind: "weak_core_transfer", maxScore: 79, reason: "核心职责匹配不足 34 分，按规则封顶 79。" }],
    ),
    timeline: [
      { stage: "已投递", at: day(9, 21), note: "前同事内推" },
      { stage: "简历通过", at: day(5, 10), note: "约技术一面" },
    ],
    greeting: {
      text: "您好，我是前同事推荐的。做过订单与履约链路，把订单表按商户分库、用 Kafka 做状态同步，大促峰值扛过 30 万单/天。想了解你们订单中心拆分的节奏。",
      source: "ai",
      confirmedAt: day(9, 20),
      styleNotes: [],
    },
    note: "一面聊得不错，等二面；准备一下大促容量模型的讲法。",
    offer: null,
  },
  {
    id: "job_c39d5e72a1b4",
    companyId: "co_1c4e8b53a907",
    title: "全栈工程师 · AI 客服",
    url: "https://www.zhipin.com/job_detail/c39d5e72a1b4.html",
    salaryBand: "30-45k·13 薪",
    baseLocation: "上海·静安",
    hrActive: "本周活跃",
    jd: `## 岗位职责
- 独立负责 AI 客服后端的模块：工单同步、知识库检索、模型调用网关
- 和创始人一起把产品从 demo 做到可交付
- 搭建基础的可观测性与告警

## 任职要求
- 3 年以上后端经验，Python 或 Node.js 熟练
- 用过向量检索与 LLM 应用框架
- 能接受早期公司的节奏`,
    match: trace([
      { score: 27, maxScore: 40, evidence: "模型网关与检索都做过，但 AI 客服业务本身没做过。" },
      { score: 18, maxScore: 25, evidence: "独立扛模块的经历有，早期公司节奏可以接受。" },
      { score: 12, maxScore: 15, evidence: "Python 熟练，经验年限满足。" },
      { score: 7, maxScore: 10, evidence: "向量库用过 pgvector，深度一般。" },
      { score: 9, maxScore: 10, evidence: "静安，通勤方便；薪资低于期望。" },
    ]),
    timeline: [],
    greeting: null,
    note: "",
    offer: null,
  },
  {
    id: "job_d40e6f83b2c5",
    companyId: "co_9a0d22f6b18c",
    title: "SRE / 可观测性工程师",
    url: "https://careers.beichen-cloud.example/jobs/d40e6f83b2c5",
    salaryBand: "35-55k·16 薪",
    baseLocation: "北京·海淀",
    hrActive: "2 周内活跃",
    jd: `## 岗位职责
- 负责指标采集链路的稳定性，Prometheus 联邦与远程存储
- 建设告警降噪与值班体系
- 参与容器平台的容量规划

## 任职要求
- 熟悉 Prometheus / Thanos / VictoriaMetrics 任一
- 有大规模指标系统的运维经验
- 能接受北京 onsite`,
    match: null,
    prefilter: { reason: "工作地点在北京，不在求职偏好里的城市（上海 / 杭州）。", at: day(3, 9) },
    timeline: [],
    greeting: null,
    note: "",
    offer: null,
  },
  {
    id: "job_e51f7094c3d6",
    companyId: "co_5d63e19a4f20",
    title: "后端工程师 · 定价引擎",
    url: "https://www.zhipin.com/job_detail/e51f7094c3d6.html",
    salaryBand: "38-55k·15 薪",
    baseLocation: "上海·杨浦",
    hrActive: "今日活跃",
    jd: `## 岗位职责
- 负责城际出行定价引擎的规则服务，把定价策略从业务代码下沉到可配置的规则
- 设计规则版本管理与灰度发布
- 与算法团队一起做动态调价的实验平台

## 任职要求
- 4 年以上后端经验，Go 熟练
- 做过规则引擎 / 表达式求值 / DSL 相关的工作
- 对高并发下的配置下发有经验`,
    match: trace([
      { score: 38, maxScore: 40, evidence: "自研规则引擎的经验直接对口：表达式求值、热更新、灰度都做过。" },
      { score: 22, maxScore: 25, evidence: "定价业务没做过，但规则系统的迁移方法论可迁移。" },
      { score: 14, maxScore: 15, evidence: "4 年后端、Go 熟练，要求都满足。" },
      { score: 8, maxScore: 10, evidence: "出行行业是新领域。" },
      { score: 9, maxScore: 10, evidence: "杨浦，通勤 50 分钟；薪资符合期望。" },
    ]),
    timeline: [{ stage: "已投递", at: day(2, 15), note: "官网投递" }],
    greeting: {
      text: "您好，我做过规则引擎从 0 到 1：把散落在业务代码里的定价逻辑收敛成 DSL，支持热更新与灰度，线上规则变更从半天缩短到十分钟。看到贵司在做定价引擎，想聊聊。",
      source: "ai",
      confirmedAt: null,
      styleNotes: ["开头与岗位打招呼常见句式接近，可以再具体一点"],
    },
    note: "",
    offer: null,
  },
];

for (const job of jobs) {
  const { match, prefilter, ...rest } = job;
  write(path.join(WS, "jobs", `${job.id}.json`), {
    ...rest,
    sourcePlatform: job.url.includes("liepin") ? "liepin" : job.url.includes("beichen-cloud") ? "official" : "zhipin",
    sourceJobId: job.id.slice(4),
    locationDetail: "",
    mapUrl: "",
    selfIntro: null,
    matchFallback: null,
    starred: false,
    matchReport:
      match === null
        ? null
        : {
            score: match.finalScore,
            dimensions: DIMS.map(([name, , key], index) => ({
              name,
              score: match.parts[index].score,
              comment: match.parts[index].evidence,
            })),
            conclusion:
              match.finalScore >= 80
                ? "核心职责高度对口，建议优先推进。"
                : "职责方向匹配，但有明确缺口，面试前把缺口补成可讲的故事。",
            evaluatedAt: day(3, 22),
            trace: {
              version: 1,
              roleSummary: "在数据 / 交易平台里负责核心服务的建模与稳定性。",
              components: Object.fromEntries(
                DIMS.map(([, maxScore, key], index) => [
                  key,
                  { score: match.parts[index].score, maxScore, evidence: match.parts[index].evidence },
                ]),
              ),
              rawScore: match.rawScore,
              finalScore: match.finalScore,
              caps: match.caps,
              hardGaps: match.caps.length > 0 ? ["核心职责匹配度不足"] : [],
              summaryReason: match.parts[0].evidence,
              missing: match.parts[3].score < 8 ? "行业经验偏弱" : "",
              resumeSource: "tailored",
              evaluatedAt: day(3, 22),
              reviewed: match.finalScore >= 68 && match.finalScore <= 79,
            },
          },
    prefilterSkip: prefilter ?? null,
    createdAt: day(20, 12),
    updatedAt: at,
  });
}

/* ————————————————————————— 主简历 ————————————————————————— */

const resumeId = "rs_7c2a91b40d3e";
const resumeDir = path.join(WS, "resumes", resumeId);
for (const dir of ["tailored/history", "scripts/history", "reports", "history", "upload"]) {
  fs.mkdirSync(path.join(resumeDir, dir), { recursive: true });
}

write(path.join(WS, "resumes", "index.json"), {
  items: [{ id: resumeId, name: "后端 · 主简历", createdAt: day(27, 10) }],
  currentId: resumeId,
});

const resumeBody = `<table>
<tr><td style="font-size: 1.8em;"><strong>林知远</strong></td><td>求职意向：高级后端工程师 · 数据平台</td></tr>
<tr><td>icon:phone 138 0000 0000</td><td>icon:mail lin.zhiyuan@example.com</td></tr>
<tr><td>icon:map-pin 上海</td><td>icon:calendar 6 年后端经验</td></tr>
</table>

<hr/>

### ==专业技能==

- 语言：**Go**（主力）、Java、TypeScript；熟悉 Kafka、ClickHouse、PostgreSQL
- 平台：Kubernetes 日常使用；Prometheus + Grafana 做过告警与看板
- 方向：**规则引擎 / DSL**、指标服务与口径治理、分库分表与事件驱动

<hr/>

### ==工作经历==

#### 星野网络 | 后端工程师:::2021.03 - 至今

- 负责埋点治理与指标服务，把 6 个业务线的指标口径收敛到一处，==口径不一致的工单下降约七成==
- 从单体报表服务拆出指标查询服务，接入 ClickHouse，P95 查询延迟从 2.4s 降到 380ms
- 自研配置规则引擎：表达式求值 + 热更新 + 灰度，规则变更从半天缩短到十分钟

#### 云图科技 | 后端开发:::2019.07 - 2021.02

- 订单中心分库分表改造，按商户维度拆分，大促峰值扛过 30 万单/天
- 用 Kafka 做订单状态同步，消费积压时的降级方案写进了团队 runbook

<hr/>

### ==项目经历==

#### 指标口径服务:::2022.06 - 2023.04

- 定义指标 DSL，一处定义、多处引用；上线后 4 个业务线接入
- 提供指标血缘查询，排查「同名不同义」的问题少了大部分

<hr/>

### ==教育背景==

#### 华东理工大学 | 计算机科学与技术:::2015.09 - 2019.06

- 本科；毕业设计做的是分布式日志检索

<hr/>

### ==获奖与其他==

- 2022 年公司技术委员会「最佳平台建设」奖
- 维护一个开源的规则引擎小库，GitHub 上 900+ star
`;

fs.writeFileSync(path.join(resumeDir, "resume.md"), resumeBody, { mode: 0o600 });

fs.writeFileSync(
  path.join(resumeDir, "tailored", "job_a10f7c3e9b21.md"),
  `# 林知远 · 观澜数据 高级后端工程师（定制稿）

<hr/>

### ==和这个岗位直接相关的三件事==

- **指标口径服务**：定义指标 DSL，一处定义、多处引用，4 个业务线接入；正好对上 JD 里的「指标口径服务」
- **指标血缘**：把口径依赖做成可查询的血缘图，解决同名不同义——对应 JD 的「指标血缘做成可查询的能力」
- **查询性能**：指标查询服务接 ClickHouse，P95 从 2.4s 到 380ms

<hr/>

### ==经历（按 JD 重排）==

#### 星野网络 | 后端工程师:::2021.03 - 至今

- 负责埋点治理与指标服务，6 个业务线口径收敛，==口径不一致的工单下降约七成==
- 指标查询服务：Go + ClickHouse，P95 查询延迟 380ms，日查询 120 万次
- 自研规则引擎：表达式求值 + 热更新 + 灰度

#### 云图科技 | 后端开发:::2019.07 - 2021.02

- 订单中心分库分表，大促峰值 30 万单/天；Kafka 状态同步与降级 runbook

<hr/>

### ==教育背景==

#### 华东理工大学 | 计算机科学与技术:::2015.09 - 2019.06
`,
  { mode: 0o600 },
);

fs.writeFileSync(
  path.join(resumeDir, "tailored", "job_b28c4d61f0a3.md"),
  `# 林知远 · 栖木科技 后端工程师 · 订单中心（定制稿）

<hr/>

### ==订单与履约==

- 订单中心分库分表：按商户维度拆分，配套的数据迁移与回滚方案
- Kafka 做订单状态同步，消费积压降级方案写进 runbook
- 大促压测两轮，容量模型按「订单写入 / 状态查询 / 对账」三条链路拆开算

<hr/>

### ==和 JD 对齐的点==

- 事件驱动架构：订单状态以事件流为准，下游履约、支付订阅
- 设计文档习惯：拆分前先写契约文档，上下游一起评审
`,
  { mode: 0o600 },
);

fs.writeFileSync(
  path.join(resumeDir, "scripts", "job_a10f7c3e9b21.md"),
  `# 观澜数据 · 面试话术

## 自我介绍（90 秒）

我做了 6 年后端，最近三年在星野网络负责指标平台的后端。最拿得出手的是把 6 个业务线的指标口径收敛到一处：定义指标 DSL，一处定义、多处引用，再往下做成可查询的血缘。口径不一致的工单降了大概七成。

## 他们可能追问

- **为什么是 DSL，不是配置表**：配置表解决不了表达式与依赖推导，血缘也就无从谈起。
- **上线节奏**：先在一个业务线跑三个月，再逐个接入，接入前做口径对账。
- **性能**：查询服务用 ClickHouse，P95 380ms，慢查询有采样与下钻。

## 反问

- 指标口径服务现在覆盖到哪一层？血缘是查询级还是字段级？
- 查询引擎的剪枝是自研还是基于开源改的？
`,
  { mode: 0o600 },
);

write(path.join(resumeDir, "scripts", "job_a10f7c3e9b21.json"), {
  final: true,
  finalizedAt: day(5, 22),
  fingerprint: "demo",
});

write(path.join(resumeDir, "reports", "20261205093000-integrity.json"), {
  score: 86,
  html: "<h2>主简历完整性</h2><p>结构完整，量化结果齐全；项目经历可以再补一条与目标岗位更近的。</p>",
  createdAt: day(3, 9),
});

/* ————————————————————————— 模拟面试 ————————————————————————— */

write(path.join(WS, "interviews", "iv_4b8f21c05d7a.json"), {
  id: "iv_4b8f21c05d7a",
  jobId: "job_a10f7c3e9b21",
  resumeRef: "tailored/job_a10f7c3e9b21.md",
  config: { mode: "text", focus: "指标口径、ClickHouse 性能优化与血缘设计" },
  rounds: [
    {
      no: 1,
      question: "先说说你在指标口径这块做过什么，为什么是 DSL 而不是配置表？",
      followUps: ["上线后口径对账是怎么做的？"],
      answer: "做了指标 DSL 与口径服务，4 个业务线接入。配置表解决不了表达式与依赖推导，血缘也就无从谈起。上线前按业务线跑双跑对账，差异超过 0.5% 就回滚。",
      note: "结构清楚，结论先行，补充了对账阈值。",
    },
    {
      no: 2,
      question: "指标查询服务的性能是怎么优化的？ClickHouse 的查询放在哪一层？",
      answer: "从单体报表服务拆出查询服务，ClickHouse 做明细与预聚合，P95 从 2.4s 降到 380ms。慢查询先看 query_log 里的扫描行数，再用物化视图收敛。",
      note: "数据点具体，给出了慢查询定位路径。",
    },
    {
      no: 3,
      question: "如果让你从 0 设计指标血缘，你会从哪一步开始？",
      followUps: ["字段级血缘的存储你会怎么选？"],
      answer: "先定口径的唯一源，再让引用带上版本；血缘从 dws 层往上推到报表，字段级用带标签的有向图存 Postgres 递归表，规模大了再迁图库。",
      note: "方向对，能权衡存储成本。",
    },
  ],
  review: {
    score: 86,
    overall: "结论先行做得稳，指标口径与 ClickHouse 优化两条线都有真实数据和取舍；可以在「从 0 到 1 推进」的组织协同上再讲深一层。",
    strengths: ["用量化结果支撑：P95 从 2.4s 到 380ms、工单降约七成", "技术取舍讲得清边界与回滚方案"],
    weaknesses: ["跨团队推动口径收敛的阻力讲得偏少"],
    suggestions: ["准备一段 90 秒的跨团队口径统一推进故事", "每个方案先给结论，再补对比方案"],
    dimensions: [
      {
        id: "expression",
        name: "表达",
        score: 88,
        comment: "结论先行、节奏稳，数字表达清楚不啰嗦。",
        evidence: [{ roundNo: 2, quote: "P95 从 2.4s 降到 380ms", note: "直接给量化结果" }],
      },
      {
        id: "depth",
        name: "深度",
        score: 85,
        comment: "能讲清 DSL 与配置表的边界，慢查询定位也有具体路径。",
        evidence: [{ roundNo: 1, quote: "配置表解决不了表达式与依赖推导" }],
      },
      {
        id: "structure",
        name: "结构",
        score: 86,
        comment: "按「结论—方案—验证」展开，对账与回滚环节完整。",
        evidence: [{ roundNo: 1, quote: "差异超过 0.5% 就回滚" }],
      },
      {
        id: "match",
        name: "岗位匹配",
        score: 84,
        comment: "与指标平台 JD 高度对口；跨团队推进案例可再展开。",
        evidence: [{ roundNo: 3, quote: "先定口径的唯一源，再让引用带上版本" }],
      },
    ],
    roundAssessments: [
      { roundNo: 1, verdict: "strong", summary: "口径治理动机讲得透，补充了对账阈值与回滚机制。", gaps: ["跨团队推动过程可再展开"] },
      { roundNo: 2, verdict: "strong", summary: "性能优化有明确量化指标，定位慢查询有方法论。", gaps: [] },
      { roundNo: 3, verdict: "mixed", summary: "血缘分层方向正确，存储选型对比略简。", gaps: ["图存储与关系表查询对比"], referenceAnswer: "先明确血缘粒度与查询深度，再比较递归表、闭包表与图数据库的写入放大和递归深度上限。" },
    ],
  },
  reviewStatus: "ready",
  reviewError: null,
  status: "finished",
  createdAt: day(5, 20),
  finishedAt: day(5, 21),
});

write(path.join(WS, "corpus.json"), {
  version: 1,
  items: [
    { id: "ci_demo00000001", question: "为什么做指标 DSL 而不是配置表？", answer: "配置表表达不了表达式与依赖关系；DSL 能把计算逻辑、依赖和口径版本统一描述，血缘才能顺着依赖推出来。", tags: ["数据平台", "系统设计"], source: "interview", sourceInterviewId: "iv_4b8f21c05d7a", sourceJobId: "job_a10f7c3e9b21", suggestion: null, createdAt: day(4, 10), updatedAt: day(4, 10) },
    { id: "ci_demo00000002", question: "ClickHouse 查询 P95 怎么降到 380ms？", answer: "先把明细查询改成预聚合物化视图，再按常用过滤维度调整 ORDER BY，最后用 query_log 定位剩余的大扫描查询。", tags: ["ClickHouse", "性能优化"], source: "manual", sourceInterviewId: null, sourceJobId: null, suggestion: null, createdAt: day(4, 11), updatedAt: day(4, 11) },
    { id: "ci_demo00000003", question: "分库分表后跨分片查询怎么保证一致性？", answer: "按商户 ID 路由到固定分片，跨分片聚合走离线宽表；迁移期用双写 + 对账兜底。", tags: ["分库分表"], source: "manual", sourceInterviewId: null, sourceJobId: null, suggestion: null, createdAt: day(3, 15), updatedAt: day(3, 15) },
    { id: "ci_demo00000004", question: "自我介绍怎么说？", answer: "我做了 6 年后端，最近三年负责指标平台：收敛 6 个业务线指标口径，查询延迟从 2.4 秒降到 380 毫秒。", tags: ["通用"], source: "manual", sourceInterviewId: null, sourceJobId: null, suggestion: null, createdAt: day(2, 9), updatedAt: day(2, 9) },
  ],
  importedInterviews: {},
});

/* ————————————————————————— 会话 ————————————————————————— */

const message = (id, role, parts, metadata) => ({ id, role, parts, metadata });

const completed = (n, minute = 0, durationMs = 24000) => ({
  sentAt: day(n, 21, minute),
  endedAt: day(n, 21, minute + 1),
  outcome: "completed",
  durationMs,
});

const gateKey = "agent#thr_5c8e0b73d1f2";

const conversation = {
  key: "agent#thr_9d2c7a41e8b3",
  title: "按观澜数据的 JD 改一版定制简历",
  titleGenerated: true,
  summarizedFrom: 0,
  summary: null,
  createdAt: day(18, 21),
  updatedAt: at,
  messages: [
    message("msg_a1", "user", [
      {
        type: "text",
        text: "把这个岗位的 JD 存进岗位库，再按它改一版定制简历。",
      },
    ], { sentAt: day(18, 21, 2) }),
    message("msg_a2", "assistant", [
      {
        type: "reasoning",
        text: "先把 JD 建档；已有主简历和定制稿，先读一遍主简历，再按 JD 的「指标口径 / 血缘 / 平台 0 到 1」三点重排。",
        state: "done",
      },
      {
        type: "tool-job_create",
        toolCallId: "call_1",
        state: "output-available",
        input: { title: "高级后端工程师 · 数据平台", company: "观澜数据", salaryBand: "40-60k·15 薪", baseLocation: "上海·徐汇" },
        output: { jobId: "job_a10f7c3e9b21", created: true },
      },
      {
        type: "tool-resume_read",
        toolCallId: "call_2",
        state: "output-available",
        input: { target: "main" },
        output: { chars: 1284 },
      },
      {
        type: "tool-resume_tailored_write",
        toolCallId: "call_3",
        state: "output-available",
        input: { jobId: "job_a10f7c3e9b21" },
        output: { ok: true, history: "tailored/history/job_a10f7c3e9b21-20261206T131201.md" },
      },
      {
        type: "text",
        text: `岗位已经建档（**观澜数据 · 高级后端工程师 · 数据平台**，40-60k·15 薪，上海徐汇），定制稿也写好了。

**这次改了哪里：**

1. **开头换成三件直接相关的事**：指标口径服务、指标血缘、查询性能。
2. **经历按 JD 重排**：「口径收敛」和「380ms」提到第一条，分库分表压成一条。
3. **保留量化**：工单降约七成、P95 从 2.4s 到 380ms。

主简历没动，覆盖前留在 \`tailored/history/\`。要我顺手评一下匹配度吗？`,
      },
    ], completed(18, 2, 41000)),
    message("msg_b1", "user", [
      { type: "text", text: "评一下，低于 70 分的直接跳过，不用浪费 token。" },
    ], { sentAt: day(18, 21, 5) }),
    message("msg_b2", "assistant", [
      {
        type: "tool-job_search_preferences",
        toolCallId: "call_4",
        state: "output-available",
        input: {},
        output: { minMatchScore: 70, cities: ["上海", "杭州"], salary: { min: 35, max: 55 } },
      },
      {
        type: "tool-job_match",
        toolCallId: "call_5",
        state: "output-available",
        input: { jobId: "job_a10f7c3e9b21", resume: "tailored" },
        output: { score: 85, capped: false },
      },
      {
        type: "text",
        text: `评完了：**85 分**，没有触发封顶。

- 核心职责 36/40：JD 的三条职责和你的指标平台经历几乎同构。
- 可迁移证据 21/25：「平台从 0 到 1」可以直接引用。
- 工具与行业 7/10：Kubernetes 只有使用经验。

先把 greeting 写好了，投递前你确认一下就能发。`,
      },
    ], completed(18, 5, 28000)),
  ],
};

write(path.join(WS, "conversations", `${encodeURIComponent(conversation.key)}.json`), conversation);

write(path.join(WS, "conversations", "threads.json"), {
  version: 1,
  threads: [
    {
      key: conversation.key,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messageCount: conversation.messages.length,
    },
    {
      key: gateKey,
      title: "把观澜数据这个岗位投出去",
      createdAt: day(0, 20),
      updatedAt: day(0, 20, 40),
      messageCount: 4,
    },
    {
      key: "agent#thr_2b61f0c8d4a7",
      title: "把栖木科技的订单中心岗位评估一下",
      createdAt: day(9, 20),
      updatedAt: day(5, 11),
      messageCount: 4,
    },
  ],
});

/* ————————————————————————— 面试会话（interview:<id>） ————————————————————————— */

const ivKey = "interview:iv_4b8f21c05d7a";
write(path.join(WS, "conversations", `${encodeURIComponent(ivKey)}.json`), {
  key: ivKey,
  title: "观澜数据 · 模拟面试",
  titleGenerated: true,
  summarizedFrom: 0,
  summary: null,
  createdAt: day(5, 20),
  updatedAt: day(5, 21),
  messages: [
    message("msg_i1", "user", [
      { type: "text", text: "（面试开始）请先用工具读取这个岗位的 JD 与定制简历，然后直接开始第 1 轮提问。" },
    ], { sentAt: day(5, 20, 2) }),
    message("msg_i2", "assistant", [
      {
        type: "text",
        text: "好，我们开始第一轮。先说说你在指标口径这块做过什么——为什么最后做成 DSL，而不是一张配置表？",
      },
    ], completed(5, 2, 9000)),
    message("msg_i3", "user", [
      {
        type: "text",
        text: "我们做了指标 DSL 和口径服务，4 个业务线接入。配置表解决不了表达式和依赖推导，血缘也就无从谈起。",
      },
    ], { sentAt: day(5, 4) }),
    message("msg_i4", "assistant", [
      {
        type: "tool-interview_round_log",
        toolCallId: "call_iv1",
        state: "output-available",
        input: { question: "为什么是 DSL 而不是配置表？" },
        output: { round: 1 },
      },
      {
        type: "text",
        text: "回答得很清楚，结论先给、理由跟上。第二轮：指标查询服务的性能是怎么优化的？ClickHouse 放在哪一层？",
      },
    ], completed(5, 4, 12000)),
    message("msg_i5", "user", [
      {
        type: "text",
        text: "从单体报表服务拆出查询服务，明细和预聚合都在 ClickHouse，P95 从 2.4 秒到 380 毫秒。",
      },
    ], { sentAt: day(5, 8) }),
    message("msg_i6", "assistant", [
      {
        type: "tool-interview_round_log",
        toolCallId: "call_iv2",
        state: "output-available",
        input: { question: "指标查询服务的性能怎么优化的？" },
        output: { round: 2 },
      },
      {
        type: "text",
        text: "数据点给得好，但少了一段「慢查询怎么定位」。第三轮也是最后一轮：如果让你从 0 设计指标血缘，你会从哪一步开始？",
      },
    ], completed(5, 8, 11000)),
  ],
});

/* ————————————————————————— 第二个会话：等你批准的投递 ————————————————————————— */

write(path.join(WS, "conversations", `${encodeURIComponent(gateKey)}.json`), {
  key: gateKey,
  title: "把观澜数据这个岗位投出去",
  titleGenerated: true,
  summarizedFrom: 0,
  summary: null,
  createdAt: day(0, 20),
  updatedAt: day(0, 20, 40),
  messages: [
    message("msg_g1", "user", [
      { type: "text", text: "观澜数据这个岗位投出去，用刚确认的那版招呼语。" },
    ], { sentAt: day(0, 20, 38) }),
    message("msg_g2", "assistant", [
      {
        type: "reasoning",
        text: "投递在 EGO LITE 里执行：打开岗位页、点「立即沟通」、填入已确认的招呼语；脚本每次都要用户批准才运行。",
        state: "done",
      },
      {
        type: "tool-ego_run",
        toolCallId: "call_g1",
        state: "approval-requested",
        approval: {
          id: "apv_01J9Z3K8",
          requestReason: "将在 EGO LITE 里执行脚本：打开 BOSS 岗位页并填入招呼语。",
        },
        input: {
          purpose: "打开观澜数据岗位页，点击「立即沟通」并填入已确认的招呼语（暂不发送，等你确认）",
          code: `await page.goto("https://www.zhipin.com/job_detail/a10f7c3e9b21.html");
const chatBtn = page.getByRole("button", { name: "立即沟通" });
await chatBtn.click();
await page.getByPlaceholder("请填写招呼语").fill(
  "您好，我做过 6 年后端，负责过指标口径服务与 ClickHouse 查询优化……"
);`,
        },
      },
    ], { sentAt: day(0, 20, 38) }),
  ],
});

/* ————————————————————————— 工作流快照 ————————————————————————— */

write(path.join(WS, "workflows", `${encodeURIComponent(conversation.key)}.json`), {
  id: "wf_7e3a91c2d5b8",
  key: conversation.key,
  title: "三家岗位并行整理",
  status: "done",
  createdAt: day(1, 10),
  updatedAt: day(1, 17),
  tasks: [
    {
      id: "t1",
      agent: "companies",
      title: "补观澜数据的调研快照",
      instruction: "调研观澜数据的数据平台产品与融资阶段，写进公司档案。",
      targetId: null,
      dependsOn: [],
      status: "done",
      startedAt: day(1, 10, 3),
      finishedAt: day(1, 10, 21),
      summary: "已写入调研快照：B 轮、实时数仓 + 指标平台、工程博客两篇查询剪枝。",
      error: null,
    },
    {
      id: "t2",
      agent: "jobs",
      title: "把三个岗位补全 JD 与薪资带",
      instruction: "从链接抓 JD，补全薪资带与 Base 地。",
      targetId: null,
      dependsOn: [],
      status: "done",
      startedAt: day(1, 10, 4),
      finishedAt: day(1, 10, 40),
      summary: "三个岗位补齐 JD；北辰云标记为城市不匹配。",
      error: null,
    },
    {
      id: "t3",
      agent: "job",
      title: "观澜数据定制稿按 JD 重排",
      instruction: "按 JD 的指标口径、血缘、平台 0 到 1 三点重排定制稿。",
      targetId: "job_a10f7c3e9b21",
      dependsOn: ["t2"],
      status: "done",
      startedAt: day(1, 11, 2),
      finishedAt: day(1, 11, 38),
      summary: "定制稿已重排，量化结果保留两处。",
      error: null,
    },
    {
      id: "t4",
      agent: "job",
      title: "栖木科技定制稿突出订单链路",
      instruction: "定制稿突出订单与履约、分库分表、大促容量。",
      targetId: "job_b28c4d61f0a3",
      dependsOn: ["t2"],
      status: "done",
      startedAt: day(1, 11, 40),
      finishedAt: day(1, 12, 12),
      summary: "定制稿已写入，事件驱动架构与设计文档习惯对齐 JD。",
      error: null,
    },
  ],
});

/* ————————————————————————— 右栏页签 ————————————————————————— */

write(path.join(WS, "ui.json"), {
  sidebarOpen: true,
  panelOpen: true,
  panelExpanded: false,
  panelWidth: 620,
  panelWidthAuto: true,
  panels: [
    { id: "resume", kind: "resume" },
    { id: "jobs", kind: "jobs" },
    { id: "job:job_a10f7c3e9b21", kind: "job", targetId: "job_a10f7c3e9b21" },
    { id: "workflow", kind: "workflow" },
  ],
  activePanelId: "job:job_a10f7c3e9b21",
});

fs.writeFileSync(path.join(WS, "memory.md"), `- 目标岗位：数据平台 / 交易平台的高级后端，上海优先，杭州可谈\n- 简历里的量化结果只写真实数字，不编造\n`);

console.log(`seeded ${WS}`);
