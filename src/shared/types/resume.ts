import type { JobMatchDimension } from "./domain";

/** 一份主简历 = resumes/ 下唯一的文件夹；这里是索引里的元数据。 */
export interface ResumeMeta {
  id: string;
  /** 显示名默认跟随正文顶部信息表里的姓名；取不到时回退「我的简历」。 */
  name: string;
  createdAt: string;
}

/** 一次「定稿」抽出的不可变快照（resumes/<id>/versions/vN.md）。 */
export interface ResumeVersionMeta {
  /** 从 1 递增的定稿序号。 */
  version: number;
  finalizedAt: string;
  /** 定稿正文的 sha256，用来判断当前稿在定稿后有没有再改过。 */
  sha256: string;
}

export interface ResumeListState {
  items: ResumeMeta[];
  currentId: string | null;
  /**
   * 当前主简历是否已经有真实内容（正文不再是新建时的空白骨架）。
   * 新建工作空间会自动生成一份 starter，所以不能只看 items.length；新手引导的
   * 「上传第一份简历」与设置里的进度都用这个字段。
   */
  started: boolean;
  /** 全部定稿版本，按版本号从旧到新。 */
  versions: ResumeVersionMeta[];
  /** 最新定稿之后当前工作稿是否又被改过（从未定稿时也是 false）。 */
  modifiedSinceFinal: boolean;
}

/** 定稿操作的回执：是否真的生成了新版本（内容与最新定稿一致时不重复生成）。 */
export interface ResumeFinalizeResult {
  state: ResumeListState;
  created: boolean;
  version: ResumeVersionMeta | null;
}

/** 编辑器当前打开的文件：当前主简历 / 最新定稿基准 / 某个定稿版本 / 某份岗位定制稿。 */
export type ResumeDocTarget =
  | { kind: "main" }
  | { kind: "baseline" }
  | { kind: "finalized"; version: number }
  | { kind: "tailored"; name: string };

export interface ResumeDoc {
  resumeId: string;
  /** 简历名称（索引里的人类可读名字，默认是姓名）。 */
  name: string;
  target: ResumeDocTarget;
  content: string;
}

export interface TailoredDoc {
  /** 文件名（不含扩展名，slug）。 */
  name: string;
  updatedAt: string | null;
}

/** 用户或 Agent 写入简历文件后广播；编辑器据此热更新，或（有未保存修改时）提示冲突。 */
export interface ResumeFileEvent {
  resumeId: string;
  /** 变更的文件类型：主简历 / 岗位定制稿 / 岗位话术（含定稿 sidecar）。 */
  kind: "main" | "tailored" | "script";
  /** "main"、定制稿文件名（不含扩展名）或话术的岗位 id。 */
  file: string;
}

/** 话术当前版（scripts/<jobId>.md）+ 定稿 sidecar 汇总出的列表项。 */
export interface ScriptDoc {
  /** 岗位 id（文件名即 key，与岗位 1:1）。 */
  jobId: string;
  updatedAt: string | null;
  /** 是否存在定稿。 */
  final: boolean;
  finalizedAt: string | null;
  /** 定稿后又编辑过（内容指纹 != 定稿指纹），提示「待重新定稿」。 */
  modifiedSinceFinal: boolean;
}

/** 主简历完整性报告（resumes/<id>/reports/<ts>-integrity.json）。 */
export interface IntegrityReport {
  /** 文件名（不含路径），按时间排序的键。 */
  file: string;
  score: number;
  /** 新版：模型生成的完整 HTML 报告；旧版报告没有这个字段。 */
  html?: string;
  /** 旧版结构化报告字段（兼容历史文件；新版只写 HTML）。 */
  dimensions?: JobMatchDimension[];
  conclusion?: string;
  createdAt: string;
}
