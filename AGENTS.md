# AGENTS.md

GoodJob：一个本地优先的求职助手桌面端，浏览器任务交给本机安装的 EGO LITE 执行。选型理由见 `docs/STACK.md`。

## 硬约束

1. **UI = shadcn/ui（Radix 原语）+ Tailwind 4；AI 对话区按 AI Elements 的 pattern 组装。**
   - 基础组件是**源码入库**的：`src/renderer/src/components/ui/`（registry 的 `radix-rhea` 风格）。
     加组件用 `pnpm dlx shadcn@latest add <name>` 或取
     `https://ui.shadcn.com/r/styles/radix-rhea/<name>.json`，落盘后把 `from "cn"` 改成
     `from "@/lib/utils"`、`@/registry/...` 改成 `@/components/ui/...`。
   - 样式只写 Tailwind utility + `globals.css` 的 token，**不新增全局 CSS 文件**，
     也不引第二套组件库（MUI / Chakra / Mantine / lobe-ui 都不行）。
   - AI Elements 是 pattern（`https://ui.shadcn.com/docs/ai-elements/base/<name>.md`），不是包：
     别装 `vercel/ai-elements`（2026-11 底废弃），按上游结构组合 message / bubble /
     message-scroller / input-group。
   - **状态变体只能通过 `globals.css` 的 `@custom-variant` 桥接**：registry 源码写
     `data-checked:` / `data-open:` / `data-horizontal:`，Radix 发的是
     `data-state="checked"` / `data-orientation="horizontal"`。删掉桥接，开关和弹层动画静默失效。
2. **渲染层不碰 Node。** `sandbox: true` + `contextIsolation: true` + `nodeIntegration: false`。
   新增能力走 main 实现 + preload 窄接口，不要为省事放开 nodeIntegration。
3. **凭据只在 main。** API Key 用 `safeStorage` 加密存**配置目录的** `models.json`
   （目录 0700 / 文件 0600），不进渲染层、不进日志、不进仓库。
4. **不伪造回复。** 未配置模型时返回 `llm_not_configured` 并引导去设置；不内置 mock provider。
5. **应用里没有内嵌浏览器；浏览器任务只在 EGO LITE 里跑。** 旧的内嵌
   `WebContentsView` + agent-browser（CDP 附着）路径已整体下线——招聘站点会识别那条 CDP
   会话并触发风控。没有 `BrowserPanel` / `browser:set-bounds` / `Rect` 这些概念，
   内容是纯 DOM 卡片。
6. **preload 必须打成 CommonJS。** 沙箱化 preload 不支持 ESM，产物固定 `out/preload/index.cjs`。
7. **浏览器自动化只走 EGO LITE。**
   - 每次任务开始检测 `ego-browser`（PATH + 常见安装目录，只认能执行 `--version` 的路径）；
     未检测到就报错并引导用户去设置安装——没有回退后端。设置页必须显示当前检测结果。
   - 主 Agent 走 EGO 官方 skill 的脚本模式：`ego_skill` 读当前安装版本的指南，
     `ego_run` 执行模型写的 JS（`ego-browser nodejs`）。main 只做审批、同会话串行、
     超时 / 中止、环境变量注入（`GOODJOB_UPLOADS_DIR` / `GOODJOB_EXPORTS_DIR` /
     `GOODJOB_EGO_SPACE_PREFIX`）、输出截断与审计；不再做动作翻译。
   - **脚本就是本地代码执行**：审批是唯一硬门（`ego_run` 每次 user-approval，
     「自动通过所有请求」/「永久允许浏览器操作」两个开关除外）；提示词禁止 fs / fetch /
     子进程，但执行层不强制。
     改这里必须同步 `docs/BROWSER-AGENT.md` 的威胁模型与已知风险。
   - **工具面按场景注册**（`tools/index.ts`）：只有主 Agent（`agent`）拿 `ego_skill` /
     `ego_run`；子 agent 由 `subagentToolsFor()` 只拿只读的 `browser_read` /
     `browser_tab`（仍是受控动作，main 生成脚本；AI SDK 的子 agent 没有
     `toolApproval`）。非 `agent` 的残留 key 退化成只读上下文，不回落到主 Agent 工具面。
   - **任务空间隔离**：主 Agent 的脚本自己用 `process.env.GOODJOB_EGO_SPACE_PREFIX`
     开头命名 TaskSpace，任务收尾必须 `task.finish()`；子 agent 的只读工具仍按会话停放、
     按会话隔离（复用同一个 `EgoBrowserService` 实例），但子任务结束（成功 / 失败 / 中止）
     由 main 直接关闭它自己的空间，不留停放窗口。同一会话自己的脚本 / 动作串行执行。
   - 附件：脚本模式从 `GOODJOB_UPLOADS_DIR` 与 `GOODJOB_EXPORTS_DIR` 取绝对路径，
     文件名只来自 `upload_list` / `resume_pdf_export`；受控工具的 upload 仍由 main
     做 realpath / 后缀 / 20MB 校验。
   - 投递护栏（发送时段 / 单站额度 / 熔断）在脚本模式下**不拦截**，只保留设置项与
     审计参考；主 Agent 不再有 `browser_act` / `browser_submit`。
   - 禁止 `cookies` / `storage` / `state` / 网络劫持 / `install` / `upgrade` 这类
     浏览器内部能力；脚本也不应使用 fs / fetch / 子进程。细节见 `docs/BROWSER-AGENT.md`。
8. **AI 能力只走 AI SDK。** 模型调用、流式、工具循环、结构化输出、embedding、多模态、
   MCP 一律用 `ai`(7.x) + `@ai-sdk/*`(4.x) 的现成能力，不自拼 fetch/SSE、不自己写
   provider 适配层或 tool loop。
   - 新增供应商 = `agent/model-provider.ts` 里一个 protocol case + 设置页一个 preset，
     不是新 HTTP 客户端。
   - 流式一律走 UI message part（`text` / `reasoning` / `tool-*` / `source` / `file` /
     `data-*`），不要往自定义 `ChatEvent` 加通道。
   - OpenAI 兼容协议用 `@ai-sdk/openai-compatible`，**不要**用 `@ai-sdk/openai` 的 `.chat()`：
     后者只解析 `delta.content` / `tool_calls`，中转站塞在同一条 delta 里的
     `reasoning_content` 会被静默丢弃。它和 `ai` 发版节奏不一致，升级前先看
     `@ai-sdk/provider` 版本要和 `@ai-sdk/openai` 一致（当前 `provider@4.0.33` /
     `provider-utils@5.0.67`），否则 `LanguageModelV4` 两个副本会报类型不兼容。
   - 工具用 `tool({ inputSchema: z.object(...) })`——v7 是 `inputSchema`，老教程的
     `parameters` 编译不过。副作用动作走 `toolApproval`，不要靠 prompt 祈使。

## 知识库（先查再用）

训练数据停在 shadcn 旧版 / AI SDK 4-5，本项目跑 Tailwind 4 + AI SDK 7，都是破坏性版本，
**不要凭记忆写**。

- **AI SDK 7**：文档随包发布，`node_modules/ai/docs/`（`03-ai-sdk-core/`、`03-agents/`、
  `07-reference/`），与安装版本严格对应；类型以 `node_modules/ai/dist/index.d.ts` 为准。
  不用看 `05-ai-sdk-rsc`（Next RSC）与 `03-ai-sdk-harnesses`（外部 harness），与 Electron 无关。
  AI SDK 只跑在 main，产物过 `pnpm typecheck` 即可。
- **shadcn/ui**：`src/renderer/src/components/ui/*.tsx` 就是事实来源，改组件直接改文件，
  props 看类型定义。文档 `https://ui.shadcn.com/docs/components/<name>`（加 `.md` 取正文）。
- **Tailwind 4 没有 config 文件**：token 全在 `src/renderer/src/globals.css`（shadcn 变量 +
  壳层语义变量 + `@custom-variant` 桥接 + markdown 排版）。
- `src/main/agent/skills/` 是**产品内置技能**（简历写作 / 简历优化与判断 / 面试准备 /
  浏览器操作），注入模型上下文、按场景由 `skill_read` 加载。迁移前的 `.agents/`、
  `skills/x-*` 开发知识库已废弃，不要按它们写代码。

## 界面结构（渲染层）

四块，从外到内：**48px 顶栏 → 平铺的左栏 → 内容区（对话卡 + 右栏数据面板）**。

```
┌──────────────────────────────────────────────────────────────────┐
│ ● ● ●   [≡]                                 任务  EGO LITE  [▤] │ 48px 顶栏
├────────┬──────────────────────────────┬──────────────────────────┤
│🐝GoodJob│                              │ 简历 │ 岗位 | 公司 | 任务流 + │
│ 求职偏好│     对话（唯一，常驻）        │ ╭──────────────────────╮ │
│ 模拟面试│                              │ │   当前面板内容        │ │
│        │  [ 输入框 ]                  │ │  列表 / 档案 / 编辑器 │ │
│工作空间 ▾│                              │ ╰──────────────────────╯ │
│   ⚙    │                              │      ← 拖拽（无可见分割线）│
└────────┴──────────────────────────────┴──────────────────────────┘
   bg-shell         白卡片 rounded-2xl         白卡片 rounded-2xl
```

- **左栏只有四项**：`🐝 GoodJob`（品牌位 + 唯一对话入口）、`求职偏好`、`模拟面试`、
  `记忆`。简历 / 岗位 / 公司不再是左栏模块，它们在右栏页签里；记忆和求职偏好同理，
  是工作空间级的一整页，不占右栏页签。第一行就是品牌位（`brand: true`），点它回到
  Agent 首页；一列只出现一次 GoodJob。
- **右栏只属于主 Agent**：切到求职偏好或模拟面试时不渲染右栏、顶栏也不给面板按钮；
  左栏模块页（`jobSearch` / `interview`）各自占满内容区。页签状态留在 `ui.json`，
  切回 GoodJob 原样恢复。
- **顶栏是唯一放操作按钮的地方**：按钮永远在它控制的那一侧（左栏开关贴左，任务角标、
  EGO LITE 状态与右栏开关贴右）。48px 高，`pl-[92px]` 让出 macOS 交通灯（实测
  x 16–75 / y 19–30.5，中心 y≈24.5 落在中线上）。Windows 是 `frame: false` 的无边框
  窗口：原生标题栏与菜单栏都不要，左侧只留 8px，最右边是三颗自绘窗控
  （最小化 / 最大化·还原 / 关闭，`components/shell/WindowControls.tsx`，最大化状态由
  main 推送）。顶栏是 `drag` 区、body 是 `no-drag`；
  按钮 `variant` 用 `secondary` 表示"当前是展开的"。右侧是 EGO LITE 只读状态胶囊
  （已就绪 / 执行中 / 未安装），没有可点击的浏览器入口——见 `lib/browser-backend.ts`。
- **左栏不是卡片**：直接铺在 `bg-shell` 上，无描边无阴影——它属于窗口本身。选中项用
  `bg-foreground/[0.07]`（`bg-accent` 在这个底色上看不出来）。
- **内容块是白色卡片**：`rounded-2xl bg-card shadow-sm`，不带描边（靠 `--shell` 与 `--card`
  的明度差区分）。中栏是对话卡，右栏是数据面板卡，两块并列。
- **右栏页签容器**（`shell/PanelDock.tsx`）：默认按主区剩余空间分比例，对话占 40%、右栏占 60%；
  拖动后改成像素宽（420–760），双击手柄恢复 40/60。拖拽手柄本身不显示，只保留 8px 热区。
  「放大 / 退出放大」和面板开合一样是**顶栏按钮**，并排放在顶栏右侧；页签条上只有 `+`
  （开新页签）与各页签，没有第二个开合开关。放大时右栏占满主区，中栏 `invisible` 不卸载。页签管理：`+` 开简历 /
  岗位列表 / 公司列表 / 任务流，点岗位行走 `job:<id>` 面板，点公司行走 `company:<id>` 面板；
  同一 `(kind,id)` 只保留一个页签。宽度、开合、页签与当前页签都落 `ui.json`。
  页签支持鼠标中键关闭；右键页签给「关掉其他标签」/「关掉所有标签」（右栏不关，落在空态引导上）。
- **任务流页签**（`workflow` 页签，内容见 `modules/orchestrator/WorkflowPanel.tsx`）：任务流不再是
  对话卡右侧的独立面板，而是右栏里的一个普通页签，可手动从 `+` 打开。内容按当前对话取：有正在运行的
  工作流就展示运行中的，没有就展示上一次结束的；两者都没有时给空态。对话 key 由 `AgentPage` 经
  `ConversationPane.onActiveKeyChange` 上报到 `App`，再传给 `PanelDock`。
- **窄窗（< 1280）**：右栏改成盖在主区上的浮层抽屉（背景遮罩、无拖宽手柄、Esc 收起），
  不挤压对话列。窗口 `minWidth` 是 1280。
- **对话卡常驻**：模块页第一次进入才挂载，之后切模块只改 `visible / invisible`；切右栏
  页签、开合面板、放大 / 退出放大都不动对话卡。会话状态住在页面里的 `useChat` 上，卸载会
  `stop()` → main abort，整轮对话就废了。
- **定位上下文**：`main` 与模块层必须是 `position: relative`，模块层是 `absolute inset-0`。
  少一层 `relative`，模块层会逃到 `body`、以整窗尺寸盖住左栏（踩过一次：展开右栏时左栏
  变空白）。放大右栏时对话只 `invisible`、不缩宽，滚动锚定与流式消息都原样保留。
- **不要往卡片里塞折叠把手**：收起/展开只在顶栏。对话内容列 `max-w-3xl` 居中，容器变窄只
  收窄容器，不改内容列宽。

## 结构

```
docs/           PRODUCT.md（产品方案）、ARCHITECTURE.md（技术定案）、STACK.md（选型）、
                BROWSER-AGENT.md（浏览器安全）、plan/（分期计划）
src/main/       index.ts 入口；app/（window / security / context 装配）；
                agent/（runtime / context / instructions / model-provider / workflow /
                  dispatch-board / live-trace / inbox + tools/ 按会话组装 +
                  skills/ 内置技能，构建时 ?raw 内联）；
                browser/（automation/ EGO LITE 检测·指南缓存·原始脚本·护栏·审计·设置）；
                stores/（json-collection 底座 + conversations/resumes/models/notify/
                  preferences/workspaces/memory/job-search + domain/ 一个实体一个文件、
                  岗位身份键 job-identity）；
                services/（tasks 后台任务、scoring/ 评分·预筛·薪资·复核·招呼语·失败分级、
                  interview-review 面试独立复盘评估器、
                  notify 邮件、pdf-export、job-export 岗位导出、export/（PDF·Word·Excel·CSV
                  生成与授权目录安全校验）、model-probe、
                  voice/ 语音 TTS·ASR：AOQ 引擎 + 协议 + 原生 SDK 加载 +
                  官方模型 / 音色清单）；
                ipc/（index + 分域注册）；workspace/（paths 路径登记、uploads、
                  删除岗位的级联清理 job-removal）
src/preload/    contextBridge -> window.goodjob
src/renderer/   App / main / globals.css；config/modules 左栏菜单（GoodJob / 求职偏好 /
                模拟面试 / 记忆）；
                components/{shell, chat, browser, document, settings, onboarding, modules, ui}；
                shell/PanelDock 是右栏页签容器；modules/<域>/ 下既有模块页
                （orchestrator/AgentPage、interview/InterviewPage、job-search/JobSearchPage、
                memory/MemoryPage）
                也有右栏面板（resume/ResumePanel、jobs/JobsPanel 与 JobPanel、
                companies/CompaniesPanel 与 CompanyPanel）；
                components/ui/ai-elements 放 AI Elements 组件；routes/ExportRoute
src/shared/     三进程共用类型与 IPC 频道名（零依赖），types/ 下按域分文件 + index re-export
                （types/panel.ts 是右栏页签与 ChatFocus）
scripts/        图标管线（make-icons / render-svg）、dist-mac.sh、p*-smoke.mjs 一次性冒烟
```

## 工作空间

**一个工作空间 = 配置目录下一个文件夹，目录名是 ID**，给人看的名字只存索引（改名不动磁盘）。
**设置全局通用，数据跟着工作空间走。**

工作空间管理在左下角菜单：新建后立即切过去；改名只动索引；删除是**永久删除**，必须手动输入完整名字，至少保留一个。切换工作空间只改活动指针，**不打断**其他空间正在跑的 Agent / 工作流 / 后台任务：每个空间一个 `WorkspaceSession`（`src/main/workspace/session.ts`），store / runtime / workflow / inbox / tasks 都各一份。列表里的「工作中」由 `runtime.hasRunning() || workflow.hasActive() || tasks.hasRunning()` 计算，经 `workspace:busy` 推送。后台空间的 run 被渲染层切走后由 main 接管落盘（`readUIMessageStream` + 可能会话流），切回来用 `chat:live` / `chat:progress` 续上。
工作日志调度（`services/worklog` + `workspace/activity`）遍历**全部**工作空间；只有 `activity.json` 命中当天（发消息、改简历 / 岗位 / 公司 / 面试 / 偏好、上传、启任务）才生成，只开应用 / 切页签不算，没改动就不调模型、不写空日志。

```
~/.goodjob/                 0700
  workspaces.json           0600  索引：items[]（id / name / createdAt）+ currentId
  preferences.json          0600  基础设置：界面主题（深浅色 · 主题色 黑白/蓝/绿）、字号、
                                  深色文档预览、简历主题、自动检查更新、关闭窗口时留在后台
                                  （托盘 / 菜单栏）、新手引导完成标记
  models.json               0600  Agent 设置：模型供应商 + 模型能力 + 对话默认模型 +
                                  子 Agent 默认模型（空 = 跟随对话默认）+
                                  全局自动压缩阈值（默认 50%）+ safeStorage 加密 Key
  voice.json                0600  Agent 设置：语音模型 TTS / ASR（阿里云百炼 / 火山引擎，Key 密文）
  notifications.json        0600  Agent 设置：SMTP / IMAP 通知与确认邮件（密码密文）
  agent-browser.json        0600  Agent 设置：开关（默认开）+ 自动通过（默认关）+
                                  永久允许浏览器操作（默认关，审批卡片「永久允许」会打开）+
                                  投递护栏规则（发送时段 / 单站提交与导航额度 / 期望间隔）+
                                  今日各站用量（含安全验证冻结与结构连败暂停）+ 失败熔断锁
                                  （跨重启生效，version 2）
  browser-playbooks.md      0600  Agent 设置：投递平台适配模板（用户手编），投递前读进指令
  exports.json              0600  Agent 设置：用户授权的导出目录（Agent 只能往这里写）
  cache/                    0700  根级可再生缓存（不跟工作空间走）：models-dev.json
                                  = models.dev 模型库（设置页自动补全模型信息）、favicons/
                                  = 站点图标（链接前的小图标，按站点一个文件，14 天刷新；
                                  由 main 的 goodjob-favicon:// 伪协议提供）
  logs/                     0700  运行日志（跨工作空间统一，保留 7 天）：
                                  <YYYY-MM-DD>/runs.jsonl 主 / 子 Agent、工作流、后台任务、
                                  单次 AI 调用、浏览器动作、崩溃事件（JSONL，正文截断、Key 脱敏）
  workspaces/               0700
    <workspaceId>/          0700  ws_ + 12 位 hex
      conversations/        0700  一条对话一个 <key>.json（key = scope 或 scope#threadId，
                                  encodeURIComponent）+ threads.json 索引（标题 / 时间 / 条数 /
                                  归档时间；普通列表只显示未归档，永久删除只在设置 → 归档记录）
                                  + <key>.inbox.json 子任务回执
      resumes/              0700  主简历们：一份一个文件夹（resume.md / history /
                                  tailored/<jobId>.md 与 history / scripts 话术含定稿
                                  sidecar / reports 评分报告 / upload 参考文件）
      companies/            0700  一个公司一个 <id>.json（含工商信息 / 外部链接 / 劳动争议摘要 / 调研快照）
      jobs/                 0700  一个岗位一个 <id>.json（JD + 工作地点（Base地 / 详细地址 / 地图链接）+ 招聘者活跃度原文 + 匹配度 + 预筛跳过 +
                                  招呼语 + 投递时间线 / Offer / 备注，含来源平台与平台内 id）
      pipeline.json         0600  投递状态流水线（工作空间级：有序阶段 + 终态）
      job-search.json       0600  求职偏好（工作空间级，version 3：filters 是默认方案，分
                                  job 岗位侧（薪资 / 类型 / 标题·JD 排除词 / 活跃度 / 城市）
                                  与 company 企业侧（屏蔽公司 / 规模 / 双休 / 最晚下班 /
                                  劳动争议 / 缺数据放行）；cityProfiles 按城市只存与默认
                                  不同的字段，评估时按岗位 Base 地自动匹配，没配的城市走
                                  默认；另有最低匹配分与二次复核开关。旧配置读取时自动迁移）。
                                  评估前先过它；**Agent 可直接编辑的独立配置文件**（工具
                                  job_search_preferences / _update）
      interviews/           0700  一场 <id>.json（config + 逐轮记录 + 复盘状态 reviewStatus
                                  （idle / generating / ready / failed）与 reviewError + 结构化总评
                                  dimensions / roundAssessments；问答本体在 conversations/ 的
                                  interview:<id> 会话；结束后由 interview_finish 触发 main 侧
                                  services/interview-review 独立复盘评估器）
      workflows/            0700  GoodJob 工作流快照：一个对话一个 <key>.json
                                  （单 agent 任务不落这里）
      uploads/              0700  唯一上传落点（工作空间级，平铺，不分子目录；主 / 子 agent 与
                                  面试共用）。对话里的图片缩略图也从这里读
      ui.json               0600  右栏页签：侧栏开合 / 右栏开合 / 放大 / 宽度（默认 40/60 比例，
                                  拖拽后为像素宽）/ 页签 / 当前页签
      resume-pdf.json       0600  简历 PDF 导出排版（字号 / 行高 / 段间距 / 字体 /
                                  页边距 / 纸张），跟着工作空间走，Agent 导出共用
      activity.json         0600  最近 35 天有真实改动的日期；工作日志只在有改动时生成
      Memory/               0700  记忆目录：主 Agent 与所有子 Agent 共用一份
        Memory.md           0600  长期记忆，每次会话注入 instructions；**只在用户明确
                                    要求「记住」时才写**，Agent 不主动沉淀
        worklog/            0700  每日工作日志 <YYYY-MM-DD>.md：后台任务到点派子 Agent
                                    读当天运行日志生成，会话里只读（worklog_list /
                                    worklog_read），界面是左栏「记忆」页
      cache/  logs/         0700  cache/agent-screenshots；agent.log 浏览器审计、
                                  chat.log 每次 run 的收发元数据（不含 prompt 与正文）。
                                  完整运行日志（含截断正文）在根目录 logs/<date>/runs.jsonl
```

- 会话 scope：`agent`（唯一主 Agent，多线程 `agent#threadId`）/ `interview:<id>`（面试官，
  独立人格 + 语音）。`resume` / `companies` / `jobs` / `job:<id>` 只是**子 agent 内部 key**
  （`subagentConversationKey()` 产出），渲染层拼不出来；`job:<id>` 的旧对话文件留在磁盘上
  不读取。旧版的 `applications` scope 在启动时迁进 `jobs`。
- 简历配图：正文写 `upload/<fileName>`，`ResumeStore.readPhotoDataUrl()` 两级查找——先
  `resumes/<id>/upload/`（旧数据与"仅这份简历"的图），再工作空间 `uploads/`。两级都做 realpath
  越界校验。`resumes/<id>/upload/` 保留但不再有新写入。
- 设置全在根下、所有工作空间共用：字号 10–18px，主题 `system | light | dark`，简历主题存模板 id
  （`components/document/templates`：`mint` / `graphite` / `navy`，预览与 PDF 共用）。设置弹窗
  只分「基础设置 / Agent 设置」两组，不展示工作空间。
- EGO LITE 的浏览器资料（登录态、cookie）由它自己管理，`~/.goodjob/` 不保存也不迁移。
- 首次启动索引为空时自动建「默认工作空间」。旧版的根目录 `conversations`/`cache`/`logs` 迁进默认
  工作空间；旧版放在工作空间里的设置文件搬回根目录（不覆盖已有设置）。
- 实体 ID：`co_` / `job_` / `iv_` + 12 位 hex；引用存 id 不存内容。删除公司不级联
  （悬空引用由渲染层提示）；删除岗位走 `WorkspaceSession.removeJob`，连带清理该岗位的
  定制简历 / 话术（含历史快照）与模拟面试（含 `interview:<id>` 对话）。
- 旧版独立投递（`applications/<id>.json`、`applications/pipeline.json`）在启动时合并进
  `jobs/<id>.json` 与 `pipeline.json`；旧目录改名 `applications.migrated` 留档。
- 后台任务注册表只在内存：同 type 同 target 去重，退出 / 删除工作空间即停，不做断点续跑。
  三个类型：`job-match`（匹配度，含预筛与二次复核）/ `resume-integrity`（完整性）/
  `job-greeting`（招呼语草稿，不发送）。
- **子 agent 派发是后台的**：`subagent_dispatch` / `workflow_dispatch` 立刻返回，
  结果经 `WorkflowHooks` 写进收件箱（`agent/inbox.ts`），主对话那一轮还在跑就经
  steering `queue()` 插进下一步，已结束则由渲染层 `take()` 认领后自动续跑一轮——
  没有开关，回执总会被处理。回调通道只有 hooks，不要在工具 `execute` 里重新 `await` 子任务。
- **岗位判重靠身份键，不靠标题**：`sourcePlatform + sourceJobId`（由链接推出）优先，
  其次归一化链接（丢 `utm_*` / `securityId` 等追踪参数、参数排序）；两者都没有（手工录入）
  永不判重。Agent 的 `job_create` 与用户手点新建都走 `JobsStore.ensure`。
- 新增持久化数据先登记 `WorkspacePaths` 再由 `ensureWorkspaceDirs()` 建目录——**不要绕过
  工作空间往根目录写数据**；设置类反过来登记到 `RootPaths`（`rootPaths(root)`）。

## 发版

- **更新说明必须写清楚功能改动**：发版前先在 `docs/release-notes/<version>.md`（如
  `0.2.6.md`）写用户看得懂的说明，按「新增 / 改进 / 修复」分组，逐条讲清哪个功能变了、
  用户会看到什么、有什么限制或操作方式变化。不要只写 commit 标题，也不要只留一句 compare
  链接——自动生成的 changelog 只做附加。Release workflow 读不到这份文件会直接失败。
- 版本号只改 `package.json`；tag / CI 输入才是版本的唯一来源，别在本地先打 tag 再补版本。
  同时更新 README 下载表里写死的版本号与安装包链接。
- 发版顺序：`pnpm typecheck && pnpm build` → 写 release notes → 改 `package.json` 与 README
  → commit / push → `git tag vX.Y.Z && git push origin vX.Y.Z`，等 Release workflow 出包。
- **Beta 预览版**：版本号用 `X.Y.Z-beta.N`（如 `0.3.11-beta.1`），更新说明同样写
  `docs/release-notes/<完整版本号>.md`（如 `0.3.11-beta.1.md`）；Release workflow 看到版本号
  带 `-` 会自动把 GitHub Release 标成 prerelease、不占用 latest。README 下载表始终指向正式版，
  不要指向 Beta。用户在 设置 → 关于 打开「接收预览版更新」后才会升级到 Beta。
- 产品站（GitHub Pages）：`website/**` 有改动时 push 即自动部署；只改了别的内容、需要重发
  站点时用 `gh workflow run pages.yml` 手动触发。网址大小写：项目站路径就是仓库名
  `/GoodJob/`，`/goodjob/**` 在 GitHub 边缘节点直接 404，由账号根站仓库
  `ShaneLevs/shanelevs.github.io` 的 `404.html` 改写到 `/GoodJob/**` 兜底（该仓库是个人
  主页，`404.html` 不能删）。

## 验证

```bash
pnpm typecheck                  # tsconfig.node.json + tsconfig.web.json
pnpm build                      # 必须无警告级错误
./start-test.command --check    # 上面两项的组合入口
./start-test.command            # 隔离实例（数据在 .tmp/test-home）
```

- 界面改动必须浅色 + 深色各看一眼：`.dark` 下的 token 与 `@custom-variant` 桥接最容易在
  开关、弹层、标签页这类状态上出问题。
- UI 冒烟脚本不该被新手引导挡住：`scripts/lib/test-home.mjs` 提供 `markOnboardingDone(dataDir)`
  （启动隔离实例前写完成标记）与 `dismissOnboarding(evaluate, sleep)`（连上已在跑的实例后
  连点「跳过」关掉弹窗）。新加 UI 走查脚本按这两种入口接一个；`start-test.command` 启动的
  实例也已默认标记为看过（需要看引导时加 `GOODJOB_TEST_ONBOARDING=1`）。
- 动 IPC 时 `src/shared/types/` 与 `src/preload/index.ts` 同时更新；新增持久化目录同步更新上面
  「工作空间」一节与 `src/main/workspace/paths.ts` 的注释。
- 子任务链路改完跑 `node scripts/p6-inbox-dispatch-smoke.mjs`：它覆盖收件箱落盘 / 原子认领 /
 hooks 收尾（包括失败也写回执）。Agent 工具循环（`stopWhen` / `prepareStep` / 中途裁剪）改完跑
 `node scripts/p9-step-limit-smoke.mjs`：它用 mock 模型验证长任务不撞默认 20 步、接近预算时裁剪旧
 工具结果、裁剪后 steering 回执仍能投递。单次 AI 调用超时 / 重试改完跑
 `node scripts/p11-model-timeout-smoke.mjs`：验证超时后换连接重试、重试用尽报错、用户主动中止不重试；
 子 Agent 手动终止改完跑 `node scripts/p11-subagent-abort-smoke.mjs`：验证只停指定任务、失败原因标明
 用户手动终止、回执钩子照常触发、HTTP 连接确实被中止。工作流图校验 / 波次调度 / 同角色串行 /
 跳过传播 / 中断收尾 / 超时预算改完跑 `node scripts/p22-workflow-core-smoke.mjs`：超时预算一项验证
 单任务到点 failed 且依赖 blocked、整条 90 分钟预算耗尽会停掉在跑任务并 blocked pending，毫秒级注入不真等。
 模型自动切换 / 候选链 / 会话生效模型改完跑
 `node scripts/p13-model-fallback-smoke.mjs`：验证 401 切下一个、全失败聚合错误、用户中止不切、
 流式出正文前切 / 出正文后不重放、视觉与停用 / 缺 Key 过滤、参数适配、关闭开关只有起点、
 以及会话生效模型按对话隔离（子 Agent 用独立默认，不回写主对话）。
- 求职偏好改完跑 `node scripts/p6-prefilter-smoke.mjs`（纯函数级，含城市方案的覆盖与 Base 地匹配）与
  `node scripts/p6-prefs-fix-smoke.mjs light|dark`（隔离实例 + CDP：单边薪资、数字框
  非法输入不落盘、越界回填、跨分区连续改动、偏好保存后岗位表同步刷新）。
- 界面结构 / 右栏面板改完跑 `pnpm build && node scripts/p8-panels-ui-smoke.mjs light|dark`：
  它覆盖左栏裁剪、右栏只在主 Agent 页、页签开 / 关 / 幂等、拖宽与 `ui.json` 持久化、
  放大不卸载对话、导出菜单、窄窗浮层抽屉、坏状态收敛。
- 多工作空间 / 切换并发改完跑 `pnpm build && node scripts/p16-workspaces-smoke.mjs light|dark`：
  隔离实例 + CDP + 本地假模型，覆盖新建即切换、改名、输入完整名字才可删除、最后一个禁删、
  A 空间跑着时切到 B 不中断、A 的结果落盘、列表「工作中」出现 / 消失、删除正在跑的空间会中止。
- 工作日志调度改完跑 `node scripts/p18-worklog-activity-smoke.mjs`（纯函数级）：活动标记
  0600 落盘、没有改动不调模型、调度遍历全部工作空间、只补有改动的那一天。
- 附件上传（子 agent 受控动作的 `upload` / `resume_pdf_export` / 附件解析边界）改完跑
  `node scripts/p14-attachment-smoke.mjs`：它断言附件只来自工作空间 `uploads/` 与
  `cache/exports/`、带路径 / 软链接越界 / 非白名单后缀 / 超 20MB 一律拒绝，以及生成的 EGO
  脚本确实走 `setInputFiles` + `waitForFileChooser`。主 Agent 的脚本上传走
  `GOODJOB_EXPORTS_DIR` / `GOODJOB_UPLOADS_DIR`，不再经过 main 的路径校验。
- 上传落点 / 配图查找 / 派发指令上限改完跑 `node scripts/p8-acceptance-smoke.mjs`（纯函数级，
  jiti 直跑 main 侧 TS）：它断言上传只有工作空间 `uploads/` 一个落点、12000 字符的
  `instruction` 上限、`readPhotoDataUrl` 的两级查找与越界拒绝，以及旧模块页确实下线。
- 记忆系统（Memory/ 迁移 / 记忆与日志读写 / 左栏「记忆」页 / 无模型时不伪造日志）改完跑
  `pnpm build && node scripts/p15-memory-smoke.mjs`：隔离实例 + CDP，断言旧 `memory.md`
  迁成 `Memory/Memory.md`、页签能列出记忆与日志日期、日志按日期读得到、保存落盘、
  没有模型时生成日志如实报错，并留下浅色 / 深色截图。
- 运行日志（统一日志层 / 截断 / 脱敏 / 7 天清理）改完跑 `node scripts/p10-log-smoke.mjs`
  （纯函数级，jiti 直跑 `src/main/logging/service.ts`）：断言正文截断与 data URL 占位、
  key / authorization 脱敏、按天目录的 7 天保留边界、按日期 / 来源 / 关键词查询。
- Agent 导出（授权目录 / 路径校验 / PDF·Word·Excel·CSV·JSON）改完跑
  `node scripts/p19-export-smoke.mjs`（纯函数级，jiti 直跑 main 侧 TS）：断言 `..` /
  绝对路径 / 层级过深 / 软链接越界被拒、同名不覆盖、目录 0700 与文件 0600、CSV 带 BOM 且
  公式注入被转义、XLSX 能被 exceljs 回读、DOCX 是合法 OOXML，以及 `exports.json` 的新增去重 /
  默认目录回落。
- 工具审批 / 历史修复（过期审批、被打断的工具调用、`autoApproveBrowser`）改完跑
  `node scripts/p20-tool-history-smoke.mjs`（纯函数级，jiti 直跑 shared / main TS）：
  断言「较早消息里的 approval-responded」会让 AI SDK 报 `Tool result is missing`、
  过一遍 `repairStaleToolParts` 后能正常请求模型、修复幂等且不动最后一条助手消息里的
  等待审批、`input-available` 收成中断、「永久允许浏览器操作」的落盘与关闭。
- 删除岗位的级联清理改完跑 `node scripts/p21-job-cascade-smoke.mjs`（纯函数级，jiti 直跑
  main 侧 TS）：断言岗位删除会连带清掉所有主简历里的定制稿 / 话术（含历史快照与定稿 sidecar）、
  绑定它的模拟面试与 `interview:<id>` 会话，其他岗位的产物不受影响，后台任务先停，
  岗位不存在时不产生副作用。
- 简历 PDF 导出排版（参数归一化 / 纸张与毫米转换 / 工作空间 store / 页数解析 / 压到一页的
  顺序与回落）改完跑 `node scripts/p23-resume-pdf-layout-smoke.mjs`（纯函数级，jiti 直跑）；
  导出弹层 / 真实分页预览 / 纸张与字体进 PDF / 压页收敛改完跑
  `pnpm build && node scripts/p24-resume-pdf-dialog-smoke.mjs`（隔离实例 + CDP，留浅色 /
  深色截图到 `.tmp/p24-resume-pdf-shots/`）。
- 模拟面试复盘评价升级（`interview_finish` 只收束 / main 侧独立复盘评估器 / 四态复盘状态 /
  结构化总评）改完跑 `node scripts/p28-interview-review-smoke.mjs`（纯函数级 + mock 模型：
  输出解析 / 归一化校验 / 失败重试一次 / 并发幂等 / 取消晚到不写回 / 重启中断 / 旧记录读取）
  与 `pnpm build && node scripts/p28-interview-review-ui-smoke.mjs`（隔离实例 + CDP：生成中 /
  失败重试 / 结构化复盘卡 / 旧记录 / 未评分 / 追问 / 拖拽不溢出，留浅色 / 深色截图到
  `.tmp/p28-review-ui-shots/`）；同时跑更新后的 `node scripts/p3-interviews-store-smoke.mjs`、
  `node scripts/p5-voice-interview-path-smoke.mjs`、`node scripts/p21-job-cascade-smoke.mjs` 与
  `pnpm build && node scripts/p3-ui-smoke.mjs`（自由提问 / 追问式 UI 回归）。
- 关窗留后台（托盘 / 菜单栏）改完跑 `pnpm build && node scripts/p12-tray-smoke.mjs`
  （macOS：用辅助功能按窗口关闭按钮，断言关窗只隐藏、单实例能把窗口叫回来、
  关掉偏好后关窗真的销毁窗口）。
- 预览版更新（preferences 归一化 / allowPrerelease / 立即检查 / 并发保护 / CI prerelease）改完跑
  `node scripts/p26-prerelease-update-smoke.mjs`（纯函数级，jiti 直跑 main 侧 TS）与
  `node scripts/p26-prerelease-update-ui-smoke.mjs light|dark`（打包实例 + CDP；需先
  `pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64`）。
