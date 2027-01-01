# 技术方案

> 状态：2026-10-24 定稿（产品决策见 `docs/PRODUCT.md`），P1 已于同日实现；
> 2026-10-27 完成目录重构（main 按 app / agent / browser / stores / services / ipc / workspace 分层，
> renderer 按 shell / chat / browser / document / settings / modules / ui 分组，shared types 按域拆分）。
> 与 `STACK.md`（选型）、`BROWSER-AGENT.md`（浏览器安全）互补；本文讲产品需求如何映射到代码。
> 未实现部分以 Pn 标注分期。

## 1. 分层

```
renderer   模块页（内嵌 Chat + 模块内容）· 模块菜单
preload    window.goodjob 窄接口（新增 agent / file / notify 频道）
main       app/context.ts（store / service 装配）
             ├─ agent/runtime.ts（ToolLoopAgent + 指令 + 压缩）
             │    └─ agent/tools/*（file / domain / task / notify / browser / skill）
             │        + agent/skills/*（内置技能：SKILL.md + references，按需加载）
             ├─ stores/*（conversations / resumes / models / … + domain/*）
             ├─ services/*（tasks / notify / pdf-export）✅ P3
             └─ browser/automation/*（EGO LITE，见 BROWSER-AGENT.md）
```

## 2. 定案

| # | 决策 | 理由 / 说明 |
| --- | --- | --- |
| 1 | 主简历 = Markdown 文件为唯一源 | 人机共编最自然；结构化需求（自动填表等）由 Agent 使用时现场提取，不维护第二份源 |
| 2 | 一切 LLM 环节统一 Agent 模式 | 对话、模块按钮触发的技能、评分、解析、模拟面试全部走 AI SDK 工具循环（`ToolLoopAgent` / `streamText` + tools + `toolApproval`），没有裸 chat 调用 |
| 3 | Agent 文件工具按任务限定目录 | 简历任务只能读写 `resumes/<id>/`；realpath 校验，拒绝 `..` 与 symlink 逃逸；跨实体读写走类型化 domain 工具，不给裸 fs |
| 4 | 存储用 JSON 文件，不引 SQLite | 个人量级（数百条封顶）启动载入内存过滤足够；与现有 store 模式一致，零原生依赖 |
| 5 | 简历只有 Markdown，PDF 后置 | P5 接开源 Markdown 简历渲染组件，模板保持简洁，可微调 Markdown 语法 |
| 6 | 匹配度不用 embedding | 多供应商下 embedding 未必可用；LLM 直接比对 |
| 7 | 通知整条流程封装为独立工具 | 模型只见 `notify` / `requestConfirmation` 两个工具与 approved / timeout 结果；SMTP/IMAP 凭据 safeStorage 加密，不进渲染层、不进日志 |
| 8 | 语音后置（P5） | 文本先行；届时用 AI SDK `transcribe`（ASR）+ `generateSpeech`（TTS） |
| 9 | 门控分级 | 在场：`toolApproval` 界面审批；离场：邮件确认工具。副作用动作必过其一 |
| 10 | 多对话 + 滚动摘要 | 每个场景（模块 / 岗位工作台）可以有多条对话（`conversations/<key>.json`，key = `scope` 或 `scope#threadId`），对话列表从 `threads.json` 索引读；预算按模型配置的 `contextWindow`（默认 200K）与全局压缩阈值（默认 50%）算（并为 `maxOutputTokens` 预留空间），超阈值就把更早消息压缩进摘要，切点对齐到 user 消息；模拟面试不生成摘要，超阈值时直接裁掉更早消息（`ConversationsStore.trimHistory`，原文保留）；完整历史始终保留，Agent 可用 `conversation_search` / `conversation_read` 回查被压缩的原文；跨对话用 `history_list` / `history_read` / `history_search`（一次回执不超过 10000 字符）。渲染层有上下文用量气泡（可手动压缩） |

## 3. 目录布局

设置（基础设置 / Agent 设置）全在配置目录根下，所有工作空间共用一份；`workspaces/<id>/` 里只有数据。
**本节是目录树与文件职责的唯一事实来源**，`src/main/workspace/paths.ts` 的 `RootPaths` /
`WorkspacePaths` 必须与此同步。

```
~/.goodjob/                               0700
  workspaces.json                         0600  工作空间索引：items[]（id / name / createdAt）+ currentId
  preferences.json                        0600  基础设置：界面主题（深浅色 · 主题色）、字号、深色文档预览、
                                                简历主题、自动检查更新、关闭窗口时留在后台（托盘 / 菜单栏）、
                                                新手引导完成标记、提词器总开关（liveAssist.enabled，默认关闭）、录音快捷键（liveAssist.shortcut）与窗口显隐快捷键（liveAssist.overlayShortcut）
  models.json                             0600  Agent 设置：模型供应商 + 模型能力 + 对话默认模型 +
                                                子 Agent 默认模型（空 = 跟随对话）+
                                                全局自动压缩阈值（默认 50%）+ safeStorage 加密 Key
  voice.json                              0600  Agent 设置：语音模型 TTS / ASR（阿里云百炼 / 火山引擎 / AssemblyAI，Key 密文）
  notifications.json                      0600  Agent 设置：SMTP / IMAP 通知与确认邮件（密码密文）
  map.json                                0600  基础设置：高德 Web 服务 Key（safeStorage 密文），
                                                地图弹窗 / 通勤路线的地理编码与路径规划共用
  agent-browser.json                      0600  Agent 设置：开关（默认开）+ 自动通过（默认关）+
                                                永久允许浏览器操作（默认关）+ 投递护栏规则（发送时段 /
                                                单站提交·导航额度 / 期望间隔）+ 今日各站用量（含安全验证冻结与
                                                结构连败暂停）+ 失败熔断锁（跨重启生效，version 2）
  browser-playbooks.md                    0600  Agent 设置：投递平台适配模板（用户手编），投递前读进指令
  exports.json                            0600  Agent 设置：用户授权的导出目录（Agent 只能往这里写）
  cache/                                  0700  根级可再生缓存（不跟工作空间走）：
                                                models-dev.json = models.dev 模型库（设置页自动补全模型信息）；
                                                favicons/ = 站点图标（链接前的小图标，按站点一个文件，
                                                14 天刷新；由 main 的 goodjob-favicon:// 伪协议提供）
  logs/                                   0700  运行日志（跨工作空间统一，保留 7 天）：
                                                <YYYY-MM-DD>/runs.jsonl 主 / 子 Agent、工作流、后台任务、
                                                单次 AI 调用、浏览器动作、崩溃事件（JSONL，正文截断、
                                                Key 脱敏；写入在 `src/main/logging/service.ts`，
                                                AI 调用经 `logging/middleware.ts` 统一捕获）
  workspaces/                             0700
    <workspaceId>/                        0700  目录名 `ws_` + 12 位 hex；人类可读名字只在索引里
      conversations/                      0700  一条对话一个 <key>.json（key = scope 或 scope#threadId，
                                                encodeURIComponent；UIMessage[] + 摘要 + summarizedFrom +
                                                标题 + To Do 清单 plan（主 Agent 长任务的工作计划，
                                                输入框上方实时显示、可折叠；没有 / 清空时缺省））+ threads.json 索引（标题 / 时间 / 条数 / 归档时间；
                                                普通列表只显示未归档，永久删除只在设置 → 归档记录，
                                                支持单条删除与一次清空全部工作空间的归档）+
                                                <key>.inbox.json 子任务回执
      resumes/                            0700  唯一主简历：一个文件夹 + 索引（旧版多份启动时收敛，多余文件夹保留不展示）
        <resumeId>/                       0700  index.json / resume.md（当前工作稿）/ history/（覆盖前自动快照）/
                                                versions/vN.md + index.json（定稿不可变版本）/
                                                tailored/<jobId>.md (+ history/) / scripts/<jobId>.md
                                                (+ 定稿 sidecar .json + history/) / reports/<ts>-integrity.json
                                                评分报告 / upload/ 参考文件
      companies/                          0700  一个公司一个 <id>.json（工商信息 registration / 外部链接 links /
                                                劳动争议摘要 legal / 调研快照 research + researchedAt）
      jobs/                               0700  一个岗位一个 <id>.json（JD + 工作地点（Base地 / 详细地址 /
                                                地图链接）+ 招聘者活跃度原文 + 匹配度报告 + 纯文本兜底
                                                matchFallback + 预筛跳过标记 +
                                                招呼语 greeting / 自我介绍 selfIntro + 投递时间线 + Offer +
                                                备注，含来源平台与平台内 id）
      pipeline.json                       0600  投递状态流水线（工作空间级：有序阶段 + 终态，可增删改名）
      job-search.json                     0600  求职偏好（工作空间级，version 3）：filters 默认方案分 job
                                                岗位侧（薪资 / 类型 / 标题·JD 排除词 / 活跃度 / 城市）与
                                                company 企业侧（屏蔽公司 / 规模 / 双休 / 最晚下班 / 劳动争议 /
                                                缺数据放行）；cityProfiles 按城市只存与默认不同的字段，
                                                评估时按岗位 Base 地自动匹配、没配的城市走默认；另有最低匹配分与
                                                二次复核开关。旧配置读取时自动迁移。评估前先过它；
                                                Agent 可直接编辑的独立配置文件（工具 job_search_preferences / _update）
      commute.json                        0600  通勤偏好（工作空间级）：当前居住地 + 保存过的多个居住地址
                                                （高德坐标）+ 常用交通方式（transit / bicycling / driving）；
                                                岗位地图弹窗读写，旧版单地址读取时自动迁进多地址历史
      interviews/                         0700  一场 <id>.json：config + 逐轮记录 + 复盘状态 reviewStatus
                                                （idle / generating / ready / failed）与 reviewError + 结构化总评
                                                dimensions / roundAssessments；问答本体在 conversations/ 的
                                                interview:<id> 会话；结束后由 interview_finish 触发 main 侧
                                                services/interview-review 独立复盘评估器
      corpus.json                         0600  面试语料库（工作空间级）：问答卡片 items[]（问题 / 回答 /
                                                来源 / 待确认优化建议）+ importedInterviews（整理过的面试 id →
                                                时间与题数）
      todos.json                          0600  待办事项（工作空间级）：标题 / 优先级 1-2-3 / 状态 open·done /
                                                备注正文 + 可点击按钮（panel 打开右栏面板 / interview 前往岗位面试）/
                                                时间段 startAt·endAt / 提前提醒 30·60·120·240·1440 分钟 /
                                                自动来源（岗位状态推进到一面·二面·终面且时间在未来）+
                                                remindedAdvanceAt / remindedStartAt 已发送标记
      workflows/                          0700  GoodJob 工作流快照：一个对话一个 <encodeURIComponent(key)>.json
                                                （任务 / 依赖 / 逐任务状态 / 交付摘要；单 agent 任务不落这里）
      skills/                             0700  用户 Skill 库（工作空间级）：一个 Skill 一个 <name>/ 文件夹
                                                （SKILL.md + 可选 references / scripts 等文件；name 即主对话 /命令名）。
                                                设置 → Skill 管理只看这里；主对话 `/` 选中后 Agent 才在当轮用
                                                skill_read 读取；主 Agent 可用 skill_list / get / create / update /
                                                delete 管理（写入工具不走审批门）；选中 Skill 里的脚本
                                                由 skill_run 在当前 Skill 目录内执行，每次强制审批
      uploads/                            0700  上传根（按对话隔离）：<encodeURIComponent(对话 key)>/ 子目录，
                                                主 Agent 一条对话一个、面试 interview:<id> 一个，互不可见；
                                                子 agent 读发起对话的目录；对话里的图片缩略图也从这里读；
                                                旧版平铺在根下的文件启动时按消息 data-upload 引用迁入
      ui.json                             0600  右栏页签：侧栏开合 / 右栏开合 / 放大 / 宽度（默认 40/60 比例，
                                                拖拽后为像素宽）/ 页签 / 当前页签
      resume-pdf.json                     0600  简历 PDF 导出排版（字号 / 行高 / 段间距 / 字体 / 页边距 / 纸张），
                                                跟着工作空间走，Agent 导出共用
      activity.json                       0600  最近 35 天有真实改动的日期；工作日志只在有改动时生成
      usage.json                          0600  Token 用量统计（工作空间级）：按本地日期 + 模型累加
                                                输入 / 输出 / 缓存 token 与请求次数；设置 → 用量统计
                                                跨工作空间合并展示
      Memory/                             0700  记忆目录：主 Agent 与所有子 Agent 共用一份
        Memory.md                         0600  长期记忆，每次会话注入 instructions；**只在用户明确
                                                  要求「记住」时才写**，Agent 不主动沉淀
        worklog/                          0700  每日工作日志 <YYYY-MM-DD>.md：后台任务到点派子 Agent 读当天
                                                  运行日志生成，会话里只读（worklog_list / worklog_read），
                                                  界面是左栏「记忆」页
      cache/                              0700  cache/agent-screenshots
      logs/                               0700  agent.log 浏览器审计、chat.log 每次 run 的收发元数据
                                                （不含 prompt 与正文）；完整运行日志在根目录 logs/<date>/runs.jsonl
```

- 运行日志（诊断）：根目录 `logs/<YYYY-MM-DD>/runs.jsonl`（跨工作空间一份，只保留 7 天）记
  主 / 子 Agent、工作流、后台任务、单次 AI 调用、浏览器动作与崩溃；工作空间 `logs/` 仍留
  `chat.log`（每轮收发元数据）与 `agent.log`（浏览器审计）。
- 领域实体 ID：`co_` / `job_` / `iv_` + 12 位 hex；一个实体一个 JSON 文件（0600），
  全量载内存（`src/main/stores/json-collection.ts` 的通用底座 + `src/main/stores/domain/`
  下的实体 store；`stores/domain/interviews.ts` 复用同一底座）。
  引用存 id 不存内容；删除公司不级联（悬空引用由渲染层提示），删除岗位走
  `WorkspaceSession.removeJob`，连带清理定制稿 / 话术（含历史快照与定稿 sidecar）与
  模拟面试（含 `interview:<id>` 对话），先停相关后台任务。
- 公司名的确定性去重：`CompaniesStore.findByName` 先比归一化全名（忽略大小写 / 空格 /
  标点），再比去掉「有限公司」这类法人后缀的核心名；`ensure()` 有则返回、无则新建。
  岗位建档（`job_create` / `job_update` 的 `companyName`）走它自动入库，避免同一家公司
  被建成「字节跳动」「字节跳动有限公司」两条。只做确定性匹配，不做模糊打分。
- 岗位判重靠身份键，不靠标题：`sourcePlatform + sourceJobId`（由链接推出）优先，其次归一化
  链接（丢 `utm_*` / `securityId` 等追踪参数、参数排序）；两者都没有（手工录入）永不判重。
  Agent 的 `job_create` 与用户手点新建都走 `JobsStore.ensure`。岗位来源默认按链接 host 识别
  （BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾等），其他有效链接归为 `official`（企业官网），
  无链接为空；也可在编辑岗位时手动选择来源，标签统一由 `src/shared/job-source.ts` 维护。
- 集合写入广播：`json-collection.ts` 的 `onCollectionChanged` 在每次 `put` / `remove`
  之后把集合名推给渲染层（`domain:changed`），模块页据此重拉——Agent 在右边对话里建的
  岗位 / 公司不必等切模块才出现。`JobSearchStore.save` 走同一个通道推 `job-search`：
  偏好不是实体集合，但岗位表的最低分警示读它，改完要让那些页面跟着刷新。
- 上传按对话分割：工作空间 `uploads/` 是根，每个对话 key 一个子目录
  （`uploads/<encodeURIComponent(key)>/`）——主 Agent、子 agent（读发起对话的目录）与
  面试各读自己的那一份，互不可见；永久删除对话时清掉它的目录（归档不删）。旧版平铺在
  根下的文件启动时按会话消息里的 `data-upload` 引用迁进对应目录。简历正文写
  `upload/<fileName>`，`ResumeStore.readPhotoDataUrl()` 依次找 `resumes/<id>/upload/`
  （旧数据与"仅这份简历"的图）、`uploads/` 根与各对话子目录；每一级都做 realpath
  越界校验。`resumes/<id>/upload/` 保留但不再有新写入。
- 设置弹窗只分「基础设置 / Agent 设置」两组，不展示工作空间；EGO LITE 浏览器资料由它自己管理，
  `~/.goodjob/` 不保存也不迁移。
- 首次启动索引为空时自动建「默认工作空间」；旧版根目录 `conversations` / `cache` / `logs` 迁进
  默认工作空间，旧版放在工作空间里的设置文件搬回根目录（不覆盖已有设置）；旧版独立投递
  （`applications/<id>.json`、`applications/pipeline.json`）合并进 `jobs/<id>.json` 与
  `pipeline.json` 后目录改名 `applications.migrated` 留档。
- 工作日志与记忆：`Memory/Memory.md` 只在用户明确要求「记住」时写；每日日志由
  `services/worklog` + `workspace/activity` 遍历**全部**工作空间调度，只有 `activity.json`
  命中当天（发消息、改简历 / 岗位 / 公司 / 面试 / 偏好、上传、启任务）才生成——只开应用 /
  切页签不算，没改动不调模型、不写空日志。
- 待办与定时提醒：待办存工作空间 `todos.json`（0600），左栏「待办」页与主 Agent 的
  `todo_*` 工具共用同一份；`jobs.advance` 推进到面试类阶段（一面 / 二面 / 终面）且发生时间在
  未来时，main 自动生成一条带「打开岗位 / 前往面试」按钮的待办（source=job-stage）。全局
  `services/todo-reminders` 每 30 秒扫描全部工作空间，在「开始时间 - 提前提醒」与开始时间
  两个时刻发送系统通知并尝试发邮件（SMTP 未配置 / 失败只记日志，不阻止系统通知；已发送时间戳
  落盘避免重复）；旧版流水线里的「面试中」读取时自动升级为一面 / 二面 / 终面，旧岗位时间线里的
  「面试中」同步迁到「一面」。
- 新增目录 / 文件一律先登记 `src/main/workspace/paths.ts` 的 `WorkspacePaths`，再由
  `ensureWorkspaceDirs()` 创建——不绕过工作空间往根目录写数据。设置类配置反过来：登记到
  `RootPaths`，所有工作空间共用。
- Token 用量统计：`services/usage-stats.ts` 在每个工作空间写 `usage.json`（0600，1 秒节流、
  退出前 flush），记账入口是 `logging/middleware.ts` 的模型响应（generate 与 stream 的
  finish usage 都覆盖）；设置 → 用量统计 读的是全部工作空间合并后的结果。

## 4. AgentRuntime

- **GoodJob（主 Agent，`agent`）**：`ConversationScope` 只有 `agent` 与 `interview:<id>`。
  GoodJob 是左栏第一个菜单（品牌位：`🐝 GoodJob` 那一行，点它回到 Agent 首页），也是
  唯一从渲染层可达的对话入口。它既做**简历共编**（主简历 / 定制稿 / 话术直接读写，
  因为 `ResumeEditorCard` 是为人机共编设计的），也做**岗位与公司本地数据**（建档 / 改档 /
  推进状态 / 流水线 / 投递文案（招呼语 / 自我介绍） / 评分任务）——这些写入不经过审批门，一步能做完就不绕子 Agent。
  `subagent_dispatch` / `workflow_dispatch` 只用于确实需要后台长时间跑的调研、批量处理或
  多角色依赖任务；两者**立刻返回**，不阻塞当前这一轮。`subagent_run` / `workflow_run` 是
  同步变体，只留给「必须现在拿到结果才能继续」的场景。
  子 agent 复用各角色的 `buildInstructions` / `subagentToolsFor`，但不给通知 / 会话工具
  （AI SDK 的 subagent 不支持 `toolApproval`，放进去会绕过审批门）；浏览器只给只读的
  `browser_read` / `browser_tab`；上传读发起对话自己的 `uploads/<key>/` 目录（与主 Agent
  同一份、按对话隔离）。工作流状态存
  `<workspace>/workflows/`，经 `workflow:event` 实时推给右侧栏；单 agent 任务不产生流程图。
- `agent/runtime.ts` 承载 AgentRuntime：自定义 `ChatEvent` 通道迁移为 AI SDK UIMessage
  part 流（硬约束 8）；渲染层消费 `text` / `tool-*` / `data-*` part，工具执行过程同时就是
  浏览器工具条与 `logs/agent.log` 审计的数据源。
- 会话类型：`ConversationScope` = `"agent" | \`interview:${string}\``，
  `ConversationKey` = scope 或 `scope#threadId`（多线程只在 `agent` 上）。
  `resume` / `companies` / `jobs` / `job:<id>` 只是**子 agent 内部 key**
  （`subagentConversationKey()` 产出），渲染层拼不出来；旧 scope 的对话文件留在磁盘不读取。
  没有独立「对话」页——产品决策：所有 LLM 交互都发生在 GoodJob 这一条对话（与面试）里。
  UIMessage[] 与元数据持久化到 `conversations/`，列表元数据在 `threads.json`。
- 会话落盘节奏（`renderer/components/chat/use-module-chat.ts`）：空闲时消息一变就写，
  run 进行中按 600ms **节流**写（不是防抖——token 连续到达时防抖会被一直取消，永远不落盘）。
  以前只在 run 结束（ready / error）时 sync，于是「刚发出 / 流到一半」的消息只在内存里，
  页面一卸载整轮就没了。写入带 `workspaceId`（`conversations.get` 拿到的），main 对不上
  当前工作空间就丢弃；如果这一轮已被 main 接管（切到别的空间继续跑），旧页面的迟到快照
  也会被忽略，不能把已经落盘的最终结果盖回旧状态。
- 多工作空间：每个空间一个 `WorkspaceSession`（conversations / resumes / memory / ui /
  companies / jobs / jobSearch / pipeline / todos / interviews / corpus / inbox / workflow / runtime / tasks
  各一份），切换只改活动指针。切走时正在跑的 run 被标记为 main-owned：主进程用
  `readUIMessageStream` 累积助手消息并节流落盘，`chat:live` / `chat:progress` 让切回来的
  页面续上进度；列表「工作中」由 `runtime.hasRunning() || workflow.hasActive() || tasks.hasRunning()`
  计算、经 `workspace:busy` 推送。后台空间的 UI 事件按活动指针丢弃。
- 消息元信息（`shared/types/chat.ts` 的 `MessageMeta`）：用户消息发送时写 `sentAt`，
  助手消息在 `useChat.onFinish` 按 `isAbort / isError` 写 `endedAt` + `outcome`
  （completed / stopped / failed），时间一律 UTC ISO，只存进 `UIMessage.metadata`，
  不另建存储、老消息不回填。界面由 `chat/MessageMeta.tsx` 统一渲染（`HH:mm`，
  `title` 给到秒；用户消息 hover / focus-within / `pointer: coarse` 显现，助手消息常驻），
  复制取正文（助手是 Markdown 原文），成功经 `aria-live` 播报。
- 模块页常驻（`App.tsx` 的 `mountedModules`）：会话状态住在页面里的 `useChat` 实例上，
  `useChat` 卸载时会 `chat.stop()` → transport cancel → main `abort`，那一轮就废了。
  所以模块页第一次进入才挂载，之后只切 `visible / invisible`（保留布局，滚动锚定不丢）。
  右栏数据面板（`shell/PanelDock.tsx`）与对话卡解耦：切页签、开合、放大都只换右栏
  内容，对话卡不动；放大时对话 `invisible` 不卸载。右栏只在 `agent` 页展示，
  放大 / 开合按钮都在顶栏。Agent 的 `panel:open` / `panel:close` / `panel:filter` 由常驻的
  App 订阅（右栏收起时也不丢）：`panel_open` 打开并切到目标页签、只在真的换页签时高亮一次；
  岗位 / 公司列表的筛选状态住在 App 会话里，Agent 可直接整体替换；界面焦点（页签 / 可见性 /
  筛选）由 App 经 `ui:focus` 实时推送并存在各工作空间会话内存里，主 Agent 用只读 `panel_list`
  工具按需查询，不再把「当前视图」附注贴到用户消息末尾（既不额外占上下文，也不干扰用户原话）。
- 工具注册表按域分组（file / domain / task / notify / browser / skill），入口在
  `agent/tools/index.ts` 的 `toolsFor(key)`，各域工厂在 `agent/tools/` 下按会话类型组装：领域会话拿类型化 CRUD（写操作的枚举 / 引用校验在 store，错误以 tool-error 带回
  模型）；`job:<jobId>` 会话的工具全部锁定该岗位（定制稿 / 话术无 id 参数）；
  `interview:<id>` 会话材料全只读（主简历 / 定制稿 / 话术 / JD）与语料库只读查阅（`corpus_list` /
  `corpus_get` 可读整个题库含旧回答，`corpus_draw_questions` 随机抽题；没有任何语料写入口），唯一写入口是面试记录
  本身——`interview_round_log`（逐题落账，题号由 store 分配）与 `interview_finish`
  （收束结束，独立复盘评估器在 main 侧生成总评），已记录题数进度每次 send 由 runtime 注入指令（硬约束不靠模型自觉）。
  skill（评分）走后台任务：模块页按钮与会话内工具触发的是同一个 `TaskManager.run`，
  状态经 `task:event` 推渲染层，结果落库（匹配度报告写回岗位、完整性报告进 `reports/`）。
  面试语料库的 `corpus-import-interview` / `corpus-optimize-answer` 走同一条任务通道，
  前者一次写入全部卡片与 `importedInterviews`、后者只写待确认 `suggestion`；详见 2026-12-17 段。
- 内置技能库（`agent/skills/`）：一个技能一个目录（`SKILL.md` + `references/*.md`），
  构建时以 `?raw` 内联进主进程产物；系统提示只注入当前会话适用的技能索引，
  正文由 `skill_read` 按需读取。技能只提供方法论，不授予新工具；场景过滤在
  `skills/index.ts` 的 `scenarioOf(key)`。内置自动技能：`resume-writing` /
  `resume-review` / `interview-prep`（简历会话与 `job:<jobId>` 工作台）、
  `ego-browser`（GoodJob 主会话 + 公司 + 岗位与投递；子 agent 经 `subagentSkills`
  显式追加，因为它们的角色 key 与模块会话重名但工具集不同）。内置技能不显示在
  设置 → Skill 管理里，仍按场景自动生效。
- 用户 Skill 库（工作空间 `skills/`，`stores/skills.ts` 的 `SkillStore`）：设置 →
  Skill 管理只展示这个目录里的 Skill，支持上传文件夹（根部必须有 `SKILL.md`）、编辑
  `SKILL.md`、删除；每个目录名就是主对话 `/name` 命令名，`SKILL.md` 可从 frontmatter
  (`name` / `title` / `description`) 或标题 / 首段提取标题与一句摘要。
  **用户 Skill 不会自动注入系统提示**：只有主 Agent 页输入框（`Composer` 的 `/` 选择框）
  选中并以 `data-skill` part 随当轮用户消息发出时，runtime 才把对应正文从 main 读进来，
  在系统提示追加「本次选中的 Skill」节并把它们加入当轮 `skill_read` 工具面；子 Agent、
  面试官读不到用户 Skill。预制 `/skill-creator`（`agent/skills/skill-creator/`）是选择框里
  的内置项，不来自 `skills/` 目录，用户选中后指导主 Agent 用 `skill_list` / `skill_get` /
  `skill_create` / `skill_update` / `skill_delete` 把重复操作整理成用户 Skill
  （`skills:selectable` 返回预制项 + 用户 Skill，写操作触发 `skills:changed`）。
  选中 Skill 自带的脚本（不限扩展名：扩展名映射解释器 / `#!` shebang / 可执行位直跑）
  由主 Agent 的 `skill_run({ name, script, args? })` 执行：只限当轮 `/` 选中的用户 Skill，
  路径必须在 Skill 目录 realpath 内，不经 shell 拼接参数，超时 60s 默认，最小环境变量
  （`GOODJOB_WORKSPACE_DIR` / `GOODJOB_UPLOADS_DIR` / `GOODJOB_EXPORTS_DIR`）。
  `runtime.toolApproval` 对 `skill_run` 永远返回 `user-approval`（在自动通过开关之前，无永久允许）；
  审批卡片经 `skills:preview-run` 展示实际命令、参数数组、工作目录与源码预览。
  Skill 脚本的产物可以写在任意位置（`/tmp`、脚本工作目录、用户目录…），主 Agent 用
  `local_file_list({ path })` / `local_file_read({ path, offset?, maxChars? })` 只读读回：
  绝对路径（支持 `~/`）、不限目录、文本按字符分段（默认 20000、上限 200000，返回
  `totalChars` / `nextOffset`）、PDF / Word / PowerPoint / Excel 沿用上传的文本抽取、
  图片与二进制只返回说明；只有主 Agent 挂载（子 Agent 没有 `toolApproval`），
  `runtime.toolApproval` 对两者永远返回 `user-approval`（在自动通过开关之前，无永久允许），
  审批卡片的 `detail` 直接用 main 生成的 `requestReason`（含解析软链接后的真实路径），
  系统通知也展示真实路径。不要再让模型用 `ego_run` 的 `node:fs` 读本机文件。
- 浏览器工具面（脚本模式，2026-12-12）：主 Agent（`agent`）拿 `ego_skill`（读当前安装
  版本的官方指南）与 `ego_run`（执行模型写的 JS，整段审批）；与
  `skills/ego-browser` 的 `scenarios: ["agent"]` 一一对应。`interview:<id>` 与其它残留
  key 不给浏览器（`toolsFor` 对非 `agent` 的 scope 退化成只读上下文）。子 agent 只拿
  `browserTools(..., "read-only")`（受控动作，main 生成脚本）——AI SDK 的子 agent
  没有 `toolApproval`，脚本与写动作进来会绕过审批门（决策 9）。子 agent 的浏览器任务
  key 是 `subagentBrowserKey(...)`，与模块会话分开。
- 后台 `resume-integrity` 任务与对话内简历诊断共用 `resume-review` 的统一口径：
  `references/scoring-rubric.md` 是评分规则，`rubric.ts` 声明七维 key / 名称 / 满分
  （基本信息与定位 10、工作经历质量 25（含业务复杂度与判断取舍）、专业深度与广度 20、
  证据链与可追问性 25（含量化规模与可被追问三层）、教育背景 5、个人影响力 5、
  表达与结构 10），任务提交 schema 与提示词都从这份声明生成，不另写硬编码维度。
  输出 `score` + 整页 HTML；评分卡在 sandbox iframe 里渲染，渲染前经 DOMPurify 清洗并注入 CSP。
  评分本身是服务内 `ToolLoopAgent`：`resume_read` 读最新主简历 + `submit_integrity_report`
  工具提交，工具侧校验分数范围与报告正文、校验错误回传模型自纠（最多 4 步）；模型只回
  正文 JSON 时按兜底解析落库。主 Agent 与 `resume` 子 Agent 的 `resume_integrity_check`
  会发起并等待同一任务完成、写入报告并回传最新报告（score / dimensions / 可读正文），
  对话里的诊断必须基于这份报告而不是另算分；只读工具 `resume_integrity_report_read`
  仍用于读取已有最新报告（总分、七维分、评测时间、整页 HTML 提取的可读纯文本，保留标题、
  表格依据、追问风险与改写示例），无报告时返回 `available=false` 并引导先生成；
  两个工具都不暴露直接写报告文件的入口。
- 审批分级：只读自动放行；本机文件任意路径只读（`local_file_read` / `local_file_list`）、
  工作空间内写文件自动放行但先快照到 `history/`；邮件外发、浏览器脚本 `ego_run` 走
  `toolApproval` 界面审批（每次弹，展示 purpose 与代码片段）；导出、`skill_run` 与
  `local_file_*` 始终逐次审批（不受自动通过开关影响，无永久允许）。
- 浏览器脚本模式不再有动作白名单与投递护栏拦截：脚本在 EGO 的 Node 运行时里执行，
  护栏只保留在受控动作入口（子 agent 只读），设置页有明确提示。这是已知的取舍。
- 运行边界：主 / 子 Agent 都不设步数与总时长上限；唯一的硬限制是**单次 AI 接口调用
  15 分钟**（`agent/model-timeout.ts`）。超时只结束这一次请求，换新连接重试；
  已经开始出正文的调用不重放，避免重复内容。
- 系统通知：主 Agent 执行完成 / 出错、需要界面审批、后台子任务与工作流结束、
  子任务被用户手动终止时发一条 OS 通知；窗口在前台时静默，点通知把窗口叫回来。
  后台子任务可在对话顶部活动条 / 实时弹窗里逐个终止，回执会标明「用户手动终止」。

## 4.1 子任务回执：派发不阻塞，结果走消息队列

派发子 agent 曾经是一阻塞的普通工具调用：`execute` 里 `await` 到子 agent 结束，
主 agent 在等待期间不产出任何内容。现在拆成两段：

```
主 agent ──subagent_dispatch / workflow_dispatch──▶ WorkflowService（后台跑）
   │ 立刻返回 taskId，继续回答 / 做别的事                 │ hooks：onTaskStart / onTaskProgress
   │ 派发即登记活动（DispatchBoard，内存）                 │        onTaskDone / onTaskFailed
   ▼                                                    ▼        onWorkflowDone
渲染层对话顶部活动条 ◀── dispatch:event ── DispatchBoard ◀── 状态同步
   │ 点开看逐任务详情（角色 / 标题 / 状态 / 工具进度）
   ▼
AgentRuntime ◀── steering.queue(回执) ◀── InboxStore（conversations/<key>.inbox.json）
   │ 那一轮还在跑：插进下一步
   │ 那一轮已结束：推 inbox:event
   ▼
渲染层 useModuleChat：take() 认领 → 拼一条 data-inbox 消息续跑一轮 → 活动退场
```

- **派发活动**（`agent/dispatch-board.ts`）：派发一返回就登记一条活动，任务每变一次
  状态推一次 `dispatch:event`，对话顶部立刻有东西可看——不必等结果回执。进度取子 agent
  最近一次工具调用（`onToolExecutionStart`），翻成「正在读取简历」这种人话。回执带进
  对话后活动退场，记录交给消息流里的回执卡，两处不重复记账。活动只活在内存里：退出时
  后台任务已经不可能继续，没有可回放的活动。
- **hooks**（`agent/workflow.ts` 的 `WorkflowHooks`）是唯一的回传通道。单任务在
  `onSubagentDone` 写一条回执；整条工作流在 `onWorkflowDone` 合成一条（逐个任务各发
  一条会把对话刷成收据）。失败与跳过同样写回执。
- **steering**（AI SDK 7 的 `experimental_createSteering()`）负责「不打断」：回执经
  `queue()` 在下一个 step 边界插一句 user 消息，正在跑的模型做完手头的事自然处理它。
  run 一结束就摘掉 steering；没投出去的回执留给界面。
- **收件箱**落 `conversations/<key>.inbox.json`（与对话同目录），未投递的永不截断，
  已投递的只留最近 `INBOX_HISTORY_LIMIT` 条。投递状态（`steer` / `continue`）落盘，
  避免重启后重复续跑；`takePending` 在 main 侧是原子的，两条投递路径并发时只有一方拿到。
- **自动续跑没有开关**：回执到期就由渲染层认领并续跑一轮。用户点过「停止」的那一轮
  不自动续跑——`stop` 包装里标记，用户下次自己发消息时解除。
- **生命周期**：后台任务的 abortSignal 不再继承主 run。停止主对话不会杀掉已经派出去的
  活；`workflow:abort`（右侧流程图上的停止按钮）、退出应用、删除工作空间才收掉。
  切换工作空间不中止任何工作流，各空间的 `WorkspaceSession` 各自继续跑。
- **成本**：自动续跑每触发一次就是一轮完整模型调用。回执正文由 `inboxItemText` 统一
  渲染（成功带摘要、失败带原因），并明确写「这是回执不是用户的新提问」，防止模型把它
  当新需求展开。
- **招聘平台风控**：自动投递默认逐单确认 + 限速；封号风险在设置页明示。
- **邮箱兼容性**：各家 IDLE 行为不一（QQ / 163 授权码等），通知配置页要有逐项连通性测试。
- **CDP 安全**：全部约束见 BROWSER-AGENT.md；P4 已按其落地——随机空闲端口（命令行
  已带 --remote-debugging-port 时沿用）在 app.ready 前写入、仅回环、tab 锁定、命令白名单、
  审计、中止与退出兜底清理。

## 4.2 任务清单（To Do 清单）：对话里的长任务计划

主 Agent 执行长任务时自己维护的步骤清单（类似 Claude Code 的 todo list），在输入框上方实时显示、
可折叠；**不是**左栏「待办」（`todos.json` 是带时间提醒的用户待办）：

- **工具**（仅主 Agent）：`plan_write` 整体写入 / 替换清单（`title?` + `items: [{ content, status?, id? }]`，
  `status = pending | in_progress | done`，`items: []` 清空）、`plan_read` 读当前清单。子 Agent 不挂 `plan_*`
  工具：清单始终由主 Agent 维护，子 Agent 只执行并返回结果，主 Agent 收到回执后核对结果再更新清单。
- **落盘**：存在对话文件 `conversations/<key>.json` 的 `plan` 字段（`Stores/ConversationsStore.setPlan`，
  与消息同生命周期：归档保留、删除 / 删除工作空间一起清；旧文件无该字段读成 null）。写入后经
  `chat:plan` 事件推给渲染层；挂载 / 切对话时用 `chat:plan-get` 拉当前值。
- **界面**（`components/chat/PlanBar.tsx` + `use-task-plan.ts`，挂在 `ChatPanel` 输入框上方、
  派发活动条之上）：标题 + 已完成 / 总数进度，折叠时显示当前进行中条目；展开后逐条列状态图标与文案
  （done 划线）。没有清单时不占位。
- **提示词（硬性规则）**：写在 `agent/tool-guide.ts` 的「任务清单」类别 + `instructions.ts` 主 Agent 总纲，
  以及 `orchestrator.ts` 的派发工具描述——何时建（3 步以上 / 多轮工具 / 会派发 / 多对象 / 长任务）、
  执行中何时更新状态、收尾前必须 `plan_read` 逐条对账（本轮能做完的全打勾；需要用户确认才能继续的
  保留 pending 并停下问）、对账后清单全 done 时必须 `plan_write({ items: [] })` 清空让清单条消失
  （还有 pending 才保留）、派发子 Agent 时由主 Agent 维护清单、小任务不建清单、旧清单与本轮无关时清空。
  同一套手册里把「复杂 / 长任务优先派发」写成明确触发条件（≥ 3 步、批量对象、网页调研、大段产出、
  预计几分钟以上），只有一两步的小事才自己直接做。

## 5. Markdown 人机共编协议

磁盘文件是唯一事实源：main 侧 fs.watch 监听 → `file:changed` 推给渲染层 →
编辑器无本地修改时热重载；有未保存修改时提示用户选择（保留我的 / 载入新版本）。
用户手动保存与 Agent 工具写入都先快照到 `history/`，冲突最多丢一次编辑，不丢历史。
Agent 写入以整文件覆盖为主，避免局部补丁错位。

## 6. NotifyService（✅ P3 M3，2026-10-25）

- 发送用 `nodemailer`（SMTP），回信监控用 `imapflow`（连接空闲自动进 IMAP IDLE，
  新邮件 `exists` 事件即查；tick 每分钟兜底轮询，应对各家 IDLE 行为不一），
  调度是 main 内分钟级 tick，不引 cron 依赖。
- 确认状态机：`sent`（唯一 token 写入 Message-ID / Subject）→ `waiting ≤10min` →
  回信（按 In-Reply-To / References / Subject 匹配 token，内容不限）⇒ `approved`；
  超时 → `reminded` 再等一轮 → 仍无回信 ⇒ `timeout`（未放行，Agent 走取消分支）。
  确认邮件发给用户自己的邮箱，寄出的原信按 Message-ID 排除、不算回信。
- 对模型的接口只有两个工具：`notify(summary)` 与 `request_confirmation(subject, body)`
  → `"approved" | "timeout"`。实现为长时 async 工具（可 abort，停止 run 即取消门）；
  并发量大再改票据回调式。两个工具挂在 jobs 会话（岗位与投递合并后，自动投递也在
  这里）；`notify` 挂 `toolApproval` 界面审批（P1 预留位兑现），确认门工具本身即门。
- 通知 / 确认邮件配置存 `~/.goodjob/notifications.json`（0600，密码 safeStorage 密文），
  设置窗「Agent 设置 → 邮箱配置」维护并带逐项「测试连接」（SMTP verify / IMAP verifyOnly）。
  邮件只服务于模型主动调用 `notify` 的工具与人工确认门，不再做定时汇总。

## 7. 代码落点

| 模块 | 当前落点 |
| --- | --- |
| Electron 入口 / 装配 | `src/main/index.ts`、`src/main/app/context.ts`、`src/main/app/window.ts`、`src/main/app/security.ts` |
| Agent 运行时 | `src/main/agent/runtime.ts`（run / abort / context / compact / runDigest） |
| 上下文预算与压缩 | `src/main/agent/context.ts` |
| 会话指令 / persona | `src/main/agent/instructions.ts`、`src/main/agent/prompts/` |
| 工具注册表 | `src/main/agent/tools/index.ts` + `tools/`（conversation / shared / resume / domain / job / interview / skills） |
| 内置技能库 | `src/main/agent/skills/`（resume-writing / resume-review / interview-prep / ego-browser / 预制 skill-creator；SKILL.md + references，`?raw` 内联） |
| 用户 Skill 库 | `src/main/stores/skills.ts` 读写工作空间 `skills/<name>/SKILL.md`（可带附加文件）；`src/main/ipc/skills.ts` + `skills:*` |
| 持久化 | `src/main/stores/json-collection.ts` + `stores/`（conversations / resumes / models / corpus / skills 等；`corpus.ts` 读写工作空间级 `corpus.json`） |
| 领域实体 | `src/main/stores/domain/companies.ts`、`jobs.ts`（岗位 + 投递）、`pipeline.ts`、`interviews.ts` |
| 通知 / 后台任务 / PDF | `src/main/services/notify.ts`、`tasks.ts`、`pdf-export.ts`；语料纯逻辑在 `services/corpus.ts` |
| 提词器 | `services/live-assist/`：spawn `resources/bin/system-audio-tap`（`native/system-audio/main.swift`，macOS 14.2+ Core Audio Process Tap 抓全系统输出，16k 单声道 s16le）→ 复用 `services/voice/` 的流式 ASR 会话（百炼 3.x 走 AOQ 外部音频流，qwen-audio-4 系列走官方 WebSocket）→ `QuestionTracker` 切问句 → `searchCorpus` 本地 bigram BM25 → 主窗口与悬浮答案窗（`app/overlay.ts`，`#live-assist` 路由，置顶不抢焦点 / `setContentProtection` 尽力防录屏；macOS 用 `type: 'panel'`（NSPanel 非激活面板）并传 `skipTransformProcessType: true`，不激活应用、不触发 DockHide / 进程类型转换，显示与隐藏悬浮窗都不影响主窗口）。总开关默认关闭（`preferences.json` 的 `liveAssist.enabled`，需在 设置 → 提词器 手动打开；关闭时不注册快捷键、不允许采集、不打开悬浮窗）；两个全局快捷键由 main 走 `globalShortcut` 注册（不依赖任何 GoodJob 窗口聚焦；录音默认 `Alt+Space`、窗口显隐默认 `Alt+Shift+Space`，存 `preferences.json`，不能相同）：录音快捷键按一下开始提词、再按一下暂停并立即检索当前问题；窗口显隐快捷键切换悬浮窗显示 / 隐藏，隐藏只是收起窗口、后台录音与检索继续。运行态 = 录音中或悬浮窗可见；语料库页「提词器」按钮进入运行态（显示悬浮窗并开始录音），运行中变为「停止运行提词器」（停止录音并隐藏悬浮窗）、右上角关闭按钮只隐藏窗口；右下角可拖拽调整大小，聚焦悬浮窗后 ← → 切换备选问题、↑ ↓ 滚动回答内容；状态只在内存，音频不落盘。 |
| 其他服务 | `services/scoring/`（评分 / 预筛 / 薪资 / 复核 / 招呼语 / 失败分级）、`interview-review.ts`（面试独立复盘评估器）、`job-export.ts` / `export/`（PDF·Word·Excel·CSV 生成与授权目录安全校验）/ `export-template.ts`、`model-catalog.ts` / `model-probe.ts`、`worklog.ts`、`updater.ts` / `updater-cache.ts`、`favicon.ts`、`fonts.ts`、`email-template.ts`、`voice/`（TTS·ASR：AOQ 引擎 + 协议 + 原生 SDK 加载 + 官方模型 / 音色清单；百炼 qwen-audio-3.x 走 AOQ，qwen-audio-4 系列、火山引擎与 AssemblyAI 走官方 WebSocket 实时协议（`ws.ts` 统一封装，百炼见 `bailian-ws.ts`，火山见 `volcengine.ts`）；AssemblyAI TTS 语速由 `pcm-stretch.ts` 在推入播放流前做 WSOLA 流式变速（保持音高）） |
| IPC | `src/main/ipc/index.ts` + `chat.ts` / `resume.ts` / `domain.ts` / `settings.ts` / `skills.ts` / `workspace.ts` / `live-assist.ts` |
| 浏览器自动化 | `src/main/browser/automation/`（controller / ego / actions / guard / settings-store） |
| 工作空间路径 / 上传 / 级联 | `src/main/workspace/`（paths 路径登记、uploads、job-removal 删除岗位级联清理） |
| 渲染层壳层 | `src/renderer/src/App.tsx`、`components/shell/`、`routes/ExportRoute.tsx`、`routes/LiveAssistOverlay.tsx` |
| 对话 UI | `components/chat/`（ChatPanel / Composer / ToolTrace / AssistantMarkdown） |
| 文档渲染 | `components/document/`（DocumentPreview / render / icons / templates） |
| 模块页 | `components/modules/{orchestrator,interview,corpus,job-search,memory,stats}/` + `modules/shared/` |
| 求职面板纯聚合 | `src/renderer/src/lib/dashboard-stats.ts`（时间范围 / 漏斗 / 匹配 / 面试 / 语料 / 公司 / 活动 / 用量）；只读 IPC `activity:days` + `usage:stats-get(workspaceId?)` |
| 右栏数据面板 | `components/shell/PanelDock.tsx` + `modules/resume/ResumePanel`、`modules/jobs/{JobsPanel,JobPanel}`、`modules/companies/{CompaniesPanel,CompanyPanel}` |

## 8. 分期任务

**P1 Agent 内核 + 简历闭环（已完成 2026-10-24）**
> 实现偏差：会话装配落盘由渲染层在 run 结束后 `conversations:sync` 完成（以 AI SDK 的
> reducer 为准，main 只持久化）。编辑器两度换型：Milkdown Crepe（即时渲染）→
> **2026-10-25 定稿为编辑 / 预览双模式**——编辑是 CodeMirror 源码高亮，预览走通用文档
> 组件 `DocumentPreview`（marked + `==高亮==`、`#### A | B | C` 扩展语法 + DOMPurify +
> 模板 CSS，`src/renderer/src/components/document/`；简历之外的其他文档展示也复用它），
> 参考「阿杆的 Markdown 简历模板」（Typora mint 主题）。
> **上传与对话反馈改造（2026-10-25 起；后续按对话分割）**：上传不再抽文本直发消息，
> 而是把文件原样落盘到**当前对话自己的 `uploads/<key>/` 子目录**（按对话隔离，父子 agent
> 与面试各读各的；`chat:upload` / `upload-pasted` / `upload-preview` 都带对话 key；
> **输入框里也能直接粘贴文件**，走
> `chat:upload-pasted`——渲染层把剪贴板字节随 IPC 发给 main（Electron 32 起拿不到
> `File.path`），落点 / 命名 / 白名单 / 50MB 上限与「+」完全共用（一条消息最多 5 个附件，
> 超出的不落盘、只提示忽略个数），
> 白名单只有 `shared/types/chat.ts` 的 `UPLOAD_EXTENSIONS` 一份），消息只附 `data-upload` part 展示文件名 / 图片
> 缩略图，内容由 Agent 用 `upload_list` / `upload_read` 两个通用工具按需抽取
> （unpdf / mammoth / jszip / exceljs 在工具里跑：PDF / Word / PowerPoint / Excel）；
> 图片（png / jpg / jpeg）例外——勾了「视觉输入」的模型会在
> `convertToModelMessages` 的 `convertDataPart` 里拿到缩到 1024px 的图片 file part，没勾时
> 仍只落盘。简历正文引用 `upload/<文件名>`，`ResumeStore.readPhotoDataUrl()` 先找
> `resumes/<id>/upload/`、再找工作空间 `uploads/`（两级都 realpath 越界校验），预览与 PDF
> 共用这一入口。run 结束由渲染层
> 把耗时写进助手消息 `metadata.durationMs` 并在消息脚展示，另补复制按钮、shimmer
> 思考动效，输入框去掉快捷键提示。
1. AgentRuntime：ToolLoopAgent、UIMessage 流迁移、会话持久化与会话列表
2. file 工具（作用域限定 + 写前快照）与 `file:changed` 事件
3. 左栏模块菜单 + 中间卡模块路由；简历页（Chat 与 Markdown 编辑器并排）
4. 上传：文件落盘 upload/ + Agent 工具读取（旧方案「抽文本直发消息」已废弃）
5. 定制简历生成（主简历 + JD → tailored/<jobId>.md）

**P2 领域实体 + 手动闭环**：companies / jobs（含投递状态）的 store 与 CRUD 页、
投递看板、Offer 对比；scoreIntegrity / scoreJdMatch / genInterviewScript 技能工具
与评分卡展示。
> 进展（2026-10-25）：**主进程部分已实现**——`src/main/stores/domain/`（companies / jobs /
> pipeline，`stores/json-collection.ts` 提供通用底座）、后台任务管理器
> （job-match / resume-integrity，`task:event`）、`agent/tools/index.ts` 的 `toolsFor(key)`
> 分发与各场景指令、定制稿工具迁移 jobId 键、话术 scripts + 定稿 sidecar、PDF 导出
> main 侧（`services/pdf-export.ts`：隐藏窗口 → 渲染层 `#export` 路由 → printToPDF）。
> **渲染层同日完成**——三张表格页（列头内存排序、行内编辑/删除弹层先让位
> WebContentsView）、岗位二级工作台（JobWorkbenchPage，复用编辑器卡与 ChatPanel，
> 无定制稿时进入即带起草指令）、话术管理弹窗（预览/编辑/定稿 sidecar）、岗位页
> 投递推进 + pipeline 设置 + Offer 对比、评分卡弹层（ScorecardDialog）、顶栏
> 任务角标（TasksBadge）、`#export` 导出路由与编辑器 PDF 按钮、未配置模型的
> ModelGateDialog 引导。看板后置（当前状态列已是可分组字段），PDF 导出自 P5-B 提前并入本期。
> **2026-11-09 岗位与投递合并**：投递字段（timeline / offer / note）并进
> `jobs/<id>.json`，删除 `Application` 实体与 `applications` 会话；旧
> `applications/` 目录在启动时迁移并改名 `applications.migrated` 留档。
> **2026-12-23 状态变更记录弹窗**：`StatusHistoryDialog` 从岗位列表状态、岗位详情「投递状态」与
> 固定文案「状态推进」按钮打开；弹窗内可推进新状态（替代原 `AdvanceDialog`），展示完整
> `timeline`（阶段 / 时间 / 每次切换的备注）并标出当前与终态，每条记录支持修改与删除（二次确认），
> 列表与详情始终按剩下的最新时间线展示状态。

**P3 模拟面试 + 通知**：mock 会话类型与面试官 persona（通用 / 专项）；
NotifyService + 调度 + 确认门。
> 进展（2026-10-25）：**M1 文本面试已实现**——`src/main/stores/domain/interviews.ts`
> （`interviews/<id>.json`，复用 `stores/json-collection.ts` 的底座）、`interview:<id>` 复合会话
> （材料只读 + 逐题落账 / 收束两个记录工具）、岗位页发起弹窗（语音优先 / 文本兜底与侧重点，无形式与轮次选择）、InterviewPage（列表 /
> 会话 / 点评卡三栏）。**M3 通知同日实现**——`src/main/stores/notify.ts` / `src/main/services/notify.ts`
> （SMTP 发送 + IMAP 收信监控 + 确认门状态机 + 分钟级调度）、notify / request_confirmation
> 工具（jobs 会话，notify 挂 toolApproval 界面审批）、ChatPanel 批准 / 拒绝按钮（P1 预留位兑现）、
> 设置窗「邮箱配置」节与逐项测试连接。M2 语音等厂商清单；真邮箱联调待凭据。

**P4 浏览器自动化 ✅（2026-10-25；EGO LITE 唯一后端 2026-12-07）**：按 BROWSER-AGENT.md
接入 EGO LITE。任务走 `ego-browser` 命令行在用户本机的 EGO LITE TaskSpace 里执行；
应用里没有内嵌浏览器，也没装 EGO LITE 时任务直接失败并引导安装。
`src/main/browser/automation/`：`ego.ts`（检测 / 指南缓存 / 原始脚本执行 / TaskSpace 停放）、
`controller.ts`（入口 + 受控动作护栏）、`actions.ts`（子 agent 只读动作枚举）、
`settings-store.ts`（开关与限速）。
每个脚本完成写 `<workspace>/logs/agent.log`，执行中推状态胶囊。工具面：主 Agent 用
ego_skill / ego_run（脚本，整段审批）；子 agent 只拿只读的 browser_read 与 browser_tab
（受控动作）。设置页「浏览器」节管开关、EGO LITE 检测、护栏与今日用量（护栏在脚本模式
下不拦截）。
场景：公司调研、链接抓 JD、自动搜索（只读）与 M4 填表投递（平台适配模板
`~/.goodjob/browser-playbooks.md`，用户可编辑）。
> **P6-A 投递护栏（2026-12-03）**：限速从工具层下移到 `controller.ts` 的 `execute`
> 唯一入口（新增提交入口默认被保护）。`guard.ts` 负责发送时段（保存时 fail closed）、
> 单站提交与导航双额度、高斯间隔 + 犹豫 + 突发惩罚、60/120/1800 退避与 10 分钟熔断锁，
> 状态与用量落 `agent-browser.json`（v2，跨重启生效）。见 BROWSER-AGENT.md §3.5。

**岗位链路加固（P6-B/C/D/E，2026-12-04）**

- **判重（B）**：`stores/domain/job-identity.ts` 从链接推出 `sourcePlatform + sourceJobId`
  （BOSS 的 `securityId` 每次会话重签，必须丢；非招聘站的有效链接归为 `official` 企业官网），
  没有平台 id 时退回归一化链接；两者都没有（手工录入）**永不判重**。来源也可在岗位编辑里手动指定
  （`sourcePlatform`，支持中文名归一）。`JobsStore` 内建身份索引，`ensure()` 命中返回原记录
  （`created=false` + `duplicateOf`），Agent 建档与用户手点新建共用这一条路径。
  不做跨平台归一（同一岗位在 BOSS / 智联各存一行，对齐 BossHunter 口径）。
- **预筛（C）**：`services/scoring/prefilter.ts` 在调模型之前做确定性硬筛（实习 / 屏蔽公司 /
  匿名公司 / 标题与 JD 排除词 / 外包启发式 / HR 活跃度 / 薪资区间），命中就写
  `Job.prefilterSkip` 并**不写 matchReport**——「为什么没评估」在岗位表上看得见。
  薪资文本由 `salary.ts` 归一成月薪 K：日薪 / 周薪 / 时薪显式视为无法解析（否则
  「200–300 元/天」会被读成 0.2K 误杀）；薪资事实由 `salary-fit.ts` 算好注入提示词，
  模型不再做区间算术。偏好存工作空间级 `job-search.json`（不同求职方向 = 不同工作空间）；
  `cityProfiles` 只存与默认不同的字段，评估时按岗位 Base 地自动匹配（「杭州·余杭」命中
  「杭州」），没配的城市走默认方案。
- **二次复核与失败分级（D）**：总分落 68–79 且用户开启时再独立评一次，
  `scoring/merge.ts` 按「逐维 floor 平均 + 余数补给奇数维」合并（总和守恒，cap 取并集）。
  评分任务让模型通过 `submit_match_report` 工具提交结果（zod schema 经工具下发给供应商），
  工具侧校验结构 / 完整性 / 分数上限并把错误回传，模型在同一工具循环内自我修正（最多 3 步）；
  多次仍未通过时保留最后尝试原文为 `Job.matchFallback`（纯文本兜底，不伪造分数、不清跳过标记），
  `finishReason=length` 放宽输出上限重试。`scoring/errors.ts` 按 AI SDK 错误类型分流：
  401/403 直接失败并指向设置、429 提示稍后、其余网络错重试一次。
  `resume-integrity` 与独立复盘评估器同属服务内 `ToolLoopAgent` 模式，分别经
  `submit_integrity_report` / `submit_interview_review` 工具提交结构化结果，不再走单次
  `generateText + Output.object`。
- **招呼语（E）**：`task` 类型 `job-greeting` 只出草稿（不发送）。`Job.greeting` 存正文 /
  来源 / 确认时间 / 质量提醒；已确认的正文不会被重生成覆盖，编辑走 CAS
  （`expectedText` + `expectedConfirmedAt`）。提示词以 JD 为主（先抓核心要求），再从简历找能证明胜任
  该岗位的最相关一条证据展开，不做简历总结、不堆经历；JD 为空时以岗位标题 / 公司为参照。
  最近 8 条已确认招呼语去掉「你好 / 您好」后的首个分句注入提示词，
  避免一批投递同一腔调。生成 / 重新生成时可带 `TaskRunOptions.direction`（界面「额外要求」或对话工具
  `job_greeting_generate({ requirements })`）：trim 后最多 1000 字注入提示词并要求优先满足切入角度 /
  语气 / 篇幅，但不得越过真实事实边界与 300 字硬上限，记入 `TaskState.direction` 并在重跑时沿用。
- **投递文案（2026-12-17）**：岗位详情的招呼语从常驻大块改成「投递文案」弹窗，新增独立字段
  `Job.selfIntro`（与 `Job.greeting` 同形，老记录 revive 成 null）和独立任务类型
  `job-self-intro`（与 `job-greeting` 独立去重、可并行；提示词读岗位标题 / JD、公司名、主简历、
  按 `baseLocation` 解析后的关键词；150–300 字为宜、超过 500 字只提醒不截断、只引用简历真实事实、
  禁空泛词；确认后拒绝 AI 生成并在写回前复检磁盘最新状态，失败 / 空正文 / 缺主简历保留旧稿）。
  `job-self-intro` 与 `job-greeting` 同样支持可选 `TaskRunOptions.direction`（界面「额外要求」或对话工具
  `job_self_intro_generate({ requirements })`，提示词优先满足但不得越过真实事实边界；重跑沿用）。
  `jobSelfIntro.save` + `SelfIntroDraft` 走与招呼语相同的 `expectedText` + `expectedConfirmedAt`
  CAS、确认锁定与「已确认后手动保存保留原 confirmedAt」；主 Agent 新增同类工具
  `job_self_intro_generate`；`job_greeting_generate` 继续只生成招呼语。删除岗位通过
  `cancelForTarget` 同时取消两类任务。
- **顺带项（§9）**：岗位表漏斗由 timeline + 流水线纯函数派生（不加字段）；JSON / CSV 导出
  带 `csvSafe`（`= + - @` 前缀单引号，防 Excel 公式注入）；模型预检改为结构化逐项结论
  `{ id, title, status, message, detail, action }`。

**面试语料库（2026-12-17）**：左栏独立模块「面试语料库」与模拟面试同级，占满主区、不占右栏页签。
- 存储：`src/main/stores/corpus.ts` 的 `CorpusStore` 读写工作空间级 `corpus.json`（旧工作空间
  无文件按空处理；切工作空间随 `WorkspaceSession` 重载；删除工作空间随目录移除）。卡片 CRUD
  与待确认建议分开：`overwriteSuggestion` 必须核对正在查看的 `suggestionId`（CAS），冲突 / 卡片
  已删拒绝并给人话提示，只改 `answer`、清建议、更新 `updatedAt`，问题 / 来源 / `createdAt` 不变；
  `discardSuggestion` 只清建议不动回答。`importInterview` 写入前跳过语料库已有问题与同批重复
  问题：既做确定性去重（`normalizeCorpusQuestionKey`：trim + 空白归一 + 忽略大小写，与主 Agent
  `corpus_create_many` 共用），也跳过整理模型标了 `duplicateOf` 的语义重复问题（表述不同但核心
  意思 / 考察意图与已有问题相同）；只把新问题一次性落盘并写 `importedInterviews`（全部重复时
  count 记 0 但仍标记已整理）；同一场面试不能重复整理（删卡片后也不能复活）；零有效问答拒绝。
  删除岗位 / 面试不连带删语料卡片；删除面试取消该场整理任务，删除卡片取消其优化任务。
- IPC / preload：`corpus:list / create / update / delete / discard-suggestion / overwrite-answer`，
  写后经 `domain:changed` 的 `corpus` 集合广播刷新；`corpus:list` 返回 `CorpusSnapshot`（含
  `importedInterviews`），供面试页按钮与语料库页共用。
- 后台任务：`src/main/services/tasks.ts` 复用 `TaskManager.run` 与 `task:event`，新增
  `corpus-import-interview`（target=面试 id，校验面试存在 / 已结束 / 未整理）与
  `corpus-optimize-answer`（target=卡片 id，校验卡片存在且无待确认建议；同卡运行中拒绝、不同卡
  并行）。纯逻辑在 `src/main/services/corpus.ts`：整理以 `interview:<id>` 对话原文为回答最高权威，
  structured rounds 只对齐题号题目、原文缺失才兜底；整理提示词附上语料库已有问题清单，要求模型
  对语义重复（换问法 / 同义改写也算）在 `duplicateOf` 填对应已有问题，新问题留空；排除系统控制 / 工具 / 语音状态 / 点评总结 /
  寒暄 / 候选人反问，主问题与每条追问各自成卡，保留真实第一人称回答；优化一次性
  `generateText + Output.object({ answer })`，确定性选材主简历全文 + 最多 5 个有 JD 的岗位
  （优先来源岗位，其余按最近更新，带字符上限与省略标记）+ 最多 30 条其它语料（排除当前卡，
  按 `updatedAt` 新到旧）+ 用户可选的优化方向与要求（`TaskRunOptions.direction`，trim 后最多
  1000 字注入提示词并要求优先满足表达方向、但不越过真实事实边界，同时记入建议来源并在重跑时
  沿用），成功后只写待确认 `suggestion`，不写 `answer`。整理 / 优化失败、
  取消、删除面试或卡片都不写回；建议采用只走用户确认弹窗。顶栏 `TasksBadge` 标签「面试整理」/
  「回答优化」，`job-removal.ts` 删除岗位时按被删面试逐个 `cancelForTarget(interviewId)`。
- 模拟面试查阅语料库：`AgentDeps.corpus` 注入 `CorpusStore`；`interviewSessionTools` 通过
  `corpusReadTools(deps, "interview")` 注册只读的 `corpus_list` / `corpus_get`（可查阅整个题库，
  含回答预览与完整旧回答，但没有任何新增 / 修改 / 删除入口），并注册只读抽题工具
  `corpus_draw_questions`（`sampleCorpusQuestions` 服务端 Fisher–Yates 随机不放回，count 默认 5 /
  范围 1–10，`exclude` 归一匹配已抽 / 已问文本，只返回问题文本；空库返回 0 题由 Agent 自行出题）。
  提示词明确语料库只读且只是选题来源之一、不必全用或全抽，不向候选人透露题库 / 旧回答，也不能把
  旧回答当成候选人本场回答；已结束面试不再注入语料库选题段。
- 主 Agent 完整读写：`src/main/agent/tools/corpus.ts` 的 `corpusTools(deps)` 注册到主 Agent
  （`agent`）工具面：`corpus_list`（列表摘要：id / 问题 / 回答前 160 字预览 / 来源 / 时间 / 是否有待确认建议）、
  `corpus_get`（完整卡片）、`corpus_create`（单张，回答可空）、`corpus_create_many`（批量上限 30，
  与已有问题按 trim + 空白归一 + 小写去重跳过；其余条目经 `CorpusStore.createMany` 全部校验后
  一次落盘）、`corpus_update`（只传 question / answer 至少一个，缺省字段保留原值）、`corpus_delete`
  （不可恢复，先确认）。面试官会话只通过 `corpusReadTools(deps, "interview")` 拿到只读的
  `corpus_list` / `corpus_get`，不注册这些写工具。根据岗位 JD 与简历生成一批问答由主 Agent
  在对话内完成：`job_list / job_get` + `resume_read`（可选 `resume_tailored_read`）→ `corpus_list`
  查重 → 生成问答 → `corpus_create_many` 写入；指令要求回答只用真实简历事实与数字，不得编造。
- 渲染层：`config/modules.tsx` 增加 `ModuleKey` `corpus`，`App.tsx` 常驻挂载 `CorpusPage`
  （按 workspaceId remount，切走不丢数据）。信息全是文字，页面用单列一行一条的列表排布（
  问题 / 回答单行预览 / 来源·时间·标签元信息在左，操作在右，条目用分隔线），按 `createdAt` 新到旧
  排序（编辑不改位），底部哨兵每批 20 条分批加载、加载占位与「没有更多了」；回答预览单行
  `truncate` 省略（完整回答在详情弹窗看），点击条目空白打开大弹窗「问答详情」（完整滚动查看
  问题 / 回答 / 来源 / 时间，条内按钮不触弹窗；详情弹窗底部同步提供优化回答 / 编辑 / 删除与
  待确认建议操作）；新增 / 编辑 Radix Dialog
  （更宽弹窗、两个多行文本固定高度内部滚动、主体可滚动）、删除 AlertDialog 二次确认、
  「优化回答」方向弹窗（可选填写优化方向和要求，不填按默认发起；失败留在弹窗内报人话错误）、
  「优化后的回答」待确认弹窗（只读原回答 + 可编辑建议正文 + 参考来源摘要含优化要求 + 丢弃 /
  取消 / 覆盖）。
  模拟面试已结束详情头部状态徽标旁提供「整理到面试语料库」，运行中 spinner「正在整理…」、
  已整理禁用「已整理 N 题」、失败人话错误并恢复可点。

**P5 增强**：语音面试（transcribe + generateSpeech）。（简历 PDF 导出已自 P5-B 提前并入 P2。）

## 9. 风险与坑

- **Markdown 并发**：协议见 §5；先把「写入即快照」做对，再谈合并。
- **确认工具阻塞循环**：10 分钟级 async 工具必须可 abort，界面要能随时取消整个任务。
  派发类工具另见 §4.1：默认改成后台派发，不占住主 agent 的循环。
