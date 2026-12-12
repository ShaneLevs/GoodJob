# 浏览器控制方案：EGO LITE

> 状态：**已接入（P4，2026-10-25）；EGO LITE 优先后端（2026-12-03）；
> 内嵌 agent-browser 回退下线，EGO LITE 成为唯一路径（2026-12-07）**。
> 实现落点 `src/main/browser/automation/`（ego.ts / controller.ts / actions.ts /
> guard.ts / settings-store.ts）。本文的"安全边界"与"验收清单"仍是实现与走查的准绳。

## 1. 结论

浏览器自动化只有一条执行路径：**用户本机安装的 EGO LITE**。

`EgoLiteDetector` 检测到可用的 `ego-browser` 命令行时，Agent 在 EGO LITE 的独立浏览器
窗口里执行任务（独立的 Chromium、用户自己的登录态）。EGO LITE 不暴露 GoodJob 自己的
UI webContents，实测访问 Boss 直聘不会触发保护程序。

未检测到 EGO LITE 时浏览器任务**直接失败**并引导用户安装：应用里没有内嵌浏览器，
也没有回退后端。

### 为什么下线了内嵌 agent-browser 回退

早前用 `agent-browser`（Rust CLI）经 `--cdp` 附着到应用内嵌 `WebContentsView` 的路径
会被招聘站点识别成自动化：BOSS 直聘一旦检测到 CDP 就自我重载、甚至关掉自己的标签
（见 §5 第 6 条）。这条路径在工作日投递场景里不可用，且它带来的「tab 锁定 / CDP
排除集 / 守护进程清理」全是围绕一个不该存在的威胁面做防护。整体下线后：

- 应用里不再有内嵌浏览器视图（`BrowserPanel` / `WebContentsView`），也没有
  `browser:set-bounds` / `Rect` 那条 IPC；
- 不再需要 CDP 端口、`--pin-tab`、target 对账与 daemon 清理；
- 依赖、打包 staging 脚本与 `extraResources` 一并移除。

被否掉的选项：

| 选项 | 否决原因 |
| --- | --- |
| 内嵌 `WebContentsView` + CDP 自动化 | 站点识别 CDP 后自我重载 / 关标签，投递场景不可用（已下线） |
| browser-use（Python） | 需打包 Python 3.10+ 运行时（数百 MB）、PyInstaller、额外公证 |
| browser-use-sdk（TS） | 只对接 Cloud，页面内容出本机，看不到用户浏览器 |

## 2. 运行时架构

```
renderer ──IPC──> main ── spawn ──> ego-browser nodejs（短命进程，stdin 收脚本）
                     │                    └──> EGO LITE TaskSpace（独立浏览器窗口）
                     └─ BrowserAutomationService（护栏唯一执行点）
```

- 一个 GoodJob 会话对应一个 EGO TaskSpace；每次工具调用起一个短命
  `ego-browser nodejs` 进程，main 把受控动作编译成固定脚本写进 stdin，模型拼不了
  Node 代码或 CLI。
- 脚本结果用标记行（`__GOODJOB_EGO_RESULT__`）回传 JSON；main 解析成模型视图并写审计。
- **一轮 run 结束只是停放**（`endTask` → `park`），页面留在 EGO LITE 窗口里：用户
  下一句「点第二个结果」接着用同一个页面，登录交接也是「他登完回来说一声」。
  停放超过 10 分钟、应用退出、删除工作空间才真正 `finish`；普通切换不关页面。
- 停放表住在 `BrowserAutomationService` 复用的那个 `EgoBrowserService` 实例里——
  每次任务新建实例会把表一起丢掉，表现为「第二个回合回到空白页」。

## 2.5 检测与安装

```
main startup
  └─ EgoLiteDetector
       ├─ 找到 ego-browser → EgoBrowserService（唯一执行路径）
       └─ 未找到           → 浏览器工具报错并引导安装（设置 → 浏览器）
```

- 检测不依赖用户 shell 的 PATH：除了 `PATH` 还查 `~/.local/bin`、`/opt/homebrew/bin`、
  `/usr/local/bin`；找到候选后实际执行 `ego-browser --version`，避免把失效的旧命令
  当成可用后端。
- `GOODJOB_EGO_BROWSER=/some/path` 可覆盖检测路径（走查脚本用它模拟「未安装」）。
- 设置页「浏览器」显示检测结果、版本和命令路径；未安装时给出
  `https://lite.ego.app/` 安装入口。

## 2.6 工具面

- 模型工具面：`browser_read` / `browser_act` / `browser_submit` / `browser_tab`。
  四个工具在 GoodJob 主会话、公司、岗位与投递三个场景注册；子 agent 只拿只读的
  `browser_read` / `browser_tab`（它们没有 `toolApproval`，写动作会绕过审批门）。
- 技能 `ego-browser` 与工具面同步：主会话能在系统提示里看到它，子 agent 通过
  `subagentSkills` 显式拿到。技能讲循环与报错对照，工具描述讲单步参数。
- EGO snapshot 的 ref 形态是 `[ref=1]`，由工具 schema 归一成操作参数，模型只需使用
  snapshot 返回的 ref。
- `tab list / new / switch / close` 映射到 EGO TaskSpace 的
  `tabs / newPage / page / close`；`click newTab=true` 先监听 popup，再接管新 Page。
  任务始终只有一个当前页。
- EGO LITE 的登录态和浏览数据由它自己的浏览器 profile 管理，本应用不读取或迁移。

## 3. 安全边界（这一节最重要）

### 威胁模型

浏览器任务跑在用户自己的浏览器资料里，所以边界不是「不给站点暴露我们的 UI」，而是
「模型只能发受控动作、不能借浏览器做任意事情」：

- **命令白名单**：模型构造不出枚举之外的动作；
- **审批门**：写动作逐步审批，提交双重门；
- **护栏**：提交 / 导航有限额与熔断；
- **审计**：每一步落 `logs/agent.log`，不含页面正文。

### 缓解措施

| # | 措施 | 说明 |
| --- | --- | --- |
| M1 | **命令白名单** | 模型永远不能拼脚本或 CLI 字符串；输出必须解析成受控动作枚举，再由 main 生成固定脚本 |
| M2 | **审计** | 每条动作与结果摘要写入 `<workspace>/logs/agent.log`（**不记录页面正文**） |
| M3 | **终止开关** | 用户中止 → 杀子进程（`SIGTERM`，必要时 `SIGKILL`），并结束 TaskSpace |
| M4 | **退出清理** | `before-quit` 收掉当前与停放的全部任务空间 |
| M5 | **投递护栏** | 见 §3.5：发送时段、单站额度（提交 + 导航）、失败熔断与随机节奏，全部在 `controller.execute` 唯一入口执行 |

### 3.5 投递护栏（P6-A）

实现：`browser/automation/guard.ts`（纯逻辑 + 注入时钟）+ `controller.ts`（唯一执行点）。

**为什么在 controller 而不是工具层**：限速原来写在 `agent/tools/shared.ts` 的
`browser_submit` 里，只有这一个工具会走它。以后加批投、招呼语、采集，任何新入口都会
绕过。现在 `execute` 先过护栏再执行动作，新增入口默认被保护；工具层只留「在场判定」
与「展示提交摘要」。

| 规则 | 默认值 | 说明 |
| --- | --- | --- |
| 发送时段 | 关闭，窗口 `09:00-21:00` | 半开区间 `[start, end)`。格式错、跨午夜、互相重叠**保存时直接抛错**，不退化成「不限制」 |
| 单站每日提交 | 10 次 | 按本地日历日重置；另一个站不受影响 |
| 单站每日上传 | 10 次（与提交共用上限值） | 独立计数（`uploads`），不占提交额度；不受发送时段与提交间隔约束 |
| 单站每日导航 | 400 次（0 = 不限制） | 只算 open / reload / back / forward / tab new；snapshot、点击、填写不占额度 |
| 提交间隔 | 期望 90s | 高斯分布（σ = μ/4），5% 概率 +2–5s「犹豫」，再叠加突发惩罚：45s 内 ≥6 次 +4–7s、15s 内 ≥3 次 +1.2–2.8s。等待按「距上次提交已过的时间」扣减 |
| 失败退避 | 60 / 120 / 1800s | 连续第 1/2/3 次失败；第 3 次同时写 10 分钟风控锁 |
| 熔断锁 | 10 分钟 | 跨重启生效（写 `agent-browser.json`），设置页可手动解除 |
| 安全验证冻结 | 本地当天 24:00 前 | 页面出现滑块 / 人机校验时按**站点**冻结，该站的提交、上传与导航全拒；挂在按日重置的用量行上（`usage[host].challengedUntil`），次日自动失效，设置页可提前解除 |
| 结构失败暂停 | 连续 3 次 → 暂停 10 分钟 | 「元素找不到 / ref 失效 / 选择器对不上」这类**页面结构**失败单独计数（`usage[host].structureErrors`），到阈值只暂停该站的**写动作**；不进退避阶梯、不写风控锁。写动作成功一次即清零 |

记账口径：**先记账再执行**（接触即计数，失败也算一次尝试），执行结果只影响连续失败计数。

**安全验证当日冻结**（口径借自 ghost-job 的防封指南）：滑块 / 点选 / 人机校验往往是封号
的前兆，继续点只会更近一步。检测在 `controller.execute` 每次动作**之后**跑
（`guard.ts` 的 `detectChallengeSignature`，只看 URL / 标题 / 正文的强特征，**不认「验证码」
这个词**——短信登录页也有验证码，那不是风控）；命中就把该站冻结到今天结束，并在工具结果里
带一个 `challenge` 字段告诉模型「立即停下、交回人工」。它不累加 `consecutiveErrors`：账号层
信号和「提交失败」是两件事，混在一起会让「第 3 次失败写 10 分钟锁」的口径失真。

**失败分类**（`guard.ts` 的 `classifyBrowserError`，报错文案 → 五类）：`challenge`
（安全验证 / 验证码 / 扫码，来自 main 自己的报错就足以判定）→ 冻结该站；`structure`
（元素找不到 / ref 失效 / 选择器不匹配 / 等元素超时）→ 只累结构计数，连续 3 次暂停写动作
并提示「先 snapshot 看页面、确认改版就更新 playbook」，**不退避重试**；`network`
（`net::ERR_*` / 连接被重置 / 超时）→ 维持旧行为，只有提交才累计熔断；`aborted`
（用户中止）与判不出来的 `other` → 不计数。读动作（snapshot / get / is / wait / scroll /
tab）不受结构暂停与验证码冻结影响——页面出问题时模型恰恰需要能读页面。
护栏状态与今日用量都在 `<root>/agent-browser.json`（0600，version 2；v1 的顶层 `usage`
在读取时合并进 `guard.usage`，额度不丢）。

命令白名单：

**允许**：`open` `back` `forward` `reload` `tab` `snapshot` `click` `dblclick` `fill` `type` `press` `hover` `focus` `check` `uncheck` `select` `scroll` `scrollintoview` `wait` `get` `is` `find` `upload` `screenshot` `keyboard` `mouse`

**禁止**（无论模型怎么说）：

- 网络劫持 / 请求改写 / 导出 cookie 或 storage / 任意脚本执行
- 导出登录态、切换 profile、安装扩展、指定可执行文件

> EGO LITE 下 `scrollintoview` / `is` / 带 `ref` 的 `get` 由 main 在执行前直接拒掉
> （`click` / `fill` / `hover` 会自动滚入视口，`is` 用 snapshot 判断），避免模型连着
> 调一个「成功但什么都不做」的 no-op。

**`upload` 的边界（附件简历）**：模型只给一个**文件名**，真正的路径由
`browser/automation/attachments.ts` 在 main 侧解析：只认工作空间 `uploads/`（用户上传）
与 `cache/exports/`（`resume_pdf_export` 生成的简历 PDF），做 realpath 越界校验（挡软链接）、
后缀白名单（PDF / PNG / JPG）与 20MB 上限；带路径、`..`、绝对路径在 schema 层就被拒。
上传**单独计数**（`usage[host].uploads`），不占 `submissions` 的每日投递额度，也不套发送
时段与提交间隔——它不是对 HR 发起投递。判定只看风控锁、连续失败退避与单站每日上传数
（与提交共用同一个上限值，默认 10），仍然**先记账再执行**。上传属写动作，每步走界面审批。

### 数据落盘

`agent-browser.json`（护栏规则 / 用量 / 熔断）与 `browser-playbooks.md`（平台适配模板）
在 `~/.goodjob/` 根目录，全局共用。EGO LITE 自己的浏览器资料由它管理，本应用不迁移、
不清空。

## 4. 打包

不需要打包任何浏览器二进制：EGO LITE 由用户自己安装，GoodJob 只在运行时调
`ego-browser` 命令行。

> 历史上曾经把 `agent-browser` 放 devDependencies、用 staging 脚本拷当前平台二进制进
> `resources/agent-browser` 走 `extraResources`。回退下线后这一整套（依赖、staging
> 脚本、`extraResources`、`supportedArchitectures`、Release workflow 的 staging step）
> 已全部删除。

## 5. 已知行为坑

1. **导航后 ref 失效**：`open` 之后旧 ref 全部作废，必须重新 snapshot。
2. **停放不是关闭**：一轮 run 结束页面还在 EGO LITE 窗口里；只有退出 / 删除工作空间 /
   超时才 `finish`。改 `endTask` 为直接关闭会让下一句从空白页重来。
3. **实例要复用**：`BrowserAutomationService` 必须复用同一个 `EgoBrowserService`，
   否则第二句话回到空白页。
4. **找不到任务空间**：用户手动关掉 EGO LITE 窗口 / TaskSpace 后，恢复会失败，
   这时静默开一个新的，不弹吓人的错误。
5. **站点检测到自动化会自己折腾**：遇到验证码 / 扫码 / 人机校验立即停下交回用户，
   该站当天会被自动冻结（`challengedUntil`），不要靠重试绕过；
   不要为了「绕过登录」去清 profile。

## 6. 与现有代码的接口

```
src/main/browser/automation/ego.ts        EGO LITE 检测、TaskSpace 停放、受控脚本执行
src/main/browser/automation/controller.ts 浏览器任务唯一入口 + 护栏执行点
src/main/browser/automation/actions.ts    受控动作枚举 + 白名单校验 + ExecuteInput
src/main/browser/automation/guard.ts      投递护栏（时段 / 额度 / 退避 / 熔断）
src/main/browser/automation/settings-store.ts  开关 / 限速 / 提交记账
src/shared/types/browser.ts               AgentStep / AgentStepEvent / 设置类型
src/shared/types/ipc.ts                   IPC 频道名 + GoodjobApi
src/preload/index.ts                      agent 事件订阅（窄接口）
src/renderer/src/lib/browser-backend.ts   顶栏胶囊状态机（纯函数）
```

顶栏右侧是**只读状态胶囊**（`renderer/src/lib/browser-backend.ts`）：

- 已装 EGO LITE：`EGO LITE · 已就绪`，任务运行中变成 `EGO LITE · 执行中` 并带脉冲点。
- 未装：`EGO LITE · 未安装`，tooltip 引导去设置安装。

它没有 onClick、没有 pointer 手势：任务在 EGO LITE 独立窗口执行，本窗口没有可点击的
浏览器入口。运行时真源是 main 的 `agent.getBackendStatus` 与 `agent:step` 的 `status`
心跳。

渲染层没有独立的审计面板：`agent:step` 事件只驱动胶囊的运行态，完整步骤落在
`logs/agent.log`（JSONL）。

## 7. 验收清单

- [ ] 设置 → 浏览器能显示 EGO LITE 检测结果、版本与命令路径
- [ ] 未装 EGO LITE 时顶栏胶囊读作「未安装」，浏览器工具报错并引导安装（不伪造成功）
- [ ] 冷启动 → Agent 打开页面 → 后续对话复用同一个 TaskSpace（不回到空白页）
- [ ] 中止任务后子进程与 TaskSpace 都不残留
- [ ] 一轮 run 结束后写 `logs/agent.log`，不含页面正文
- [ ] `browser_submit` 受额度 / 时段 / 熔断约束，被拒时如实回话
- [ ] `resume_pdf_export` 生成的 PDF 只落在 `/workspaces/<id>/cache/exports/`，且能被
      `browser_act` 的 `upload` 直接上传；越界路径 / 超 20MB / 非 PDF 被拒

## 8. 相关

- 选型总表：`docs/STACK.md`
- 硬约束：`AGENTS.md`
