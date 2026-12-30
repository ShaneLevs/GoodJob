import fs from "node:fs";
import path from "node:path";

import { app } from "electron";

/**
 * 一个工作空间 = 一个文件夹，配置和该工作空间的全部数据都放在里面。
 * 同一个软件因此可以并存多份工作空间（不同的人、或同一个人不同时期的简历）。
 *
 * ```
 * ~/.goodjob/                 0700
 *   workspaces.json           0600  工作空间索引：id / name / createdAt / currentId
 *   preferences.json          0600  基础设置：界面主题、字号、简历主题、自动检查更新、
 *                                   新手引导完成标记
 *   models.json               0600  Agent 设置：模型供应商 + 模型（含 safeStorage 密文）
 *   voice.json                0600  Agent 设置：语音模型 TTS / ASR（阿里云百炼，含密文）
 *   notifications.json        0600  Agent 设置：通知 SMTP / IMAP 账户（通知与确认邮件）
 *   map.json                  0600  基础设置：高德 Web 服务 Key（safeStorage 密文，地图 / 通勤用）
 *   agent-browser.json        0600  Agent 设置：浏览器自动化开关 + 提交限速参数
 *   browser-playbooks.md      0600  Agent 设置：投递平台适配指令模板（用户可编辑）
 *   exports.json              0600  Agent 设置：用户授权的导出目录（Agent 只能往这里写）
 *   cache/                    0700  根级可再生缓存（models-dev.json 模型库、
 *                                   favicons/ 站点图标：链接前的小图标，按站点一个文件）
 *   workspaces/               0700
 *     <workspaceId>/          0700  目录名一律用 ID，人类可读的名字只在索引里
 *       ui.json               0600  右栏页签 / 宽度 / 开合（谁在看什么）
 *       resume-pdf.json       0600  简历 PDF 导出排版（字号 / 行高 / 段间距 / 字体 /
 *                                   页边距 / 纸张），跟着工作空间走
 *       activity.json         0600  最近 35 天有改动的日期（工作日志只在有改动时生成）
 *       usage.json            0600  Token 用量统计：按本地日期 + 模型累加 input / output / cache / requests
 *       conversations/        0700  滚动会话（一条对话一个 <key>.json + threads.json 索引）
 *       resumes/              0700  唯一主简历：当前工作稿 resume.md + history 快照 + versions/
 *                                   定稿版本 + tailored/scripts/reports/upload；旧版多余主简历
 *                                   文件夹启动时收敛为当前一份（其余保留不展示）
 *       companies/            0700  公司档案：一个公司一个 <id>.json（含调研快照）
 *       jobs/                 0700  岗位档案：一个岗位一个 <id>.json（含投递状态时间线 /
 *                                   Offer / 备注）
 *       pipeline.json         0600  投递状态流水线定义（工作空间级：有序阶段 + 终态）
 *       job-search.json       0600  求职偏好（工作空间级：预筛条件与评分开关）
 *       commute.json          0600  通勤偏好（工作空间级：当前居住地 + 多个保存的居住地址 + 坐标 + 交通方式）
 *       corpus.json           0600  面试语料库（工作空间级）：问答卡片 + importedInterviews 整理记录
 *       todos.json            0600  待办事项（工作空间级）：事项 / 优先级 / 状态 / 备注与动作按钮 /
 *                                   时间段 / 提前提醒 + 已发送提醒标记
 *       interviews/           0700  模拟面试：一场面试一个 <id>.json（逐轮问答
 *                                   本体在 conversations/ 的 interview:<id> 会话里）
 *       workflows/            0700  Agent 工作流快照：一条对话一个
 *                                   <encodeURIComponent(key)>.json
 *       skills/               0700  用户 Skill 库：一个 Skill 一个 <name>/ 文件夹
 *                                   （SKILL.md + 可选 references / scripts 等文件）；主对话里输入 /
 *                                   选中后 Agent 才在当轮用 skill_read 读取，脚本用 skill_run 执行（每次审批）
 *       uploads/              0700  上传根：按对话分割成 <对话 key>/ 子目录，互不可见
 *       Memory/               0700  记忆目录：主 Agent 与所有子 Agent 共用这一份
 *         Memory.md           0600  长期记忆，每次会话自动注入 instructions；只在用户
 *                                    明确要求「记住」时才写
 *         worklog/            0700  每日工作日志，一天一份 <YYYY-MM-DD>.md；后台任务
 *                                    自动生成，Agent 按需用工具查
 *       cache/                0700  可再生数据
 *       logs/                 0700  诊断日志
 * ```
 *
 * 上传按对话隔离：每个对话 key 一个 `uploads/<encodeURIComponent(key)>/` 子目录（主 Agent、
 * 子 agent 读发起对话的目录、面试读 `interview:<id>` 自己的目录），旧版平铺在根下的文件
 * 启动时按消息引用迁进各自目录。简历正文里仍然写 `upload/<文件名>`，
 * `ResumeStore.readPhotoDataUrl` 依次看 `resumes/<id>/upload/`、工作空间 `uploads/` 根
 * 与各对话子目录。
 *
 * 明文密钥永远不会落盘：`models.json` / `voice.json` 只存 `safeStorage` 生成的密文。
 *
 * 设置全在根目录、所有工作空间共用一份：基础设置（外观 / 简历主题）与 Agent 设置
 * （模型 / 语音 / 通知 / 浏览器）都不跟着工作空间走；切换只换活动会话，不换设置。
 */
export interface RootPaths {
  root: string;
  workspaces: string;
  index: string;
  /** 基础设置（外观 / 简历主题 / 自动检查更新 / 新手引导完成标记），不跟工作空间走。 */
  preferences: string;
  /** Agent 设置：模型供应商 + 模型（含 safeStorage 密文）。 */
  models: string;
  /** Agent 设置：语音模型 TTS / ASR（阿里云百炼，含 safeStorage 密文）。 */
  voice: string;
  /** Agent 设置：通知账户（通知与确认邮件，密码 safeStorage 密文）。 */
  notifications: string;
  /** 基础设置：高德 Web 服务 Key（`map.json`，safeStorage 密文），地图与通勤共用。 */
  mapSettings: string;
  /** Agent 设置：浏览器自动化开关 + 限速参数 + 单站提交记账。 */
  agentBrowser: string;
  /** Agent 设置：投递平台适配指令模板（用户可编辑，Agent 投递前读进指令）。 */
  browserPlaybooks: string;
  /** Agent 设置：用户授权的导出目录（`exports.json`，0600）；模型只能往这些根目录里写。 */
  exportsConfig: string;
  /** 根级缓存目录（可再生的数据，不跟工作空间走）。 */
  cache: string;
  /** models.dev 模型库缓存（`cache/models-dev.json`），设置页自动填模型信息用。 */
  modelCatalog: string;
  /** 站点图标缓存（`cache/favicons/`），链接前的 favicon，按站点一个文件。 */
  favicons: string;
  /** 运行日志根目录（`<root>/logs`）：按天分目录，只保留最近 7 天。 */
  logs: string;
}

export interface WorkspacePaths {
  id: string;
  dir: string;
  /** 右栏页签 / 宽度 / 开合（`ui.json`，0600）：谁在看什么，跟着工作空间走。 */
  ui: string;
  /** 简历 PDF 导出排版（`resume-pdf.json`，0600）：跟着工作空间走，Agent 导出共用。 */
  resumePdf: string;
  /** 有改动的本地日期（`activity.json`，0600）：工作日志调度的门槛。 */
  activity: string;
  /** Token 用量统计（`usage.json`，0600）：按日期 + 模型记账，跟工作空间走。 */
  usage: string;
  /** 滚动会话：一个对话一个 `<key>.json`；同目录还有 `<key>.inbox.json`（子任务回执）。 */
  conversations: string;
  /** 唯一主简历：当前工作稿 + history 快照 + versions 定稿版本 + tailored/scripts/reports/upload。 */
  resumes: string;
  /** 公司档案集合：一个公司一个 `<id>.json`（stores/domain）。 */
  companies: string;
  /** 岗位档案集合：一个岗位一个 `<id>.json`（stores/domain）。 */
  jobs: string;
  /** 投递状态流水线（工作空间级，stores/domain/pipeline）。 */
  pipeline: string;
  /** 求职偏好（工作空间级，stores/job-search）：预筛条件与评分开关。 */
  jobSearch: string;
  /** 通勤偏好（工作空间级，stores/commute）：多个保存的居住地址 + 坐标 + 当前居住地 + 常用交通方式。 */
  commute: string;
  /** 模拟面试记录集合：一场面试一个 `<id>.json`（stores/domain/interviews）。 */
  interviews: string;
  /** 面试语料库（工作空间级 `corpus.json`）：问答卡片与 importedInterviews。 */
  corpus: string;
  /** 待办事项（工作空间级 `todos.json`）：完整 CRUD + 定时提醒已发送标记。 */
  todos: string;
  /** GoodJob 工作流快照：一个 GoodJob 对话一个 `<encodeURIComponent(key)>.json`（agent/workflow）。 */
  workflows: string;
  /** 工作空间级用户 Skill 库：一个 Skill 一个 `<name>/SKILL.md`（可带 references 等文本文件）。 */
  skills: string;
  /** 上传根：按对话分割成 `<对话 key>/` 子目录（脚本 / 缩略图 / 工具都按对话取）。 */
  uploads: string;
  /** 记忆目录（Memory/）：主 Agent 与所有子 Agent 共用一份。 */
  memoryDir: string;
  /** 长期记忆正文（Memory/Memory.md），每次会话自动注入 instructions。 */
  memory: string;
  /** 每日工作日志目录（Memory/worklog/<YYYY-MM-DD>.md），由后台任务生成、按需查。 */
  worklog: string;
  cache: string;
  logs: string;
}

export function createRootPaths(): RootPaths {
  // GOODJOB_DATA_DIR lets a test instance keep its data out of the real ~/.goodjob.
  const override = process.env.GOODJOB_DATA_DIR;
  const root =
    override !== undefined && override.trim() !== ""
      ? path.resolve(override)
      : path.join(app.getPath("home"), ".goodjob");

  ensureDir(root);
  const paths = rootPaths(root);
  ensureDir(paths.workspaces);
  ensureDir(paths.cache);
  ensureDir(paths.favicons);
  ensureDir(paths.logs);
  return paths;
}

/** 根目录里的路径表（不碰 Electron app / 不做 mkdir）：冒烟脚本可直指明临时目录。 */
export function rootPaths(root: string): RootPaths {
  return {
    root,
    workspaces: path.join(root, "workspaces"),
    index: path.join(root, "workspaces.json"),
    preferences: path.join(root, "preferences.json"),
    models: path.join(root, "models.json"),
    voice: path.join(root, "voice.json"),
    notifications: path.join(root, "notifications.json"),
    mapSettings: path.join(root, "map.json"),
    agentBrowser: path.join(root, "agent-browser.json"),
    browserPlaybooks: path.join(root, "browser-playbooks.md"),
    exportsConfig: path.join(root, "exports.json"),
    cache: path.join(root, "cache"),
    modelCatalog: path.join(root, "cache", "models-dev.json"),
    favicons: path.join(root, "cache", "favicons"),
    logs: path.join(root, "logs"),
  };
}

export function workspacePaths(root: string, id: string): WorkspacePaths {
  const dir = path.join(root, "workspaces", id);
  return {
    id,
    dir,
    ui: path.join(dir, "ui.json"),
    resumePdf: path.join(dir, "resume-pdf.json"),
    activity: path.join(dir, "activity.json"),
    usage: path.join(dir, "usage.json"),
    conversations: path.join(dir, "conversations"),
    resumes: path.join(dir, "resumes"),
    companies: path.join(dir, "companies"),
    jobs: path.join(dir, "jobs"),
    pipeline: path.join(dir, "pipeline.json"),
    jobSearch: path.join(dir, "job-search.json"),
    commute: path.join(dir, "commute.json"),
    interviews: path.join(dir, "interviews"),
    corpus: path.join(dir, "corpus.json"),
    todos: path.join(dir, "todos.json"),
    workflows: path.join(dir, "workflows"),
    skills: path.join(dir, "skills"),
    uploads: path.join(dir, "uploads"),
    memoryDir: path.join(dir, "Memory"),
    memory: path.join(dir, "Memory", "Memory.md"),
    worklog: path.join(dir, "Memory", "worklog"),
    cache: path.join(dir, "cache"),
    logs: path.join(dir, "logs"),
  };
}

/** 建好工作空间骨架目录（已存在则什么也不做）。 */
export function ensureWorkspaceDirs(paths: WorkspacePaths): void {
  ensureDir(paths.dir);
  ensureDir(paths.conversations);
  ensureDir(paths.resumes);
  ensureDir(paths.companies);
  ensureDir(paths.jobs);
  ensureDir(paths.interviews);
  ensureDir(paths.workflows);
  ensureDir(paths.skills);
  ensureDir(paths.uploads);
  ensureDir(paths.memoryDir);
  ensureDir(paths.worklog);
  ensureDir(paths.cache);
  ensureDir(paths.logs);
}

/** Creates a directory that only the current user can read or write. */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

/** Writes JSON with owner-only permissions (never world-readable). */
export function writeJsonFile(file: string, value: unknown): void {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(file, serialized, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
