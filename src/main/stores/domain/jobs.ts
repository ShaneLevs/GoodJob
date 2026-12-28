import type {
  Job,
  JobCreateResult,
  JobMatchFallback,
  JobMatchReport,
  JobMatchTrace,
  JobPatch,
  JobTimelineEntry,
  OfferInfo,
} from "@shared/types";

import { jobSourceLabel, normalizeJobSource } from "@shared/job-source";

import type { WorkspacePaths } from "../../workspace/paths";
import { greetingOpener } from "../../services/scoring/greeting";
import { isRecord, JsonCollectionStore, newId, nullableStr, nowIso, str } from "../json-collection";
import { CompaniesStore } from "./companies";
import { deriveSource, jobIdentity, normalizeJobUrl } from "./job-identity";
import { PipelineStore } from "./pipeline";

/* ————————————————————————— 岗位 + 投递 ————————————————————————— */

/**
 * 岗位档案（`jobs/<id>.json`）：JD、匹配度与投递过程（状态时间线 / Offer / 备注）
 * 同一条记录。companyId 只在变化时校验；匹配度报告由后台任务（tasks.ts）经
 * setMatchReport 写入，不走通用 patch。
 *
 * 判重（P6-B）：内存里一张「身份 → jobId」索引，身份 = 平台+平台内 id 或归一化链接
 * （见 `job-identity.ts`）。`ensure()` 命中就返回原记录；手工录入（无链接）没有身份，
 * 永远不会被合并。
 */
export class JobsStore {
  private readonly store: JsonCollectionStore<Job>;
  /** 身份键 → jobId；一条记录可能同时登记平台键与链接键。 */
  private identityIndex = new Map<string, string>();

  constructor(
    workspace: WorkspacePaths,
    private readonly companies: CompaniesStore,
    private readonly pipeline: PipelineStore,
    onChange?: () => void,
    /** 状态推进成功后的回调：未来时间的面试阶段会由会话自动生成待办提醒。 */
    private readonly onAdvance?: (
      job: Job,
      stage: string,
      occurredAt: string,
      note: string,
    ) => void,
  ) {
    this.store = new JsonCollectionStore(workspace, "jobs", "job_", reviveJob, onChange);
    this.migrateLegacyInterviewStage();
    this.rebuildIndex();
  }

  /** 旧版时间线里的「面试中」在流水线升级为「一面 / 二面 / 终面」后迁到「一面」。 */
  private migrateLegacyInterviewStage(): void {
    const names = this.pipeline.stageNames();
    if (!names.includes("一面") || names.includes("面试中")) return;
    for (const job of this.store.list()) {
      if (!job.timeline.some((entry) => entry.stage === "面试中")) continue;
      const next: Job = {
        ...job,
        timeline: job.timeline.map((entry) =>
          entry.stage === "面试中" ? { ...entry, stage: "一面" } : entry,
        ),
      };
      this.store.put(next);
    }
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.store.useWorkspace(workspace);
    this.rebuildIndex();
  }

  list(): Job[] {
    return this.store.list();
  }

  get(id: string): Job | null {
    return this.store.get(id);
  }

  /**
   * 有同一岗位就返回已有的，没有才新建（对齐 CompaniesStore.ensure 的形状）。
   * Agent 建档与用户手点「新建岗位」都走这里，提示词里的「不要重复建档」只作补充。
   */
  ensure(patch: JobPatch): JobCreateResult {
    const url = (patch.url ?? "").trim();
    const derived = deriveSource(url);
    const source = resolveSource(patch, derived);
    const sourcePlatform = source.sourcePlatform;
    const sourceJobId = source.sourceJobId;

    const keys = identityKeys({ url, sourcePlatform, sourceJobId });
    for (const key of keys) {
      const existingId = this.identityIndex.get(key);
      if (existingId === undefined) continue;
      const existing = this.store.get(existingId);
      if (existing === null) continue; // 索引比数据旧：跳过，重建后自愈。
      return {
        job: existing,
        created: false,
        duplicateOf: duplicateLabel(key, sourcePlatform),
      };
    }

    // 老数据没有新字段时，用链接现算平台与 id（revive 里已经补过，这里再兜一次）。
    return { job: this.create(patch), created: true, duplicateOf: null };
  }

  create(patch: JobPatch): Job {
    const title = (patch.title ?? "").trim();
    if (title === "") throw new Error("岗位名称不能为空。");
    const companyId = this.normalizeRef(patch.companyId, "company_list");
    const url = (patch.url ?? "").trim();
    const derived = deriveSource(url);
    const source = resolveSource(patch, derived);
    const now = nowIso();
    const job: Job = {
      id: newId("job_"),
      companyId,
      title,
      jd: patch.jd ?? "",
      url,
      salaryBand: (patch.salaryBand ?? "").trim(),
      baseLocation: (patch.baseLocation ?? "").trim(),
      locationDetail: (patch.locationDetail ?? "").trim(),
      mapUrl: (patch.mapUrl ?? "").trim(),
      sourcePlatform: source.sourcePlatform,
      sourceJobId: source.sourceJobId,
      hrActive: normalizeHrActive(patch.hrActive),
      matchReport: null,
      matchFallback: null,
      prefilterSkip: null,
      greeting: null,
      selfIntro: null,
      timeline: this.normalizeTimeline(patch.timeline ?? [], []),
      offer: normalizeOffer(patch.offer),
      note: patch.note ?? "",
      starred: patch.starred === true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(job);
    this.indexJob(job);
    return job;
  }

  update(id: string, patch: JobPatch): Job {
    const current = this.mustGet(id);
    // 纯收藏切换不算「更新」：不改 updatedAt，否则取消置顶会把岗位顶到「最近更新」最前。
    const starOnly = Object.keys(patch).every((key) => key === "starred");
    const next: Job = { ...current, updatedAt: starOnly ? current.updatedAt : nowIso() };
    if (patch.companyId !== undefined) {
      next.companyId = this.normalizeRef(patch.companyId, "company_list");
    }
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (title === "") throw new Error("岗位名称不能为空。");
      next.title = title;
    }
    if (patch.jd !== undefined) next.jd = patch.jd;
    if (patch.url !== undefined) {
      next.url = patch.url.trim();
      // 链接改了：平台与平台内 id 一律重新推导（旧身份不能留）。
      const derived = deriveSource(next.url);
      next.sourcePlatform = derived.sourcePlatform;
      next.sourceJobId = derived.sourceJobId;
    }
    // 显式传了 sourcePlatform：非空 = 手动指定来源；空串 = 按链接自动识别
    // （没有链接 / 链接识别不了时就是手工录入）。
    if (patch.sourcePlatform !== undefined) {
      const derived = deriveSource(next.url);
      const normalized = normalizeJobSource(patch.sourcePlatform);
      next.sourcePlatform = normalized || derived.sourcePlatform;
      next.sourceJobId = next.sourcePlatform === derived.sourcePlatform ? derived.sourceJobId : "";
    }
    if ((patch.sourceJobId ?? "").trim() !== "") next.sourceJobId = patch.sourceJobId!.trim();
    if (patch.salaryBand !== undefined) next.salaryBand = patch.salaryBand.trim();
    if (patch.baseLocation !== undefined) next.baseLocation = patch.baseLocation.trim();
    if (patch.locationDetail !== undefined) next.locationDetail = patch.locationDetail.trim();
    if (patch.mapUrl !== undefined) next.mapUrl = patch.mapUrl.trim();
    if (patch.hrActive !== undefined) next.hrActive = normalizeHrActive(patch.hrActive);
    if (patch.timeline !== undefined) {
      next.timeline = this.normalizeTimeline(patch.timeline, current.timeline);
    }
    if (patch.offer !== undefined) next.offer = normalizeOffer(patch.offer);
    if (patch.note !== undefined) next.note = patch.note;
    if (patch.starred !== undefined) next.starred = patch.starred;
    this.store.put(next);
    this.indexJob(next);
    return next;
  }

  /** 顺流推进：追加一条时间线（阶段必须来自 pipeline；未指定时间时取当前时刻）。 */
  advance(id: string, stage: string, note = "", at?: string): Job {
    const current = this.mustGet(id);
    const name = stage.trim();
    if (!this.pipeline.stageNames().includes(name)) {
      throw new Error(`阶段「${name}」不在流水线里（可用 pipeline_list 查全部阶段）。`);
    }
    const now = nowIso();
    const requestedAt = at?.trim() ?? "";
    let occurredAt = now;
    if (requestedAt !== "") {
      const parsed = new Date(requestedAt);
      if (Number.isNaN(parsed.getTime())) throw new Error("发生时间格式不正确。");
      occurredAt = parsed.toISOString();
    }
    const next: Job = {
      ...current,
      timeline: [...current.timeline, { stage: name, at: occurredAt, note }],
      updatedAt: now,
    };
    this.store.put(next);
    try {
      this.onAdvance?.(next, name, occurredAt, note);
    } catch {
      // 待办自动生成失败不影响状态推进本身；岗位时间线已经落盘。
    }
    return next;
  }

  remove(id: string): void {
    if (!this.store.remove(id)) throw new Error(`岗位不存在：${id}`);
    this.rebuildIndex();
    // store 只删实体本身；用户 / Agent 的删除入口走 WorkspaceSession.removeJob，
    // 那里会连带清理定制稿、话术与模拟面试（含面试对话）。
  }

  /** 后台任务专用：整体替换匹配度报告（评分 / 维度 / 结论 / 评分时间）。 */
  setMatchReport(id: string, report: JobMatchReport): Job {
    const current = this.mustGet(id);
    const next: Job = {
      ...current,
      matchReport: report,
      // 新的结构化报告落地后，旧的纯文本兜底不再需要保留。
      matchFallback: null,
      // 只有成功写回匹配度报告才清掉上一次的预筛跳过标记，免得表上同时出现「已跳过」和分数；
      // 失败时不动标记，岗位详情仍保持「强制重跑」入口，可以直接重试。
      prefilterSkip: null,
      updatedAt: nowIso(),
    };
    this.store.put(next);
    return next;
  }

  /**
   * 后台任务专用：保存纯文本兜底评估（模型结果未通过评分结构校验）。
   * 没有生成结构化分数，因此和失败一样保留原来的预筛跳过标记（不抹掉跳过原因，
   * 已跳过岗位仍保留「强制重跑」入口）；不清旧的结构化报告（如果原来有），界面会
   * 同时展示报告与最新的纯文本结果，下次成功写报告时一起清掉。
   */
  setMatchFallback(id: string, fallback: JobMatchFallback): Job {
    const current = this.mustGet(id);
    const next: Job = {
      ...current,
      matchFallback: fallback,
      updatedAt: nowIso(),
    };
    this.store.put(next);
    return next;
  }

  /** 后台任务专用：写入预筛跳过标记（不通过时不调模型、不写 matchReport）。 */
  setPrefilterSkip(id: string, skip: Job["prefilterSkip"]): Job {
    const current = this.mustGet(id);
    const next: Job = { ...current, prefilterSkip: skip, updatedAt: nowIso() };
    this.store.put(next);
    return next;
  }

  /** 招呼语：整体替换（生成、编辑、确认都走这里；CAS 校验在调用方做）。 */
  setGreeting(id: string, greeting: Job["greeting"]): Job {
    const current = this.mustGet(id);
    const next: Job = { ...current, greeting, updatedAt: nowIso() };
    this.store.put(next);
    return next;
  }

  /** 后台任务 / 保存 IPC 专用：整体替换自我介绍（与招呼语互不覆盖）。 */
  setSelfIntro(id: string, selfIntro: Job["selfIntro"]): Job {
    const current = this.mustGet(id);
    const next: Job = { ...current, selfIntro, updatedAt: nowIso() };
    this.store.put(next);
    return next;
  }

  /** 参考链接：已确认招呼语的开头（供生成时避开重复），最近的在前。 */
  recentGreetingOpeners(limit: number): string[] {
    const confirmed = this.store
      .list()
      .flatMap((job): { text: string; at: string }[] => {
        const greeting = job.greeting;
        if (greeting === null || greeting.confirmedAt === null) return [];
        return [{ text: greeting.text, at: greeting.confirmedAt }];
      })
      .sort((left, right) => right.at.localeCompare(left.at));
    return confirmed.slice(0, Math.max(0, limit)).map((item) => greetingOpener(item.text, 24));
  }

  // ———————————————————— 判重索引 ————————————————————

  /** 身份索引全量重建（加载 / 删除后调用）：一条记录可登记多个键。 */
  private rebuildIndex(): void {
    this.identityIndex = new Map();
    for (const job of this.store.list()) this.indexJob(job);
  }

  /** 登记一条记录的全部身份键；旧键先清掉（链接 / 平台改过时不能留幽灵）。 */
  private indexJob(job: Job): void {
    for (const [key, id] of this.identityIndex) {
      if (id === job.id) this.identityIndex.delete(key);
    }
    if (job.sourcePlatform === "" && job.url.trim() === "") return;
    for (const key of identityKeys(job)) {
      this.identityIndex.set(key, job.id);
    }
  }

  /** 引用校验：空 = 无引用；非空必须指向存在的公司（错误信息带回模型）。 */
  private normalizeRef(companyId: string | null | undefined, hint: string): string | null {
    if (companyId === undefined || companyId === null) return null;
    const trimmed = companyId.trim();
    if (trimmed === "" || trimmed === "null") return null;
    if (this.companies.get(trimmed) === null) {
      throw new Error(`公司不存在：${trimmed}（先用 ${hint} 查可用 id）`);
    }
    return trimmed;
  }

  /**
   * 时间线清洗：补 at / note 默认值；阶段枚举只校验「新增」的条目
   * （下标 >= 已有条数）——老条目引用了后来被删掉的阶段属于悬空引用，
   * 由渲染层提示，不在这里拦住整条更新。
   */
  private normalizeTimeline(
    incoming: JobTimelineEntry[],
    previous: JobTimelineEntry[],
  ): JobTimelineEntry[] {
    const valid = this.pipeline.stageNames();
    return incoming.map((entry, index) => {
      const stage = str(entry?.stage).trim();
      if (index >= previous.length && !valid.includes(stage)) {
        throw new Error(
          `阶段「${stage || "（空）"}」不在流水线里。可用阶段：${valid.join("、")}（用 pipeline_list 可随时查）。`,
        );
      }
      return {
        stage,
        at: str(entry?.at) || nowIso(),
        note: str(entry?.note),
      };
    });
  }

  private mustGet(id: string): Job {
    const current = this.store.get(id);
    if (current === null) throw new Error(`岗位不存在：${id}（可用 job_list 查 id）`);
    return current;
  }
}

function reviveJob(raw: unknown, file: string): Job | null {
  if (!isRecord(raw)) return null;
  const id = file.slice(0, -".json".length);
  const now = nowIso();
  const report = isRecord(raw.matchReport) ? reviveMatchReport(raw.matchReport) : null;
  const url = str(raw.url);
  // 旧数据没有来源字段：用链接现算，索引照样能建起来（不写回磁盘，读取无副作用）。
  const derived = deriveSource(url);
  const sourcePlatform = normalizeJobSource(str(raw.sourcePlatform)) || derived.sourcePlatform;
  return {
    id,
    companyId: nullableStr(raw.companyId),
    title: str(raw.title).trim() || "未命名岗位",
    jd: str(raw.jd),
    url,
    salaryBand: str(raw.salaryBand),
    baseLocation: str(raw.baseLocation),
    locationDetail: str(raw.locationDetail),
    mapUrl: str(raw.mapUrl),
    sourcePlatform,
    sourceJobId:
      str(raw.sourceJobId).trim() ||
      (sourcePlatform === derived.sourcePlatform ? derived.sourceJobId : ""),
    hrActive: normalizeHrActive(raw.hrActive),
    matchReport: report,
    matchFallback: isRecord(raw.matchFallback) ? reviveMatchFallback(raw.matchFallback) : null,
    prefilterSkip: isRecord(raw.prefilterSkip) ? revivePrefilterSkip(raw.prefilterSkip) : null,
    greeting: isRecord(raw.greeting) ? reviveGreeting(raw.greeting) : null,
    selfIntro: isRecord(raw.selfIntro) ? reviveGreeting(raw.selfIntro) : null,
    timeline: reviveTimeline(raw.timeline),
    offer: isRecord(raw.offer) ? normalizeOffer(raw.offer) : null,
    note: str(raw.note),
    starred: raw.starred === true,
    createdAt: str(raw.createdAt) || now,
    updatedAt: str(raw.updatedAt) || now,
  };
}

function revivePrefilterSkip(raw: Record<string, unknown>): Job["prefilterSkip"] {
  const reason = str(raw.reason).trim();
  if (reason === "") return null;
  return { reason, at: str(raw.at) || nowIso() };
}

function reviveGreeting(raw: Record<string, unknown>): Job["greeting"] {
  const text = str(raw.text);
  if (text.trim() === "") return null;
  return {
    text,
    source: raw.source === "manual" ? "manual" : "ai",
    confirmedAt: nullableStr(raw.confirmedAt),
    styleNotes: Array.isArray(raw.styleNotes) ? raw.styleNotes.map(str).filter(Boolean) : [],
    generatedAt: str(raw.generatedAt) || nowIso(),
  };
}

/** 一条记录可能同时有平台键与链接键：两个都登记，任一种形态都能命中。 */
function identityKeys(job: { url: string; sourcePlatform?: string; sourceJobId?: string }): string[] {
  const keys: string[] = [];
  const platformKey = jobIdentity(job);
  if (platformKey !== null) keys.push(platformKey.key);
  const normalizedUrl = normalizeJobUrl(job.url);
  if (normalizedUrl !== "") keys.push(`url:${normalizedUrl}`);
  return keys;
}

/** 命中判重的依据（给人看的一句话；模型会照抄进回执）。 */
function duplicateLabel(key: string, platform: string): string {
  if (key.startsWith("platform:")) {
    return `同一平台岗位（${jobSourceLabel(platform)}）已建档`;
  }
  return "同一链接已建档";
}

/** 合并显式来源与链接推导结果：显式 key 优先，平台 id 只在来源仍匹配推导平台时沿用。 */
function resolveSource(
  patch: Pick<JobPatch, "url" | "sourcePlatform" | "sourceJobId">,
  derived: { sourcePlatform: string; sourceJobId: string },
): { sourcePlatform: string; sourceJobId: string } {
  const sourcePlatform = normalizeJobSource(patch.sourcePlatform ?? "") || derived.sourcePlatform;
  const explicitJobId = (patch.sourceJobId ?? "").trim();
  const sourceJobId =
    explicitJobId || (sourcePlatform === derived.sourcePlatform ? derived.sourceJobId : "");
  return { sourcePlatform, sourceJobId };
}

function reviveTimeline(raw: unknown): JobTimelineEntry[] {
  if (!Array.isArray(raw)) return [];
  const now = nowIso();
  return raw.flatMap((item): JobTimelineEntry[] => {
    if (!isRecord(item)) return [];
    return [{ stage: str(item.stage), at: str(item.at) || now, note: str(item.note) }];
  });
}

function reviveMatchReport(raw: Record<string, unknown>): JobMatchReport | null {
  const score = typeof raw.score === "number" ? raw.score : null;
  if (score === null) return null;
  const dimensions = Array.isArray(raw.dimensions)
    ? raw.dimensions.flatMap((item): JobMatchReport["dimensions"] => {
        if (!isRecord(item)) return [];
        return [
          {
            name: str(item.name) || "维度",
            score: typeof item.score === "number" ? item.score : 0,
            comment: str(item.comment),
          },
        ];
      })
    : [];
  return {
    score,
    dimensions,
    conclusion: str(raw.conclusion),
    evaluatedAt: str(raw.evaluatedAt) || nowIso(),
    trace: reviveMatchTrace(raw.trace),
  };
}

function reviveMatchFallback(raw: Record<string, unknown>): JobMatchFallback | null {
  const text = str(raw.text);
  if (text.trim() === "") return null;
  return {
    text,
    evaluatedAt: str(raw.evaluatedAt) || nowIso(),
    resumeSource: raw.resumeSource === "tailored" ? "tailored" : "main",
    reason: str(raw.reason),
  };
}

/** 旧报告没有 trace；新版字段不完整就退回旧展示，不用坏数据算一个假证据链。 */
function reviveMatchTrace(raw: unknown): JobMatchTrace | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  const components = isRecord(raw.components) ? raw.components : null;
  if (components === null) return null;
  const specs = [
    ["coreDuties", 40],
    ["transferableEvidence", 25],
    ["hardRequirements", 15],
    ["toolsIndustry", 10],
    ["practicalFit", 10],
  ] as const;
  const revived: Partial<Record<(typeof specs)[number][0], JobMatchTrace["components"][(typeof specs)[number][0]]>> = {};
  for (const [key, maxScore] of specs) {
    const component = components[key];
    if (!isRecord(component)) return null;
    const score = typeof component.score === "number" ? component.score : null;
    if (score === null || score < 0 || score > maxScore) return null;
    revived[key] = {
      score: Math.round(score),
      maxScore,
      evidence: str(component.evidence),
    };
  }
  const rawScore = typeof raw.rawScore === "number" ? Math.round(raw.rawScore) : null;
  const finalScore = typeof raw.finalScore === "number" ? Math.round(raw.finalScore) : null;
  if (rawScore === null || finalScore === null || finalScore > rawScore || finalScore < 0) return null;
  const caps = Array.isArray(raw.caps)
    ? raw.caps.flatMap((item): JobMatchTrace["caps"] => {
        if (!isRecord(item) || !CAP_KINDS.has(str(item.kind))) return [];
        return [{
          kind: str(item.kind) as JobMatchTrace["caps"][number]["kind"],
          maxScore: Math.round(typeof item.maxScore === "number" ? item.maxScore : 0),
          reason: str(item.reason),
        }];
      })
    : [];
  return {
    version: 1,
    roleSummary: str(raw.roleSummary),
    components: revived as JobMatchTrace["components"],
    rawScore,
    finalScore,
    caps,
    hardGaps: Array.isArray(raw.hardGaps) ? raw.hardGaps.map(str).filter(Boolean).slice(0, 10) : [],
    summaryReason: str(raw.summaryReason),
    missing: str(raw.missing),
    resumeSource: raw.resumeSource === "tailored" ? "tailored" : "main",
    evaluatedAt: str(raw.evaluatedAt) || nowIso(),
    reviewed: raw.reviewed === true,
  };
}

const CAP_KINDS = new Set(["technical_required", "sales_acquisition_core", "weak_core_transfer"]);

/** 活跃度原文：去首尾空白并截断（页面文案很短，超长多半是误抓了整段）。 */
function normalizeHrActive(value: unknown): string {
  return str(value).trim().slice(0, 60);
}

function normalizeOffer(value: OfferInfo | Record<string, unknown> | null | undefined): OfferInfo | null {
  if (value === null || value === undefined || !isRecord(value)) return null;
  const salary = str(value.salary).trim();
  const equity = str(value.equity).trim();
  const note = str(value.note).trim();
  if (salary === "" && equity === "" && note === "") return null;
  return { salary, equity, note };
}
