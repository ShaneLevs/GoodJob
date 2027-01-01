/**
 * Agent 工具调用手册（按类别集中维护）。
 *
 * 工具定义（schema / description）在 `tools/*.ts`；系统提示里不再把调用方式
 * 分散写在各段业务说明里，而是由这里按「类别 → 工具 → 调用签名 + 使用方式」
 * 统一渲染。每个工具声明适用的会话作用域，`toolGuideSection(scope)` 只输出当前
 * 会话真正挂载的工具，避免模型看到用不了的工具。
 *
 * 不依赖 deps / 工具实现，避免与 instructions ↔ tools 形成循环；冒烟测试用
 * `guideToolNames(scope)` 对照 `toolsFor` / `subagentToolsFor` 的真实工具集。
 */
export type ToolGuideScope =
  | "agent"
  | "interview"
  | "resume"
  | "companies"
  | "jobs"
  | "job"
  | "worklog";

interface ToolDoc {
  name: string;
  /** 调用签名：圆括号 / 花括号里是参数名，`?` 表示可省略。 */
  call: string;
  /** 什么时候用、关键约束与返回含义。 */
  usage: string;
  scopes: readonly ToolGuideScope[];
}

interface ToolCategory {
  title: string;
  /** 类别级通用规则（只有该类别在当前 scope 至少有一个工具时才输出）。 */
  notes?: readonly string[];
  /** 依赖浏览器自动化开关的类别：浏览器停用时子 Agent 不挂 browser_read / browser_tab。 */
  requiresBrowser?: boolean;
  tools: readonly ToolDoc[];
}

const SUBAGENT_ROLES: readonly ToolGuideScope[] = ["resume", "companies", "jobs", "job"];

const CATEGORIES: readonly ToolCategory[] = [
  {
    title: "任务清单（To Do 清单，输入框上方实时显示）",
    notes: [
      "**什么时候必须建**：预计要做 3 步以上、需要多轮工具调用或来回确认、会派发子 Agent、要处理多个对象（批量岗位 / 多家公司 / 多份材料）、或预计跑一两分钟以上的长任务——动手前先 plan_write 列出清单（2–7 项，每项是一步可验证的产出，不要写「分析一下 / 准备」这类空条目，必要时用 title 起个短标题）。一两步就能做完的小事（一次查询、建一条档案、改一条字段、改偏好、发起一个后台任务）不要建清单，也别为了建而建；发现上一轮遗留的清单与本轮无关时用 plan_write({ items: [] }) 清空。",
      "**执行中随时维护**：开始做哪一项就把它标成 in_progress（同时最多一条），做完立刻把整份清单重写成 done；计划变了（新增 / 跳过 / 合并步骤）就整体重写，始终和真实进度一致。清单已经在输入框上方实时显示给用户看，不要在正文里重复贴一份纯文本清单。",
      "**收尾前必须对账（硬性）**：给用户最终答复前先 plan_read 逐条核对——本轮能做完的条目必须全部 done 才收尾，不允许留下「本轮本来能做但没做」的条目；确实需要用户确认 / 补充信息 / 审批才能继续的条目保留 pending，在回复里明确说需要用户做什么之后再停下来问。答复里用一两句话交代「完成了什么、还差什么、需要你确认什么」，不要只给一堆过程。",
      "**收尾后清空清单（硬性）**：对账完、给出答复前，如果清单已经没有任何未完成项（全部 done），必须调用 plan_write({ items: [] }) 清空清单，让输入框上方的清单条消失，不要留到下一轮；只有还有 pending（等用户确认 / 补充信息）或本轮未交付的条目时才保留清单。清空只清界面上的清单条，不影响对话历史里已有的工具记录。",
      "**派发子 Agent 时清单由你维护（硬性）**：子 Agent 没有 plan_* 工具，只负责执行并在结果里交代做了什么；不要把清单交给子 Agent 更新。派发前把对应条目写进清单（写明派了几个子任务、要等什么回执），收到「子任务回执」后先核对执行结果，再把对应条目标成 done / 保留 pending（失败或缺口在下一轮对账里说明原因），然后才继续下一项或收尾。",
      "这是本轮对话的工作清单，不是左栏「待办」（todo_*）：不落时间提醒、不发通知、不写 todos.json。用户说「几小时后提醒我做某事」时用 todo_create，那是真的待办。清单跟当前对话走，删掉 / 归档对话时一起清掉。",
    ],
    tools: [
      {
        name: "plan_write",
        call: "plan_write({ title?, items: [{ content, status?, id? }] })",
        usage:
          "整体写入 / 替换当前对话的 To Do 清单（界面对话框上方实时显示、可折叠）。items 是完整清单（省略的旧条目会被删掉），每项 content 写可验证的具体产出，status = pending | in_progress（最多一条）| done；items 传空数组清空清单（清单条随之消失）。长任务动手前先列清单，做完一步立刻把那条改成 done；收尾对账后清单全 done 时用它清空，只有还有 pending 待用户确认才保留。",
        scopes: ["agent"],
      },
      {
        name: "plan_read",
        call: "plan_read()",
        usage: "读取当前对话的 To Do 清单（内容 / 状态 / 进度摘要）；收尾前对账、或需要确认清单现状时先调它，不要凭记忆。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "工作空间盘点与后台派发",
    notes: [
      "**复杂 / 长任务优先派发，不要在主对话里一步步硬做。** 满足下面任一条就派：① 需要 3 个及以上有先后关系的步骤，或要反复多轮工具调用才能完成；② 要批量处理多个对象（多个岗位 / 多家公司 / 多份材料）；③ 要开网页做调研、抓一批 JD、查公司工商 / 劳动争议等公开信息（可能要跑几分钟）；④ 需要大段产出（定制简历、话术、批量面试题、调研报告）；⑤ 预计要跑几分钟以上、用户不必盯着每一步。中了一条就派——单一角色用 subagent_dispatch，多角色或有先后依赖用 workflow_dispatch。拿不准时默认派发：派给子 Agent 比在主对话里逐步手工做更快，主对话留给你做决策、带审批的动作（ego_run / notify）、汇总和把结果交给用户。",
      "**只有真正一步的小事才自己直接做。** 一两步就能完成的事：查岗位 / 公司现状、新建或修改一条岗位（含公司名自动入库）、推进投递阶段、补 Offer / 备注、补公司档案、发起招呼语 / 自我介绍草稿或简历评估 / 完整性检查、改求职偏好、共编简历、编辑或生成面试语料库、开面板、导出、查历史 / 记忆 / 上传。这些直接做完给用户结果，不要绕去子 Agent，也不要为了显得忙碌而拆任务。",
      "**大任务先建清单再拆**：用户给的是一个大任务（例如「把这几个岗位都投一遍」「调研 20 家公司」「把这 30 个岗位的 JD 抓回来建档」）时，先在主对话 plan_write 列 To Do 清单，再把清单里能交给子 Agent 的条目派成 subagent_dispatch / workflow_dispatch（大批量调研按对象或分片拆、各给不同 parallelKey 并行）；主对话只做审批门动作、核对回执和更新清单。",
      "派发前先用 workspace_overview 查真实数据与 id。子 Agent 看不到当前对话，instruction 必须自带目标、对象 id、范围、交付物，且不超过 12000 字符；长 JD / 简历原文让用户上传成文件，instruction 里只写文件名。",
      "**派发是异步的**：派完继续回答用户或做别的事，**不要轮询**。结果会以「子任务回执」消息回来（这一轮还在跑时插进下一步，已结束则由界面开一轮）。只有「必须现在拿到结果才能继续」时才用阻塞的 subagent_run / workflow_run。",
      "角色固定为 resume（主简历 / 定制稿 / 话术 / 评分）、companies（公司档案与调研）、jobs（岗位档案与投递状态）、job（锁定某个岗位的定制稿与话术，必须传 targetId）。公司调研默认补齐平台公司主页真实链接、工商信息、劳动争议记录，并在 instruction 里写明。",
      "工作流：每个任务唯一 id + title + 完整 instruction；dependsOn 只写真正需要等待的；单条最多 20 个任务；同一对话的工作流会自动排队；会改同一份数据的任务不要并行（不填 parallelKey 或填同一个键）。派发工作流后可以用 panel_open(kind=\"workflow\") 把右栏「任务流」页签亮出来给用户看进度。",
    ],
    tools: [
      {
        name: "workspace_overview",
        call: "workspace_overview()",
        usage:
          "只读盘点当前工作空间：主简历（含最近完整性分数）/ 定制稿列表、公司、岗位（含匹配度与投递阶段）、模拟面试摘要。派发前或需要真实 id 时先查；要看完整 JD / 公司档案再用 job_get / company_get，要看面试完整记录用 interview_list / interview_get，要读完整性报告正文用 resume_integrity_report_read。",
        scopes: ["agent"],
      },
      {
        name: "subagent_dispatch",
        call: "subagent_dispatch({ agent, title, instruction, targetId?, parallelKey? })",
        usage:
          "把一个单一角色的后台任务派出去，立刻返回 taskId，不等待。targetId 仅 job 角色必填；parallelKey 用于同一角色的并行分片隔离（同角色同键串行）。instruction 必须完整、脱敏，自带对象 id / 范围 / 交付物。",
        scopes: ["agent"],
      },
      {
        name: "workflow_dispatch",
        call: "workflow_dispatch({ title, tasks: [{ id, agent, title, instruction, dependsOn?, targetId?, parallelKey? }] })",
        usage:
          "把需要两个及以上角色、或有先后依赖的多步流程派到后台，立刻返回。tasks 2–20 个；id 用短英文 / 数字 / 连字符，dependsOn 引用前置任务 id。只在确实要拆多任务时用。",
        scopes: ["agent"],
      },
      {
        name: "subagent_run",
        call: "subagent_run({ agent, title, instruction, targetId? })",
        usage:
          "派一个单一角色子任务并阻塞等到结果返回。只在「这一条回复必须拿到结果才能继续」时用（如用户要求现在就给匹配分数）；普通后台任务用 subagent_dispatch。",
        scopes: ["agent"],
      },
      {
        name: "workflow_run",
        call: "workflow_run({ title, tasks: [{ id, agent, title, instruction, dependsOn?, targetId?, parallelKey? }] })",
        usage:
          "派一条多任务工作流并阻塞等全部结束再返回。只在「必须在同一轮里拿到全部结果」时用；否则用 workflow_dispatch 后台跑。",
        scopes: ["agent"],
      },
      {
        name: "subagent_status",
        call: "subagent_status()",
        usage: "查看当前对话的后台工作流与子任务状态、未处理回执。用户问「进行到哪了」时用。",
        scopes: ["agent"],
      },
      {
        name: "subagent_cancel",
        call: "subagent_cancel()",
        usage: "中止当前对话在后台跑的子任务与工作流。用户说「停下来 / 别跑了」时用；已完成结果不受影响。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "会话上下文、历史对话、记忆、上传与技能",
    notes: [
      "当前对话自己的内容就在上下文里，不用查；conversation_search / conversation_read 只回查**当前对话**里已被压缩的段落。",
      "跨对话历史：先用 history_list 找 key（返回标题、更新时间、消息数、状态），再用 history_read 读正文；不知道在哪条对话里用 history_search 按关键词搜（默认不含当前对话）。一次回执最多 10000 字符：读不全用 before 翻页，搜不完就指定 key 或换更精确关键词。引用时用对话标题与时间，不向用户暴露 key。",
      "**记忆写入是硬约定**：不主动记、不顺手沉淀；只有用户明确说「记住 / 记一下 / 以后都这样」才用 memory_write，写之前先 memory_read 并在回复里说已记在 Memory/Memory.md。工作日志只读，由后台任务生成，不要写它。",
      "上传只落当前对话自己的目录（工作空间 uploads/<对话 key>/，各对话互不可见；对话里只出现文件名）。长 JD / 简历原文让用户上传成文件，再 upload_list / upload_read；图片没有可抽取文字，支持视觉的模型会直接看到用户消息里的图片。",
      "技能分两类：内置方法论（系统提示「技能库」按场景列出）按需用 skill_read 读；用户 Skill 存在工作空间 skills/，**只有用户在输入框用 `/` 选中并随消息发送时才在当轮可用**（系统提示会出现「本次选中的 Skill」一节，先用 skill_read 读它的 SKILL.md 再照做）。用户没选就不要主动去读用户 Skill。",
      "用户 Skill 管理：用户要把一套重复操作整理成 Skill、或改 / 删已有 Skill 时用 skill_list / skill_get / skill_create / skill_update / skill_delete；创建前读 skill-creator 的方法论，写完整 SKILL.md（frontmatter 含 name / title / description），并把新 Skill 的名字与 `/名字` 用法告诉用户。删除前先和用户确认名字。",
      "运行 Skill 自带脚本用 skill_run：只能跑**本轮 `/` 选中**的用户 Skill 目录里的脚本文件（不限扩展名，按扩展名 / #! shebang / 可执行权限决定解释器），先 skill_read 看 SKILL.md 里写的脚本路径与参数说明。每次调用都会强制弹审批卡片给用户看完整命令、参数与源码预览（不受自动通过浏览器开关影响），用户批准后才执行；用户没选中的 Skill 调 skill_run 会被拒绝，此时引导用户用 `/` 选中后再试。脚本输出看 stdout / stderr 与退出码，不编造结果；脚本把产物写到文件时（不管写在 /tmp、脚本工作目录还是别处），用 local_file_list / local_file_read 读回（只读、每次审批）。",
      "**本机文件只读**：local_file_list 看目录、local_file_read 读文本（JSON / Markdown / CSV / 文本 / 代码按原文，PDF / Word / PowerPoint / Excel 自动抽纯文本；path 传绝对路径，支持 ~/ 开头；大文件用 offset / maxChars 分段读，按返回的 nextOffset 继续）。两个工具只读（不能写 / 改 / 删），**每次调用都强制弹审批**（用户批准后才执行，不受自动通过开关影响）。Skill 脚本产出的文件优先用它读回，不要用 ego_run 的 Node 运行时去读本机文件或打印环境变量——ego_run 只做页面操作。",
    ],
    tools: [
      {
        name: "conversation_search",
        call: "conversation_search({ query, before?, limit? })",
        usage: "在当前会话已压缩的历史原文里按关键词搜索（多个词用空格分隔表示同时包含），返回消息下标与片段；摘要缺细节时先用它。",
        scopes: ["agent", "interview"],
      },
      {
        name: "conversation_read",
        call: "conversation_read({ before?, limit? })",
        usage: "按时间顺序读取当前会话已压缩的历史原文；before 传上一页返回的最小下标翻页。",
        scopes: ["agent", "interview"],
      },
      {
        name: "history_list",
        call: "history_list({ includeArchived?, limit? })",
        usage: "列出当前工作空间主 Agent 的历史对话（key / 标题 / 消息数 / 更新时间 / 状态）。用户问「之前那次对话」时先用它拿 key。",
        scopes: ["agent"],
      },
      {
        name: "history_read",
        call: "history_read({ key, before?, limit? })",
        usage: "按时间顺序读某条历史对话原文（key 来自 history_list）；before 翻页，一次最多 10000 字符。",
        scopes: ["agent"],
      },
      {
        name: "history_search",
        call: "history_search({ query, key?, includeArchived?, limit? })",
        usage: "跨历史对话按关键词搜索（不传 key 时搜除当前对话外的未归档对话）；命中带 key 与消息下标，可继续 history_read。",
        scopes: ["agent"],
      },
      {
        name: "memory_read",
        call: "memory_read()",
        usage: "读取长期记忆 Memory/Memory.md 原文（系统提示已注入一份，用于确认或查看刚改过的版本）。",
        scopes: ["agent", ...SUBAGENT_ROLES],
      },
      {
        name: "memory_write",
        call: "memory_write({ content })",
        usage: "整体覆写 Memory/Memory.md。只在用户明确要求「记住」时调用；写入前先 memory_read 合并原文并写完整内容，不要写一次性任务进度。",
        scopes: ["agent"],
      },
      {
        name: "worklog_list",
        call: "worklog_list()",
        usage: "列出已有工作日志日期（最新在前，Memory/worklog/<日期>.md）；用户问「上周做了什么」时先列日期。",
        scopes: ["agent", ...SUBAGENT_ROLES],
      },
      {
        name: "worklog_read",
        call: "worklog_read({ date })",
        usage: "读取某一天工作日志正文；date 用 worklog_list 返回的 YYYY-MM-DD。",
        scopes: ["agent", ...SUBAGENT_ROLES],
      },
      {
        name: "upload_list",
        call: "upload_list()",
        usage: "列出用户上传到当前对话的参考文件（旧简历、JD 文档、公司资料等）；只看本对话自己的上传目录。",
        scopes: ["agent", "interview", ...SUBAGENT_ROLES],
      },
      {
        name: "upload_read",
        call: "upload_read({ fileName })",
        usage: "读取一份上传文件的文本（PDF / Word / PowerPoint / Excel 自动抽成纯文本，Markdown / 文本 / CSV 返回原文）；fileName 用 upload_list 里的名字。原文没有的信息不要编造。",
        scopes: ["agent", "interview", ...SUBAGENT_ROLES],
      },
      {
        name: "local_file_list",
        call: "local_file_list({ path })",
        usage: "列出本机某个目录里的文件（只读；path 传绝对路径，支持 ~/ 开头；返回目录真实路径与 entries：name / kind / size / modifiedAt）。用来找 Skill 脚本产出到某处的文件；每次调用强制弹审批。",
        scopes: ["agent"],
      },
      {
        name: "local_file_read",
        call: "local_file_read({ path, offset?, maxChars? })",
        usage: "只读读取本机任意文件的文本（PDF / Word / PowerPoint / Excel 自动抽纯文本；JSON / Markdown / CSV / 文本 / 代码按原文；图片与二进制返回说明）。path 传绝对路径（支持 ~/ 开头）；offset 是字符偏移（默认 0），maxChars 默认 20000、最大 200000，返回 totalChars / truncated / nextOffset 供大文件分段读。Skill 脚本产物不管写在哪都用它读回，不要用 ego_run 读本机文件；每次调用强制弹审批。",
        scopes: ["agent"],
      },
      {
        name: "skill_read",
        call: "skill_read({ name, file? })",
        usage:
          "读取当前会话可用技能的手册：省略 file 返回 SKILL.md，需要细则再按列出的 references/ 路径读。可用范围 = 内置技能（按场景）+ 本轮 `/` 选中的 Skill。",
        scopes: ["agent", "interview", ...SUBAGENT_ROLES],
      },
      {
        name: "skill_list",
        call: "skill_list()",
        usage: "列出当前工作空间的用户 Skill（name / title / summary）。新建、修改、删除前先看有没有重名。",
        scopes: ["agent"],
      },
      {
        name: "skill_get",
        call: "skill_get({ name })",
        usage: "读取某个用户 Skill 的全部文件（SKILL.md 与 references 等）；只在用户要查看 / 修改已有 Skill 时调用，更新前先读原文，不要丢掉有效内容，也不要拿未选中的 Skill 来照着执行。",
        scopes: ["agent"],
      },
      {
        name: "skill_create",
        call: "skill_create({ name, content, files? })",
        usage:
          "新建用户 Skill（写到工作空间 skills/<name>/）。content 是完整 SKILL.md（frontmatter：name / title / description）；files 可选附加文本文件（[{ path, content }]）。之后用户在主对话用 /name 选中才会生效。",
        scopes: ["agent"],
      },
      {
        name: "skill_update",
        call: "skill_update({ name, content, files? })",
        usage: "整体更新已有用户 Skill 的 SKILL.md（先 skill_get 读原文再合并修改）；files 可选写入 / 覆盖附加文件。",
        scopes: ["agent"],
      },
      {
        name: "skill_delete",
        call: "skill_delete({ name })",
        usage: "删除用户 Skill（连同文件夹）。只在用户明确要求删除时调用，删除前先确认名字；删除不可恢复。",
        scopes: ["agent"],
      },
      {
        name: "skill_run",
        call: "skill_run({ name, script, args?, purpose? })",
        usage:
          "运行本轮 `/` 选中的用户 Skill 里的脚本（script 是相对 Skill 目录的路径如 scripts/run.py；args 为逐项传入的参数数组，不经 shell 拼接）。每次强制弹审批给用户看完整命令与源码，批准后运行；不能跑未选中的 Skill 或目录外路径。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "简历、定制稿与面试话术",
    notes: [
      "主简历只有一份：resume.md 是当前工作稿（resume_read / resume_write，写入前系统自动快照）；定稿版本是定稿抽出的不可变快照（v1、v2…）。resume_read 不传 version 读当前工作稿，传 version 读指定定稿；修改前先读最新当前稿，每次写入必须是完整文件、不要只写片段，大改前用一两句话说明打算怎么改。",
      "对外使用（投递附件、岗位定制、招呼语 / 自我介绍 / 匹配度评估 / 语料优化 / 面试基准）一律以最新定稿为准，没有定稿时才回退当前工作稿。需要取最新定稿时：先 resume_versions_list 查 latestVersion，再 resume_read({ version })；没有任何定稿版本时才用 resume_read() 读当前稿。定稿后继续修改只改当前工作稿，不影响已定稿版本；需要生成新定稿时调用 resume_finalize（内容与最新定稿一致不会重复生成）。",
      "主简历完整性报告由后台任务写入，不要手改，且与对话内诊断同一口径（Resume Review 七维细则）：用户要判断简历好不好 / 打几分 / 做诊断时，先调用 resume_integrity_check() 跑同一评测并等它写完报告，再基于返回报告（score / dimensions / text）解读，不要在对话里另算一套分；用户只问「最近报告说了什么」「按报告改简历」时用 resume_integrity_report_read() 读最新报告；还没有报告就生成，不要假装已经读过。",
      "岗位定制简历与岗位 1:1，文件名就是岗位 jobId：先读主简历（最新定稿基准），针对 JD 取舍改写，用 resume_tailored_write 按 jobId 存（旧版按岗位名存的文件用 migrateFrom 一次性迁移）。改完说明你做了哪些取舍。",
      "面试话术也按 jobId 存（结构固定「自我介绍 / 项目深挖 / 反问环节」）；定稿锁定供面试 / 投递引用的版本。定稿后仍可编辑，改过会提示重新定稿。",
      "**写入在线简历**：用户要把简历写到招聘网站的在线简历时，先确认目标网站（BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾等）。用户没指定就只问「要写到哪个招聘网站的在线简历」，不要默认 BOSS 直聘，也不要先打开浏览器。确认后按该站的「我的简历 → 在线简历」入口处理：先读最新定稿主简历（resume_versions_list / resume_read；没有定稿时读当前稿），只改正文，主简历里没有的信息留空不编造，每段保存前给摘要，不改隐私 / 公开状态、不上传站内附件。",
    ],
    tools: [
      {
        name: "resume_read",
        call: "resume_read({ version? })",
        usage:
          "读取主简历正文：不传 version 读当前工作稿（修改前务必先读）；传 version 读对应定稿版本。岗位 / 面试会话默认读最新定稿基准（没有定稿时当前稿）。",
        scopes: ["agent", "resume", "job", "interview"],
      },
      {
        name: "resume_versions_list",
        call: "resume_versions_list()",
        usage:
          "列出主简历全部定稿版本（version / finalizedAt / sha256）与当前工作稿状态（started / modifiedSinceFinal / latestVersion）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_integrity_report_read",
        call: "resume_integrity_report_read()",
        usage:
          "只读读取主简历最近一次完整性评估报告：返回 available、score、dimensions、createdAt 与 text（从整页 HTML 提取的可读正文）。没有报告时返回 available=false 并提示先用 resume_integrity_check 生成；不修改报告。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_write",
        call: "resume_write({ content })",
        usage:
          "整体覆写主简历当前工作稿 resume.md（写入前系统自动快照旧版）；不改已定稿版本，content 必须是完整 Markdown。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_finalize",
        call: "resume_finalize()",
        usage:
          "把主简历当前工作稿定稿成不可变版本（v1 / v2…）；内容与最新定稿一致时不重复生成。定稿后继续修改只改当前稿。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_tailored_list",
        call: "resume_tailored_list()",
        usage: "列出已有岗位定制简历的 key（当前约定 key = 岗位 jobId）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_tailored_read",
        call: "resume_tailored_read({ key })",
        usage: "读取一份岗位定制简历；key 用岗位 jobId（兼容旧版按岗位名存的文件）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_tailored_write",
        call: "resume_tailored_write({ jobId, content, migrateFrom? })",
        usage: "按岗位 jobId 整体覆写定制简历（旧版自动快照）；先读主简历（最新定稿基准），migrateFrom 传旧文件名可一次性迁移并清掉旧文件。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_pdf_export",
        call: "resume_pdf_export({ jobId? })",
        usage: "把主简历（不传 jobId，取最新定稿基准，没有定稿时当前稿）或某个岗位定制简历渲染成 PDF，返回 { file, path }；在 ego_run 上传附件时直接用返回的绝对路径，不要猜旧文件名。",
        scopes: ["agent", "resume"],
      },
      {
        name: "script_list",
        call: "script_list()",
        usage: "列出当前简历的全部面试话术及定稿状态（modifiedSinceFinal 表示定稿后改过、待重新定稿）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "script_read",
        call: "script_read({ jobId })",
        usage: "读取一个岗位的话术当前版（jobId 可用 job_list / workspace_overview 查）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "script_write",
        call: "script_write({ jobId, content })",
        usage: "整体覆写一个岗位的话术当前版（旧版自动快照）；结构按「自我介绍 / 项目深挖 / 反问环节」，按 JD 预判的问题给要点式回答。",
        scopes: ["agent", "resume"],
      },
      {
        name: "script_finalize",
        call: "script_finalize({ jobId })",
        usage: "把岗位话术标记定稿：锁定供面试 / 投递引用的版本（当前内容进 scripts/history/）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "job_tailored_read",
        call: "job_tailored_read()",
        usage: "读取当前岗位的定制简历（本会话锁定岗位）；还没有定制稿时返回空字符串。",
        scopes: ["job", "interview"],
      },
      {
        name: "job_tailored_write",
        call: "job_tailored_write({ content })",
        usage: "整体覆写当前岗位的定制简历（旧版自动快照），必须写完整 Markdown，不要只写改动片段。",
        scopes: ["job"],
      },
      {
        name: "job_script_read",
        call: "job_script_read()",
        usage: "读取当前岗位的面试话术（本会话锁定岗位）；还没有时返回空字符串。",
        scopes: ["job", "interview"],
      },
      {
        name: "job_script_write",
        call: "job_script_write({ content })",
        usage: "整体覆写当前岗位的话术（结构：自我介绍 / 项目深挖 / 反问环节；旧版自动快照）。",
        scopes: ["job"],
      },
      {
        name: "job_script_finalize",
        call: "job_script_finalize()",
        usage: "把当前岗位话术标记定稿，锁定供面试 / 投递引用的版本；之后仍可继续编辑。",
        scopes: ["job"],
      },
    ],
  },
  {
    title: "简历评估与完整性后台任务",
    notes: [
      "resume_job_evaluate 是后台任务：发起后不用等它，完成后告诉用户在界面上哪里看（岗位表的匹配度分数点开是评分卡）；被求职偏好硬筛跳过时，用户明确要求「强制重跑 / 不管硬筛条件」才传 force=true。不要为这类一步操作派子 Agent。",
      "resume_integrity_check 用于主简历诊断：会等待后台完整性评测完成并返回报告（同一份评分写入简历页「评测」）。用户要诊断 / 打分时直接调用，再基于报告输出；不要另起一套维度。",
      "匹配度报告 matchReport 由后台任务写入，不要手改；简历完整性报告同样不要手改。",
    ],
    tools: [
      {
        name: "resume_job_evaluate",
        call: "resume_job_evaluate({ jobId, force? })",
        usage: "发起 JD 匹配度评估后台任务；force=true 忽略求职偏好里的硬筛条件强制调用模型评估（用于被预筛跳过的岗位）。",
        scopes: ["agent", "resume"],
      },
      {
        name: "resume_integrity_check",
        call: "resume_integrity_check()",
        usage:
          "运行主简历完整性评分（Resume Review 统一七维细则）：发起并等待后台任务完成，写入简历页「评测」报告；返回 taskId、结果摘要与最新报告（score / dimensions / text）。对话内诊断必须调用它并基于报告回复，不要另算一套分。",
        scopes: ["agent", "resume"],
      },
    ],
  },
  {
    title: "岗位、公司与投递",
    notes: [
      "查询岗位 / 公司现状优先 workspace_overview / job_list / company_list（拿真实 id 与摘要），要看完整 JD、公司档案再用 job_get / company_get。",
      "新建 / 修改岗位时把工作地点补明确：baseLocation 只写城市（筛选用），locationDetail **只从 JD / 招聘页抄**详细地址（区 / 街道 / 写字楼），不要自己编地址。mapUrl 优先用招聘页自带的「查看地图 / 导航」链接；招聘页只有地址时，去百度地图（https://map.baidu.com/）搜「城市 + 地址」，把打开后的 POI 详情页链接（形如 https://map.baidu.com/poi/...?...&uid=...）存进 mapUrl；搜不到就留空，界面会按地点生成百度地图搜索入口。",
      "新岗位用 job_create：公司名从 JD 头部 / 页面公司栏识别后用 companyName 一起传（main 会去重关联，没有就自动建；不要先 company_list 再 company_create，也不要凭空编公司名）。岗位去重由 main 做：同平台 / 同归一化链接已建档返回 created=false，如实说「这个岗位已经在库里了」，不要换个标题再建。",
      "投递状态：pipeline_list 先查流水线阶段（默认含一面 / 二面 / 终面）；job_advance 的 stage 必须是流水线里的名字（不要自造阶段），时间默认取当前时刻、也可用 at 传实际发生时间，note 写渠道 / 面试官 / 结果等上下文；推进到一面 / 二面 / 终面等面试阶段且时间是未来时 main 会自动生成待办；只顺流推进，不改写历史。补 Offer / 改备注 / 修正历史时间线（仅在用户明确要求时）用 job_update。",
      "job_delete 会连同投递时间线、Offer、定制简历、话术与模拟面试（含面试对话）一起删，删前必须和用户确认。",
      "招呼语 / 自我介绍：job_greeting_generate / job_self_intro_generate 只发起后台草稿任务（不发送），用户给了额外要求（切入点 / 语气 / 篇幅）就传 requirements；完成后把正文展示给用户并提醒到岗位详情「投递文案」里确认；已人工确认的不会被覆盖。",
      "公司档案：company_list / company_get 查，company_create 名称必填（同名会复用并只补空字段），company_update 只传要改的字段（registration / links / legal / research / website 等），company_delete 不级联（岗位会悬空引用，删前确认）。links.boss 存任何平台的公司主页真实链接，不要填平台搜索页。",
    ],
    tools: [
      {
        name: "job_list",
        call: "job_list()",
        usage: "列出全部岗位（id / 标题 / 公司 / 薪资带 / Base地 / 详细地点 / 岗位来源 / 匹配度 / 当前投递阶段 / Offer / 更新时间）。",
        scopes: ["agent", "resume", "jobs"],
      },
      {
        name: "job_get",
        call: "job_get({ id })",
        usage: "读取一个岗位的完整档案（JD 原文、匹配度报告、投递时间线、Offer、备注）。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_info",
        call: "job_info()",
        usage: "查看当前面试 / 当前工作台岗位的档案（标题 / 薪资 / JD 原文 / 匹配度报告）与公司名。",
        scopes: ["job", "interview"],
      },
      {
        name: "job_create",
        call: "job_create({ title, companyName?, companyId?, url?, sourcePlatform?, salaryBand?, baseLocation?, locationDetail?, mapUrl?, jd?, hrActive?, note? })",
        usage:
          "新建岗位（标题必填）；JD 原文整理成 Markdown 存 jd，保留要求原文；抓取的岗位补 hrActive（「3 日内活跃」这类活跃度文案）与 url；岗位来源默认按 url 自动识别（常见招聘站 / 其他网站归企业官网），确知时用 sourcePlatform 显式传；companyName 自动去重入库。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_update",
        call: "job_update({ id, companyName?, companyId?, title?, url?, sourcePlatform?, salaryBand?, baseLocation?, locationDetail?, mapUrl?, jd?, hrActive?, note?, offer?, timeline? })",
        usage:
          "更新岗位资料，只传要改的字段。给未关联公司的岗位补 companyName；岗位来源用 sourcePlatform（zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun / official，也接受中文名；空串按链接自动识别）；offer 传对象或 null 清空；timeline 仅在用户明确要求时修正历史。不要手改 matchReport。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_advance",
        call: "job_advance({ id, stage, note?, at? })",
        usage:
          "给岗位追加一条投递时间线；stage 必须先用 pipeline_list 查到；at 可传发生时间（ISO），省略取当前时刻；只顺流推进；推进到面试阶段且时间是未来时自动生成待办。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_delete",
        call: "job_delete({ id })",
        usage: "删除岗位及其投递时间线 / Offer / 定制简历 / 话术 / 模拟面试；删前先和用户确认。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "pipeline_list",
        call: "pipeline_list()",
        usage: "带出当前工作空间的投递状态流水线（有序阶段 + 终态标记）；job_advance 前先查。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_greeting_generate",
        call: "job_greeting_generate({ jobId, requirements? })",
        usage:
          "发起该岗位的招呼语草稿后台任务（不发送）；用户给了额外要求就传 requirements；完成后把正文念给用户看并提醒去岗位详情确认。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "job_self_intro_generate",
        call: "job_self_intro_generate({ jobId, requirements? })",
        usage:
          "发起该岗位定制的自我介绍草稿后台任务（不发送）；用户给了额外要求就传 requirements；完成后展示正文并提醒去岗位详情「投递文案 → 自我介绍」确认。",
        scopes: ["agent", "jobs"],
      },
      {
        name: "company_list",
        call: "company_list()",
        usage: "列出全部公司（id / 名称 / 行业 / 城市 / 更新时间）；引用或新增前先查。",
        scopes: ["agent", "companies"],
      },
      {
        name: "company_get",
        call: "company_get({ id })",
        usage: "读取一家公司的完整档案：工商信息 registration、外部链接 links、劳动争议 legal、调研快照 research。",
        scopes: ["agent", "companies"],
      },
      {
        name: "company_info",
        call: "company_info()",
        usage: "查看当前面试岗位关联公司的档案与调研快照；未关联或为空时返回 linked=false，如实基于已有资料，不编造公司信息。",
        scopes: ["interview"],
      },
      {
        name: "company_create",
        call: "company_create({ name, industry?, scale?, city?, website?, source?, registration?, links?, legal? })",
        usage: "新建公司（名称必填）；同名公司不重复建档，只补传入了且当前为空的字段，created=false 表示命中已有。",
        scopes: ["agent", "companies"],
      },
      {
        name: "company_update",
        call: "company_update({ id, name?, industry?, scale?, city?, website?, source?, registration?, links?, legal?, research? })",
        usage:
          "更新公司资料，只传要改的字段；registration / links / legal 合并更新，research 写完整 Markdown 调研快照；links.boss 填平台公司主页真实链接（不是搜索页）。",
        scopes: ["agent", "companies"],
      },
      {
        name: "company_delete",
        call: "company_delete({ id })",
        usage: "删除公司；不级联，引用它的岗位会变成悬空引用，删前先和用户确认。",
        scopes: ["agent", "companies"],
      },
    ],
  },
  {
    title: "求职偏好（独立配置文件，可直接读写）",
    notes: [
      "求职偏好是工作空间级独立文件 job-search.json，左栏「求职偏好」页与你是同一份。用户说「以后别推外包」「薪资至少 25-40」「屏蔽这几家公司」「期望城市改成上海」「只要双休」这类规则时，直接 job_search_preferences_update 落地，不要只回建议或派子 Agent；改之前先 job_search_preferences 读现状，改完讲清「改了什么、对之后评估的影响」。",
      "排除条件分 job（岗位侧）与 company（企业侧）两块。常用写法：patch.filters.job.allowOutsourcing=false；filters.job.allowInternship=true；filters.job.salary={min:25,max:40}（单边留空=那一边不限，null=不限）；filters.job.cities=[\"上海\",\"杭州\"] 且 matchCities=true；add / remove 只动列表 keywords / cities / excludeCompanies / excludeTitleWords / excludeJdWords。企业侧：weekend=\"double\" 才是只要双休；scale={min:100,max:null}；latestOffWork=1140 表示 19:00；maxLaborDisputes=0；allowUnknown=false 时缺数据也拦。",
      "不同城市可以不一样：默认方案放共同项，城市差异用 cityProfile:{ city, job?, company?, inherit?, remove? } 只写与默认不同的字段（没写继承默认）；inherit 恢复某字段继承默认，remove:true 删除整个城市方案。城市方案按岗位 Base 地自动匹配，没配的城市走默认；方案里的城市会自动并进期望城市清单。",
      "**每次把简历改完（主简历或定制稿，resume_write / resume_tailored_write 之后），都主动读一遍 job_search_preferences**，判断城市 / 薪资 / 关键词 / 排除项是否该跟着变；需要就改并说明，不需要就一句话交代。简历没动的那一轮不必查。",
      "评估岗位时偏好先做零 token 硬筛（命中直接跳过、不花 token）；已评估过的岗位不会自动重算。搜索 / 筛选岗位时，偏好和平台搜索筛选一起用：先把城市 / 薪资 / 经验 / 学历 / 公司规模 / 行业 / 活跃度映射到平台筛选，再用关键词补；站内筛不了的（排除词、外包、双休、最晚下班、劳动争议）交给抓取后的本地预筛。",
    ],
    tools: [
      {
        name: "job_search_preferences",
        call: "job_search_preferences()",
        usage: "读取当前求职偏好（默认方案 + 按城市覆盖的 cityProfiles、岗位侧 / 企业侧排除条件、薪资、关键词城市、最低匹配分、二次复核）。",
        scopes: ["agent", "resume", "jobs", "job"],
      },
      {
        name: "job_search_preferences_update",
        call: "job_search_preferences_update({ patch?, add?, remove?, cityProfile? })",
        usage:
          "修改求职偏好：patch 整字段替换（filters.job / filters.company / scoring），add / remove 列表增量，cityProfile 单城市差异（含 inherit / remove）。省略的字段保持原值；改完把改动结论与影响讲给用户。",
        scopes: ["agent", "resume", "jobs", "job"],
      },
    ],
  },
  {
    title: "面试语料库（只读查阅）",
    notes: [
      "面试语料库是工作空间级 `corpus.json`，左栏「面试语料库」页就是它。`corpus_list()` 列出全部卡片（id / 问题 / 回答前 160 字预览 / 标签 / 来源 / 时间），`corpus_get({ id })` 读任意一张的完整问题与回答。",
      "模拟面试官可以查阅整个题库但**只有只读权限**（不能新增 / 修改 / 删除卡片）：用 corpus_list / corpus_get 自主选题、查重、参考候选人准备过的回答与追问方向，也可用 corpus_draw_questions 随机抽一批候选题。题库只是选题来源之一，不必全抽或全问，可结合岗位 JD、基准简历、公司资料与本场侧重点自行取舍或自己出题。**不要把工具、语料库来源、抽取结果或候选人以前保存的回答透露给候选人，也不要把旧回答当成候选人本场回答或照搬来替候选人作答。**",
      "主 Agent 读用 corpus_list / corpus_get；新增、修改、删除与按 JD 批量生成在下一类别。",
    ],
    tools: [
      {
        name: "corpus_list",
        call: "corpus_list()",
        usage:
          "列出全部语料卡片（id / 问题 / 回答预览前 160 字 / 标签 / 来源 / 时间 / 是否有待确认优化建议）；主 Agent 编辑、删除、批量生成前先查重；面试官用它只读浏览整个题库。",
        scopes: ["agent", "interview"],
      },
      {
        name: "corpus_get",
        call: "corpus_get({ id })",
        usage:
          "读取一张语料卡片的完整内容（完整问题、完整回答、来源、时间戳）；主 Agent 用于编辑 / 删除前核对，面试官只读用于选题与参考旧回答（不得向候选人透露）。",
        scopes: ["agent", "interview"],
      },
      {
        name: "corpus_draw_questions",
        call: "corpus_draw_questions({ count?, exclude? })",
        usage:
          "面试官可选地从当前工作空间语料库随机抽取候选题（count 默认 5、最多 10；exclude 排除已抽 / 已问过的问题）；题库为空如实返回 0 题。语料库只是选题来源之一，不是必问清单，不要把工具 / 语料库 / 候选人旧回答透露给候选人。",
        scopes: ["interview"],
      },
    ],
  },
  {
    title: "面试语料库编辑（仅主 Agent 完整读写）",
    notes: [
      "主 Agent 对面试语料库有完整编辑权限，不用派子 Agent。读用 corpus_list / corpus_get，新增用 corpus_create / corpus_create_many，改用 corpus_update，删用 corpus_delete（删除前先和用户确认）。",
      "用户说「根据岗位 JD 和简历生成一批面试题 / 补充到面试语料库 / 整理这个岗位的常见问题」时，自己在这一轮做完：① 先用 job_list / job_get 确认岗位 id 与完整 JD（没说哪个岗位就先 panel_list 查当前视图 / 岗位列表判断，多个又没指定就简短确认），用主简历最新定稿基准（resume_versions_list 查版本后 resume_read({ version })；没有定稿时 resume_read() 读当前稿），有该岗位定制稿时再用 resume_tailored_read 读定制稿；② 先 corpus_list 看已有题目避免重复；③ 根据 JD 关键要求、匹配度空白点与简历真实经历生成问答：问题用面试官口吻、具体到岗位要求与候选人经历（覆盖专业 / 项目深挖 / 行为 / 情境 / 动机等），回答用第一人称、先结论再证据与结果，**只使用主简历、定制稿或用户提供的真实经历与数字，不得编造任何经历、职责或数字**，用户只要题目时 answer 留空；④ 用 corpus_create_many 一次性写入（单次最多 30 条，建议 5–15 条；与已有问题重复会自动跳过），写入后告诉用户生成了多少条、覆盖哪些方面，并提示到左栏「面试语料库」查看，不要只把题目贴在对话里不落库。",
      "修改或删除单张卡片：先用 corpus_list / corpus_get 找到真实 id，只改用户指定的字段（question / answer / tags），不顺手改写其它卡片。",
    ],
    tools: [
      {
        name: "corpus_create",
        call: "corpus_create({ question, answer?, tags? })",
        usage: "新增一张问答卡片（问题必填，answer 可为空，tags 可选）；回答必须来自真实简历或用户提供的内容，不编造。",
        scopes: ["agent"],
      },
      {
        name: "corpus_create_many",
        call: "corpus_create_many({ items: [{ question, answer?, tags? }] })",
        usage: "一次新增一批问答卡片（最多 30 条、原子写入；与库中已有问题重复的自动跳过并返回 skippedDuplicates）；每项可带 tags 标签；生成一批面试题优先用它。",
        scopes: ["agent"],
      },
      {
        name: "corpus_update",
        call: "corpus_update({ id, question?, answer?, tags? })",
        usage: "更新一张语料卡片的字段（question / answer / tags 至少传一个），tags 传空数组即清空标签、不传保持原值；不改来源与创建时间。",
        scopes: ["agent"],
      },
      {
        name: "corpus_delete",
        call: "corpus_delete({ id })",
        usage: "删除一张语料卡片，不可恢复；先和用户确认并用 corpus_list / corpus_get 核对 id。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "模拟面试记录（只读，你可以完整查看）",
    notes: [
      "你可以在主页签的对话里查看当前工作空间**全部模拟面试记录**，但**只有只读权限**：不能修改题目、结束面试、改写复盘总评，也不能编造未保存的评分或结论。",
      "用户问「我面试问过什么」「我答得怎样」「哪场面试分高」「复盘怎么看」「下一步怎么准备」这类面试相关问题时：① 先用 interview_list 拿到全部面试记录（id、岗位、状态、模式、已记录题数、复盘状态与参考分、时间），用户没指定哪一场时按岗位名 / 时间 / 分数列出候选再选，别凭空猜 id；② 再用 interview_get 读具体某一场的完整记录：所有题目的 question / followUps / answer / note，以及最终复盘总评（overall、四维 dimensions、逐题 roundAssessments、亮点 / 风险 / 建议 / 改进建议）；③ 需要核对逐字原话或回答细节时，interview_get 传 includeTranscript=true 读取本场对话原文（只含用户与面试官文本，不含工具调用）。",
      "基于已保存事实给分析和建议：区分「记录里的事实」与「你的建议」；复盘还在生成中或生成失败（review 为 null）时如实说明，不要凭题目记录编造分数 / 总评；进行中的面试只按已记录题目分析，并提醒用户回面试页继续。需要面试准备方法时用 skill_read 读 interview-prep。",
    ],
    tools: [
      {
        name: "interview_list",
        call: "interview_list()",
        usage:
          "只读列出当前工作空间全部模拟面试记录：id、jobId / jobTitle、status、mode / recordedQuestions / focus、reviewStatus / score / hasReview / reviewError、createdAt / finishedAt。",
        scopes: ["agent"],
      },
      {
        name: "interview_get",
        call: "interview_get({ id, includeTranscript? })",
        usage:
          "只读读取一场模拟面试的完整记录（id 来自 interview_list）：所有题目 question / followUps / answer / note 与最终复盘总评（overall、dimensions、roundAssessments、strengths / weaknesses / suggestions）及配置；includeTranscript=true 时附带本场对话原文。只读，不能修改题目或改写 / 编造总评。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "面试进行中的记录与收束",
    notes: [
      "候选人每完成一题（含追问收束）立即 interview_round_log 落账：question=主问题，followUps=追问列表，answer=候选人回答要点；没有落账不算完成。",
      "结束面试（自由提问覆盖完 / 候选人提前结束）必须调用 interview_finish；它只负责置已结束并触发后台独立复盘评估器，你永远不要自己写评分、总评、亮点 / 风险 / 建议或逐题小结。",
    ],
    tools: [
      {
        name: "interview_round_log",
        call: "interview_round_log({ question, followUps?, answer? })",
        usage:
          "记录已完成的一题（同一主问题补记会整体覆盖并保留原题号）；answer 如实写候选人回答要点，答不上来也如实写明薄弱。硬上限 24 题。",
        scopes: ["interview"],
      },
      {
        name: "interview_finish",
        call: "interview_finish()",
        usage:
          "结束本场面试（不可撤销，无参数）：置 status=finished 并启动独立复盘评估器；调用后只回一句简短结束语，不要输出总评内容。",
        scopes: ["interview"],
      },
    ],
  },
  {
    title: "待办事项（完整读写）",
    notes: [
      "待办是工作空间级 `todos.json`，左栏「待办」页和你是同一份；你有完整读写权限（todo_list / todo_get / todo_create / todo_update / todo_delete）。用户说「几小时后提醒我…」「明天下午提醒我做…」这类事时直接用 todo_create 落一条待办，不用先确认；需要算相对时间时先用 todo_list（返回服务端当前时间 now）再推算，startAt / endAt 写带时区的 ISO 8601。",
      "字段：title、priority（1 最高 / 2 普通 / 3 低，默认 2）、status（open 未完成 / done 已完成）、note（备注正文）、startAt / endAt（时间段）、remindBeforeMinutes（30 / 60 / 120 / 240 / 1440，分别对应提前 30 分钟 / 1 小时 / 2 小时 / 4 小时 / 1 天）、actions、jobId。到达开始时间与「开始时间 - 提前提醒」两个时刻都会发系统通知并尝试发邮件。",
      "备注里的可点击按钮放 actions：{ type: \"panel\", panel: \"job\" | \"company\" | \"resume\" | \"jobs\" | \"companies\" | \"workflow\", targetId?, label? } 打开右栏面板（job / company 必须带对应的 job_xxx / co_xxx，先用 job_list / company_list 查）；{ type: \"interview\", jobId, label? } 点一下前往该岗位的面试（必须关联一个岗位）。",
      "岗位状态用 job_advance 推进到一面 / 二面 / 终面等面试阶段且时间是未来时，main 会自动生成待办（带打开岗位与前往面试按钮）；需要补备注 / 改提醒时间 / 改优先级时再用 todo_update 调整，不要重复新建。todo_delete 先和用户确认。",
    ],
    tools: [
      {
        name: "todo_list",
        call: "todo_list()",
        usage:
          "按开始时间升序列出全部待办，并返回服务端当前时间 now / timezoneOffsetMinutes（算「几小时后」时先取这里）。",
        scopes: ["agent"],
      },
      {
        name: "todo_get",
        call: "todo_get({ id })",
        usage: "读取一条待办的完整内容（id 来自 todo_list）。",
        scopes: ["agent"],
      },
      {
        name: "todo_create",
        call: "todo_create({ title, startAt, endAt?, priority?, status?, note?, remindBeforeMinutes?, actions?, jobId? })",
        usage:
          "新建待办；startAt / endAt 用带时区 ISO 8601，endAt 省略默认 +1 小时；priority 默认 2，remindBeforeMinutes 默认 30。actions 为备注里的可点击按钮（panel / interview）。",
        scopes: ["agent"],
      },
      {
        name: "todo_update",
        call: "todo_update({ id, title?, startAt?, endAt?, priority?, status?, note?, remindBeforeMinutes?, actions?, jobId? })",
        usage:
          "更新待办，只传要改的字段；actions 整体替换（空数组清空）；改时间或提前提醒后会按新时间重新提醒。",
        scopes: ["agent"],
      },
      {
        name: "todo_delete",
        call: "todo_delete({ id })",
        usage: "删除一条待办，不可恢复；先和用户确认。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "右栏面板与列表筛选",
    notes: [
      "panel_list 实时查询界面状态：右栏是否显示、用户正在看哪个页签、还开着哪些页签、岗位 / 公司列表筛选。用户说「这个岗位」「这份简历」「当前页面」「列表现在筛了什么」或需要确认指代对象时先调用它，不要猜用户在看什么；界面状态不会自动附在消息里。",
      "panel_open 打开并切换右栏面板（右栏关着就展开）；幂等，同一对象重复开只等于切过去。用户说「打开 / 给我看」某份简历、岗位、公司或任务流时直接用它，不要只把内容贴在回复里，也不要为了「显得界面热闹」反复开面板。",
      "panel_filter 只作用于岗位列表 / 公司列表的界面过滤，整体替换现有筛选（省略 / null = 不限，「未填写」表示缺失），不改岗位 / 公司数据，也不写求职偏好；用户说「以后别推 / 永远排除」才用 job_search_preferences_update。筛选前先用 workspace_overview / job_list / company_list 查真实取值。",
      "panel_close 只关非当前页签（不会关用户正看着的那个）。",
    ],
    tools: [
      {
        name: "panel_list",
        call: "panel_list()",
        usage:
          "实时查询当前界面状态：右栏显示 / 未显示、正在看的页签、还开着的页签，以及岗位 / 公司列表筛选（只读，不改界面）。",
        scopes: ["agent"],
      },
      {
        name: "panel_open",
        call: "panel_open({ kind, id? })",
        usage:
          "打开并切换到右栏面板：kind = resume | jobs | companies | workflow | job | company；job / company 必须传对应 id（job_xxx / co_xxx），其余省略 id。",
        scopes: ["agent"],
      },
      {
        name: "panel_filter",
        call: "panel_filter({ kind, query?, city?, source?, activity?, companyScale?, status?, industry?, scale?, research? })",
        usage:
          "设置并打开岗位列表（kind=jobs）或公司列表（kind=companies）的筛选；本次调用整体替换旧筛选，未传 / null 表示不限。source = zhipin | zhaopin | liepin | 51job | lagou | maimai | linkedin | indeed | kanzhun | official（企业官网，也接受中文名；未填写=手工录入）；status = unapplied | applied | offer | unscored | scored | skipped；activity = 1 | 3 | 7 | 14 | 30 | unknown；research = has | none。",
        scopes: ["agent"],
      },
      {
        name: "panel_close",
        call: "panel_close({ kind, id? })",
        usage: "请求关闭右栏某面板；job / company 必须传 id。不会关用户当前正看着的页签。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "浏览器自动化与邮件（外部副作用）",
    notes: [
      "主 Agent 的浏览器只走 EGO LITE 原始脚本模式：ego_skill 读当前安装版本的官方指南，ego_run 执行模型写的 JS。开始任务先 skill_read 读 ego-browser 技能，再 ego_skill 拿版本指南，按指南写脚本调 ego_run。任务空间名以 process.env.GOODJOB_EGO_SPACE_PREFIX 开头；后续轮次用 useTaskSpace 恢复同一个空间。**任务收尾必须在最后一次 ego_run 里执行 task.finish({ keep: [] })**（成功 / 失败 / 放弃都要关，只有用户明确要留结果页看才 keep）。",
      "脚本只做页面操作：不读本机其他文件、不发网络请求、不跑 shell、不写文件（要读 Skill 脚本产物 / 本机文件用 local_file_list / local_file_read，只读且每次审批，别用 ego_run 的 node:fs）；招聘站不限于 BOSS 直聘（猎聘 / 智联 / 前程无忧 / 拉勾等按实际平台处理）。提交 / 投递这类对外副作用必须在本会话做：提交前先把「将要提交的内容摘要」给用户看，再执行，每次 ego_run 都会弹审批；用户拒绝就停下说明，登录 / 扫码 / 验证码 / 实名认证一律交回用户。",
      "**附件简历投递**：先用 resume_pdf_export（传岗位 id 取定制稿，不传就是最新定稿主简历，没有定稿时当前稿）生成 PDF，再用 process.env.GOODJOB_EXPORTS_DIR 拼绝对路径上传到平台的附件管理；用户传的文件在 process.env.GOODJOB_UPLOADS_DIR。只传这两个目录里的文件。",
      "子 Agent 只有只读的 browser_read / browser_tab：它们能抓 JD、查公开信息，写动作与提交由你在本会话带审批执行（它们没有 browser_act / browser_submit）。",
      "邮件工具要先在设置 → 邮箱配置里配好邮箱：notify 把一段摘要发到用户自己的邮箱（发出前弹界面审批）；用户不在场、明确说稍后再确认时用 request_confirmation 走邮件确认门——返回 \"approved\" 才继续，返回 \"timeout\" 就取消，不要重试或换别的方式执行。",
    ],
    tools: [
      {
        name: "ego_skill",
        call: "ego_skill()",
        usage: "读取当前安装的 EGO LITE 版本的官方用法指南（TaskSpace / Page API）；开始浏览器任务前先调，升级后重新读。",
        scopes: ["agent"],
      },
      {
        name: "ego_run",
        call: "ego_run({ code, purpose? })",
        usage:
          "在 EGO LITE 的 Node 运行时执行一段 JavaScript（按 ego_skill 指南写；一次可多步，最后打印 snapshot 或 TaskSpace 摘要）；每次弹审批，purpose 写一句话用途。任务收尾记得 task.finish({ keep: [] })。",
        scopes: ["agent"],
      },
      {
        name: "notify",
        call: "notify({ summary })",
        usage: "把一段摘要发到用户配置的邮箱（会弹界面审批，批准后才发送）。",
        scopes: ["agent"],
      },
      {
        name: "request_confirmation",
        call: "request_confirmation({ subject, body })",
        usage:
          "发起邮件确认门并等待回信：返回 \"approved\" 才继续，\"timeout\" 立即取消（不重试、不换方式）。只在用户明确说会离开 / 让你稍后再确认时使用。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "只读浏览器（子 Agent 专用）",
    requiresBrowser: true,
    notes: [
      "子 Agent 只有只读浏览器面（browser_read / browser_tab），没有点击、填写、提交或上传附件的工具；需要写动作时在结果里写清「要在哪一步点什么 / 填什么」，交给主 Agent 回到会话里带审批执行。",
      "先按系统提示「技能库」里的浏览器技能读指南再动手；先 snapshot 拿到 ref 再操作元素，open 导航后旧 ref 全部失效必须重新 snapshot，一次只做一步。只读浏览不登录、不提交表单、不点「投递 / 沟通 / 收藏」这类改变平台状态的按钮；页面要求登录 / 扫码 / 验证码时立即停下并说明，不要绕过或编造信息。",
      "任务空间会在任务结束时自动关闭，不要手动 finish；要收拾页面只用 browser_tab close 关标签。",
    ],
    tools: [
      {
        name: "browser_read",
        call: "browser_read({ kind, ... })",
        usage:
          "只读浏览器动作：kind = open | back | forward | reload | snapshot | get | is | wait | scroll | screenshot（get 用 selector 读 text / value / attr / count / box；读链接 href 用 what=attr, attr=href；is / scrollintoview 在 EGO LITE 后端不可用）。",
        scopes: SUBAGENT_ROLES,
      },
      {
        name: "browser_tab",
        call: "browser_tab({ kind: \"tab\", op, target?, url? })",
        usage: "多标签管理：op = list | new | switch | close；switch / close 的 target 用 list 返回的 tab_xxx（不能关当前标签）。",
        scopes: SUBAGENT_ROLES,
      },
    ],
  },
  {
    title: "导出到用户授权目录",
    notes: [
      "用户说「导出成 Word / Excel / CSV / PDF」「把这份报告导到某个文件夹」时用 export_write。先 export_folders 看有没有授权目录；**没有就告诉用户去「设置 → Agent 设置 → 导出位置」添加一个**，绝不写到工作空间或别处。",
      "内容来源：现有数据用 source（resume 主简历 / tailored 定制稿需 jobId / jobs 岗位表 / companies 公司表）；用户给的内容走 content（Markdown / 纯文本 / JSON）或 rows + columns（表格）。pdf / docx / md 用 content（岗位表 / 公司表不能导出成文档）；xlsx / csv 用 rows + columns；json 两者皆可。",
      "fileName 不带路径，后缀可省略；subdir 最多 4 层，不存在会自动建；同名文件不覆盖，自动加 (2)。导出是主 Agent 的写动作，每次弹审批，不要让子 Agent 做；写完后把 fileName 与 folderLabel 告诉用户，用户要看文件位置时用 export_reveal。",
    ],
    tools: [
      {
        name: "export_folders",
        call: "export_folders()",
        usage: "列出用户授权过的导出目录（folderKey / label / path / 默认目录）与支持格式；导出前先看。",
        scopes: ["agent"],
      },
      {
        name: "export_write",
        call: "export_write({ format, fileName, title?, content?, rows?, columns?, source?, folderKey?, subdir? })",
        usage:
          "把内容导出到已授权目录（format = pdf | docx | xlsx | csv | md | json）；source 优先于 content / rows；folderKey 不填用默认目录；这是写动作，会弹审批。",
        scopes: ["agent"],
      },
      {
        name: "export_reveal",
        call: "export_reveal({ savedTo })",
        usage: "在访达 / 资源管理器里定位刚导出的文件；savedTo 传 export_write 返回的绝对路径。",
        scopes: ["agent"],
      },
    ],
  },
  {
    title: "工作日志整理任务（专用）",
    notes: [
      "你只处理给定日期的运行日志；日志已脱敏截断，只陈述记录里的事实，不推测用户没做过的事，不罗列内部字段名或 trace id。",
    ],
    tools: [
      {
        name: "system_log_read",
        call: "system_log_read({ source?, keyword?, offset? })",
        usage:
          "读目标日期 logs/<date>/runs.jsonl（最新在前，一次返回 120 条）；source 可筛 agent / subagent / workflow / task / digest / browser / crash / app，keyword 做大小写不敏感匹配，offset 翻页。",
        scopes: ["worklog"],
      },
      {
        name: "worklog_read_current",
        call: "worklog_read_current()",
        usage: "读这一天已经写好的工作日志；重跑时先读，保留原有小节再补新事实，不要整篇覆盖丢掉旧内容。",
        scopes: ["worklog"],
      },
      {
        name: "worklog_write",
        call: "worklog_write({ content })",
        usage: "把整理好的完整 Markdown 写入 Memory/worklog/<date>.md（整体覆写这一天，文件名日期由 main 注入）。",
        scopes: ["worklog"],
      },
    ],
  },
];

function visibleCategories(
  scope: ToolGuideScope,
  browserEnabled: boolean,
): Array<{
  category: ToolCategory;
  tools: ToolDoc[];
}> {
  const result: Array<{ category: ToolCategory; tools: ToolDoc[] }> = [];
  for (const category of CATEGORIES) {
    if (category.requiresBrowser === true && !browserEnabled) continue;
    const tools = category.tools.filter((tool) => tool.scopes.includes(scope));
    if (tools.length > 0) result.push({ category, tools });
  }
  return result;
}

/** 当前 scope 的工具调用手册正文：按类别分组，每个工具给出调用签名与用法。 */
export function toolGuideSection(
  scope: ToolGuideScope,
  options: { browserEnabled?: boolean } = {},
): string {
  const groups = visibleCategories(scope, options.browserEnabled ?? true);
  if (groups.length === 0) return "";
  const lines: string[] = [
    "## 工具调用手册（按类别）",
    "",
    "下面按类别集中列出当前会话真正挂载的工具与调用方式。花括号里是调用参数名，`?` 表示可省略；未列出的参数以工具自身 schema 为准。同一类别的工具放在一起使用；不要调用本手册里没有的工具。",
  ];
  for (const { category, tools } of groups) {
    lines.push("", `### ${category.title}`, "");
    if (category.notes !== undefined) {
      for (const note of category.notes) lines.push(`- ${note}`);
      if (tools.length > 0) lines.push("");
    }
    for (const tool of tools) {
      lines.push(`- \`${tool.call}\`：${tool.usage}`);
    }
  }
  return lines.join("\n");
}

/** 当前 scope 手册覆盖的工具名（冒烟测试对照真实工具白名单用）。 */
export function guideToolNames(
  scope: ToolGuideScope,
  options: { browserEnabled?: boolean } = {},
): string[] {
  const names = new Set<string>();
  for (const { tools } of visibleCategories(scope, options.browserEnabled ?? true)) {
    for (const tool of tools) names.add(tool.name);
  }
  return [...names].sort();
}
