# AGENTS.md

GoodJob：本地优先的求职助手桌面端，浏览器任务交给本机安装的 EGO LITE 执行。
选型见 `docs/STACK.md`，目录布局 / 运行时见 `docs/ARCHITECTURE.md`，浏览器安全见 `docs/BROWSER-AGENT.md`，
冒烟脚本索引见 `scripts/README.md`。

## 硬约束

1. **UI = shadcn/ui（Radix 原语）+ Tailwind 4；AI 对话区按 AI Elements 的 pattern 组装。**
   - 基础组件**源码入库**：`src/renderer/src/components/ui/`（registry 的 `radix-rhea` 风格）。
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
3. **凭据只在 main。** API Key / 邮箱密码 / 语音 Key 用 `safeStorage` 加密存**配置目录**
   （目录 0700 / 文件 0600），不进渲染层、不进日志、不进仓库。
4. **不伪造回复。** 未配置模型时返回 `llm_not_configured` 并引导去设置；不内置 mock provider。
5. **应用里没有内嵌浏览器；浏览器任务只在 EGO LITE 里跑。** 旧的内嵌
   `WebContentsView` + agent-browser（CDP 附着）路径已整体下线——招聘站点会识别那条 CDP
   会话并触发风控。没有 `BrowserPanel` / `browser:set-bounds` / `Rect` 这些概念，
   顶栏只有只读状态胶囊。
6. **preload 必须打成 CommonJS。** 沙箱化 preload 不支持 ESM，产物固定 `out/preload/index.cjs`。
7. **浏览器自动化只走 EGO LITE。** 细则、威胁模型与已知风险见 `docs/BROWSER-AGENT.md`，
   **改浏览器逻辑必须同步该文档**。
   - 每次任务开始检测 `ego-browser`（PATH + 常见安装目录，只认真能执行 `--version` 的路径），
     未检测到报错并引导安装——没有回退后端；设置页显示检测结果。
   - 主 Agent 走 EGO 官方 skill 脚本模式：`ego_skill` 读当前安装版指南，`ego_run` 执行模型写的 JS
     （`ego-browser nodejs`）。main 只做审批、同会话串行、超时 / 中止、环境变量注入
     （`GOODJOB_UPLOADS_DIR` / `GOODJOB_EXPORTS_DIR` / `GOODJOB_EGO_SPACE_PREFIX`）、输出截断与审计。
   - **脚本就是本地代码执行**：审批是唯一硬门（`ego_run` 每次 user-approval，两个豁免开关除外）；
     提示词禁止 fs / fetch / 子进程，执行层不强制——这是已记录的最大风险。
   - **工具面按场景注册**（`tools/index.ts`）：只有主 Agent 拿 `ego_skill` / `ego_run`；子 agent 经
     `subagentToolsFor()` 只拿只读 `browser_read` / `browser_tab`（main 生成脚本；子 agent 没有
     `toolApproval`）。非 `agent` 的残留 key 退化成只读上下文，不回落到主 Agent 工具面。
   - **任务空间隔离**：主 Agent 脚本用 `GOODJOB_EGO_SPACE_PREFIX` 开头命名 TaskSpace，收尾必须
     `task.finish()`；子 agent 只读工具按会话停放与隔离（复用同一个 `EgoBrowserService` 实例），
     子任务结束（成功 / 失败 / 中止）由 main 直接关闭空间，不留停放窗口。同一会话串行执行。
   - 附件：脚本模式从 `GOODJOB_UPLOADS_DIR` / `GOODJOB_EXPORTS_DIR` 取绝对路径，文件名只来自
     `upload_list` / `resume_pdf_export`；受控工具 upload 仍由 main 做 realpath / 后缀 / 20MB 校验。
   - 投递护栏（发送时段 / 单站额度 / 熔断）在脚本模式下**不拦截**，只保留设置与审计参考；
     主 Agent 不再有 `browser_act` / `browser_submit`。禁止 `cookies` / `storage` / `state` /
     网络劫持 / `install` / `upgrade` 这类浏览器内部能力。
8. **AI 能力只走 AI SDK。** 模型调用、流式、工具循环、结构化输出、embedding、多模态、
   MCP 一律用 `ai`(7.x) + `@ai-sdk/*`(4.x)，不自拼 fetch/SSE、不写 provider 适配层或 tool loop。
   - 新增供应商 = `agent/model-provider.ts` 一个 protocol case + 设置页一个 preset，不是新 HTTP 客户端。
   - 流式只走 UI message part（`text` / `reasoning` / `tool-*` / `source` / `file` / `data-*`），
     不往自定义 `ChatEvent` 加通道。
   - OpenAI 兼容协议用 `@ai-sdk/openai-compatible`，**不要**用 `@ai-sdk/openai` 的 `.chat()`
     （会静默丢 `reasoning_content`）；`@ai-sdk/provider` 版本要与 `@ai-sdk/openai` 对齐
     （当前 `provider@4.0.33` / `provider-utils@5.0.67`），否则 `LanguageModelV4` 两副本类型不兼容。
   - 工具用 `tool({ inputSchema: z.object(...) })`（v7 不是 `parameters`）；副作用动作走
     `toolApproval`，不靠 prompt 祈使。
   - **工具调用说明集中维护**：系统提示「工具调用手册（按类别）」唯一来源是
     `src/main/agent/tool-guide.ts`；不要在 `instructions.ts` 或其它业务段落散写。`buildInstructions()`
     按会话作用域注入（主 Agent 内嵌在 `AGENT_INSTRUCTIONS` 靠前；面试官与子 Agent 追加
     `toolGuideSection(scope)`，子 Agent 还按 `deps.browser.isEnabled()` 决定是否含只读浏览器工具）。
     改 `tools/*.ts` 的 schema 时 `tool-guide.ts` 必须同步，手册工具名与真实工具面一一对应
     （`scripts/p33-tool-guide-smoke.mjs` 校验）。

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
  浏览器操作 / 预制 skill-creator），注入模型上下文、按场景由 `skill_read` 加载；
  内置技能不显示在设置页。用户 Skill 存工作空间 `skills/<name>/SKILL.md`，
  只能在主对话输入 `/` 选中后当轮读取，主 Agent 可用 `skill_*` 工具增删改。
  迁移前的 `.agents/`、`skills/x-*` 开发知识库已废弃，不要按它们写代码。

## 界面结构（渲染层）

顶栏 → 平铺左栏 → 内容区（对话卡 + 右栏数据面板）。尺寸 / 样式 / 页签操作细节见
`docs/STACK.md §界面结构`，交互语义见 `docs/PRODUCT.md §4`。

- **左栏五项**：`🐝 GoodJob`（品牌位 `brand: true` + 唯一对话入口）、`求职偏好`、`模拟面试`、
  `面试语料库`、`记忆`。简历 / 岗位 / 公司只在右栏页签；记忆 / 求职偏好 / 模拟面试 / 语料库
  是占满内容区的模块页。一列只出现一次 GoodJob，点它回 Agent 首页。
- **右栏只属于主 Agent（`agent` 页）**：切到其余四个模块页时不渲染右栏、顶栏也不给面板按钮；
  页签状态落 `ui.json`，切回 GoodJob 原样恢复。
- **顶栏是唯一放操作按钮的地方**：按钮在它控制的一侧（左栏开关贴左；任务角标、EGO LITE
  只读胶囊、右栏开关 / 放大并排在右）。顶栏是 `drag` 区、body 是 `no-drag`；
  没有可点击的浏览器入口（`lib/browser-backend.ts`）。
- **左栏不是卡片**：铺在 `bg-shell` 上无描边无阴影；选中项用 `bg-foreground/[0.07]`
  （`bg-accent` 在这个底色上看不出来）。**内容块是白卡片**：`rounded-2xl bg-card shadow-sm`
  无描边，靠 `--shell` 与 `--card` 明度差区分；对话列 `max-w-3xl` 居中，容器变窄只收窄容器、
  不改内容列宽；不要往卡片里塞折叠把手（收起 / 展开只在顶栏）。
- **对话卡常驻**：模块页第一次进入才挂载，之后只切 `visible / invisible`；切右栏页签、开合、
  放大都不动对话卡。会话状态住在页面里的 `useChat` 上，卸载会 `stop()` → main abort，
  整轮对话就废了。放大右栏时对话只 `invisible`、不缩宽，滚动锚定与流式消息原样保留。
- **定位上下文**：`main` 与模块层必须是 `position: relative`，模块层是 `absolute inset-0`。
  少一层 `relative`，模块层会逃到 `body`、以整窗尺寸盖住左栏。

## 结构

```
src/main/      app/（window / security / context 装配）；agent/（runtime / context / instructions /
               tool-guide / model-provider / workflow / dispatch-board / live-trace / inbox + tools/ +
               skills/ ?raw 内联）；browser/（automation/：EGO LITE 检测·指南缓存·原始脚本·护栏·审计·设置）；
               stores/（json-collection + 各域 store + domain/ 一个实体一个文件、job-identity 判重）；
               services/（tasks / scoring / interview-review / notify / pdf-export / job-export / export /
               model-probe / worklog / updater / voice）；ipc/；workspace/（paths / uploads / job-removal）；
               logging/（统一运行日志）
src/preload/   contextBridge -> window.goodjob
src/renderer/  App / globals.css；config/modules 左栏菜单；components/{shell, chat, document, modules,
               onboarding, settings, shared, ui}；shell/PanelDock 右栏页签容器；ui/ai-elements
src/shared/    三进程共享类型与 IPC 频道名（零依赖），types/ 按域分文件 + index re-export
scripts/       图标管线、dist-mac.sh、p*-smoke.mjs 冒烟（索引见 scripts/README.md）
docs/          PRODUCT / ARCHITECTURE / STACK / BROWSER-AGENT / plan / release-notes
```

## 工作空间

**一个工作空间 = 配置目录下一个文件夹（目录名是 ID，人类可读的名字只在索引里）；设置全局通用，
数据跟着工作空间走。** 完整目录树与文件职责见 `docs/ARCHITECTURE.md §3`（唯一事实来源）。

- 工作空间管理在左下角菜单：新建后立即切过去；改名只动索引；删除是**永久删除**，必须手动输入
  完整名字，至少保留一个。切换只改活动指针，**不打断**其他空间正在跑的 Agent / 工作流 /
  后台任务：每个空间一个 `WorkspaceSession`（`src/main/workspace/session.ts`），store /
  runtime / workflow / inbox / tasks 各一份；列表「工作中」与后台 run 的 main 接管落盘见
  `docs/ARCHITECTURE.md §4`。启动迁移（默认工作空间、旧根目录数据、`applications/`）见 §3。
- 实体 ID：`co_` / `job_` / `iv_` + 12 位 hex；引用存 id 不存内容。删除公司不级联（悬空引用由
  渲染层提示）；删除岗位走 `WorkspaceSession.removeJob`，连带清理该岗位的定制简历 / 话术
  （含历史快照）与模拟面试（含 `interview:<id>` 对话），先停相关后台任务。
- 会话 scope 只有 `agent`（唯一主 Agent，多线程 `agent#threadId`）与 `interview:<id>`（面试官，
  独立人格 + 语音）；`resume` / `companies` / `jobs` / `job:<id>` 只是子 agent 内部 key
  （`subagentConversationKey()` 产出），渲染层拼不出来；旧 `applications` scope 启动时迁进 `jobs`。
- 设置弹窗只分「基础设置 / Agent 设置」两组，不展示工作空间；字号 10–18px、主题
  `system | light | dark`、简历主题存模板 id（`mint` / `graphite` / `navy`，预览与 PDF 共用）。
  EGO LITE 的浏览器资料（登录态、cookie）由它自己管理，`~/.goodjob/` 不保存也不迁移。
- 记忆：`Memory/Memory.md` 只在用户明确要求「记住」时才写，Agent 不主动沉淀；每日工作日志
  只有 `activity.json` 命中当天（发消息、改简历 / 岗位 / 公司 / 面试 / 偏好、上传、启任务）才生成，
  没改动不调模型、不写空日志（调度细节见 `docs/ARCHITECTURE.md §3`）。
- 后台任务注册表只在内存：同 type 同 target 去重，退出 / 删除工作空间即停，不做断点续跑。
  类型：`job-match`（匹配度，含预筛与二次复核）/ `resume-integrity`（完整性）/
  `job-greeting`（招呼语草稿）/ `job-self-intro`（自我介绍草稿）/
  `corpus-import-interview`（面试整理）/ `corpus-optimize-answer`（回答优化），都不自动发送。
- **子 agent 派发是后台的**：`subagent_dispatch` / `workflow_dispatch` 立刻返回，结果经
  `WorkflowHooks` 写进收件箱（`agent/inbox.ts`），主对话那一轮还在跑就经 steering `queue()`
  插进下一步，已结束由渲染层 `take()` 认领并自动续跑——没有开关，回执总会被处理。回调通道
  只有 hooks，不要在工具 `execute` 里重新 `await` 子任务（详见 `docs/ARCHITECTURE.md §4.1`）。
- **岗位判重靠身份键，不靠标题**：`sourcePlatform + sourceJobId`（由链接推出）优先，其次归一化
  链接（丢 `utm_*` / `securityId` 等追踪参数、参数排序）；两者都没有（手工录入）永不判重。
  Agent 的 `job_create` 与用户手点新建都走 `JobsStore.ensure`。
- 新增持久化数据先登记 `WorkspacePaths` 再由 `ensureWorkspaceDirs()` 建目录——**不要绕过
  工作空间往根目录写数据**；设置类反过来登记到 `RootPaths`（`rootPaths(root)`）。

## 发版

- **更新说明必须写清楚功能改动**：发版前先在 `docs/release-notes/<version>.md` 写用户看得懂的
  说明，按「新增 / 改进 / 修复」分组，逐条讲清哪个功能变了、用户会看到什么、有什么限制或
  操作方式变化。不要只写 commit 标题，也不要只留一句 compare 链接——自动生成的 changelog
  只做附加。Release workflow 读不到这份文件会直接失败。
- 版本号只改 `package.json`；tag / CI 输入才是版本的唯一来源。同时更新 README 下载表里写死的
  版本号与安装包链接。
- 发版顺序：`pnpm typecheck && pnpm build` → 写 release notes → 改 `package.json` 与 README
  → commit / push → `git tag vX.Y.Z && git push origin vX.Y.Z`，等 Release workflow 出包。
- **Beta 预览版**：版本号用 `X.Y.Z-beta.N`，更新说明同样写
  `docs/release-notes/<完整版本号>.md`；Release workflow 看到版本号带 `-` 会自动标成
  prerelease、不占用 latest。README 下载表始终指向正式版，不要指向 Beta。用户在
  设置 → 关于 打开「接收预览版更新」后才会升级到 Beta。
- 产品站（GitHub Pages）：`website/**` 有改动时 push 即自动部署；只改了别的内容、需要重发
  站点时用 `gh workflow run pages.yml`。网址大小写：项目站路径就是仓库名 `/GoodJob/`，
  `/goodjob/**` 会 404，由账号根站仓库 `ShaneLevs/shanelevs.github.io` 的 `404.html`
  改写到 `/GoodJob/**` 兜底（该仓库是个人主页，`404.html` 不能删）。

## 验证

```bash
pnpm typecheck                  # tsconfig.node.json + tsconfig.web.json
pnpm build                      # 必须无警告级错误
./start-test.command --check      # 上面两项的组合入口
./start-test.command              # 手动测试：开发构建直接使用正式数据 ~/.goodjob
./start-test.command --isolated   # 隔离实例（数据在 .tmp/test-home；自动化 / 冒烟用）
```

- 界面改动必须浅色 + 深色各看一眼：`.dark` 下的 token 与 `@custom-variant` 桥接最容易在
  开关、弹层、标签页这类状态上出问题。
- UI 冒烟脚本不该被新手引导挡住：`scripts/lib/test-home.mjs` 提供 `markOnboardingDone(dataDir)`
  （启动隔离实例前写完成标记）与 `dismissOnboarding(evaluate, sleep)`（连上已在跑的实例后
  连点「跳过」关弹窗）。新 UI 走查脚本接一个；`start-test.command --isolated` 启动的隔离实例默认标记为看过
  （需要看引导时加 `GOODJOB_TEST_ONBOARDING=1`）。默认的 `start-test.command` 直接使用正式数据，不改写正式偏好。
- 动 IPC 时 `src/shared/types/` 与 `src/preload/index.ts` 同时更新；新增持久化目录同步更新
  `docs/ARCHITECTURE.md §3` 与 `src/main/workspace/paths.ts` 的注释。
- 脚本分三层：纯函数级（`node scripts/p*-smoke.mjs`，jiti 直跑 TS，不启 Electron）、
  隔离实例 + CDP（先 `pnpm build`，`GOODJOB_HOME` / `GOODJOB_DATA_DIR` 指到隔离目录，配合
  本地假模型）、打包实例 / 真实 EGO E2E。每个脚本的用途与断言见 `scripts/README.md`。
- 常用「改动 → 必跑」：工具面/手册 `p33-tool-guide-smoke`；子任务收件箱 `p6-inbox-dispatch-smoke`；
  工具循环/超时/中止 `p9-step-limit-smoke`、`p11-model-timeout-smoke`、`p11-subagent-abort-smoke`；
  工作流 `p22-workflow-core-smoke`；模型切换 `p13-model-fallback-smoke`；偏好
  `p6-prefilter-smoke` + `p6-prefs-fix-smoke light|dark`；界面结构 `pnpm build && p8-panels-ui-smoke light|dark`；
  多空间 `pnpm build && p16-workspaces-smoke light|dark`；导出/级联/审批/日志
  `p19-export-smoke`、`p21-job-cascade-smoke`、`p20-tool-history-smoke`、`p10-log-smoke`；
  其余改动按 `scripts/README.md` 的「何时跑」列选脚本。
