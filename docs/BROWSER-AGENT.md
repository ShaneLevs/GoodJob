# 浏览器控制方案：agent-browser

> 状态：**已接入（P4，2026-10-25）；多标签改造（2026-10-26）；依赖升级复核 2026-12-02；
> EGO LITE 优先后端（2026-12-03）**。
> 定稿 2026-10-19，实现 2026-10-25；当前锁 agent-browser 0.45.0（2026-12-02 实测
> `--cdp` / `--pin-tab` / `batch --json` / `tab list --json` 可用）。
> 实现落点 `src/main/browser/`：`panel.ts`（多标签 WebContentsView 池）与
> `automation/`（cli.ts / actions.ts / target.ts / runner.ts / settings-store.ts）；
> 偏差与未做项见 `docs/plan/P4-browser-agent.md` 头部实施记录。
> 本文的"安全边界"与"验收清单"仍是实现与走查的准绳。

## 1. 结论

浏览器自动化有两层后端：

1. **首选 EGO LITE**：检测到用户电脑安装了 `ego-browser` 命令行时，Agent 在 EGO LITE
   的独立浏览器里执行任务。EGO LITE 不暴露 GoodJob 自己的 UI webContents，实测访问
   Boss 直聘不会触发内嵌 CDP 路径遇到的保护程序。
2. **回退内嵌浏览器**：未检测到 EGO LITE 时，继续用 `agent-browser`
   （`vercel-labs/agent-browser`）驱动内嵌 `WebContentsView`。设置页明确推荐安装，
   并提示 Boss 等站点在内嵌路径下的风控风险。

不引入 Python 的 browser-use。

- 它是 **Rust 原生二进制 + CLI**，不是 JS 库；npm 包内每个平台一个可执行文件（darwin-arm64 ≈ 9MB，整包 72MB 装了 7 个平台）。
- 通过 `--cdp <port>` 附着到**已经在跑的** Chromium，因此不需要下载 Chrome for Testing，也不会多开一个浏览器。
- 自带官方 `electron` skill，明确支持"连正在运行的 Electron 应用"。
- 定稿时已在本项目手工实测通过：`connect 9222` → `tab t2` → `snapshot -i --json` → `fill` / `click` / `open` / `batch --json` 全部有效。

被否掉的选项：

| 选项 | 否决原因 |
| --- | --- |
| browser-use（Python） | 需打包 Python 3.10+ 运行时（数百 MB）、PyInstaller、额外公证，崩溃要单独守护 |
| browser-use-sdk（TS） | 只对接 Cloud，页面内容出本机，且看不到内嵌浏览器 |
| 自己在 `webContents.debugger` 上实现 | 可行但 200–300 行动作空间要长期维护；保留为退路（见 §8） |

## 2. 运行时架构

```
renderer ──IPC──> main
                   ├── BrowserPanel（WebContentsView，分区 persist:browser）
                   └── BrowserAgent（spawn agent-browser）
                            │  --cdp 127.0.0.1:<随机端口> --session goodjob --json
                            └──> Rust 守护进程 ──CDP──> 面板的 webContents
```

**端口必须在 `app.ready` 之前确定**（`app.commandLine.appendSwitch("remote-debugging-port", String(port))`），所以做不到"任务期间才开"。定案：**启动时取一个空闲端口，常开，只监听 127.0.0.1**。

取端口的方式：先 `net.createServer().listen(0)` 拿到系统分配的空闲端口再关闭，然后写入 switch。不要硬编码 9222。

推荐的 spawn 形态：

```ts
spawn(agentBrowserPath, [
  "--session", "goodjob",
  "--cdp", String(port),
  "batch", "--json",
], { stdio: ["pipe", "pipe", "pipe"] })
```

- 单次任务用 `batch --json` 一次送多步，避免每条命令起一次进程。
- 输出是 `[{ command, success, result, error }]`，直接映射成审计日志（`logs/agent.log`）里的步骤。
- 常驻清单：`--session` 固定，避免多实例互相抢 tab。

## 2.5 多标签（2026-10-26）

面板是**完整的标签式浏览器**，用户与 Agent 共用同一套标签。

```
BrowserPanel          一个 Map<tabId, WebContentsView>，只有 active 那个挂到窗口上
  ├─ 标签条           渲染层 DOM：切换 / 关闭 / 新建（+）
  ├─ 工具条           后退 / 前进 / 刷新 / 地址栏 —— 只作用于活动标签
  └─ target=_blank    开成新标签（不再是「顶掉当前页」）
```

关键约定，改动时别踩：

1. **只有活动标签的 view 挂在窗口上**，其余 detach 但 webContents 活着（页面状态保留）。
   所以 `setBounds` / `setVisible` 只作用于活动那个，浮层让位依旧靠 `setVisible(false)`。
2. **Agent 的 `tab new` / `tab close` 绝不直接调 CLI**。CLI 的 `tab new` 会在同一个
   Chromium 里造一个我们拿不到 `WebContentsView` 的页面——用户看不见，等于 Agent 在
   隐形页面里点按钮。所有标签动作都过 `PanelDescriptor`（`target.ts` 头部注释），
   与用户操作的是同一组标签。`click newTab=true` 同理：先 `get attr href` 读出链接，
   再在我们的面板里开新标签。
3. **`--pin-tab` 的第一条命令不能带 pin**。会话尚未绑定标签时，`--pin-tab` 会尝试
   `Target.createTarget` 开新标签，而 **Electron 不支持这个 CDP 命令**，会直接报
   `CDP error (Target.createTarget): Not supported`。所以首次 `tab list` 走
   `AgentBrowserCli.run(args, signal, timeout, { pin: false })`，随后显式
   `tab <targetId>` 绑定，之后才是严格语义（绑定标签被关 → `tab_gone`，绝不回退）。
4. **同站多标签靠 targetId 分辨，不靠 URL**。旧的 URL/title 匹配在两个标签开同一个站时
   会串；`targetIdOf(webContents)` 是确定性的，URL 匹配只作为 DevTools 占着 debugger
   时的回退。
5. 标签上限 `MAX_TABS = 20`，关掉最后一个自动补一个 `about:blank`，面板不会空掉。
5.5 **网页能杀掉自己的标签，必须两道防线都留着**（2026-10-28 实测踩坑）：
   `WebContentsView` 托管的页面调 `window.close()` 会**真的销毁这个 webContents**
   —— Chromium 那条「脚本只能关掉自己开出来的窗口」的限制对 view 不生效（没有
   BrowserWindow 兜底）。BOSS直聘登录页就这么干过，症状是：页面空白、daemon 报
   `tab_gone`、点标签条弹 `Can't add a destroyed child view to a parent view`
   （主进程未捕获异常，IPC 不返回，界面看起来彻底空掉）。
   - 防线一（拦住）：每个文档 `dom-ready` 时注入 `window.close = () => {}`
     （`CLOSE_GUARD`）。只能拦住 `dom-ready` 之后的调用；页面在解析期就调 close
     的拦不住，这是 webContents 层没有「新文档脚本注入」钩子的已知限制
     （要彻底解决得上 `Page.addScriptToEvaluateOnNewDocument`，但那需要独占
     `webContents.debugger`，会挡住 DevTools 与 `targetIdOf`）。
   - 防线二（自愈）：`webContents.on("destroyed")` → `dropTab()` 摘牌 + 修
     `activeId` / `attached` → 标签全没了就补一个（同 URL 15 秒内只补一次，防止
     「加载就自杀」的页面无限重建）。`buildState()` 也不再把死标签送进标签条。
   - `activate()` 里挂载前先查 `isDestroyed()`，`addChildView` 再包一层 try/catch；
     `ipc/browser.ts` 所有动作外面还有一层 `guard()` —— 面板的竞态不该变成主进程
     未捕获异常。
6. 登录态靠分区 `persist:browser` 持久保留：**用户手动登录一次，之后 Agent 就是已登录
   状态**，这是「用户先登录、Agent 再操控」这条产品路径的基础，不要改成临时分区。

## 2.6 EGO LITE 优先后端（2026-12-03）

```
main startup
  └─ EgoLiteDetector
       ├─ 找到 ego-browser → BrowserAutomationService 路由到 EgoBrowserService
       └─ 未找到           → 路由到现有 BrowserAgentService + WebContentsView
```

- 检测不依赖用户 shell 的 PATH：除了 `PATH` 还查 `~/.local/bin`、`/opt/homebrew/bin`、
  `/usr/local/bin`；找到候选后实际执行 `ego-browser --version`，避免把失效的旧命令
  当成可用后端。
- 一个 GoodJob 会话对应一个 EGO TaskSpace，页面 label（p1 / p2…）在多次短命
  `ego-browser nodejs` 进程之间保留。**一轮 run 结束只是停放**（`endTask` → `park`），
  页面留在 EGO LITE 窗口里：用户下一句「点第二个结果」接着用同一个页面，登录交接
  也是「他登完回来说一声」。停放超过 10 分钟、应用退出、切工作区才真正 `finish`。
  停放表住在 `BrowserAutomationService` 复用的那个 `EgoBrowserService` 实例里——
  每次任务新建实例会把表一起丢掉，表现为「第二个回合回到空白页」。
- 模型工具面不变，仍是 `browser_read` / `browser_act` / `browser_submit` /
  `browser_tab`。main 把受控动作编译成固定 EGO 脚本，模型不能拼 Node 代码或 CLI。
  四个工具在 GoodJob 主会话、公司、岗位与投递三个场景注册；子 agent 只拿只读的
  `browser_read` / `browser_tab`（它们没有 `toolApproval`，写动作会绕过审批门）。
- 技能 `ego-browser` 与工具面同步：主会话能在系统提示里看到它，子 agent 通过
  `subagentSkills` 显式拿到。技能讲循环与报错对照，工具描述讲单步参数。
- EGO snapshot 的 ref 形态是 `[ref=1]`，与内嵌 agent-browser 的 `@e1` 不同；两者都
  由工具 schema 转成操作参数，模型只需使用 snapshot 返回的 ref。
- `tab new / switch / close` 映射到 EGO TaskSpace 的 `newPage / page / close`；
  `click newTab=true` 先监听 popup，再接管新 Page。任务始终只有一个当前页。
- EGO LITE 的登录态和浏览数据由它自己的浏览器 profile 管理，本应用不读取或迁移。
- 设置页「浏览器」显示检测结果、版本和命令路径；未安装时给出
  `https://lite.ego.app/` 安装入口。未安装不阻断 Fallback，用户仍可使用现有内嵌路径，
  但涉及 Boss 直聘等站点时 Agent 应先说明风控风险并建议安装。

## 3. 安全边界（这一节最重要）

### 威胁模型

CDP 端口是**本机任意进程都能连**的。开了它，等于把「我们这个 Electron 应用的全部 webContents」交给本机任何程序，包括：

- 面板里的第三方招聘页（`persist:browser` 分区，隔离了 cookie，但仍是活跃页面）；
- **我们自己的 UI 窗口**（实测 `tab` 列表里的 `t1` 就是 GoodJob 界面）。

也就是说：不设限的话，agent（或本机任何进程）可以点我们自己的「设置」「清除 Key」按钮。

### 缓解措施

| # | 措施 | 说明 |
| --- | --- | --- |
| M1 | 随机端口 + 仅 127.0.0.1 | Chromium 默认只绑定回环地址；不要加 `--remote-debugging-address` |
| M2 | **tab 锁定** | 每次任务先 `tab list`，按应用自身窗口（`BrowserWindow.getAllWindows()`）的 URL/title 建排除集滤掉 UI target；面板的每个标签都是一个 `WebContentsView`，用 `debugger` + `Target.getTargetInfo` 拿到它**自己的** CDP targetId（实测与 `tab list --json` 完全一致、跨导航稳定），从而确定性对账「我们的标签 ↔ agent 的 tab」。任务期间只能在**我们自己的标签集合**内切换。禁止"用当前默认 tab" |
| M3 | **命令白名单** | 模型永远不能直接拼 CLI 字符串；输出必须解析成受控动作枚举，再由 main 组装 argv |
| M4 | 审计 | 每条命令与结果摘要写入 `<workspace>/logs/agent.log`（**不记录页面正文**） |
| M5 | 终止开关 | 用户中止 → 杀子进程（`SIGTERM`，必要时 `SIGKILL`），并清理守护进程 |
| M6 | 退出清理 | `before-quit` 调 `agent-browser --session goodjob close`，再按 pid 兜底 kill |
| M7 | **投递护栏** | 见 §3.5：发送时段、单站额度（提交 + 导航）、失败熔断与随机节奏，全部在 `controller.execute` 唯一入口执行 |

### 3.5 投递护栏（P6-A）

实现：`browser/automation/guard.ts`（纯逻辑 + 注入时钟）+ `controller.ts`（唯一执行点）。

**为什么在 controller 而不是工具层**：限速原来写在 `agent/tools/shared.ts` 的
`browser_submit` 里，只有这一个工具会走它。以后加批投、招呼语、采集，任何新入口都会
绕过。现在 `execute` 先过护栏再交给后端，新增入口默认被保护；工具层只留「在场判定」
与「展示提交摘要」。

| 规则 | 默认值 | 说明 |
| --- | --- | --- |
| 发送时段 | 关闭，窗口 `09:00-21:00` | 半开区间 `[start, end)`。格式错、跨午夜、互相重叠**保存时直接抛错**，不退化成「不限制」 |
| 单站每日提交 | 10 次 | 按本地日历日重置；另一个站不受影响 |
| 单站每日导航 | 400 次（0 = 不限制） | 只算 open / reload / back / forward / tab new；snapshot、点击、填写不占额度。80% 时在审计里提示 |
| 提交间隔 | 期望 90s | 高斯分布（σ = μ/4），5% 概率 +2–5s「犹豫」，再叠加突发惩罚：45s 内 ≥6 次 +4–7s、15s 内 ≥3 次 +1.2–2.8s。等待按「距上次提交已过的时间」扣减 |
| 失败退避 | 60 / 120 / 1800s | 连续第 1/2/3 次失败；第 3 次同时写 10 分钟风控锁 |
| 熔断锁 | 10 分钟 | 跨重启生效（写 `agent-browser.json`），设置页可手动解除 |

记账口径：**先记账再执行**（接触即计数，失败也算一次尝试），执行结果只影响连续失败计数。
护栏状态与今日用量都在 `<root>/agent-browser.json`（0600，version 2；v1 的顶层 `usage`
在读取时合并进 `guard.usage`，额度不丢）。

命令白名单：

**允许**：`open` `back` `forward` `reload` `tab` `snapshot` `click` `dblclick` `fill` `type` `press` `hover` `focus` `check` `uncheck` `select` `scroll` `scrollintoview` `wait` `get` `is` `find` `screenshot` `keyboard` `mouse`

**禁止**（无论模型怎么说）：

- `network route` / `unroute` —— 可篡改页面请求，等于 MITM 用户自己
- `cookies` / `storage` / `state` —— 导出登录态，属于凭据外泄
- `eval` / `pdf` / `trace` / `profiler` / `dashboard` / `install` / `upgrade` / `close --all`
- 任何 `--profile` / `--executable-path` / `--extension` / `--init-script` —— 越过面板分区
- `--allowed-domains` 在 `--cdp` 模式下会被拒绝，不能用来当白名单

> `tab` 的四个子命令（`list` / `new` / `switch` / `close`）对模型开放，但只接受
> **我们自己标签的 id**（`tab_<hex>`），不接受 CDP targetId；`new` / `close` 的落点是
> `PanelDescriptor`，不是 CLI。模型构造不出 `tab close --all` 之类的东西（枚举之外无命令）。

> 如果将来确实需要 `eval`（例如读取 SPA 的 JSON 数据），必须限定在面板 tab、且结果只回传给 main 做结构化解析，不能原样回灌给模型。

### 数据落盘

agent-browser 自己的状态目录是 `~/.agent-browser`，**不在 `~/.goodjob` 里**。这是我们既有约定的一处偏离，需要在设置页里如实告知用户；不要尝试改 `HOME`，会破坏它自己的会话恢复。

## 4. 打包

### 只带当前平台的二进制

不要把 `agent-browser` 列为运行时 `dependency`（会把 7 个平台的二进制塞进 `app.asar`，+72MB）。做法：

1. 放 `devDependencies`，锁精确版本；
2. 打包前跑一次 staging 脚本，把**当前平台**的二进制复制到 `resources/agent-browser`；
3. `electron-builder.yml` 用 `extraResources` 带进去。

```yaml
extraResources:
  - from: resources/agent-browser
    to: agent-browser
```

运行时路径：`process.resourcesPath + "/agent-browser"`（打包后）／仓库内 `resources/agent-browser`（开发时）。

### 双架构打包与两代包布局（2026-12-06）

macOS 的 Release job 在一台机器上同时打 x64 与 arm64：`stage-agent-browser.mjs --arch x64,arm64`，
两个架构的原生二进制都要进 `resources/agent-browser`，运行时按 `process.arch` 自己挑。

`agent-browser` 0.45.0 起原生二进制搬到平台包 `@agent-browser/cli-<os>-<arch>/bin/agent-browser`，
npm 包自己的 `bin/` 只剩本机架构那一份（postinstall 硬链接）。因此：

1. **staging 脚本兼容两代布局**：先找 `node_modules/agent-browser/bin/<name>`（0.39），
   找不到再找平台包（直接安装的，或 pnpm 的
   `node_modules/.pnpm/@agent-browser+cli-<os>-<arch>@*/node_modules/@agent-browser/cli-<os>-<arch>/bin/agent-browser`）。
   两处都没有时报错要列出试过的路径与需要的平台包版本，不能只说「先 pnpm install」。
2. **pnpm 要装上另一架构的平台包**：`pnpm-workspace.yaml` 里
   `supportedArchitectures.cpu = [current, x64]`。mac arm64 上因此同时装 darwin-arm64 与
   darwin-x64；Windows / Linux 的 x64 runner 本来就只要自己的，不会多装别的平台。
   **不要**把七个平台的 `os` 全放开——本地 `node_modules` 会白涨几十 MB。
3. `scripts/stage-agent-browser-check.mjs` 是这套解析的纯函数断言（临时目录搭假布局，无网络）。
   改路径规则时先跑它。

### 签名与公证

嵌套的原生可执行文件是 macOS 公证最常见的失败点：

- `@electron/osx-sign` 会遍历 app bundle 内的 Mach-O 一并签名，但 npm 上的二进制可能带 ad-hoc 签名，需要**强制重签**（`sign` 阶段加 `--force`，必要时先 `codesign --remove-signature`）；
- `hardenedRuntime: true` 保持开启；Rust 二进制不需要 `allow-jit` 之类额外 entitlement；
- 交付前必须验证：

```bash
codesign -dv --verbose=4 "GoodJob.app/Contents/Resources/agent-browser"
codesign --verify --deep --strict --verbose=2 "GoodJob.app"
spctl -a -vvv -t install "GoodJob.app"
```

- 首次 `spawn` 若被杀，先怀疑 Gatekeeper 而不是路径写错；`log stream --predicate 'process == "amfid"'` 能看到原因。

### 版本

固定 `agent-browser@0.45.x`（定稿时本机装的是 0.27，缺 `tab --url` 与 `--pin-tab`）。启动时执行 `agent-browser --version` 记进日志，避免"用了新命令但二进制没升级"。

## 5. 已知行为坑

1. **视口外的元素点不中**：实测 `click @ref` 在元素 `y` 超出视口时会落到 `<html>`（坐标 434/728，视口高 727）。动作序列必须 `scrollintoview` → `snapshot`（ref 可能变） → `click`。
2. **导航后 ref 失效**：`open` 之后旧 ref 全部作废（报 `Unknown ref`），必须重新 snapshot。
3. **多个 target**：UI 窗口与面板同时在列，必须显式锁 tab（M2）。
4. **守护进程残留**：应用崩溃后 daemon 可能活着，退出钩子要兜底清理。
5. **`tab_gone` 有三种来源**：用户手动关标签、网页自己 `window.close()`、渲染进程
   挂掉。三种都走同一条恢复路径（`dropLock()` → 下一步重新 `tab list` 锁定），
   错误文案里不要只写「用户关的」。
6. **站点检测到 CDP 会自己折腾，run 结束必须断开 daemon**（2026-10-28 对照实验实测）。
   BOSS直聘登录页在纯 `WebContentsView` 里 50 秒纹丝不动；一旦 daemon attach 上
   CDP，7.7 秒时它调 `window.close()` 杀掉自己的标签（就是上面 5.5 那条的诱因）；
   加守卫拦住后，它改成每 1–8 秒 `location.reload()` 一次。**断开 daemon 会话后
   重载循环立刻停**（实测断开后 32 秒零导航）。
   所以 `BrowserAgentService.endTask()` 在 run 结束时做两件事：`cli.closeAsync()`
   断开会话 + `settleTab()` 停下锁定标签的加载。验证过「断开后重新 attach 仍能
   `tab list` / 绑定 / snapshot」，不会把下一个任务搞废；重复 close 幂等。
   - 用 `closeAsync()` 不用 `close()`：后者是 `spawnSync`，最长会把主进程卡 5 秒，
     而 run 刚结束正是最不该卡的时机（退出路径仍用同步的 `killAll`）。
   - 我们**不承诺**冻结页面 JS：纯 `setInterval` 的自我重载与 CDP 无关，断开会话
     也停不下来。能保证的是「没有 agent 侧命令 + 会话已断」。

## 6. 与现有代码的接口

```
src/main/browser/panel.ts                多标签 WebContentsView 池 + 标签状态
src/main/browser/automation/cli.ts       定位二进制、探测版本、spawn/batch、解析 JSON
src/main/browser/automation/ego.ts       EGO LITE 检测、TaskSpace 持久化、受控脚本执行
src/main/browser/automation/controller.ts 后端路由：EGO LITE 优先、内嵌回退
src/main/browser/automation/actions.ts   受控动作枚举 + 白名单校验 + argv 组装
src/main/browser/automation/runner.ts    任务循环：snapshot → 决策 → 动作 → 审计
src/main/browser/automation/target.ts    tab 解析与锁定（面板 target id）
src/main/browser/automation/settings-store.ts  开关 / 限速 / 提交记账
src/shared/types/                        AgentStep / AgentStepEvent 类型 + IPC 频道名
src/preload/index.ts                     agent 事件订阅（窄接口）
src/renderer/src/components/browser/     BrowserPanel 工具条 + 顶栏入口（agent:pane-open）
src/renderer/src/lib/browser-backend.ts  顶栏形态状态机（胶囊 / 地球按钮，纯函数）
src/renderer/src/components/chat/ApprovalCard.tsx  审批卡片（AI Elements confirmation）
```

**面板是后台的**：任务开场不再把浏览器摊到前台，读取 / snapshot 全程静默，只在顶栏
亮运行态。顶栏右侧的浏览器入口按后端分两态（`renderer/src/lib/browser-backend.ts`）：

- **EGO LITE 可用**（`preferred === "ego-lite"`）：显示一枚**不可点击**的状态胶囊
  `EGO LITE · 已就绪`，任务运行中变成 `EGO LITE · 执行中` 并带脉冲点。任务在 EGO LITE
  独立窗口执行，本窗口的内嵌面板不是执行路径，所以这里不给入口；tooltip 里有版本、
  安装路径与「登录 / 验证码请在 EGO LITE 窗口完成」的说明。
- **未装 EGO LITE**（`preferred === "embedded"`）：保留顶栏地球图标按钮，点开内嵌面板；
  Agent 在后台跑时图标亮「agent 控制中」。

两态的运行时真源是 main：检测结果来自 `agent.getBackendStatus`，运行后端来自
`agent:step` 的 `status.backend`——两个后端各自在自己的 `pushStatus()` 里声明身份，
只有被 `BrowserAutomationService` 选中的 service 会 push，所以胶囊不会显示成另一条路径。
用户批准浏览器写动作（browser_act / browser_submit）时渲染层才打开内嵌面板——那一刻
他需要看见 Agent 点了哪、填了什么（EGO LITE 下则在他的独立窗口里看）。审批卡片不进
思维链，放在工作过程外面。设置里的「自动通过所有请求」（默认关）打开后不再弹卡片，
也不再因为批准而打开面板。

`BrowserPanel` 通过 `agentTabs()` / `createAgentTab()` 暴露受控标签接口，UI 与 Agent 共享同一组标签；
其余标签池细节留在 main。

渲染层没有独立的审计面板：`agent:step` 事件只驱动工具条的运行态，完整步骤落在
`logs/agent.log`（JSONL）。

## 7. 打包后验收清单

- [ ] `app.isPackaged` 下能解析到 `process.resourcesPath/agent-browser`
- [ ] `--version` 与锁定版本一致
- [ ] `codesign --verify --deep --strict` 通过，`spctl` 通过
- [ ] 冷启动 → 面板加载站点 → agent 能 `tab` 到面板并 snapshot
- [ ] UI 窗口不在任务动作范围内（日志里能看到锁定的 target id）
- [ ] 中止任务后子进程与 daemon 都不残留（`pgrep -fl agent-browser`）
- [ ] 安装包体积增量 ≈ 9–10MB（不是 72MB）

## 8. 退路：自研 `webContents.debugger` 实现

如果公证或端口不可接受，按同一套接口换实现：

- `debugger.attach("1.3")` 后调 `Accessibility.getFullAXTree` + `DOM.describeNode` 生成 ref 表；
- 点击用 `DOM.getBoxModel` + `Input.dispatchMouseEvent`（记得先滚动到视口内）；
- 输入用 `Input.insertText`；
- 截图用 `webContents.capturePage()`（注意窗口的 `capturePage` 拍不到子视图）。

上层 `BrowserAgent` 接口与 `AgentStep` 类型不变，只需替换 `agent-browser.ts`。

## 9. 相关

- 选型总表：`docs/STACK.md`
- 硬约束：`AGENTS.md`
