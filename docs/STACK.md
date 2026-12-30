# 技术栈定案

> 最后核对：2026-12-12（依赖升级后的版本与运行环境）。改动这里之前先确认是否仍与代码一致。

## 定案

| 层 | 选型 | 版本 | 说明 |
| --- | --- | --- | --- |
| 桌面外壳 | Electron | 45.x | 跨平台桌面壳 + main 侧子进程能力 |
| 构建 | electron-vite + electron-builder | 6.x / 26.x | dev、build、打包 |
| 语言 | TypeScript | 7.0 | 三个进程统一 |
| UI 框架 | React | 19.x | |
| UI 组件库 | shadcn/ui（Radix 原语，源码入库） | radix-rhea 风格 | 组件在 `src/renderer/src/components/ui/` |
| 样式 | Tailwind CSS | 4.x | 只挂 renderer；token 全在 `globals.css` |
| AI 对话 UI | AI Elements patterns | shadcn 版 | 源码在 `components/ui/ai-elements/`，按 pattern 组合 message / bubble / message-scroller / input-group |
| Markdown | Streamdown | 2.x | 流式增量解析 + 代码块 / 表格（对话区用） |
| 简历编辑 | CodeMirror 6（`@uiw/react-codemirror` + `@codemirror/lang-markdown`） | 6.x | 编辑模式：Markdown 源码 + 高亮 |
| 简历预览 | marked + DOMPurify + 模板 CSS | 18.x / 3.x | 预览模式：通用文档预览组件 `DocumentPreview`（`src/renderer/src/components/document/`），扩展语法 `==高亮==`、`#### A \| B \| C`、`左:::右`、`icon:name`；照片用 Markdown / HTML `<img src="upload/...">` 排版；外观由模板决定，一个 CSS 文件一套主题（`templates/*.css`，内置薄荷 / 石墨 / 藏蓝 / 砖红 / 暮紫 / 墨黑） |
| 文档图标 | lucide-react + simple-icons | 1.x / 16.x | 通用图标走 lucide（已装）；品牌图标走 simple-icons（CC0），`icon:name` 注册表在 `components/document/icons.ts`，按需导入、单图标渲染缓存 |
| React AI 钩子 | @ai-sdk/react | 4.x | `useChat` + 自定义 `ChatTransport`（IPC 桥），与 `ai@7` 成对 |
| 文档抽取 | unpdf / mammoth | 2.x / 1.x | 上传旧简历抽正文（PDF / DOCX），只跑在 main |
| 文档导出 | PDF 走 Electron `printToPDF`；Word 用 `docx`，Excel 用 `exceljs`，CSV 自建（含公式注入防护） | 9.x / 4.x | 只跑在 main；Agent 只能写进用户授权的导出目录（`~/.goodjob/exports.json`），路径由 main 拼并做 realpath 越界校验 |
| 分栏 | react-resizable-panels | 4.x | 经 `components/ui/resizable` |
| 模型调用 | Vercel AI SDK（`ai` + `@ai-sdk/anthropic` / `@ai-sdk/google` / `@ai-sdk/openai`） | 7.x / 4.x | 跑在 main 进程 |
| 邮件通知 | nodemailer + imapflow | 10.x / 2.x | SMTP 发送 + IMAP 收信监控（连接空闲自动进 IDLE）；纯 JS、无构建脚本，不占 `allowBuilds`；只跑在 main |
| 包管理 | pnpm | 11.x | 构建脚本白名单已写入 `pnpm-workspace.yaml` |
| 浏览器控制 | EGO LITE | ego-browser 0.6.x | 唯一执行路径：每次任务先检测 EGO LITE，走它自己的 TaskSpace / 独立浏览器窗口；未安装时浏览器任务不可用。详见 `docs/BROWSER-AGENT.md` |

## 为什么是 Electron 而不是 Tauri

- 应用内展示第三方页面只能靠 iframe 或真正的浏览器内核。主流招聘站点都带
  `X-Frame-Options` / `frame-ancestors`，iframe 直接白屏；Tauri 2 的 webview 在
  会话隔离、下载与权限策略上又随平台各异。
- Electron 的 `WebContents` 自带 session/partition 与 preload 隔离，主进程能 spawn
  `ego-browser` 并管理子进程生命周期，桌面壳 + 安全桥两件事都能满足。
- 代价：安装包 ~100MB 起、内存占用高、macOS 需签名公证。

## macOS 签名与自动更新

自动更新由 `electron-updater` 驱动，macOS 上真正的替换动作交给系统自带的
Squirrel.Mac / ShipIt。它对更新包的校验是：

```
旧包 embedded 的 designated requirement  ← 新包必须满足
```

所以能不能自动更新只看一件事：**新旧两版是否由同一身份签名**。

- ad-hoc 签名（`identity: -`）的 requirement 是 `cdhash H"..."`，钉死在这一份
  二进制的哈希上。换版本必然不匹配 → 更新器报 `Code signature at URL ... did not
  pass validation`，只能手动下载安装。这就是「未签名无法自动更新」的真相。
- 同一张证书签名的 requirement 是
  `identifier "com.goodjob.desktop" and certificate root = H"..."`，跨版本稳定。
  证书可以来自 Apple Developer ID，也可以是**长期自签**——Squirrel 用
  `SecStaticCodeCheckValidityWithErrors(..., requirement, ...)` 只校验 requirement，
  不做 Gatekeeper 评估（`spctl` 另算），用户电脑无需安装或信任该证书。

CI 用 `CSC_LINK` / `CSC_KEY_PASSWORD` 注入证书。自签证书必须先在 runner 上写进
系统信任库（`security add-trusted-cert -d -r trustRoot`），因为 electron-builder 用
`security find-identity -v -p codesigning` 找身份，未受信任的证书不算有效身份；
这条信任只影响构建机，不影响用户。

自签不解决首次下载的 Gatekeeper 拦截（`spctl` 仍判 rejected），用户需要手动放行一次。
要彻底消除那个提示只能买 Developer ID + 公证；两者对「之后的自动更新」效果相同。

**证书是单点故障**：私钥丢失或换证书后，存量用户必须再手动装一次才能恢复自动更新。
`.p12` 与密码要离线备份（GitHub Secrets 不可导出）。

版本过渡：`0.2.1` 及更早的包是 ad-hoc 签名，无法自动升级到证书签名的版本，
需要手动覆盖安装一次；从这一版往后自动更新才能闭环。

## 进程职责

```
main     窗口、AI SDK 调用、配置与凭据、IPC 路由
preload  contextBridge 暴露 window.goodjob（只做窄接口转发）
renderer shadcn/ui + Tailwind 界面，不接触 node / 凭据
```

- 渲染层：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`。
- preload 因沙箱限制必须打成 CommonJS，产物是 `out/preload/index.cjs`
  （即使 `package.json` 是 `"type": "module"`）。
- AI 调用固定在 main：API Key 经 `safeStorage`（macOS 走钥匙串）加密后存
  配置目录的 `models.json`（目录 0700、文件 0600），渲染层拿不到明文。

## 浏览器自动化在应用之外

浏览器任务不再由应用内的 `WebContentsView` 承担：GoodJob 通过 `ego-browser` 命令行
驱动用户本机安装的 EGO LITE（独立 Chromium 窗口、用户自己的登录态），应用窗口里没有
原生浏览器视图。因此也不再有「浮层打开前隐藏原生视图」「渲染层上报矩形」这类约束，
`Rect` / `browser:set-bounds` 等 IPC 一并下线。

## 数据与凭据

- 一切运行时数据在 `~/.goodjob/`，不写 Application Support。根目录放索引与**全局通用的
  设置**，数据跟着工作空间走：
  `workspaces.json`（工作空间索引）、`preferences.json`（基础设置：
  主题/字号/简历主题；`models.json`、`notifications.json`、`agent-browser.json`、
  `browser-playbooks.md`：Agent 设置）、`workspaces/<workspaceId>/`（`conversations/`、
  `resumes/`、`cache/`、`logs/` 等数据）。切换工作空间只改活动指针，不换设置，也不打断其他空间正在跑的任务。
  目录名一律是 `ws_` 前缀的 ID，人类可读的名字只存在索引里，所以改名不用动磁盘。
- 启动时 `process.umask(0o077)`；目录 `0700`，JSON 文件 `0600`。新增持久化路径先登记到
  `src/main/workspace/paths.ts` 的 `WorkspacePaths`，再由 `ensureWorkspaceDirs()` 建目录。
- `models.json` 是全局设置，所有工作空间共用一套模型配置。它支持多供应商 / 多模型 /
  默认模型选择（对话默认与子 Agent 默认两个起点），字段对齐 AI SDK 适配器的 `baseURL` /
  `apiKey` 配置；`protocol` 决定用哪个适配器
  （`openai-chat` / `openai-responses` / `anthropic-messages` / `google-generative-ai`）：

  ```json
  {
    "version": 1,
    "defaultModel": { "providerId": "p1", "modelId": "gpt-4o" },
    "subagentModel": { "providerId": "p1", "modelId": "claude-sonnet-4-5" },
    "providers": [
      {
        "id": "p1",
        "name": "外网中转",
        "protocol": "anthropic-messages",
        "baseURL": "https://example.com",
        "enabled": true,
        "apiKeyEncrypted": "<base64(safeStorage)> 或 null",
        "models": [
          { "id": "claude-sonnet-4-5", "name": "claude-sonnet-4-5", "enabled": true,
            "contextWindow": 200000, "vision": true, "reasoning": true }
        ]
      }
    ]
  }
  ```
- 渲染层看到的是去掉 Key 的投影（只有 `hasApiKey`），保存时按供应商 id 合并旧密文。
- 设置页只维护供应商与模型清单，外加两个默认起点：`defaultModel`（对话默认，对话区的
  模型下拉也写它，走 `models:select`）与 `subagentModel`（子 Agent 默认，走
  `models:select-subagent`；null = 跟随对话默认）。子 Agent 与后台任务（`TaskManager`）
  都以 `subagentModel` 为模型起点，对话里手动换模型不影响它们；子 Agent 的自动切换
  只在一次子任务内生效，不回写主对话的会话生效模型，后台任务只用链首单候选。
- 未配置模型时后端返回 `llm_not_configured`，**不生成任何假回复**。
- 本地 OpenAI 兼容服务（如 Ollama）可只填 Base URL 与模型，key 用占位符。

## 命令

```bash
pnpm dev        # electron-vite dev（Vite 8，端口 1420）
pnpm build      # 产物写入 out/
pnpm typecheck  # node + web 两份 tsconfig
pnpm dist:mac   # electron-builder 打 dmg/zip（签名取决于是否配了 CSC_LINK）
./dev.sh        # 带残留进程清理的 dev 入口

# 隔离的测试实例（不碰真实 ~/.goodjob，macOS 可双击）
./start-test.command             # 校验 + 构建 + 启动
./start-test.command --fresh     # 先清空 .tmp/test-home
./start-test.command --no-build  # 只启动，跳过校验/构建
./start-test.command --check     # 只校验 + 构建，不启动
```

测试实例靠两个环境变量隔离：`GOODJOB_HOME` 把 Electron 的 userData 换到
`.tmp/test-home/electron-profile`（同时拿到独立的单实例锁），`GOODJOB_DATA_DIR`
把配置换到 `.tmp/test-home/data`。

## 界面结构（顶栏 → 左栏 → 内容区）

```
┌ 48px 顶栏（drag 区；按钮 no-drag）──────────────────────────────────────────┐
│ macOS: pl-[92px] 让出交通灯（实测 x 16–75 / y 19–30.5，中心 y≈24.5）           │
│ Windows: frame: false，左侧 8px + 最右三颗自绘窗控                            │
├ 左栏（铺在 bg-shell 上，不是卡片）┬ 内容区                                  │
│ 🐝 GoodJob（品牌位 + 唯一对话）   │  对话卡（白卡片，常驻）  │ 右栏数据面板卡 │
│ 求职偏好 / 模拟面试 / 面试语料库  │  对话列 max-w-3xl 居中     │ 简历/岗位/公司/ │
│ 记忆 / 求职面板                   │  [ 输入框 ]              │ 任务流页签      │
│ 工作空间 ▾ / ⚙                    │                          │ ← 8px 拖拽热区 │
└───────────────────────────────────┴──────────────────────────┴────────────────┘
```

- **左栏六项**：`🐝 GoodJob`（`brand: true` 第一行、唯一对话入口，点它回 Agent 首页）、
  `求职偏好`、`模拟面试`、`面试语料库`、`记忆`、`求职面板`。简历 / 岗位 / 公司只在右栏页签；其余五项
  是占满内容区的模块页。一列只出现一次 GoodJob。左栏不是卡片，直接铺在 `bg-shell` 上，
  无描边无阴影；选中项用 `bg-foreground/[0.07]`（`bg-accent` 在这个底色上看不出来）。
- **内容块是白色卡片**：`rounded-xl bg-card shadow-sm`，不带描边（靠 `--shell` 与 `--card`
  的明度差区分）。中栏是对话卡，右栏是数据面板卡，两块并列。对话内容列 `max-w-3xl` 居中，
  容器变窄只收窄容器、不改内容列宽；不要往卡片里塞折叠把手（收起 / 展开只在顶栏）。
- **顶栏是唯一放操作按钮的地方**：按钮永远在它控制的那一侧——左栏开关贴左；任务角标、
  EGO LITE 只读胶囊、右栏开合与「放大 / 退出放大」并排在右侧。48px 高，整条是 `drag` 区、
  body 是 `no-drag`；按钮 `variant` 用 `secondary` 表示「当前是展开的」。macOS 用
  `hiddenInset`（`trafficLightPosition: { x: 16, y: 18 }`，顶栏 `pl-[92px]`）；Windows 用
  `frame: false` 去掉原生标题栏与菜单栏，左侧只留 8px，右侧自绘最小化 / 最大化·还原 / 关闭
  （`components/shell/WindowControls.tsx`，最大化状态由 main 推送）。
- **EGO LITE 状态胶囊只读**（`renderer/src/lib/browser-backend.ts`）：`EGO LITE · 已就绪` /
  `执行中`（脉冲点）/ `未安装`（tooltip 引导设置安装）。真源是 main 的 `agent.getBackendStatus`
  与 `agent:step` 的 `status` 心跳；没有 onClick、没有可点击的浏览器入口，应用里没有内嵌浏览器。
- **主题色**：`AppearanceSettings.colorTheme` 支持内置 shadcn 配色（`<html data-color>`）与
  `custom`；自定义色值存在 `appearance.customColor`（`#RRGGBB`，`src/shared/theme-color.ts`
  校验、按浅 / 深底色把强调色校正到 >=4.5 对比度，并推导实底前景对比色），由 `ThemeApplier`
  随 `dark` 写成 `<html>` 行内 CSS 变量（`--primary` / `--primary-foreground` /
  `--sidebar-primary` / `--sidebar-primary-foreground`）。
- **右栏只属于主 Agent（`agent` 页）**：切到求职偏好 / 模拟面试 / 面试语料库 / 记忆 / 求职面板时
  不渲染右栏、顶栏也不给面板按钮；模块页各自占满内容区。页签状态落工作空间 `ui.json`，
  切回 GoodJob 原样恢复。
- **右栏页签容器**（`shell/PanelDock.tsx`）：默认按主区剩余空间分比例，对话占 40%、右栏占 60%；
  拖动后改成像素宽（420–760），双击手柄恢复 40/60。拖拽手柄本身不显示，只保留 8px 热区。
  页签条上只有 `+`（开简历 / 岗位列表 / 公司列表 / 任务流）与各页签，没有第二个开合开关；
  点岗位行走 `job:<id>` 面板，点公司行走 `company:<id>` 面板；同一 `(kind,id)` 只保留一个页签。
  页签支持鼠标中键关闭；右键页签给「关掉其他标签」/「关掉所有标签」（右栏不关，落在空态
  引导上）。宽度、开合、页签与当前页签都落 `ui.json`。放大时右栏占满主区，中栏
  `invisible` 不卸载。
- **任务流页签**（`workflow` 页签，内容见 `modules/orchestrator/WorkflowPanel.tsx`）：不是对话卡
  右侧的独立面板，而是右栏普通页签，可手动从 `+` 打开。内容按当前对话取：有正在运行的工作流
  就展示运行中的，没有就展示上一次结束的；两者都没有时给空态。对话 key 由 `AgentPage` 经
  `ConversationPane.onActiveKeyChange` 上报到 `App`，再传给 `PanelDock`。
- **窄窗（< 1280）**：右栏改成盖在主区上的浮层抽屉（背景遮罩、无拖宽手柄、Esc 收起），
  不挤压对话列；窗口 `minWidth` 是 1280。
- **对话卡常驻**：模块页第一次进入才挂载，之后切模块只改 `visible / invisible`；切右栏
  页签、开合面板、放大 / 退出放大都不动对话卡。会话状态住在页面里的 `useChat` 上，卸载会
  `stop()` → main abort，整轮对话就废了。放大右栏时对话只 `invisible`、不缩宽，滚动锚定与
  流式消息原样保留。
- **定位上下文**：`main` 与模块层必须是 `position: relative`，模块层是 `absolute inset-0`。
  少一层 `relative`，模块层会逃到 `body`、以整窗尺寸盖住左栏（踩过一次：展开右栏时左栏
  变空白）。
- **评分卡是弹层**（`ScorecardDialog`），不是常驻面板：岗位表的匹配度徽标、简历页的完整性
  按钮各自弹出自己的报告。完整性报告由后台任务产出整页 HTML，弹层内用 sandbox iframe 渲染
  （DOMPurify + CSP 双重清洗）；iframe 高度跟随整页内容、不封顶（`scrolling="no"`），
  超长报告只由弹窗内唯一的 `ReportShell` 滚动区滚动，不再出现双滚动条。
- 主题与字号来自机器级 `preferences.json`，由 `ThemeApplier` 写 `.dark` 类与 `--font-base`；
  简历主题也存在这里（设置页「基础设置 → 简历主题」，模板在
  `components/document/templates`：`mint` / `graphite` / `navy`），`DocumentPreview` 与 PDF
  导出共用；token 全部在 `src/renderer/src/globals.css`。

## 已知坑

### Electron 45 迁移注意

- `safeStorage` 的同步 `isEncryptionAvailable` / `encryptString` / `decryptString` 已弃用。
  凭据存储统一走 `isAsyncEncryptionAvailable` + `encryptStringAsync` / `decryptStringAsync`；
  解密结果 `shouldReEncrypt` 为 true 时重新加密并串行写盘。旧版密文可直接由异步 API 读取。
- `session.setPreloads([])` 已弃用；分区根本不需要 preload 时不要再调用，直接省略。
- 浏览器控制的安全边界、打包与验收清单单独成文：`docs/BROWSER-AGENT.md`。

- `pnpm install` 需要允许 electron 的构建脚本；配置在 `pnpm-workspace.yaml` 的
  `allowBuilds`（pnpm 11 已不再读取 `package.json` 的 `pnpm` 字段）。
- Electron 二进制走 GitHub Release，Node 的 `fetch` 不认 `~/.npmrc` 里的 proxy，
  需要显式设置 `HTTPS_PROXY` 后再跑 `node node_modules/electron/install.js`。
- 开发期 CSP 含 `unsafe-eval`（Vite 需要），Electron 会打印安全警告；
  打包后使用严格 CSP，警告消失。
- Radix 浮层靠 inline style 定位，CSP 必须保留 `style-src 'unsafe-inline'`
  （见 `src/main/app/security.ts` 的 `PROD_CSP`）。
