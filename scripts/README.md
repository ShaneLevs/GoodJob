# 冒烟脚本索引

脚本分三层：

- **纯函数级**：`node scripts/p*-smoke.mjs`，jiti 直跑 TS，不启动 Electron（部分起本地假模型 HTTP 服务）。最快，改动后先跑。
- **隔离实例 + CDP**：先 `pnpm build`，再跑脚本；脚本通过 `GOODJOB_HOME` / `GOODJOB_DATA_DIR` 把实例隔离到
  `.tmp/`，配合本地假模型，不碰真实 `~/.goodjob`。多数脚本支持 `light|dark` 参数，截图检查浅深色。
- **打包实例 / 特殊环境 / 真实 EGO E2E**：需要打包产物、macOS 辅助功能或真实模型与 EGO LITE，见下。

UI 脚本要接 `scripts/lib/test-home.mjs`：启动前用 `markOnboardingDone(dataDir)` 写完成标记，或连上已有实例后用
`dismissOnboarding(evaluate, sleep)` 关掉引导。`./start-test.command --isolated` 启动的隔离实例默认已标记看过
（需要看引导时加 `GOODJOB_TEST_ONBOARDING=1`）。界面改动必须浅色 + 深色各看一眼。
改 IPC 同步 `src/shared/types/` 与 `src/preload/index.ts`；新增持久化目录同步 `docs/ARCHITECTURE.md §3` 与
`src/main/workspace/paths.ts`。

## 纯函数级 / mock 模型

| 脚本 | 何时跑 | 覆盖什么 |
| --- | --- | --- |
| `p3-interviews-store-smoke.mjs` | 模拟面试记录/发起校验 | 发起校验（无定制稿以主简历为基准 / 自由提问不要求轮次 / 侧重点 / 旧记录兼容）、轮次与题号落账幂等、24 题硬上限、总评收束 |
| `p3-notify-service-smoke.mjs` | 通知服务 / 邮件配置 | `notifications.json` 0600 与密文落盘、undefined/null 语义、校验、工作区切换、测试账号解析（无网络） |
| `p3-notify-mail-autofill-smoke.mjs` | 邮箱自动填充纯逻辑 | 域名映射命中时 SMTP/IMAP 一起填好；手改字段不被后续覆盖 |
| `p4-agent-guard-smoke.mjs` | 浏览器动作 schema | 位置参数拒绝 `-` 开头、`wait` 的 text 例外、tab 目标必须 list 返回、枚举外动作类型层不可构造 |
| `p5-voice-catalog-smoke.mjs` | 语音模型清单 | 模型列表 URL 筛选条件（TTS / ASR） |
| `p5-voice-protocol-smoke.mjs` | 语音协议 | 凭证请求 URL、`Authorization: Bearer` 与协议字段；百炼官方 WS 地址、4.x/3.x 协议分流、`url error` 可读化 |
| `p5-bailian-ws-smoke.mjs` | 百炼官方 WebSocket 会话 | TTS / ASR 事件往返、二进制音频收发、`task-failed` 与中断 / 中止收尾 |
| `p5-bailian-ws-service-smoke.mjs` | 百炼 4.x 编排 | qwen-audio-4-tts / 4-asr-streaming 走官方 WS（不换 AOQ 凭证），3.x 仍走 AOQ |
| `p5-voice-service-smoke.mjs` | 语音 TTS/ASR 编排 | 假 AOQ 引擎 + 假网关驱动真实 VoiceService，不开麦不联网 |
| `p5-voice-stretch-smoke.mjs` | AssemblyAI 本机语速变速 | WSOLA 输出时长 = 输入 / speed（0.5–2.0）、音高保持、分块喂入一致、静音 / 极短输入 |
| `p5-voice-settings-smoke.mjs` | 语音设置 | 阿里云百炼默认值、模型/音色、未配 Key 行为 |
| `p5-volc-protocol-smoke.mjs` | 火山语音协议 | TTS/ASR WebSocket 地址、音色编码、路径 |
| `p5-volc-settings-smoke.mjs` | 火山语音设置 | VoiceSettingsStore 默认仍是百炼与切换字段 |
| `p5-voice-interview-path-smoke.mjs` | 语音面试通路 | 语音模式无旁路，仍走 `interviews/<id>.json` 与 `interview:<id>` 记录 |
| `p6-backend-badge-smoke.mjs` | 顶栏胶囊状态机 | `lib/browser-backend.ts` 状态与文案映射 |
| `p6-browser-tools-smoke.mjs` | 浏览器工具面 | 主 Agent 工具面、子 agent 只读面、技能索引、浏览器任务 key 隔离 |
| `p6-dedupe-smoke.mjs` | 岗位判重 | 同 URL 追踪参数 / BOSS 平台 id（丢 securityId）、手工录入不合并、跨平台不合并、改链接/删除索引同步、旧数据现算 |
| `p6-export-smoke.mjs` | 岗位导出 | 保存对话框 → Excel 落盘 → 回执全链路 |
| `p6-greeting-export-smoke.mjs` | 招呼语与导出 / 漏斗 | 招呼语生成/确认与导出、漏斗计数 |
| `p6-guard-smoke.mjs` | 投递护栏（仅受控入口） | 发送时段 fail-closed、单站日额度、导航预算、提交间隔高斯/犹豫/突发惩罚、失败退避 60/120/1800s + 熔断锁、安全验证当日冻结、v1→v2 迁移、已下线后端字段忽略 |
| `p6-inbox-dispatch-smoke.mjs` | 子任务收件箱 / hooks | 收件箱落盘、原子认领、hooks 收尾（失败也写回执） |
| `p6-prefilter-smoke.mjs` | 求职偏好 | 预筛 + 薪资 + 城市方案覆盖与按岗位 Base 地匹配 |
| `p6-scoring-smoke.mjs` | 评分规则 | `scoring/rules.ts` 三件事 |
| `p8-acceptance-smoke.mjs` | 上传落点 / 配图 / 派发上限 / 主简历定稿 / 文档解析 | 上传按对话隔离（`uploads/<对话 key>/` 子目录与旧平铺文件迁移）、PPTX / XLSX 进白名单并可抽取文字、12000 字符 `instruction` 上限、`readPhotoDataUrl` 越界拒绝、旧模块页下线；主简历名字跟随正文姓名、PDF 默认名 = 姓名 + 导出日期、定稿 v1/v2 不可变且对外基准取最新定稿、旧多简历索引收敛为单主简历 |
| `p9-step-limit-smoke.mjs` | Agent 工具循环 | mock 模型验证长任务不撞默认 20 步、接近预算裁剪旧工具结果、裁剪后 steering 回执仍投递 |
| `p10-log-smoke.mjs` | 运行日志 | 正文截断与 data URL 占位、key / authorization 脱敏、按天目录 7 天保留边界、按日期/来源/关键词查询 |
| `p11-model-timeout-smoke.mjs` | 单次 AI 调用超时 / 重试 | 超时换连接重试、重试用尽报错、用户主动中止不重试 |
| `p11-subagent-abort-smoke.mjs` | 子 Agent 手动终止 | 只停指定任务、失败原因标明用户手动终止、回执钩子照常触发、HTTP 连接确实被中止 |
| `p13-model-fallback-smoke.mjs` | 模型自动切换 | 401 切下一个、全失败聚合、用户中止不切、流式出正文前切/出正文后不重放、视觉与停用/缺 Key 过滤、参数适配、关闭开关只有起点、会话生效模型按对话隔离（子 Agent 不回写主对话） |
| `p14-attachment-smoke.mjs` | 附件上传（受控动作） | 附件只来自工作空间 `uploads/` 与 `cache/exports/`、路径/软链接越界/非白名单后缀/超 20MB 拒绝、生成 EGO 脚本走 `setInputFiles` + `waitForFileChooser`；主 Agent 脚本上传走 `GOODJOB_EXPORTS_DIR` / `GOODJOB_UPLOADS_DIR` |
| `p18-worklog-activity-smoke.mjs` | 工作日志调度 | 活动标记 0600 落盘、没有改动不调模型、调度遍历全部工作空间、只补有改动的那一天 |
| `p19-export-smoke.mjs` | Agent 导出 | `..`/绝对路径/层级过深/软链接越界被拒、同名不覆盖、目录 0700 文件 0600、CSV 带 BOM 且公式注入被转义、XLSX 可被 exceljs 回读、DOCX 是合法 OOXML、`exports.json` 新增去重与默认目录回落 |
| `p20-tool-history-smoke.mjs` | 工具审批 / 历史修复 | 较早消息里的 `approval-responded` 会让 AI SDK 报 `Tool result is missing`、`repairStaleToolParts` 后能正常请求、修复幂等且不动最后一条助手消息里的等待审批、`input-available` 收成中断、「永久允许浏览器操作」落盘与关闭 |
| `p21-job-cascade-smoke.mjs` | 删除岗位级联 | `removeJobCascade` 清掉当前主简历与旧版遗留简历文件夹里的定制稿 / 话术（含历史快照与定稿 sidecar）、绑定模拟面试与 `interview:<id>` 会话；其他岗位不受影响、后台任务先停、岗位不存在无副作用 |
| `p22-workflow-core-smoke.mjs` | 工作流核心 | 图校验、波次调度、同角色串行、跳过传播、中断收尾、超时预算（到点 failed / 依赖 blocked、90 分钟预算耗尽停任务并 blocked pending，毫秒注入） |
| `p23-resume-pdf-layout-smoke.mjs` | 简历 PDF 排版 | 参数归一化、纸张与毫米转换、工作空间 store、页数解析、压到一页的顺序与回落；每套模板 CSS 的排版基准与 `RESUME_PDF_THEME_DEFAULTS` 一致 |
| `p25-work-summary-smoke.mjs` | 聊天工作过程摘要 | 工具数/思考次数/用时/0 计数省略、正文块不参与计数（jiti 直跑 renderer 源码） |
| `p26-prerelease-update-smoke.mjs` | 预览版更新 | preferences 归一化、allowPrerelease、立即检查、并发保护、CI prerelease 判定 |
| `p27-updater-cache-smoke.mjs` | 在线更新缓存清理 | `app-update.yml` 解析拒绝路径穿越、下载完成写版本标记、版本一致才清缓存、无标记/损坏保留 |
| `p28-interview-review-smoke.mjs` | 模拟面试复盘评估 | 输出解析、归一化校验、失败重试一次、并发幂等、取消晚到不写回、重启中断、旧记录读取；服务内 ToolLoopAgent 只读工具 + `submit_interview_review` 工具校验挡回后自我修正提交、正文 JSON 兜底 |
| `p29-job-eval-force-smoke.mjs` | 岗位评估强制重跑 | 普通评估命中硬筛写 prefilterSkip 不调模型、强制评估成功清跳过标记、强制/普通失败保留原跳过标记与原因；模型通过 `submit_match_report` 工具提交结果、工具报错后模型自我修正重提、连续不合法退回纯文本兜底（不伪造分数且保留跳过标记）、兜底后成功重跑清兜底；`resume-integrity` 服务内 ToolLoopAgent 经 `submit_integrity_report` 提交流程（统一七维新维度与满分、校验挡回自我修正 / 正文 JSON 兜底） |
| `p30-application-copy-smoke.mjs` | 投递文案后端 | 招呼语 + 自我介绍独立字段、CAS、确认锁定、后台任务 |
| `p32-corpus-smoke.mjs` | 面试语料库后端 | CorpusStore 持久化 / 旧空间为空 / 工作空间隔离 / 手动 CRUD 与 CAS 建议、导入面试 finished 校验与去重、零问答/失败/取消不写、优化选材上限、提示词约束、失败不写回、同卡去重与不同卡并行、删卡取消且不复活 |
| `p33-tool-guide-smoke.mjs` | 工具手册 / 工具面 | 主 Agent / 面试官 / 四种子 Agent 角色 / 工作日志任务的工具手册与真实工具集一一对应（浏览器停用时去掉 `browser_read`/`browser_tab`）、每份系统提示只出现一份「工具调用手册（按类别）」、「回答风格（总分结构 / 精简）」只注入主 Agent 与子 Agent、不注入面试官 |
| `p34-usage-stats-smoke.mjs` | Token 用量统计 | usage 归一化（嵌套 / 数字形态）、按工作空间落盘 `usage.json` 0600 与多空间合并、日期筛选 / 顶部 4 项汇总 / 缓存命中率 / 热力图分档与月份标签 / 趋势补 0 |
| `p35-map-smoke.mjs` | 地图与通勤（高德 Web 服务） | 岗位地址顺序 / 外部搜索链接、高德地理编码与驾车·骑行·公交路线解析（含步行/地铁/公交分段与站点、假 fetch）、未配置 Key 与错误码中文提示、限流自动重试、`map.json` 密文落盘与 `commute.json` 0600 多地址历史 / 旧文件迁移 / 跨城判断、距离耗时文案 |
| `p36-skills-smoke.mjs` | 用户 Skill 库 / 主对话 `/` | 工作空间 `skills/` 增删改查与 frontmatter 解析、导入文件夹与路径校验、选择框含预制 skill-creator、未选中不可读 / 选中后 `skill_read` 与系统提示注入、主 Agent `skill_list/get/create/update/delete` 闭环 |
| `p46-skill-run-smoke.mjs` | 用户 Skill 脚本执行 `skill_run` | 不限扩展名解析启动方式（扩展名映射 / `#!` shebang / 可执行位直跑）、Skill 目录内路径校验（`..` / 绝对路径 / SKILL.md / 软链接拒绝）、只限当轮 `/` 选中的用户 Skill（未选中 / 内置预制拒绝）、仅主 Agent 挂载、参数不经 shell 注入、cwd 与最小环境变量注入、超时 / abort 杀进程组、`skillRunApproval` 永远 user-approval、`planSkillRun().preview` 展示命令与源码 |
| `p37-dashboard-stats-smoke.mjs` | 求职面板纯聚合 | 时间范围与日期判断、求职漏斗 / 阶段分布 / 岗位来源、匹配度分段与材料覆盖、匹配度五维平均雷达与城市筛选、简历评分雷达、面试四维均分 / 逐题判定 / 趋势、语料库、公司调研覆盖与分布 |
| `p49-local-file-smoke.mjs` | 本机文件只读 `local_file_list` / `local_file_read` | 只读文本分段（`offset` / `maxChars` / `totalChars` / `nextOffset`）、相对路径 / NUL / 目录 / 不存在 / 超限拒绝、二进制与图片只返回说明、软链接解析真实路径、目录清单（name / kind / size / 排序）、仅主 Agent 挂载（子 Agent / 面试官不挂，避免绕过审批门）、`localFileApproval` 永远 user-approval 且展示真实路径、审批卡片 detail 用 main 的 requestReason（解析后的真实路径，不是模型传的符号链接）、读取不改原文件 |
| `p38-theme-color-smoke.mjs` | 自定义主题色 | 色值归一化（大小写 / 可选 # / 3 位缩写 / 非法拒绝）、前景对比色（白 / 黑，任意底色 >=4.5）、浅深主题自适应校正（对比度 >=4.5）与 4 个 CSS 变量、内置主题色白名单落盘、preferences 旧数据回落与 custom 落盘 |
| `p39-archive-purge-smoke.mjs` | 归档记录全部删除 | 一次清空当前工作空间全部归档（跨 scope）、保留未归档对话与磁盘文件、索引同步、晚到 sync 不复活、重复调用幂等、重新加载一致 |
| `p40-todo-smoke.mjs` | 待办 / 面试阶段定时提醒 | 默认流水线一面·二面·终面与旧「面试中」迁移（pipeline + 岗位时间线）、TodosStore 校验 / 0600 / 提醒标记清空、未来面试阶段自动生成待办、提前提醒与开始时间双触发 + 去重 + 邮件失败兜底、主 Agent `todo_*` 完整 CRUD |
| `p41-plan-smoke.mjs` | 任务清单（To Do 清单） | 清单存在对话文件 `plan` 字段（落盘 0600 / 重读 / 旧文件兼容 / 归档保留 / 删除跟着清 / 已删不复活 / 同步消息不覆盖）、归一（项数上限 / 单条裁剪 / id 去重 / 仅一条 `in_progress`）、主 Agent `plan_write` / `plan_read`（按内容沿用 id / 整体替换 / 空数组清空 / 推送事件与摘要）、子 Agent 不挂 `plan_*` |
| `p43-config-share-smoke.mjs` | 配置分享（模型 + 语音导出 / 导入） | 导出为短 `GJ1.` 串（不含明文 Key / 供应商名）、新环境导入后默认模型与 TTS / ASR Key 可直接用且落盘仍是密文、同 id 导入不复用 / 不改写本地供应商（不把本机 Key 引到新端点）、篡改 / 截断 / 错误前缀 / 非 https Base URL / 非法语音域名被拒 |
| `p45-empty-conversation-smoke.mjs` | 空对话不落历史 | 新建只给 key 不落盘不进索引、反复新建 / 切走不留空记录、首条消息才落盘并推 `created` 事件、归档空对话等于丢弃、存量空文件在列表读取时清理 |
| `p44-resume-integrity-report-smoke.mjs` | 简历完整性报告 Agent 读取 / 诊断 | 整页 HTML → 可读纯文本（去 script/style、表格与实体还原）、HTML 转义还原；主 Agent / 简历子 Agent 挂载 `resume_integrity_report_read` 且无写入入口；`resume_integrity_check` 等待评测完成、写报告并回传最新报告（对话诊断与后台统一口径）；`workspace_overview` 带最近完整性分数；最新报告优先（score / dimensions / createdAt / text）、无报告 `available=false` 并提示 `resume_integrity_check`、旧版无 HTML 结构化报告兼容 |
| `p40-live-assist-smoke.mjs` | 提词器 | 总开关默认关闭（不注册快捷键 / 不允许启动 / 不打开悬浮窗，手动打开始生效、关闭即注销并隐藏）、录音与窗口显隐两个快捷键（归一化 / 展示 / 按键录制 / 不能相同 / 各自保存与注册）、问题切分（停顿 / 多句 / 增量）、语料库本地 BM25 检索、LiveAssistService 状态机（运行态 = 录音中或悬浮窗可见 / 隐藏窗口不停止录音 / 显隐快捷键 / startRunning / stopRunning / 热键开关采集 → helper PCM → ASR → 匹配 → 备选 → 暂停即搜题 / dispose）、悬浮窗窗口选项（macOS 非激活 panel + `skipTransformProcessType`，不触发 DockHide 藏主窗口，`showInactive` 不抢焦点）、真实系统音频 helper 启停契约 |

辅助文件（不单独运行）：`p3-smoke-electron-stub.mjs`、`p3-smoke-raw-stub.mjs`、`p29-job-eval-force-stub.mjs`。

## 隔离实例 + CDP

先 `pnpm build`。实例与数据目录由脚本自己指到 `.tmp/`，不碰真实数据。

| 脚本 | 参数 | 覆盖什么 |
| --- | --- | --- |
| `p2-ui-smoke.mjs` | `light|dark <tag>` | 各模块页截图、preload API 造数、弹窗 |
| `p3-ui-smoke.mjs` | — | 模拟面试发起弹窗（语音优先 / 无形式与轮次）与自由提问 UI 回归 |
| `p3-notify-mail-ui-smoke.mjs` | — | 通知设置里的发信邮箱自动填充 |
| `p6-ui-smoke.mjs` | `light|dark` | 投递护栏设置页渲染与交互 |
| `p6-batches-ui-smoke.mjs` | — | 求职偏好独立页落盘、岗位判重、预筛跳过提示、漏斗计数、投递文案弹窗、岗位导出 |
| `p6-inbox-ui-smoke.mjs` | — | 子任务回执界面（启动前写收件箱，分两段跑） |
| `p6-prefs-fix-smoke.mjs` | `light|dark` | 单边薪资、数字框非法输入不落盘、越界回填、跨分区连续改动、偏好保存后岗位表同步刷新、`Job.hrActive` 落库 |
| `p6-backend-badge-ui-smoke.mjs` | — | 顶栏 EGO LITE 状态胶囊 |
| `p6-browser-skill-ui-smoke.mjs` | `light|dark` | Skill 管理只显示用户 Skill（上传/编辑/删除入口）、主对话 `/` 选择框与 chip、胶囊不是内嵌浏览器入口、浅深色可读 |
| `p8-panels-ui-smoke.mjs` | `light|dark` | 左栏裁剪、右栏只在主 Agent 页、页签开/关/幂等、拖宽与 `ui.json` 持久化、放大不卸载对话、导出菜单、窄窗浮层抽屉、坏状态收敛 |
| `p10-log-ui-smoke.mjs` | — | 运行日志页（本地假模型完整一轮） |
| `p10-message-meta-ui-smoke.mjs` | — | 消息时间元信息与复制 |
| `p11-dispatch-bar-ui-smoke.mjs` | — | 输入框上方派发活动条 |
| `p42-plan-bar-ui-smoke.mjs` | `light|dark` | 输入框上方的 To Do 清单条：`plan_write` 写入后出现、默认展开与条目状态、第二次写入实时刷新进度、折叠 / 展开、本轮结束后保留、浅深色截图；假模型两次 `plan_write` 后给答复 |
| `p15-memory-smoke.mjs` | — | 旧 `memory.md` 迁成 `Memory/Memory.md`、记忆与日志日期、按日期读日志、保存落盘、无模型时生成日志如实报错；留浅/深截图 |
| `p16-workspaces-smoke.mjs` | `light|dark` | 本地假模型 + CDP：新建即切换、改名、输入完整名字才可删、最后一个禁删、A 空间运行中切 B 不中断且 A 结果落盘、列表「工作中」、删除运行中空间会中止 |
| `p24-resume-pdf-dialog-smoke.mjs` | — | 导出弹层 / 真实分页预览 / 纸张与字体进 PDF / 压页收敛；截图到 `.tmp/p24-resume-pdf-shots/` |
| `p25-work-summary-ui-smoke.mjs` | — | 聊天工作过程摘要界面（假模型流式 + reasoning_content） |
| `p28-interview-review-ui-smoke.mjs` | — | 复盘生成中 / 失败重试 / 结构化复盘卡 / 旧记录 / 未评分 / 追问 / 拖拽不溢出；截图到 `.tmp/p28-review-ui-shots/` |
| `p29-job-eval-ui-smoke.mjs` | — | 岗位评估单按钮（预筛跳过优先、评估中转圈禁用、说明文案）、纯文本兜底「文本报告」入口与弹窗（浅深色）、简历完整性长报告弹窗 iframe 全高 / 单滚动条（浅深色） |
| `p31-voice-composer-ui-smoke.mjs` | — | 语音面试单输入卡片、Signal Orb 状态图标（idle/listening/speaking/thinking、36px 透明背景）、interim 转写、完成回答防重入、点击/键入/粘贴接管、中文输入法首字、草稿续说、浅深色截图 |
| `p32-corpus-ui-smoke.mjs` | — | 面试语料库隔离 UI |
| `p37-stats-ui-smoke.mjs` | `light|dark` | 求职面板：左栏入口、12 张统计卡片（漏斗图 / 环形图 / 两张雷达图）渲染与聚合数值、城市筛选、时间范围切换（近 7 天 / 全部）、浅深色截图到 `.tmp/p37-stats-ui-shots/` |
| `p39-archive-ui-smoke.mjs` | — | 设置 → 归档记录「全部删除」：跨工作空间清空归档、保留未归档对话、二次确认、浅深色截图到 `logs/p39-archive-*.png` |
| `p45-empty-conversation-ui-smoke.mjs` | — | 空对话上连点「新建对话」不叠空记录、切走空对话不留历史、首条消息后才进历史列表、磁盘只剩非空会话文件、浅深色截图到 `logs/p45-empty-conversation-*.png` |
| `p40-todo-ui-smoke.mjs` | `light|dark` | 待办页：默认方形紧凑月历 42 格 + 每日期单个完成进度饼图（绿/红，数字背景）、点击日期仅变数字颜色并筛选列表、默认隐藏已完成 / 列表头与右键菜单切换、行内无状态标签、日历 / 列表 / 周视图场景化右键菜单、按日期分组列表、放大日历 / 月周切换（事项按优先级多色，完成灰色淡化）、周视图无左侧高亮、拖动改时间落盘、单击打开编辑浮窗、岗位选择弹窗显示搜索 + 公司/薪资/地点（通用 PickerDialog）、备注按钮「打开岗位」跳面板与「前往面试」弹模拟面试、浅深色截图到 `.tmp/p40-todo-ui-shots/` |
| `p46-skill-run-ui-smoke.mjs` | `light|dark` | Skill 脚本审批卡片：`/` 选中用户 Skill、假模型调 `skill_run`、审批卡片展示实际命令 / 参数 / 源码预览、无「永久允许」按钮、批准后脚本真实执行并回传结果、浅深色截图到 `logs/p46-skill-run-<theme>.png` |
| `p47-reasoning-effort-slider-ui-smoke.mjs` | `light|dark` | 思考强度滑块：模型弹层里出现三档滑块（低 / 中 / 高）、星空画布实际绘制、点击档位与色相 / 填充推进、键盘 End / ArrowLeft 切档、鼠标拖拽带 `data-dragging` 与果冻形变、松手吸附、浅深色截图到 `logs/p47-reasoning-effort-slider-<theme>.png` |
| `p48-record-id-ui-smoke.mjs` | `light|dark` | 对话里的记录 ID 可点击跳转：回复正文里的 5 类 ID（语料 / 面试 / 待办 / 岗位 / 公司）渲染成可点击按钮、行内代码与代码块里的 ID 不变；点击语料卡片打开详情弹窗、模拟面试选中该场、待办打开编辑浮窗、岗位在右栏打开面板；浅深色截图到 `.tmp/p48-record-id-ui-shots/` |
| `p50-context-usage-ui-smoke.mjs` | `light|dark` | 上下文用量气泡：分段色条按指令 / 输入 / 输出 / 思考的估算 token 占比着色、四段颜色互不相同且与明细色块一致、已用 / 未用比例与读屏数值正确、保留自动压缩提示与压缩按钮；浅深色截图到 `logs/p50-context-usage-<theme>.png` |

## 打包实例 / 特殊环境 / 真实 EGO E2E

| 脚本 | 前置条件 | 覆盖什么 |
| --- | --- | --- |
| `p26-prerelease-update-ui-smoke.mjs` | `light|dark`；先 `pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64`（打包实例） | 预览版更新开关（未打包时开关禁用） |
| `p12-tray-smoke.mjs` | `pnpm build`；macOS 辅助功能点窗口关闭按钮 | 关窗只隐藏、单实例把窗口叫回来、关掉偏好后关窗销毁窗口 |
| `p6-main-browser-e2e.mjs` | 真实模型 + EGO LITE + 带 `--remote-debugging-port=9223` 的隔离实例 | 主会话能开网页：工具面进入、EGO LITE 后端选中、页面真的打开 |
| `p6-subagent-browser-e2e.mjs` | 同上 | 子 agent 只读面能开网页、结束后浏览器锁释放 |

## 工具脚本

- `make-icons.mjs`：产出 `build/icon.png` + `build/icon.icns`（源图 `build/icon-drafts/logo.svg`，经 `render-svg.mjs` 离屏渲染，缩放用 macOS `sips` / `iconutil`）。
- `render-svg.mjs`：在 Electron/Chromium 里把 SVG 渲染成指定尺寸 PNG（保留透明通道）。
- `dist-mac.sh`：本地 mac 打包入口。
- `lib/test-home.mjs`：`markOnboardingDone` / `dismissOnboarding` 测试辅助。
