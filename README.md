<p align="center">
  <img src="build/icon.png" width="112" alt="GoodJob" />
</p>

<h1 align="center">GoodJob</h1>

<p align="center">
  本地优先的求职全流程桌面 Agent。<br />
  简历、岗位与投递、模拟面试、浏览器自动化，数据全部留在你自己的电脑上。<br />
  招聘网站不用一个个手动翻：BOSS 直聘、猎聘、实习僧、各家公司自己的招聘官网，<br />
  页面都交给本机安装的 EGO LITE 浏览器去读，只要是网页就能读。
</p>

<p align="center">
  <a href="https://shanelevs.github.io/GoodJob/"><img src="https://img.shields.io/badge/website-shanelevs.github.io%2FGoodJob-8a5f12" alt="官网" /></a>
  <a href="https://github.com/ShaneLevs/GoodJob/releases/latest"><img src="https://img.shields.io/github/v/release/ShaneLevs/GoodJob?label=version&color=blue" alt="version" /></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-black?logo=apple&logoColor=white" alt="macOS" />
  <img src="https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4?logo=windows&logoColor=white" alt="Windows" />
  <img src="https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Vercel_AI_SDK-7-000000" alt="AI SDK" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License" />
</p>

> **产品官网**：[shanelevs.github.io/GoodJob](https://shanelevs.github.io/GoodJob/) ——截图、功能演示、下载入口
> · **用户手册**：[shanelevs.github.io/GoodJob/docs](https://shanelevs.github.io/GoodJob/docs/) ——从安装到进阶的 19 章说明书
> · **下载**：[GitHub Releases](https://github.com/ShaneLevs/GoodJob/releases)

## 界面速览

<p align="center">
  <a href="https://shanelevs.github.io/GoodJob/"><img src="website/home/public/assets/captures/agent-job-light.jpg" alt="GoodJob 主界面：左栏模块、中间唯一的 Agent 对话、右栏岗位工作台" width="880" /></a>
</p>

<p align="center"><sub>左边选模块，中间跟 Agent 说话，右边直接看结果。点图去官网看完整演示；截图用的是演示工作空间（公司与岗位均属虚构）。</sub></p>

|  |  |
| --- | --- |
| <img src="website/home/public/assets/captures/card-resume.jpg" alt="简历页签：编辑 / 预览切换、完整性评测、一键导出 PDF" width="416" /><br /><sub><b>简历</b> · 人机共编的 Markdown，预览即所见</sub> | <img src="website/home/public/assets/captures/card-jobs.jpg" alt="岗位页签：匹配度评分、投递阶段、按更新时间筛选" width="416" /><br /><sub><b>岗位</b> · 一个岗位一张档案卡，匹配度与阶段一眼看到</sub> |
| <img src="website/home/public/assets/captures/card-workflow.jpg" alt="任务流页签：多个子 Agent 并行任务与各自的交付摘要" width="416" /><br /><sub><b>任务流</b> · 子 Agent 并行干活，进度和交付摘要都可见</sub> | <img src="website/home/public/assets/captures/card-approval.jpg" alt="对话里的浏览器操作审批卡：拒绝 / 批准，批准后才执行" width="416" /><br /><sub><b>写动作审批</b> · 点网页、投简历之前，先把要做的操作给你看</sub> |

## 下载安装

当前最新版本：**v0.4.1** · [所有版本与更新日志](https://github.com/ShaneLevs/GoodJob/releases)

| 平台 | 安装包 |
| --- | --- |
| macOS · Apple Silicon（M 系列） | [GoodJob-0.4.1-arm64.dmg](https://github.com/ShaneLevs/GoodJob/releases/download/v0.4.1/GoodJob-0.4.1-arm64.dmg) |
| macOS · Intel | [GoodJob-0.4.1-x64.dmg](https://github.com/ShaneLevs/GoodJob/releases/download/v0.4.1/GoodJob-0.4.1-x64.dmg) |
| Windows · x64 | [GoodJob-0.4.1-x64-setup.exe](https://github.com/ShaneLevs/GoodJob/releases/download/v0.4.1/GoodJob-0.4.1-x64-setup.exe) |

安装包没有 Apple Developer ID 签名，CI 用一张固定的自签证书签名（v0.1.2 及更早的包是
ad-hoc 签名）。macOS 首次打开仍可能提示「无法验证开发者」或「已损坏，无法打开」——
那是 Gatekeeper 对下载包的隔离检查，先把它拖进「应用程序」，再执行：

```bash
xattr -dr com.apple.quarantine /Applications/GoodJob.app
open /Applications/GoodJob.app
```

首次放行只需要做一次。之后版本就能自动更新：应用会自己检查 GitHub Releases、
后台下载并在退出时替换安装（「关于」页也能手动重启安装）。

也可以在「系统设置 → 隐私与安全性」里选择「仍要打开」。系统仍拒绝时，在本机补一个
ad-hoc 签名再打开：

```bash
codesign --force --deep --sign - /Applications/GoodJob.app
open /Applications/GoodJob.app
```

Windows 若出现 SmartScreen 提示，点「更多信息 → 仍要运行」。

### 第一次使用

1. 打开 **设置 → Agent 设置 → 模型设置**，添加一个模型供应商并填入 API Key。
2. 打开右栏的**简历**页签（顶栏的 `+` 或页签条）导入旧简历（PDF / DOCX / Markdown），
   或直接和 Agent 对话，从零起草。
3. 在**岗位**页签录入目标岗位，Agent 会基于主简历生成定制稿、匹配度评分和面试话术；
   投递后用行菜单的「标记投递 / 推进状态」维护进度与 Offer。
4. 需要模拟面试时，从岗位页发起，并设置面试轮次；语音面试先在设置 → Agent 设置 →
   语音里配好百炼 Key。
5. 先说清楚要找什么工作：左栏**求职偏好**（城市、薪资、关键词、最低匹配分）——不合适的
   岗位在花 AI 的钱之前就被筛掉。

## 这是什么

GoodJob 是一个本地优先的桌面求职工作台。窗口分三块：左栏包含 GoodJob 首页、
求职偏好、模拟面试、面试语料库、记忆与求职面板；中间是唯一一条、始终在场的 Agent 对话；右栏是随对话切换的
数据面板（简历 / 岗位 / 公司 / 任务流页签）。

Agent 能编辑 Markdown 简历、维护岗位与投递状态、生成面试问题，也能在你批准后驱动本机
安装的 EGO LITE 浏览器抓取 JD、填写申请表单。所有会改变外部状态的动作都经过人工门控。

核心对象是**主简历**：一份人机共编的 Markdown，其余内容都从它派生。

```
主简历 resume.md（唯一源，人手编 + Agent 工具改）
  ├─ tailored/<jobId>.md   岗位定制简历（与岗位 1:1，覆盖前快照可回溯）
  ├─ scripts/<jobId>.md    岗位面试话术（支持定稿锁定）
  ├─ reports/              完整性 / JD 匹配度评分报告
  └─ history/              每次写入前的快照
```

## 功能特性

| 模块 | 能力 | 自动化程度 |
| --- | --- | --- |
| 工作空间 | 左下角新建 / 改名 / 永久删除（至少保留一个）；切换不打断后台 Agent 与任务，列表显示「工作中」 | 每空间独立会话 |
| 简历管理 | Markdown 唯一源人机共编；上传 PDF / DOCX / MD 旧简历解析；岗位定制稿 1:1；一键导出 PDF | 解析 / 定制 / 修改都是 Agent 工具 |
| 岗位与投递 | 公司库（调研快照）+ 岗位表（定制简历 / 评分 / 话术 / 模拟面试入口 + 投递状态时间线）+ 岗位二级工作台；可自定义阶段的状态流水线与 Offer 横向对比 | 手动优先，自动投递强门控 |
| 简历评估 | 完整性评分 + JD 匹配度（LLM 直接比对），后台任务出分，评分卡弹层查看 | Agent 评分 |
| 模拟面试 | 语音优先 / 文本面试（未配置语音时使用文本），绑定岗位（JD + 定制简历或主简历），自由提问不设轮次、面试官自主选题，逐题记录可回看，结束出四维总评 | Agent 对话 |
| GoodJob 工作流 | 首页把分析、拆分、多角色任务派给子 Agent 或工作流，实时显示任务进度与交付摘要 | Agent 编排 |
| 通知 | SMTP 邮件通知；关键节点邮件确认（10 分钟内回信放行，超时提醒） | 封装为独立工具 |
| 浏览器自动化 | 使用用户已安装的 [EGO LITE][ego-lite]（独立浏览器、Boss 直聘实测不触发保护程序）执行调研、抓 JD、自动搜索、填表投递 | 后端检测（未安装则不可用）+ 白名单动作 + 审批门 + 限速 + 审计日志 |

[ego-lite]: https://lite.ego.app/

## 支持的招聘网站

浏览器任务全部在你本机安装的 [EGO LITE][ego-lite] 里执行——它是你自己的那份浏览器，
登录态由它自己管理。GoodJob 不内嵌浏览器、也不附着调试端口（内嵌 CDP 会话会被招聘站点
认成自动化，这正是那条旧路径整体下线的原因）。页面读取与填表都走受控工具，因此覆盖范围
取决于网页本身，而不是对某几个站点的固定适配：

- **实测**：BOSS 直聘——搜索岗位、抓取 JD、读聊天窗，全程走你自己已经登录的账号，
  实测不触发站点的保护程序。
- **同样可用**：猎聘、智联招聘、前程无忧、实习僧、拉勾、牛客，以及各家公司自己的招聘官网。
- **附件与在线简历**：投递时可按需上传工作空间里的 PDF 简历（白名单后缀、单份 ≤ 20MB），
  上传单独计数，不占该站的每日投递额度。
- **站点改版不用升级应用**：元素定位由 Agent 现场判断；JD、匹配度、投递时间线一律写进
  本地 `jobs/`，站没了数据还在。

没有内嵌浏览器，也没有云端代跑：程序关掉就不跑，跑的是你自己已经登录的账号。

## 安全与隐私

- **本地优先**：数据存在 `~/.goodjob/` 工作空间（目录 `0700` / 文件 `0600`），除你自己
  配置的模型 API 与 SMTP/IMAP 外，不向其他第三方外发数据。
- **凭据只留在 main 进程**：模型 API Key、邮箱密码经 Electron `safeStorage`
  加密落盘，渲染层只能看到「是否已配置」。
- **渲染层不接触 Node**：`sandbox: true` + `contextIsolation: true` +
  `nodeIntegration: false`，新增能力一律走 main + preload 窄接口。
- **浏览器自动化受约束**：任务只在用户本机安装的 EGO LITE 里执行（未安装则不可用）。
  动作白名单禁用 `eval` / `cookies` / `storage` / 网络路由等；副作用动作优先走界面审批，
  离场走邮件确认；单站每日提交限速；逐步审计写入 `logs/agent.log`。
- **不伪造回复**：模型未配置时明确返回 `llm_not_configured` 并引导去设置，
  不内置 mock 供应商。

## 模型配置

模型自备、多供应商：OpenAI 兼容端点（中转站、本地 Ollama 均可）、Anthropic、Google。
在设置页选择协议（`openai-chat` / `openai-responses` / `anthropic-messages` /
`google-generative-ai`），流式、工具循环、结构化输出全部走
[Vercel AI SDK](https://ai-sdk.dev)（`ai@7` + `@ai-sdk/*@4`）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面外壳 | Electron 44 |
| 构建 | electron-vite 6 + electron-builder 26 |
| UI | React 19 + shadcn/ui（Radix 原语，源码入库）+ Tailwind CSS 4 |
| AI 对话 | AI Elements pattern 组装 + Streamdown 流式渲染；`@ai-sdk/react` 的 `useChat` 经 IPC ChatTransport 桥接 |
| 简历编辑 / 预览 | CodeMirror 6 编辑 + marked/DOMPurify 模板化预览 |
| 模型调用 | Vercel AI SDK（`ai` 7.x，跑在 main 进程） |
| 文档抽取 | unpdf / mammoth（PDF / DOCX → Markdown） |
| 邮件 | nodemailer（SMTP 发）+ imapflow（IMAP 收，自动 IDLE） |
| 浏览器控制 | EGO LITE `ego-browser`（唯一执行路径） |
| 语言 | TypeScript 5.9，三进程统一 |

## 本地开发

```bash
git clone https://github.com/ShaneLevs/GoodJob.git
cd GoodJob
pnpm install
pnpm dev          # electron-vite dev，端口 1420
```

> Electron 二进制走 GitHub Release 下载。若网络受限，先
> `export HTTPS_PROXY=http://127.0.0.1:<端口>` 再
> `node node_modules/electron/install.js`。

```bash
pnpm typecheck    # node + web 两份 tsconfig
pnpm build        # 产物写入 out/
./start-test.command --check   # 类型检查 + 构建
./start-test.command           # 隔离实例，数据在 .tmp/test-home
```

首次启动会自动创建「默认工作空间」。开发约定见 [`AGENTS.md`](AGENTS.md)，
技术方案与产品决策见 [`docs/`](docs/)。

## 常见问题

**需要自己准备 API Key 吗？** 是。GoodJob 不代理模型请求，费用按你选择的供应商结算。

**数据存在哪里？** 都在 `~/.goodjob/`，按工作空间组织。卸载应用不会删除这些数据，
需要彻底清理时手动删除该目录。

**支持哪些系统？** macOS（Apple Silicon / Intel）与 Windows 10/11 x64。

**浏览器自动化会自动投简历吗？** 所有写动作都要过审批门；提交前会展示将要提交的内容，
离场时改用邮件确认，并按站点限速。

## 搜索关键词

> 求职 · 找工作 · 秋招 · 春招 · 校招 · 社招 · 实习 · 跳槽 · 简历 · 简历优化 · 简历定制 ·
> 简历模板 · 简历解析 · 一键导出 PDF · JD 匹配度 · 岗位匹配 · 投递管理 · 投递记录 ·
> Offer 对比 · 模拟面试 · AI 面试 · 面试题库 · 面试话术 · 求职偏好 · 岗位去重 ·
> 招聘网站 · BOSS 直聘 · boss直聘助手 · 猎聘 · 智联招聘 · 前程无忧 · 实习僧 · 拉勾 · 牛客 ·
> 公司官网招聘 · 浏览器自动化 · AI Agent · LLM 应用 · 本地优先 · 数据不上传 ·
> Electron · React · TypeScript · macOS · Windows · 开源免费

英文检索：job hunting, job search, resume builder, resume tailoring, mock interview,
job application tracker, local-first, AI agent, desktop app, browser automation,
BOSS Zhipin, Liepin, Electron, React, TypeScript.

## 反馈

问题、建议和功能请求欢迎提到 [GitHub Issues](https://github.com/ShaneLevs/GoodJob/issues)，
也欢迎提交 Pull Request。

## 许可

本项目基于 [MIT License](LICENSE) 开源。
