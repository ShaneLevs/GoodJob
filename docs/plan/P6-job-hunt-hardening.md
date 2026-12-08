# P6 实施计划：求职链路加固（借鉴 BossHunter）

> 状态：**全部批次已实现（第 0 / A 批 2026-12-03，B / C / D / E 与 §9 顺带项 2026-12-04）**。
> 已同步 `docs/ARCHITECTURE.md` §3 / §8 与 `docs/plan/README.md` 的状态列。
>
> 实施记录见 §13（第 0 + A 批）与 §14（B / C / D / E + §9）；与本文的偏差写在那里。
>
> 来源：调研 `shengjidaguai-china/BossHunter`（Python，源码可读，PolyForm Noncommercial）
> 与 `InfernalAzazel/ghost-job`（闭源，只有 README）。**只借鉴机制与规则，不复制代码**：
> BossHunter 是非商业许可、Ghost Job 完全闭源，GoodJob 是 MIT，搬实现会有许可风险。
> 本文所有规则值都按 GoodJob 的实体模型重新设计，不是照抄。
>
> 第 0 批（评分证据链）与 A 批（投递护栏）见 §13；B / C / D / E 与 §9 顺带项见 §14。

## 0. 目标

P4 之后「能自动化」已经成立，但**风控、去重、筛选**这三件事还停在「提示词约束」
和「固定间隔」的层面。本期把它们换成 main 侧的确定性代码，让「读页面 / 投递 /
建档」在 Agent 不在场时也不会失控。

分批如下，按依赖排序（第 0 批是已完成改动的收尾）：

| 批 | 内容 | 为什么在这一批 |
| --- | --- | --- |
| 0 | 评分证据链（已完成）+ 修越界夹紧 | 已有改动的缺陷，先修 |
| A | 投递护栏：发送窗口 / 熔断 / 持久锁 / 导航预算 | 目前限速只在工具层，重启即清零 |
| B | 岗位去重键 | 自动搜索回填候选的前置条件 |
| C | 求职偏好 + 免费预筛 + 薪资区间算术 | 评分缺输入源、`practicalFit` 全靠模型猜 |
| D | 评分二次复核 + 失败分级 | 现在失败只能人工重跑 |
| E | 招呼语草稿与人工确认（P7 详情另立） | 投递闭环缺的一环，工作量最大 |

明确不在本期：采集会话 / 断点续采（BossHunter 的 `collection/session.py` 那套 8 小时
会话机）、HR 消息自动回复、贝叶斯求职分析。理由见 §8。

### 0.1 来自 ghost-job 的产品启发（不进本期代码）

Ghost Job 闭源，只有 README 可读，所以这里只是**产品口径**的参考，不是实现来源。
以下三条已经体现在本期字段设计里，执行时机留到真正做「自动搜索」时：

| 机制 | 出处（README） | 本期的体现 |
| --- | --- | --- |
| 关键词轮流 + 城市轮流，中断不算「看完」 | 「多个关键词按顺序轮流搜」「在惠州出错，下次从惠州开始」 | `JobSearchPreferences.filters.keywords` / `cities` 先存字段与顺序，「是否看完」的进度留到采集批次 |
| 每天 N 轮 + 固定开始时间 + 轮间约 4 小时 | 「自动接着投」一节 | 不进本期：我们还没有轮次调度器；护栏（A 批）先把「单次能投多少」管住 |
| 设置页把「节奏」与「额度」放在一起，用人话解释风控 | 「防封指南」一节 | A 批设置页按这个组织：窗口 / 额度 / 今日用量 / 锁状态集中在同一张卡片 |

其余（简历工作台的多模板精细排版、问答库、查企业风险、贝叶斯求职分析、多账号）都是
独立功能面，不在 P6 范围内，需要时单独立项。其中**问答库**与 E 批的招呼语共享「按自己
的口径说、不自己编」这条原则，做 HR 回复时应当复用同一份数据。

## 1. 第 0 批：评分证据链（已落地，含一个待修缺陷）

现状（未提交）：`src/main/services/tasks.ts` 的五维评分 + 封顶 + 结构化 `JobMatchTrace`，
对应 BossHunter `ai/scorer.py:112-128` 的维度权重与 CAP 值。

**缺陷 P6-0**：`scoreComponentSchema` 五项共用 `z.number().min(0).max(40)`，再靠
`normalizeComponent` 夹到各自满分。模型给 `practicalFit` 写 20（满分 10）会被**静默夹成
10 分**——分数虚高，且 evidence 与分数不再对应。BossHunter 是每项按各自上限校验、
越界直接判这次评分无效（`_validated_score_result`）。

修法：

- 五项各用一个 `componentSchema(limit)`，越界由 Zod 拒绝 → `generateText` 抛
  `NoObjectGeneratedError`（`node_modules/ai/docs/07-reference/05-ai-sdk-errors/`）。
- `tasks.ts` 加一次纠正重试：捕获 `NoObjectGeneratedError` 后，在提示词末尾追加
  「上次输出越界，各项上限为 coreDuties 40 / transferableEvidence 25 / hardRequirements 15 /
  toolsIndustry 10 / practicalFit 10」重跑一次；仍失败则任务 `failed`，错误写明「模型输出
  不符合五维上限」。
- `normalizeComponent` 保留（夹紧仍要防脏数据），但改成「越界即视为无效」而不是静默夹。

验收：造一份 `practicalFit.score = 20` 的假输出走 `buildMatchReport`，必须抛错而不是出分。

## 2. A 批：投递护栏（护栏从工具层下移到执行层）

### 2.1 现状与漏洞

限速检查写在 `src/main/agent/tools/shared.ts` 的 `browser_submit` 里，`runner.ts` /
`ego.ts` 的 `execute` 本身不校验。后果：

1. 任何新提交入口（以后的采集、批投、招呼语）都会绕过限速；
2. `agent-browser.json` 只记「今日次数 + 上次时刻」，App 重启后风控状态没有任何记忆；
3. 没有时间窗口，凌晨三点也能连投；
4. 只统计提交，翻页 / 搜结果这类**读操作完全不记账**——风控主要是访问频率触发的。

### 2.2 新模块 `src/main/browser/automation/guard.ts`

一个 `SubmitGuard`，纯逻辑 + 注入时钟（便于冒烟测试），状态仍存
`<root>/agent-browser.json`（**不新增根目录文件**，AGENTS 工作区一节的约定不变）：

```ts
// 段落形状（version 升到 2，旧文件读进来补默认值）
guard: {
  windowEnabled: boolean;
  sendWindows: string[];        // ["09:00-21:00"]，严格 HH:MM-HH:MM
  minIntervalSeconds: number;   // 沿用现有字段
  dailyLimitPerSite: number;    // 沿用现有字段
  navigateDailyLimit: number;   // 单站每日导航上限（读操作）
}
safety: {
  lockedUntil: string | null;   // ISO；过期即视为未锁
  reason: string | null;
  consecutiveErrors: number;    // 连续失败计数
}
usage: Record<host, { date, submissions, navigations, lastAtMs }>;
```

API：

| 方法 | 行为 |
| --- | --- |
| `checkSubmit(host, now)` | 依次判：锁未过期 → 窗口内 → 日上限 → 最小间隔；返回 `{ allowed, waitMs, reason, todayCount, remaining }` |
| `recordSubmit(host, now)` | 记账（**执行前**记，接触即计数，沿用现在的口径） |
| `checkNavigate(host, now)` | 导航预算（软：80% 时在审计步骤里提示，100% 时拒绝 `open`/`reload`） |
| `recordError()` / `recordSuccess()` | 连续失败 1/2/3 次分别退避 60/120/1800s，≥3 次写 `lockedUntil = now + 10min` |
| `lock(reason, until)` / `unlock()` | 人工/自动解锁；设置页显示锁状态与剩余时间 |

窗口解析失败**必须 fail closed**：保存时抛错拒绝写入（`HH:MM-HH:MM`、不跨午夜、不重叠），
读取到坏值时按「未配置窗口」处理但在设置页标红，绝不退化成「无限制」。这条是
BossHunter `throttle.py:105`（`SendWindowChecker`）的教训，照搬到保存校验里。

### 2.3 执行层落点

- `controller.ts` 的 `execute`：`input.tool === "browser_submit"` 时先 `checkSubmit` →
  不允许直接抛（错误文案给模型读）、需要等待就 sleep（保留现有 0–30s 抖动）→
  `recordSubmit` → 交给具体后端；后端抛错时 `recordError()`，成功时 `recordSuccess()`。
  一次只走一个后端，不会重复计数。
- `runner.ts` / `ego.ts` 的 `open` / `reload` 动作调 `checkNavigate` + 记账。
- `shared.ts` 删掉 `checkSubmitRate` / `recordSubmit` 调用，只保留「在场判定」与
  「展示摘要」两件事；限速参数不再出现在工具层。

### 2.4 随机化与突发惩罚

在 `checkSubmit` 返回的 `waitMs` 上叠加：

- 基础间隔：沿用 `minIntervalSeconds`（默认 90s），把现在的均匀抖动换成
  `N(μ, σ)`，`μ = interval`、`σ = interval / 4`，负值截到 0——比固定间隔更像人。
- 5% 概率追加 `U(2, 5)s`（「犹豫」）。
- 突发惩罚：最近 12 次提交里 45s 内 ≥6 次 → `+U(4, 7)s`；15s 内 ≥3 次 → `+U(1.2, 2.8)s`。

### 2.5 设置页

`BrowserAgentSettings` 增 `guard` 与 `guardState`（今日各站次数 / 剩余 / 锁状态 / 窗口）。
UI（`BrowserAgentSettings.tsx`）在现有「提交限速」卡片下补：

- 发送窗口开关 + 两个时间输入（保存时校验，非法态标红并禁用保存）；
- 导航预算（默认 400 次/站/日，可关）；
- 今日用量表（host / 提交 n/10 / 导航 n/400 / 上次提交时间）；
- 熔断锁横幅：锁定时显示原因与倒计时 +「解除锁定」按钮。

审批卡片（`ApprovalCard.tsx`）的 `browser_submit` 分支补一行「今天这个站第 3/10 单」，
让用户在批准前就知道额度。

### 2.6 验收

- 冒烟 `scripts/p6-guard-smoke.mjs`（jiti 直跑 TS，注入假时钟）：
  窗口外拒绝、窗口边界半开 `[start,end)`、坏窗口 fail closed、日上限、间隔对齐、
  突发惩罚只增不减、连续 3 次失败后 10 分钟锁、锁过期自动放行、跨「重启」
  （重读磁盘）状态保留。
- 手工：设置页改窗口 / 额度 → 断网重启 → 额度与锁仍在。

## 3. B 批：岗位去重键

### 3.1 设计

`Job` 增两个字段（`src/shared/types/domain.ts`）：

```ts
/** 来源平台（zhipin / liepin / 51job / zhaopin / "" = 手工录入）。 */
sourcePlatform: string;
/** 平台内的岗位 id（能从 URL 提取才有）。 */
sourceJobId: string;
```

新模块 `src/main/stores/domain/job-identity.ts`（纯函数，无 Electron 依赖）：

- `normalizeJobUrl(url)`：小写 host、去 `www.`、丢弃 fragment、丢弃追踪参数
  （`utm_*` / `from` / `ka` / `source` / `spm` / `ref`）、其余参数按 key 排序；
- `platformOfHost(host)`：已知站点 → 平台名，其余返回 `""`；
- `jobIdentity(job)`：优先 `sourcePlatform + sourceJobId`，其次归一化 URL，都没有 → `null`
  （无身份 = 永不判重，手工录入不会被误合并）。

`JobsStore` 内建一个 `Map<identity, jobId>` 索引（`useWorkspace` / `put` / `remove` 时维护），
新增 `ensure(patch): { job, created }`（对齐 `CompaniesStore.ensure` 的形状）。

**旧数据不迁移**：`reviveJob` 读到没有新字段的记录时，用 `platformOfHost(url)` 现算，
索引照样能建起来。

### 3.2 落点

- `agent/tools/domain.ts` 的 `job_create` 改走 `jobs.ensure`，返回
  `{ job, created, duplicateOf? }`；`created === false` 时提示语明确「已存在，已返回原记录」，
  让模型如实告诉用户，而不是又建一条。
- `ipc/domain.ts` 的 `jobsCreate` 也走 `ensure`（用户手点新建同样判重），返回类型改成
  `{ job, created }`；`preload` + `shared/types/ipc.ts` 同步，渲染层唯一调用点
  `JobEditDialog.tsx:97` 改成解构 `job`，`created === false` 时提示「已存在同名 / 同链接岗位」。
- `instructions.ts` 里「结果去重：job_list 里已有的不要重复建档」这句提示词降级为补充说明，
  真正的判重交给 store（提示词不可靠）。
- 岗位表（`JobsPage.tsx`）在标题旁给「已存在」不额外做 UI；冲突由返回值提示。

### 3.3 验收

- 冒烟 `scripts/p6-dedupe-smoke.mjs`：同一 URL 带不同 `utm_*` → 判为同一岗位；
  BOSS 的 `/job_detail/<id>.html` 与 `?securityId=` 形态 → 同一个 id；
  手工录入（无 url）两条同名 → 不合并；跨平台同名 → 不合并（对齐 BossHunter
  不做跨平台归一的口径）。
- 手工：会话里让 Agent 用同一个链接建两次，第二次回复「已存在」。

## 4. C 批：求职偏好 + 免费预筛 + 薪资算术

### 4.1 数据落点

新增工作区级单例 `<workspace>/job-search.json`（0600，跟着工作区走，与
`pipeline.json` 同级），`WorkspacePaths` 登记 `jobSearch`，`ensureWorkspaceDirs`
不需要建目录（文件级）。同步更新 AGENTS「工作区」一节与 `paths.ts` 注释。

```ts
interface JobSearchPreferences {
  version: 1;
  filters: {
    keywords: string[];          // 关键词，轮流搜索用（本期只存不用）
    cities: string[];
    salary: { min: number; max: number } | null;   // 月薪，单位 K
    allowInternship: boolean;
    allowOutsourcing: boolean;
    excludeCompanies: string[];  // 屏蔽公司（归一化后完整相等才算）
    excludeTitleWords: string[];
    excludeJdWords: string[];
    hrActiveMaxDays: number | null;
  };
  scoring: {
    minMatchScore: number | null;   // 低于此分标红，不自动投
    secondReview: boolean;          // 临界分二次复核，默认关
  };
}
```

### 4.2 `src/main/services/scoring/prefilter.ts`

纯函数 `prefilter(job, prefs): { pass: boolean; reason: string | null; hardScore: number }`，
顺序照 BossHunter `ai/prefilter.py:20-57`，全部零模型成本：

1. 实习信号（`实习 / intern / internship / 管培`）→ `allowInternship` 关时拦；
2. 屏蔽公司（NFKC + casefold + 去标点 + 去「股份有限公司 / 有限责任公司 / 有限公司」后缀，
   **要求完整相等**，避免「法本」命中「法本文化传媒有限公司」）；
3. 匿名公司正则 `^(?:[\u4e00-\u9fff]{2,4})?某.+（公司|企业|集团）$`；
4. 标题排除词 → JD 排除词；
5. HR 活跃度（`parseHrActiveDays`：「刚刚 / 今日 = 0、N 日内 = N、N 周 = 7N、N 月 = 30N、
   半年前 = 181」，先剔掉「来自 BOSS 直聘」这类水印文本）；
6. 薪资区间。

### 4.3 `parseSalaryRange(text)` 与区间算术

单列一个纯函数，带冒烟测试（这是本批最容易出错的地方）：

- 支持 `25-40K`、`25-40k·16薪`、`1.5-2.5万`、`20-30万/年`（÷12）、`300-500元/天`；
- **日薪 / 周薪 / 时薪显式视为无法解析**（否则「200-300 元/天」会被读成 0.2K 误杀）；
- 无法解析时的行为由 `filters` 决定（默认放行，不误杀）。

区间判断：`job.max < pref.min` 拦；`job.min > pref.max * 1.5` 拦；**有交集即通过**
（含端点相等）。

评分侧：把 `salaryFit` 由程序算好注入提示词（BossHunter `_salary_fit_summary` 的做法），
模型不再做区间算术，`practicalFit` 只解释「已知条件是否匹配」。

### 4.4 接线与 UI

- `tasks.ts` 的 `runJobMatch` 先跑 `prefilter`：不通过时**不写 `matchReport`**，
  而是写一个轻量标记 `Job.prefilterSkip = { reason, at } | null`（新字段，revive 缺省为
  `null`），岗位表的匹配度列显示「已跳过」+ 原因 tooltip；通过则清空标记、注入
  `salaryFit` 再调模型。这样「为什么没评估」在表里看得见，不依赖任务角标的历史。
- 新 IPC `jobSearch:get` / `jobSearch:save`；preload `jobSearch`。
- 设置 → Agent 设置 → 新增「求职偏好」节（`JobSearchSettings.tsx`，`SettingsSection`
  加 `jobSearch`）：关键词标签输入、城市、薪资区间、排除词、屏蔽公司、最低匹配分、
  二次复核开关。所有修改即时保存（沿用 `use-autosave.ts` 的模式）。
- 岗位表：`matchReport.score < minMatchScore` 的分数徽标加警示色（不改数据）。

外包识别（`allowOutsourcing`）本期只做**启发式**：标题 / JD 里出现
「外包 / 驻场 / 人力外包 / 劳务派遣 / 猎头」即判为外包。BossHunter 的厂商名单匹配
（`outsourcing.py` 的 `_company_key` + 完整相等）准确度更高，但名单要维护，等有真实
误判数据再补。

### 4.5 验收

- 冒烟 `scripts/p6-prefilter-smoke.mjs`：六类硬筛各一条正反例；薪资六种写法；
  日薪不被误算；`allowInternship` 联动（打开时薪资过滤不拦日薪岗位）。
- 手工：设置偏好 → 让 Agent 评估一个带排除词的岗位 → 回执说明跳过原因。

## 5. D 批：评分二次复核与失败分级

### 5.1 二次复核

仅当 `scoring.secondReview === true` 且首次总分落 `[68, 79]` 时触发一次独立复核。
合并规则照 BossHunter `scorer.py:437-477`，**按我们的五维实现**：

- 逐维取 `floor((首次 + 复核) / 2)`；
- 目标总分取 `floor((首次原始分 + 复核原始分 + 1) / 2)`（向上取整），把
  `目标总分 - 各维之和` 的余数逐个补给「首次 + 复核为奇数」的维度（每维最多 +1）；
- `caps` 取并集去重（最终分是 `min(raw, *caps)`，并集天然等于取严）；
- `hardGaps` 取并集去重；`summaryReason` / `roleSummary` 取复核版（首次为空时回退首次）；
- 复核请求失败 → 保留首次结果并在 `TaskState.result` 里注明「复核未完成」。

### 5.2 失败分级

`src/main/services/scoring/errors.ts`，`classifyScoringError(error)` 返回
`{ kind, retryable, hint }`，按 AI SDK 的错误类型分流（**不自拼 HTTP 判断**）：

| 类型 | 判据 | 动作 |
| --- | --- | --- |
| 结构不合法 / 越界 | `NoObjectGeneratedError` | 纠正提示重试 1 次（第 0 批的机制） |
| 输出被截断 | `NoObjectGeneratedError.finishReason === "length"` | `maxOutputTokens` ×2（上限 65536）重试 |
| 鉴权 / 额度 | `APICallError.statusCode` 401 / 403 | 直接失败，提示去设置里检查 Key |
| 限流 | 429 | 失败并把「稍后重试」写进 `TaskState.error`（SDK 的 `maxRetries` 已含退避） |
| 网络 | 其余 `APICallError` | 重试 1 次 |

`generateText` 的 `maxRetries` 默认已经是 2（`ai` 的 generate-text 文档）；这里改成**显式写 2**
并注释说明，避免以后换版本时默认值悄悄变化。重试只覆盖「请求失败」，不覆盖结构化输出不合法——
后者必须走第 0 批的纠正重试。

简历**不截断**：保持现状（BossHunter 的注释说得对——截断会删掉核心职责的唯一证据），
只在长度超过模型上下文预算时按 `agent/context.ts` 的口径压缩，并把压缩动作写进日志。

### 5.3 验收

冒烟 `scripts/p6-scoring-smoke.mjs`：合并规则（总和守恒）、caps 取严、各错误分类映射。

## 6. E 批：招呼语（P7 预研，本期只落地草稿 + 确认）

只做「生成 → 人工确认 → 锁定」这一段，**不发消息**；发送仍走 `browser_submit` 的门控。

- `Job` 增 `greeting: { text, source: "ai" | "manual", confirmedAt: string | null,
  styleNotes: string[] }`（旧数据为 `null`）。
- 生成用 `task` 类型 `job-greeting`（复用 `TaskManager`），提示词要求：
  岗位切入点 + 一条真实经历、40–90 字、硬上限 300 字、禁「赋能 / 闭环 / 抓手」类词、
  只允许引用简历里出现过的链接；超长保留草稿只提示精简，**不判失败、不反复改写**。
- 批次多样性：取最近 20 条已确认招呼语的「首个分句前 24 字」做签名，最近 8 条注入
  提示词 + 本地查重。
- 人工确认后 `confirmedAt` 非空：后续重生成不得覆盖（BossHunter 的
  `greeting-review.md` 状态规则），编辑走 CAS（带 `expectedText` / `confirmedAt`）。
- 详情弹层（`JobDetailDialog.tsx`）加「招呼语」区块：生成 / 编辑 / 确认 / 复制。

**本批要单独评审后再开工**，因为它是新的实体字段 + 新任务类型 + 新 UI 面的组合。

## 7. 文件落点汇总

```
src/main/services/scoring/            新增：rules.ts / prefilter.ts / errors.ts / index.ts
src/main/services/tasks.ts            改：越界校验、预筛、二次复核、失败分级
src/main/browser/automation/guard.ts  新增：SubmitGuard（窗口 / 熔断 / 预算 / 随机化）
src/main/browser/automation/settings-store.ts  改：guard + safety 段落、窗口校验
src/main/browser/automation/controller.ts      改：提交前检查与记账（唯一入口）
src/main/browser/automation/runner.ts, ego.ts  改：导航预算记账
src/main/stores/domain/job-identity.ts         新增：URL 归一 / 平台识别 / 身份键
src/main/stores/domain/jobs.ts                 改：ensure + 身份索引 + 新字段 revive
src/main/stores/job-search.ts                  新增：工作区级偏好单例
src/main/workspace/paths.ts                    改：jobSearch 路径 + 注释
src/main/agent/tools/domain.ts, shared.ts, instructions.ts  改：去重走 store、限速下移、提示词瘦身
src/shared/types/{domain,browser,ipc}.ts       改：新字段 / 新设置段 / 新 IPC
src/preload/index.ts                           改：jobSearch + jobsCreate 返回形状
src/renderer/src/components/settings/          改：BrowserAgentSettings；新增 JobSearchSettings
src/renderer/src/components/settings/SettingsModal.tsx  改：新节
src/renderer/src/components/chat/ApprovalCard.tsx       改：审批卡显示当日额度
src/renderer/src/components/modules/jobs/JobDetailDialog.tsx  （E 批）
scripts/p6-*.mjs                               新增：四个冒烟
AGENTS.md「工作区」+ docs/BROWSER-AGENT.md §3   改：新文件与新护栏口径
```

## 8. 明确不做（本期）

| 项 | 理由 |
| --- | --- |
| 采集会话 / 断点续采 / 城市产出判定 | 我们还没有长时采集任务；活动时钟那套是为 8 小时无人值守设计的，现在搬是过度设计。等「自动搜索」真正跑起来再单独立项 |
| HR 消息自动回复 / 主动打招呼 | 对外发消息的风险等级高于填表投递，且要读会话页（站点耦合最重的一块）。先在 E 批把招呼语做成「人工确认的草稿」 |
| 贝叶斯求职分析 / 冻结快照对比 | 样本量在这个阶段没有统计意义；漏斗（§9）够用 |
| 跨平台岗位归一 | BossHunter 自己也没做（同一岗位在 BOSS / 智联各存一行），不同平台的公司名与岗位名差异太大，误合并的代价高于重复 |
| 站点选择器 / 风控文案表 / `JOB_CLOSED_MARKERS` | 站点专属且会随改版失效；我们走 Agent 工具面，写死选择器等于退回脚本路线 |
| 跨进程浏览器文件锁 | 我们是单进程，`controller.ts` 的「一次一个任务」已经够；多进程是 CLI + web 才需要 |
| 多账号 | 工作区已经是天然的隔离单位，再加账号维度会与「数据跟着工作区走」冲突 |

## 9. 顺带项（D 批之后、低优先）

- **漏斗**：由 `timeline` + `matchReport.trace` 纯函数派生（已投 → 有回复 → 面试 → Offer），
  渲染层直接算，不加持久化字段。BossHunter 用 `score_reason` 前缀区分淘汰原因，
  我们的 `caps` / `hardGaps` 天然能做同样的事。
- **导出岗位 JSON / CSV**：需要一个 `csvSafe`（单元格以 `= + - @` 开头要前缀 `'`），
  防止 Excel 公式注入。
- **模型连通性预检**：对齐 BossHunter `web/preflight.py` 的结构化形状
  `{ id, title, status: pass|warning|error, message, detail, action }`，
  现在的设置页只有一句「连接成功 / 失败」。

## 10. 开放决策点（需要拍板）

| # | 问题 | 建议默认 |
| --- | --- | --- |
| 1 | 发送窗口默认开还是关 | **默认关**（保持现有行为），设置页标「推荐开启」，默认值 `09:00-21:00` |
| 2 | 间隔是否从固定 90s 改成高斯分布 | 改，`σ = interval / 4`；会改变用户体感的节奏 |
| 3 | 熔断锁是否跨重启 | **是**（这是本节的主要目的） |
| 4 | 导航预算默认值与开关 | 默认开启，400 次/站/日，80% 只提示 |
| 5 | `jobsCreate`（用户手点新建）是否也判重 | **判重**，并在弹层提示「已存在同名 / 同链接岗位」 |
| 6 | 求职偏好存工作区还是根目录 | **工作区**（`job-search.json`）：不同求职方向应该是不同工作区 |
| 7 | 二次复核默认开还是关 | 关（多一次模型调用，翻倍成本），设置里可开 |
| 8 | 招呼语字段放 `Job` 还是新集合 | 放 `Job.greeting`（与岗位 1:1，和定制稿 / 话术的键一致），E 批评审时定 |

## 11. 验证

```bash
pnpm typecheck                  # 每个批次都要过
pnpm build
./start-test.command --check    # 二者组合
```

新增冒烟（沿用 `scripts/p4-agent-guard-smoke.mjs` 的 jiti + 假时钟模式，不引入测试框架）：
- `scripts/p6-guard-smoke.mjs`：窗口 / 额度 / 熔断 / 持久化 / 突发惩罚；
- `scripts/p6-dedupe-smoke.mjs`：URL 归一与身份键；
- `scripts/p6-prefilter-smoke.mjs`：六类硬筛 + 薪资解析；
- `scripts/p6-scoring-smoke.mjs`：越界拒绝、合并守恒、错误分级。

界面（A / C 批）在隔离实例里手工走查，浅色 + 深色各一遍：

1. 设置 → 浏览器：改窗口 → 存非法值被拒 → 改回合法 → 重启实例 → 额度与锁仍在；
2. 设置 → 求职偏好：填排除词 → 岗位页评估被跳过 → 回执说明原因；
3. 岗位表：同一链接建两次 → 第二次提示「已存在」；
4. 审批卡：`browser_submit` 显示当日额度；
5. 深色下窗口输入框、锁横幅、用量表的对比度。

## 12. 排期（按依赖串行）

| 顺序 | 内容 | 估时 |
| --- | --- | --- |
| 1 | §1 越界夹紧修复 | 0.5 天 |
| 2 | §2 护栏（guard.ts + 执行层 + 设置页） | 1.5 天 |
| 3 | §3 去重键 | 0.5 天 |
| 4 | §4 偏好 + 预筛 + 薪资 | 1.5 天 |
| 5 | §5 二次复核 + 失败分级 | 1 天 |
| 6 | §9 漏斗 + 导出 + 预检 | 1 天 |
| 7 | §6 招呼语（单独评审后） | 2 天 |

A 批与 B 批互不依赖，可以并行；C 批依赖 B 批的 `ensure`（回填候选时要用去重）。

## 13. 实施记录（2026-12-03：第 0 批 + A 批）

### 已落地

**第 0 批 · 评分越界**

- 新增 `src/main/services/scoring/rules.ts`：五维上限 / `reportSchema`（每维用自己的
  `componentSchema(limit)`）/ `matchPrompt` / `correctionPrompt` / `buildMatchReport` /
  `capKindLabel`。从 `tasks.ts` 抽出来，纯依赖 zod + `@shared/types`，可被 jiti 直跑。
- `tasks.ts` 的 `runJobMatch` 走 `generateMatchReport`：捕获 `NoObjectGeneratedError`
  后追加 `correctionPrompt` 重试一次；`maxRetries: 2` 显式写出（SDK 默认也是 2）。
- `normalizeComponent` 从「夹紧」改为「越界抛错」，并拒绝非整数。
- 修掉的真实缺陷：模型把 `practicalFit` 写成 20（满分 10）以前会被静默夹成 10 分，
  现在是 schema 拒绝 + 一次纠正重试；仍失败则任务如实报错。

**A 批 · 投递护栏**

- 新增 `src/main/browser/automation/guard.ts`：`SubmitGuard`（时段 / 额度 / 导航预算 /
  退避 / 熔断 / 高斯间隔 / 突发惩罚）+ 纯函数 `parseSendWindow` / `normalizeSendWindows` /
  `isWithinWindows` / `reviveGuardState` / `sleepWithAbort`。时钟与随机数注入，便于冒烟。
- `settings-store.ts` 升到 version 2：`guard: { rules, safety, usage }` 取代顶层 `usage`；
  v1 文件读取时把 `usage[{date,count,lastAtMs}]` 合并进 `guard.usage`（额度不丢）。
  `save()` 里时段非法时**抛错**（IPC 把错误回给设置页），并把 `submit.*` 与
  `guard.rules` 的双份数字强制同步。
- `controller.ts` 成为唯一护栏执行点：`enforceGuard` 在 `execute` 开头跑，提交走
  `checkSubmit`（锁 → 退避 → 时段 → 额度 → 间隔，需要等就 `sleepWithAbort`），导航走
  `checkNavigate`（open / reload / back / forward / tab new）。**先记账再执行**；执行失败
  只记 `recordGuardError`（连续 3 次锁 10 分钟），成功记 `recordGuardSuccess`。
- `agent/tools/shared.ts` 删掉限速与抖动（连同 `SUBMIT_JITTER_MAX_MS` 与 `sleepWithAbort`
  的本地副本），只保留离场判定与提交摘要展示；`browser_submit` 的描述改成「被拒绝时如实
  转告，不要换入口绕」。
- 设置页 `BrowserAgentSettings.tsx` 的「提交限速」卡片扩展成「投递护栏」：锁横幅 +
  手动解除、日上限、期望间隔、发送时段开关与两个时间框（本地先校验 `HH:MM` 并
  `aria-invalid`）、导航预算、今日用量表（`currentHost` 行高亮）。
- `ApprovalCard.tsx` 的提交审批显示「今天「host」第 N/M 单」，锁定时显示锁定原因。
- 新 IPC：`agent:guard-get` / `agent:guard-unlock`（`GoodjobApi.agent.getGuardStatus` /
  `unlockGuard`）。`toPublic()` 的 `BrowserAgentSettings` 增 `guard: BrowserGuardStatus`。

### 偏差与取舍

1. **随机化换了实现**：计划写 `N(μ, σ)` + 5% 犹豫 + 突发惩罚，实现一致，但 σ 固定为
   `μ/4`（BossHunter 是 `(max-min)/4`，两边区间不同）。用户只填一个期望间隔，避免
   再加一个「间隔波动」字段。
2. **导航预算按动作计**：`tab new` 带 URL 也算一次导航（它确实发起文档请求）。
   `back` / `forward` / `reload` 用当前标签的 host；`open` 用动作里的 URL。
3. **`checkSubmitRate` 保留为兼容壳**：它现在转调 `checkSubmit` 并返回旧形状。工具层
   已经不再调用它，留着是给仓库外的脚本 / 冒烟用的；下一个批次可以删。
4. **失败记账只认 `browser_submit`**：页面结构变化、标签被杀这类错误不累计熔断——
   那不是「账号被盯上」的信号，锁账号反而挡了正常任务。
5. **`windowOpen=false` 时提交被拒**：冒烟里默认时段关闭（保持既有行为），所以
   `windowOpen` 在测试实例里是 `false`（当前真实时间不在 09:00-21:00）。这是预期。
6. **设置页每次打开拉一次状态**：没有做实时推送。护栏状态在一次会话内变化很快
   （提交、锁定），实时推送要新增 IPC 通道；本期先用「打开设置时拉一次 + 操作后刷新」。
   如果后面要做「锁定时顶栏提示」，那是另一次改动。

### 验证

- `pnpm typecheck`：通过。
- `pnpm build`：通过（只有既有的 Lexend 字体未解析提示，与本次改动无关）。
- `node scripts/p6-guard-smoke.mjs`：通过。覆盖时段解析 / fail closed、半开区间、
  按站额度与跨日重置、间隔扣减、突发惩罚、60/120/1800 退避与 10 分钟锁、
  手动解锁、导航预算 80% / 100%、跨重启持久化（新 store 读同一文件）、
  v1→v2 升级、坏文件回退。
- `node scripts/p6-scoring-smoke.mjs`：通过。覆盖五维越界逐项拒绝（含 `practicalFit=20`
  这个历史缺陷）、边界值合法、小数 / 负数拒绝、求和、单档 / 多档封顶取严、
  无效封顶丢弃、同档去重、组装阶段越界抛错、提示词上限一致性。
- `node scripts/p4-agent-guard-smoke.mjs`：通过（未回归）。
- `node scripts/p3-interviews-store-smoke.mjs`：通过。
- `node scripts/p6-ui-smoke.mjs light|dark`（隔离实例 + CDP）：设置页护栏卡片在浅 / 深
  两态渲染正常；发送时段开关能展开时间框，输入 `99:99` 时 `aria-invalid=true`；
  手工种入熔断锁与两站用量后，锁横幅（含原因与解锁时间）、「解除锁定」按钮、
  用量表（7/10 与 143/400、上次提交时间、当前站高亮）全部正确；点「解除锁定」后
  `getGuardStatus().lock` 变 `null`、横幅消失；跨午夜时段保存被 IPC 拒绝且磁盘规则不变。

### 未验证 / 已知限制

- **没有真实站点端到端**：`browser_submit` 的护栏拦截只在单测层面验证过（`SubmitGuard`），
  没有连真实 EGO LITE / 招聘站跑一次「第 11 单被拒」。需要用户账号与真实投递场景。
- **`node scripts/p3-notify-service-smoke.mjs` 失败**，与本批无关：在改动前的代码上
  （stash 掉本次改动）同样失败在 `canStorePassword` 断言，是那个冒烟脚本与当前
  `NotifyStore` 实现之间的既有偏差，未在本期处理。
- 审批卡的额度提示只在渲染层验证了「拿到数据」（通过同一 preload API），没有在真实
  工具审批流里弹一次卡片——需要配置模型 + 触发一次 `browser_submit` 才能走到。

## 14. 实施记录（2026-12-04：B / C / D / E 批 + §9 顺带项）

### 已落地

**B 批 · 岗位去重键**

- 新增 `src/main/stores/domain/job-identity.ts`：`platformOfHost` / `normalizeJobUrl` /
  `platformJobId` / `jobIdentity` / `deriveSource`。归一化丢 `utm_*`、`from` / `ka` / `spm` /
  `ref` 等追踪参数**以及 BOSS 的 `securityId`**（每次会话重签，留着会让同一条岗位判成两条），
  其余参数按 key 排序。已知平台按路径正则取 id，取不到再看参数名。
- `Job` 增 `sourcePlatform` / `sourceJobId`（旧记录在 `reviveJob` 里用链接现算，不写回磁盘）。
- `JobsStore` 内建 `Map<identity, jobId>` 索引（`create` / `update` / `remove` / 切工作区时维护），
  新增 `ensure(patch)`：命中返回 `{ job, created: false, duplicateOf }`，未命中才新建。
- `job_create` 工具与 `jobsCreate` IPC 都改走 `ensure`；`preload` 返回类型改成
  `JobCreateResult`；`JobEditDialog` 命中时不关弹层，显示「岗位库里已有这条」。
- 提示词里的「结果去重」降级成补充说明（判重交给 store）。

**C 批 · 求职偏好 + 预筛 + 薪资**

- 新增工作区级 `job-search.json`（`stores/job-search.ts` + `WorkspacePaths.jobSearch`），
  默认全部放行（不误杀已有岗位）；坏文件回退默认，不抛错。
- 新增 `services/scoring/salary.ts`：`parseSalaryRange`（K / 万 / 千 / 元 / 年薪 ÷12 /
  四位数无单位）与 `salaryRangesOverlap`（太低拦、超期望上限 ×1.5 拦、有交集放行）。
  **日薪 / 周薪 / 时薪显式视为无法解析**——这条是 BossHunter 的教训，`200-300 元/天`
  读成 0.2K 会误杀实习岗。
- 新增 `services/scoring/prefilter.ts`：六类硬筛 + 外包启发式 + `parseHrActiveDays`
  （先剔除「来自 BOSS 直聘」水印，「半年前」= 181 天）+ `normalizeCompany`
  （NFKC + 去标点 + 去法人后缀，**完整相等**才算命中）。
- `tasks.ts` 的 `runJobMatch` 先跑预筛：命中写 `Job.prefilterSkip` 并**不调模型**，
  任务算完成（用户设的规则生效了）；通过则清空标记。
- 新增 `services/scoring/salary-fit.ts`：薪资事实由程序算好注入提示词（`matchPrompt`
  加了 `facts` 参数），模型只解释城市 / 工作方式等其他条件。
- 设置 → Agent 设置 → 新增「求职偏好」页（`JobSearchSettings.tsx`）：薪资区间、实习 /
  外包开关、屏蔽公司、标题与 JD 排除词、HR 活跃度、最低匹配分、二次复核、关键词 / 城市。
- 岗位表：`prefilterSkip` 显示「已跳过」（tooltip 带原因），详情里显示完整原因与调整入口；
  低于最低匹配分的分数徽标加警示色（不改数据）。

**D 批 · 二次复核 + 失败分级**

- 新增 `services/scoring/merge.ts`：`mergeReviewOutputs` 按「逐维 floor 平均 + 余数补给
  两次相加为奇数维 + cap 取并集 + hardGaps 并集」合并，**总和守恒**（有冒烟断言）；
  `shouldSecondReview` 用闭区间 `[68, 79]`。
- `runJobMatch` 在临界分且开关打开时再评一次；复核失败**保留首次结果**并把原因写进回执
  （`reviewNote`），不静默当作已复核。`JobMatchTrace.reviewed` 记录是否走过复核。
- 新增 `services/scoring/errors.ts`：`classifyScoringError` 按 AI SDK 错误类型分流
  （结构不合法 / 截断 / 鉴权 / 限流 / 网络 / 中止），每类给一句可执行的下一步；
  `describeScoringFailure` 拼成任务失败信息。
- `generateMatchReport` 的纠正重试分两支：`finishReason === "length"` 时把输出上限翻倍
  （封顶 65536），其余才走纠正提示。

**E 批 · 招呼语**

- 新增 `services/scoring/greeting.ts`：提示词（40–90 字、硬上限 300、禁用黑话、
  只引用简历里的事实、注入最近 8 条开头）+ 本地质量检查（超长 / 黑话 / 开头重复 /
  感叹号，**只提醒不改写**）+ `normalizeGreeting`（超长保留原文，不截断）。
- `Job` 增 `greeting`（`text` / `source` / `confirmedAt` / `styleNotes` / `generatedAt`）；
  新任务类型 `job-greeting` 只出草稿，已确认的正文拒绝重生成（写回前再查一次）。
- 新 IPC `job-greeting:save`：CAS（`expectedText` + `expectedConfirmedAt`），
  冲突抛错不静默覆盖；再次保存正文时保留原确认时间。
- 岗位详情新增「招呼语」区块（`GreetingSection.tsx`）：生成 / 编辑 / 确认 / 复制，
  已确认的显示锁定徽标、超长与重复开头显示提醒。发送不在这里——仍走
  `browser_submit` 的门控。
- Agent 工具 `job_greeting_generate` + `job_search_preferences`。

**§9 顺带项**

- 漏斗：`renderer/src/lib/funnel.ts` 由 timeline + 流水线**按阶段位置**派生
  （不硬编码阶段名），岗位表头显示「已投递 N · 有回复 N · 面试 N · Offer N」，
  没有投递时不显示。
- 导出：`services/job-export.ts` 支持 JSON（完整快照 + 引用到的公司）与 CSV
  （表格列），`csvSafe` 防 Excel 公式注入（`= + - @` 前缀单引号）+ 标准引号包裹；
  CSV 带 BOM。岗位表工具条加「导出」下拉。
- 模型预检：`ModelProbeResult` 增 `checks: ModelProbeFinding[]`
  （`{ id, title, status, message, detail, action }`），设置页逐项展开，
  只展开需要处理的项。

### 偏差与取舍

1. **匿名公司不受「全空偏好」豁免**：BossHunter 同口径——没有可核实的公司名，评估本身
   没有意义。冒烟里显式断言了这一点。
2. **外包用启发式而非厂商名单**：名单要维护，等有真实误判数据再补（计划 §4.4 已写明）。
3. **二次复核只对 `job-match`**：招呼语与完整性报告没有「临界分」概念。
4. **导出走系统保存对话框**：脚本无法点原生对话框，所以 `p6-export-smoke` 用桩注入
   `dialog.showSaveDialog`，验证的是「拼载荷 → 落盘 → 回执」全链路；UI 侧只验证了
   下拉菜单与 IPC 入口存在。

### 验证

- `pnpm typecheck` / `pnpm build`：通过（只有既有的 Lexend 字体提示）。
- `node scripts/p6-dedupe-smoke.mjs`：通过。同链接带追踪参数 / `securityId` 判重、
  手工录入不合并、跨平台不合并、改链接后旧身份失效、删除后索引同步、重启后重建索引、
  旧数据靠链接现算。
- `node scripts/p6-prefilter-smoke.mjs`：通过。六类硬筛各正反例、薪资 14 种写法
  （含日薪不被误算）、区间判断边界、偏好清洗与坏文件回退。
- `node scripts/p6-scoring-smoke.mjs`：通过。越界拒绝、求和、封顶、复核合并总量守恒、
  封顶并集、失败分类、结构化预检。
- `node scripts/p6-greeting-export-smoke.mjs`：通过。提示词内容、质量提醒、保存规则、
  CSV 转义。
- `node scripts/p6-export-smoke.mjs`：通过。CSV 表头 / BOM / 公式注入、JSON 快照字段、
  取消不落文件。
- `node scripts/p6-guard-smoke.mjs` / `p4-agent-guard-smoke.mjs` /
  `p3-interviews-store-smoke.mjs`：通过（未回归）。
- `node scripts/p6-batches-ui-smoke.mjs light|dark`（隔离实例 + CDP）：求职偏好填屏蔽
  公司并落盘、切分区后仍在；岗位同链接建两次命中并提示原因；预筛跳过标记在表（已跳过）
  与详情（原因 + 调整入口）都正确；漏斗按阶段位置计数；招呼语保存确认后锁定、CAS 冲突
  被拒；导出下拉出现在工具条。浅 / 深两态截图均正常。
- `node scripts/p6-prefs-fix-smoke.mjs light|dark`（隔离实例 + CDP，偏好模块修复回归）：
  薪资单边留空落盘为 `{min, max: null}` 且跨重启保留；数字框非法输入不落盘、越界值被
  main 夹取（活跃度 9000 → 3650、最低分 250 → 100）并回填进框；400ms 内先改评分再改
  排除条件，两处都落盘；改完最低分后岗位表徽标立即带警示色、清空后立即恢复（不需要
  切模块重挂载）；`Job.hrActive` 经建档落库、在详情与编辑弹层回显。浅 / 深两态均通过。

### 未验证 / 已知限制

- **没有配模型跑真实评估**：预筛 / 二次复核 / 招呼语生成都只验证到「逻辑 + 界面」层，
  没有用真实 Key 跑一次「临界分触发复核」「生成招呼语并确认」。需要用户配置模型。
- **导出只验证到桩**：真实系统保存对话框与文件权限没在 UI 里点过。
- **`p3-notify-service-smoke.mjs` 仍是既有失败**（与本系列无关）。

### 后续可做

- HR 回复（复用招呼语的口径与问答库）、自动搜索（关键词 / 城市轮换，字段已就位）、
  采集会话与断点续采。见 §8 的理由。
