# P8：单对话 + 数据面板（推翻重来）

> 状态：已实现（2026-12-09）。实现偏差见下方「实现偏差」。
> 本方案**推翻**现有「5 个模块页各自内嵌 Chat」的结构。没有发布历史包袱，旧对话数据不迁移。
> 落地前请先读 `AGENTS.md` 的硬约束；本方案已改写其中的「界面结构」「会话 scope」「工作区目录」三节。

## 实现偏差

- 右栏面板组件放在 `components/modules/<域>/`（`resume/ResumePanel`、`jobs/{JobsPanel,JobPanel}`、
  `companies/{CompaniesPanel,CompanyPanel}`），页签容器是 `components/shell/PanelDock.tsx`；
  没有新建 `components/panels/` 目录。
- 左栏顺序是 `GoodJob / 求职偏好 / 模拟面试`（原计划写「面试」，落地时改名成「模拟面试」）。
- **右栏只在主 Agent 页展示**：切到求职偏好或模拟面试时不渲染右栏、顶栏也不给面板按钮；
  页签状态保留在 `ui.json`，切回 GoodJob 原样恢复。
- 主 Agent 工具面 33 个，与 §5.1 一致；非 `agent` 的残留 scope 退化成只读上下文
  （`toolsFor` 不再回落到完整主 Agent 工具面）。
- 窄窗（< 1280）浮层抽屉带背景遮罩与 Esc 收起；三栏模式也支持 Esc 收起右栏。
- 「放大 / 退出放大」上移到顶栏，和右栏开合按钮并排（原计划的 `⤢` 在页签条上）；
  页签条只保留 `+`。双击页签放大一并去掉，避免两处入口。
- 其余按原计划：`ui.json` 持久化、单一 `uploads/` 落点、`readPhotoDataUrl` 两级查找、
  `panel_open` / `panel_close`、焦点上下文注入、`minWidth` 1280。

---

## 1. 一句话

> **中栏只属于对话，右栏只属于数据；两者没有任何共享状态。**
> 切面板、开面板、关面板都不会影响 chat 的挂载、流式与滚动锚定。

---

## 2. 目标 / 非目标

### 目标

1. 只保留**一个对话入口**（主 Agent）。左栏只留 `GoodJob / 面试 / 求职偏好`。
2. 简历 / 岗位 / 公司三类数据统一进**右侧页签侧栏**，可展开收起、可拖宽、可持久化。
3. 岗位 → 定制简历的进入路径变成"在侧栏新开一个页签"，不再有"钻进/返回"的二级页面。
4. Agent 能主动开面板（`panel_open`），用户能立刻看到它在说哪个对象。
5. 主 Agent 只拿**主要工具**，其余派给子 agent 执行。

### 非目标（本期不做）

- 不做多窗口 / 拆窗。
- 不改 mock/评分算法、不改后台任务语义。
- 不做旧对话迁移（`resume` / `companies` / `jobs` 的历史文件留在磁盘上不管）。
- 不改面试模块与求职偏好页（面试有独立人格 + 语音，偏好是纯表单）。
- 简历多份切换 UI：本期**保持现状**（渲染层仍无切换入口），见 §16 待确认。

---

## 3. 新界面结构

```
┌──────────────────────────────────────────────────────────────────────┐
│ ● ● ●   [≡]                                    任务  EGO LITE  [▤]  │ 48px 顶栏
├────────┬───────────────────────────────────┬─────────────────────────┤
│🐝GoodJob│                                    │ 简历 │ 岗位 | 公司  ✕    │
│        │      对话（唯一，常驻不卸载）        │ ┌─────────────────────┐ │
│ 面试    │                                    │ │  当前面板内容        │ │
│ 求职偏好│                                    │ │  列表 / 档案 / 编辑器 │ │
│        │                                    │ │                     │ │
│工作区 ▾│  [ 输入框 ]                        │ └─────────────────────┘ │
│   ⚙    │                                    │       ← 拖拽 420~760    │
└────────┴───────────────────────────────────┴─────────────────────────┘
   bg-shell           白卡片 rounded-2xl          白卡片 rounded-2xl
```

- **左栏（248px）**：`🐝GoodJob`（品牌位 + 回到对话首页）、`面试`、`求职偏好`；底部工作区切换 + 设置。
- **中栏**：唯一对话卡。多对话（`agent#threadId`）的新建 / 历史 / 删除仍在卡片左上角（沿用 `ConversationToolbar`）。
- **右栏**：页签容器。默认宽 **600**，可拖到 420~760；`⤢` 是可选的临时放大（占满主区，中栏 `invisible` 不卸载），**不是默认路径**。
- **顶栏右侧**新增一枚 `PanelRight` 按钮（`▤`）控制右栏开合——按钮永远在它控制的那一侧。
- **所有弹窗保持原样**：评分卡 / Offer 对比 / 流水线 / 推进 / 编辑 / 发起面试 / 话术 / 模型门禁 / 删除确认，仍在页签之上以弹层呈现。

---

## 4. 会话模型（main）

### 4.1 scope 收敛

```ts
// src/shared/types/chat.ts
export type ConversationScope =
  | "agent"                 // 唯一主 Agent（原 orchestrator 改名）
  | `interview:${string}`;  // 面试官，独立人格 + 语音，不动
```

- 删除 `resume` / `companies` / `jobs` 三个 scope。
- `job:${string}` **不再是渲染层可用的 scope**，只作为子 agent 的内部 key（`subagentConversationKey()` 继续产出）。
- `isConversationScope()` 只放行 `agent` 与 `interview:<id>`；渲染层拼不出任意落盘路径。
- 多线程（`#threadId`）只在 `agent` 上保留。

### 4.2 指令

`moduleInstructions(scope)` 改为 `agentInstructions()` 一份，加 `interviewInstructions()` 保持不变。

主 Agent 指令重写为一页总纲 + 五段领域小节：

| 小节 | 内容要点 |
|---|---|
| 角色 | 你既是调度者，也是简历共编者；只有你能带审批执行浏览器与邮件 |
| 简历 | 主简历 / 定制稿 / 话术直接用工具改（人机共编，改前先读） |
| 岗位与公司 | 建档 / 改档 / 推进 / 删除**派给子 agent**；长 JD 走上传文件，不要塞进 instruction |
| 偏好 | `job_search_preferences_update` 立即改，不要派 |
| 派发 | 派发是异步的；回执里报了产出就顺手 `panel_open` |
| 面板 | 何时开、什么时候不开（见 §7） |

删除现在那条「你不亲自改简历、改岗位或投递」——与新定位直接冲突。

### 4.3 焦点上下文注入（关键）

`ChatSendPayload` 增加：

```ts
export interface ChatFocus {
  /** 用户当前聚焦的面板（右栏正在看的那个）。 */
  active: PanelRef | null;
  /** 全部打开的面板，供模型理解"那几份"指什么。 */
  open: PanelRef[];
}

export interface ChatSendPayload {
  key: ConversationKey;
  runId: string;
  messages: WireMessage[];
  effort?: ReasoningEffort;
  focus?: ChatFocus;   // 新增
}
```

`buildInstructions()` 末尾追加一段：

```
# 当前视图
用户正在看：岗位《后端工程师》 (job_jb12ab…)  ← 有 active 才写
已打开：简历（主）、岗位列表、公司列表
```

标题与 id 在 main 侧用 `jobs.get` / `companies.get` / `resumes.list` 补全，不让渲染层拼文案。

---

## 5. 工具分层

### 5.1 主 Agent（scope = `agent`，共 33 个）

| 组 | 工具 | 数 |
|---|---|---|
| 派发 | `subagent_dispatch` `workflow_dispatch` `subagent_run` `workflow_run` `subagent_status` `subagent_cancel` | 6 |
| 面板（新） | `panel_open` `panel_close` | 2 |
| 上下文 | `workspace_overview` `conversation_search` `conversation_read` `memory_read` `memory_write` `upload_list` `upload_read` `skill_read` | 8 |
| 偏好 | `job_search_preferences` `job_search_preferences_update` | 2 |
| 审批类 | `browser_read` `browser_act` `browser_submit` `browser_tab` `notify` `request_confirmation` | 6 |
| 简历共编 | `resume_read` `resume_write` `resume_tailored_list` `resume_tailored_read` `resume_tailored_write` `script_list` `script_read` `script_write` `script_finalize` | 9 |

**移除（全部派发）**：岗位 CRUD / `job_get` / `job_advance` / `pipeline_list` / `job_greeting_generate` / 公司 CRUD / `resume_job_evaluate` / `resume_integrity_check`。这些子 agent 本来就全都有。

**为什么简历共编留在主 Agent**：`ResumeEditorCard` 的冲突条、自动快照、未保存提示都是为"用户盯着右栏、Agent 同步改同一份文件"设计的。派给子 agent 会让每次小改都变成 3 次 LLM 往返（10~20 秒界面无变化），共编感消失。

**为什么审批类必须留在主 Agent**：AI SDK 子 agent 不支持 `toolApproval`，写动作与邮件外发会绕过审批门（硬约束 7）。

### 5.2 子 agent（不变）

`subagentToolsFor(role, targetId)` 一行不改，正好覆盖主 Agent 被裁掉的部分：

| 角色 | 工具面 |
|---|---|
| `resume` | 主简历 + 定制稿 + 话术 + `job_list` + `resume_job_evaluate` + `resume_integrity_check` + 偏好 + 只读上传 + 只读浏览器 |
| `jobs` | 岗位 CRUD + `job_advance` + `pipeline_list` + `job_greeting_generate` + 偏好 + 只读上传 + 只读浏览器 |
| `companies` | 公司 CRUD + 只读上传 + 只读浏览器 |
| `job` | 单岗位定制稿 + 话术（锁定 jobId）+ 偏好 + 只读上传 + 只读浏览器 |

### 5.3 子 agent 的 instruction 上限

`subagent_dispatch.instruction` 从 6000 提到 **12000** 字符（长 JD 场景）。同时指令里明确要求：**长 JD / 简历原文先让用户上传成文件**，instruction 里只写文件名，子 agent 用 `upload_list` / `upload_read` 自查。

### 5.4 技能场景同步

```ts
export type SkillScenario =
  | "agent"      // 新增：主 Agent
  | "resume" | "companies" | "jobs" | "job"   // 仅子 agent 使用
  | "interview";
```

| 技能 | scenarios |
|---|---|
| `resume-writing` / `resume-review` / `interview-prep` | `["agent", "resume", "job"]` |
| `ego-browser` | `["agent"]`（子 agent 靠 `subagentSkills()` 追加） |

`scenarioOf(key)` 改为：`agent` / `interview:*` 走 scope；子 agent 的 key（`role` 或 `job:<id>#subagent`）直接落成角色名。

---

## 6. 上传目录（只有一个落点）

现在 `uploadDirFor()` 按 scope 分五个目录（`uploads/` / `companies/upload/` / `jobs/upload/`、
`job:<id>` / `interview:<id>`，外加简历的 `resumes/<id>/upload/`）。**只有主 Agent 一个入口之后，
这套分流没有必要**：换个面板不会换用户，用户也不会希望"刚才上传的 JD 在岗位面板里看不见"。

### 6.1 新规则

```
uploads/                     唯一上传落点（工作区级，平铺，不分子目录）
  <fileName>                 用户从任何地方上传的文件都落这里
```

- `chat:upload` / `chat:upload-preview` 不再需要会话 key：目录固定是 `workspace.uploads`。
- `AgentDeps.uploadDir` 从 `(key) => string` 改成 `() => string`（工作区可能切，所以是 getter）。
  三个冒烟脚本现在就是 `uploadDir: () => paths.uploads`，签名不用动。
- `paths.ts` 删掉 `orchestratorUpload` / `companiesUpload` / `jobsUpload` / `interviewsUpload`，
  只留 `uploads`；`ensureWorkspaceDirs()` 不再建 `companies/upload`、`jobs/upload`、
  `interviews/upload/<id>`。
- `uploads.ts` 的 `uploadDirFor()` 整个删除（连同 `safeSegment`、`jobKeyTarget` /
  `interviewKeyTarget` 的 import）。调用点直接取 `workspaces.currentPaths.uploads`。

### 6.2 简历配图怎么活下来（关键）

简历正文里写的是 `<img src="upload/照片.png">`（`resume-format` 的提示词也是这么教的），
而 `ResumeStore.readPhotoDataUrl()` 只认**当前简历自己的** `resumes/<id>/upload/`。
上传落点一改，简历配图就会全断。

**对策：`readPhotoDataUrl` 走两级查找，正文写法一个字符都不用改。**

```
1. resumes/<currentId>/upload/<name>   ← 先找简历自己的（老数据 / 以后可能有的"仅这份简历"图）
2. uploads/<name>                       ← 再找工作区唯一落点（新的默认路径）
```

- 每一级都要 realpath 校验落在该目录内（沿用现有代码，第二级加同样一段，防符号链接越界）。
- 名字固定是 `upload/<fileName>`，预览与 PDF 导出都只经 `resume.photo` 这一个入口，
  所以一处改动同时修好两条链路（`ResumeEditorCard` → `imageUrls` → `pdf.export`）。
- `resumes/<id>/upload/` 目录保留：`ensureResumeSubdirs` 照旧建它，作为第 1 级查找位和
  老数据的兼容位，但**不再有新写入**。
- 定制简历（`tailored/<jobId>.md`）复用同一份查找逻辑，它引用的 `upload/` 图同样能吃全局。

### 6.3 连带清理

| 位置 | 现状 | 改成 |
|---|---|---|
| `ipc/chat.ts` | `uploadDirFor(paths, key, resumes.currentUploadDir())` | `workspaces.currentPaths.uploads`；`key` 参数去掉 |
| `preload/index.ts` + `Composer` + `UploadAttachment` | `upload(key)` / `uploadPreview(key, name)` | `upload()` / `uploadPreview(name)` |
| `stores/resumes.ts` | `currentUploadDir()` 只服务于 `uploadDirFor` | 删除；`readPhotoDataUrl` 加第二级 |
| `workspace/migrate.ts` | 旧 `applications/upload/` 迁到 `jobsUpload` | 迁到 `uploads`（老数据的落点） |
| `agent/tools/shared.ts` | 描述写「当前模块 upload/ 目录」 | 写「工作区 uploads/ 目录」 |
| `agent/tools/index.ts` 子 agent | 固定读 `deps.uploadDir("orchestrator")` | 同一个 `uploads/`（父子一致，派发时不再需要解释"你读不到那个目录"） |
| `agent/runtime.ts` | 视觉图片从 `deps.uploadDir(key)` 读 | 同上，`uploadDir()` |
| `agent/instructions.ts` §用户上传的文件 | 「落在工作区的 uploads/ 目录」+「子 agent 有自己的目录」 | 只描述一个目录，父子共享 |
| `agent/skills/resume-writing` · `resume-review` · `interview-prep` | `upload_list` 看「upload/」 | 说明：`upload_list` 列工作区 `uploads/`；正文引用仍写 `upload/<文件名>`，预览自动解析 |

**顺带的好处**：派发子 agent 时不必再解释"附件在哪个目录"，`SUBAGENT_INSTRUCTIONS` 里那条
「模块 upload/ 目录你没有工具访问」可以整段删掉。

---

## 7. Agent 主动开面板

### 7.1 链路

```
panel_open({ kind, id? })
  → main 校验：jobs.get / companies.get / resumes.list
  → IPC.panelOpen { panel: PanelRef }        (单向广播)
  → App: 去重入表；已存在则高亮 + 滚入可见
```

### 7.2 纪律（写进指令 + 代码双保险）

1. **幂等**：同 `(kind,id)` 只保留一个页签，重复开 = 高亮。
2. **不抢焦点**：默认不改 `activePanelId`，只做高亮脉冲 + 滚到可见；用户正在打字时绝不切走。
3. **只挂主 Agent**：不进子 agent 工具集（后台任务弹面板会打断用户阅读）。
4. **不关当前聚焦那个**：`panel_close` 只关非当前页签。
5. **回执后补开**：子 agent 写了 `tailored/<jobId>.md` 或话术，主 Agent 收到回执后开对应面板，用户才看得到产物。
6. **提交前落点**：`browser_submit` 之前开对应岗位面板，用户能立刻看到"它在哪儿操作"。

### 7.3 用户侧联动

- 岗位面板里「发起模拟面试」→ 仍跳面试模块（独立人格，不进面板）。
- 岗位面板里「生成简历 / 生成话术」→ **不再跳二级页**，直接在右栏新开 `job:<id>` 页签（若已存在则切过去），并按需预填输入框。

---

## 8. 面板模型与持久化

### 8.1 数据结构

```ts
export type PanelKind = "resume" | "jobs" | "job" | "companies" | "company";

export interface PanelRef {
  /** `resume` / `jobs` / `companies` / `job:job_xxx` / `company:co_xxx` */
  id: string;
  kind: PanelKind;
  targetId?: string;   // job / company 才有
}

export interface WorkspaceUiState {
  sidebarOpen: boolean;
  panelOpen: boolean;
  panelWidth: number;          // 420~760，默认 600
  panels: PanelRef[];
  activePanelId: string | null;
}
```

唯一性：`resume` / `jobs` / `companies` 单例；`job:*` / `company:*` 按 id 去重。

### 8.2 持久化

新增 `workspaces/<id>/ui.json`（0600），登记进 `WorkspacePaths`（`ui` 字段）+ `ensureWorkspaceDirs()`。

- 切工作区：清空页签、重读该工作区的 `ui.json`。
- 首启默认：`panels: [{"kind":"resume","id":"resume"}]`，`panelWidth: 600`，`panelOpen: true`。
- 悬空面板（实体被删）：页签保留，内容显示现有 `text-warning` 的「已被删除（悬空引用）」占位。

### 8.3 窗口

`app/window.ts` 的 `minWidth` 从 **1180 → 1280**（248 + 380 + 600 + 间距 ≈ 1250，留余量）。
宽于 1280 走三栏；窄于 1280 时右栏以浮层抽屉（overlay sheet）呈现，不挤压三栏。

---

## 9. 各面板内容

| 面板 | 内容 | 复用 | 新写 |
|---|---|---|---|
| `resume` | 主简历：编辑/预览 + 保存 + PDF + 评测 | **`ResumeEditorCard` 原样嵌入（零改动）** | 无（工具条在 600px 下已验证够用） |
| `jobs` | 岗位列表（标题/公司/匹配度/状态）+ 漏斗 + 导出 + 流水线 | `table-bits`、`FunnelLine`、`buildFunnel`、`PipelineDialog`、导出 | 8 列宽表 → 窄版两行列表 |
| `job:<id>` | 岗位档案 + 定制简历 + 话术卡 + 推进 / 编辑 / 评估 | `ResumeEditorCard target={kind:"tailored"}`、`GreetingSection`、`ScriptDialog`、`AdvanceDialog` | 由 `JobWorkbenchPage` 拆出「面板版」，去掉返回栏 |
| `companies` | 公司列表（名称/行业/城市/更新时间） | `table-bits` | 窄版列表 |
| `company:<id>` | 档案字段 + 调研快照（Markdown 可编辑） | `CompanyDetailDialog` 内容、`ResumeMarkdownEditor` | 弹层 → 面板 |

**下线**：`components/modules/{resume,jobs,companies}/`（JobWorkbenchPage、JobsPage、ResumePage、CompaniesPage 及其专属弹窗中的"页面级"部分）。**保留**：`components/modules/{interview,job-search}/`、`modules/shared/`、所有弹窗。

---

## 10. 磁盘布局（不变的部分标 —）

```
~/.goodjob/
  workspaces/<id>/
    conversations/          —    只有 `agent.json` / `agent#*.json` / `interview:<id>.json`
    resumes/                —    resumes/<id>/{resume.md,tailored,scripts,reports,upload(只读兼容)}
    jobs/                   改   jobs/<id>.json（不再有 upload/）
    companies/              改   companies/<id>.json（不再有 upload/）
    interviews/             改   interviews/<id>.json（不再有 upload/）
    pipeline.json           —
    job-search.json         —
    workflows/              —
    uploads/                —    唯一上传落点（主 Agent / 子 agent / 面试共用）
    memory.md               —
    ui.json                 新   0600：侧栏开合 / 右栏开合 / 宽度 / 页签 / 当前页签
```

旧 scope 的对话文件（`resume.json`、`jobs.json`、`companies.json`、`job:*.json`）**保留在磁盘上，不读取、不删除**。若将来需要，可以再写一次性迁移脚本。

---

## 11. IPC 变更

| 频道 | 方向 | 说明 |
|---|---|---|
| `ui:get` / `ui:save` | renderer → main | 读写 `ui.json`（`WorkspaceUiState`） |
| `panel:open` | main → renderer | Agent 触发开面板 `{ panel: PanelRef }` |
| `chat:send` | 入参扩展 | 增加 `focus?: ChatFocus` |
| `chat:upload` / `chat:upload-preview` | 入参收窄 | **去掉会话 key**：目录固定 `uploads/`，只传文件名（预览） |

同步更新：`src/shared/types/{chat,ipc,panel}.ts`（`panel.ts` 新增）+ `src/preload/index.ts`。

---

## 12. 分期

| 期 | 范围 | 验收 |
|---|---|---|
| **P8-1 主进程收敛** | scope → `agent`；主 Agent 工具裁剪到 33；上传落点收敛为单一 `uploads/`（含 `readPhotoDataUrl` 两级查找）；`ui.json` store；技能 scenario 同步 | `pnpm typecheck` 过；旧 UI 双轨仍可跑 |
| **P8-2 外壳** | 三栏布局、右栏容器 + 页签 + 拖宽 + 持久化 + `⤢`；左栏裁到 3 项；`minWidth` → 1280 | 页签能开 / 关 / 记住；切页签对话不中断 |
| **P8-3 面板内容** | 5 类面板落地；旧模块页下线；所有弹窗保持 | 功能全部可达，旧页面删除 |
| **P8-4 Agent 能力** | `panel_open` / `panel_close` + `panel:open` 事件 + 焦点上下文注入 + 指令重写 | Agent 能"打开这个岗位的定制简历"并高亮 |
| **P8-5 收尾** | 冒烟脚本改选择器 + 新增 `p8-panels-ui-smoke.mjs`；文档改写 | 全绿 |

**双轨不要超过两期**——双轨期间同一份数据可能被两个会话同时改，最容易出坑。

---

## 13. 必须同步改的规则文档

| 文件 | 位置 | 改法 |
|---|---|---|
| `AGENTS.md` | 「界面结构」整节 | 三层 → 四层；换成本方案 §3 的 ASCII 图 |
| `AGENTS.md` | 「模块页常驻」段 | 改为「对话卡常驻；面板切换只换右栏内容；`⤢` 用 `invisible` 藏中栏」 |
| `AGENTS.md` | 「结构」一节 | `components/modules/{resume,jobs,companies}` → `components/panels/` |
| `AGENTS.md` | 会话 scope 清单 | `agent` + `interview:<id>`（`job:` 仅子 agent 内部） |
| `AGENTS.md` | 「工作区」目录树 | 补 `ui.json`；上传只留 `uploads/`，删掉 `companies/upload`、`jobs/upload`、`interviews/upload` |
| `AGENTS.md` | 「AI 能力只走 AI SDK」 | 不动 |
| `docs/PRODUCT.md` | §4 交互模型 | 「最左侧是模块菜单：简历/岗位/面试/公司」整段重写 |
| `docs/ARCHITECTURE.md` | 模块页表 + scope 清单 + 「上传与对话反馈改造」段 | 同步：上传段整段改写为单一 `uploads/` |
| `src/main/workspace/paths.ts` | 顶部注释树 | 补 `ui.json` |

---

## 14. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 主 Agent 33 个工具仍有选择噪声 | 漏参数、选错工具 | 焦点上下文注入 + 指令分领域小节；上真机跑 10 条典型任务回归 |
| 派发链路变长（岗位建档要等回执） | 用户感知慢 | 回执到达后主 Agent 立刻 `panel_open` + 结论；派发条（`DispatchBar`）已有进度可视 |
| 长 JD 塞不进 instruction | 建档失败 | 上限 6000 → 12000；指令要求走上传文件（附件统一落 `uploads/`） |
| 简历配图查找改了两级 | 预览 / PDF 图片缺失 | `readPhotoDataUrl` 先找 `resumes/<id>/upload/` 再找 `uploads/`，两级都做 realpath 越界校验；验收项单列一条 |
| 右栏 600px 装不下 8 列岗位表 | 信息丢失 | 侧栏只做列表/摘要，宽内容进弹层（已有）或 `⤢` |
| 聚焦模式藏中栏 | 滚动锚定 / 流式中消息被藏 | 用 `invisible` 不用 `display:none`，沿用现有做法 |
| 切工作区时页签指向旧 id | 悬空面板 | 切工作区清空页签 + 重读 `ui.json`；面板自查并给占位 |
| `ModuleActiveContext`（语音麦克风释放）语义 | 面试页切走不释放麦克风 | 面试仍是模块页，用「当前 module 是否可见」判断；面板不参与该 context |
| 6 个冒烟脚本靠点菜单文字切页 | 脚本失败 | `p2` / `p3` / `p6-batches` / `p6-prefs-fix` / `p6-browser-skill` / `p10` / `p11` 改按页签点击；新增 `p8-panels-ui-smoke.mjs` |

---

## 15. 验收清单

2026-12-09 落地时的走查结果（冒烟脚本 `scripts/p8-panels-ui-smoke.mjs` 浅色 + 深色、
`scripts/p8-acceptance-smoke.mjs` 纯函数级、`pnpm typecheck` / `pnpm build` /
`./start-test.command --check`）：

- [x] 左栏只有 `GoodJob / 求职偏好 / 模拟面试` 三项 + 工作区 + 设置
- [x] 中栏对话在切页签、开/关面板、放大/退出放大时**都不中断**（放大期右栏 `absolute inset-0`，
      对话只 `invisible`，布局宽度 1168px 不变）
- [x] 右栏可拖 420~760，默认 600；重启后宽度、开合、页签全部恢复（`ui.json` 0600）
- [x] 岗位 → 定制简历在右栏新开页签，不再跳页
- [x] 简历面板可直接编辑 / 预览 / 保存 / 导出 PDF / 看评测，与改造前完全一致
- [x] 所有弹窗（评分卡 / Offer 对比 / 流水线 / 推进 / 编辑 / 发起面试 / 话术 / 模型门禁 / 删除）行为不变
- [x] **右栏只在主 Agent 页**：切到求职偏好 / 模拟面试时右栏与顶栏面板按钮都不渲染，
      切回 GoodJob 原样恢复
- [x] 长 JD 通过上传文件成功建档（> 12000 字符的 JD 由 `readUploadFile` 读回原文；
      `instruction` 上限实测 12000 接受 / 12001 拒绝）
- [x] 从任意面板「+」上传的文件都落在 `uploads/`，`upload_list` 在面板与主对话里看到同一份清单
- [x] 简历正文里的 `upload/` 图片在预览与 PDF 中正常显示（两级查找：先
      `resumes/<id>/upload/` 再 `uploads/`，两级都做 realpath 越界校验；符号链接越界被拒）
- [x] `pnpm typecheck` / `pnpm build` / `./start-test.command --check` 全绿
- [x] 浅色 + 深色各看一遍（页签、开关、弹层状态）

> 未做验证项：真机模型下的「Agent 说打开岗位 X → 自动开页签并高亮」只验到 IPC 链路
> （`panel:open` → 入表 → 脉冲 + 滚入可见），没接真实模型跑一轮。

---

## 16. 待确认（不阻塞开工，默认值已定）

1. **简历多份切换 UI**：`ResumeStore` 支持多份主简历，但渲染层从来没有切换入口（现在一个工作区实际只能用一份）。默认**本期不做**；若要做，在简历页签头部加一个下拉（列表 / 新建 / 重命名 / 删除），约半天。
2. **窄窗口形态**：<1280px 时右栏走浮层抽屉（默认），还是改成自动收起右栏？（默认：浮层抽屉）
3. **页签上限**：默认不限，超过 8 个时页签栏横向滚动。需要硬上限再提。
