import { ipcMain } from "electron";

import {
  IPC,
  type CompanyPatch,
  type CorpusDraft,
  type CorpusOverwriteDraft,
  type GreetingDraft,
  type InterviewCreateInput,
  type Job,
  type JobPatch,
  type JobSearchPreferencesDraft,
  type PipelineDraft,
  type PreferenceOperations,
  type SelfIntroDraft,
} from "@shared/types";

import { exportJobs } from "../services/job-export";
import {
  GREETING_DUPLICATE_WINDOW,
  greetingOpener,
  normalizeGreeting,
} from "../services/scoring/greeting";
import { normalizeSelfIntro } from "../services/scoring/self-intro";
import type { JobsStore } from "../stores/domain/jobs";
import type { IpcDeps } from "./deps";

export function registerDomainIpc(deps: IpcDeps): void {
  const { getWindow } = deps;
  const active = () => deps.manager.active();

  // —— 领域实体 CRUD（P2）：校验在 store 里做，错误经 invoke 拒绝带回渲染层 ——

  ipcMain.handle(IPC.companiesList, () => active().companies.list());
  ipcMain.handle(IPC.companiesCreate, (_event, patch: CompanyPatch) => active().companies.create(patch));
  ipcMain.handle(IPC.companiesUpdate, (_event, id: string, patch: CompanyPatch) =>
    active().companies.update(id, patch),
  );
  ipcMain.handle(IPC.companiesDelete, (_event, id: string) => {
    active().companies.remove(id);
  });

  ipcMain.handle(IPC.jobsList, () => active().jobs.list());
  // 用户手点「新建岗位」也判重（P6-B）：同链接 / 同平台 id 返回原记录，弹层据此提示。
  ipcMain.handle(IPC.jobsCreate, (_event, patch: JobPatch) => active().jobs.ensure(patch));
  ipcMain.handle(IPC.jobsUpdate, (_event, id: string, patch: JobPatch) => active().jobs.update(id, patch));
  ipcMain.handle(
    IPC.jobsAdvance,
    (_event, id: string, stage: string, note?: string, at?: string) =>
      active().jobs.advance(id, stage, note ?? "", at),
  );
  ipcMain.handle(IPC.jobsDelete, (_event, id: string) => {
    active().removeJob(id);
  });
  // 导出岗位表：固定 Excel（.xlsx），传入当前列表展示的岗位 id 与顺序；用户取消返回 null。
  ipcMain.handle(IPC.jobsExport, (_event, jobIds?: string[]) =>
    exportJobs(getWindow(), { jobs: active().jobs, companies: active().companies }, jobIds),
  );

  // —— 求职偏好（P6-C，工作空间级 job-search.json）：预筛与评分开关 ——
  ipcMain.handle(IPC.jobSearchGet, () => active().jobSearch.get());
  ipcMain.handle(IPC.jobSearchSave, (_event, draft: JobSearchPreferencesDraft) =>
    active().jobSearch.save(draft),
  );
  // Agent 的增量更新（列表 add / remove + 整字段 patch）也开放给界面，走同一套归一化。
  ipcMain.handle(IPC.jobSearchApply, (_event, ops: PreferenceOperations) => active().jobSearch.apply(ops));

  // —— 招呼语（P6-E）：编辑 / 确认；生成走 Agent 的 job_greeting_generate 工具 ——
  ipcMain.handle(IPC.jobGreetingSave, (_event, jobId: string, draft: GreetingDraft) =>
    saveGreeting(active().jobs, jobId, draft),
  );

  // —— 自我介绍（2026-12-17）：独立字段与独立 IPC；生成走 job_self_intro_generate / 后台任务 ——
  ipcMain.handle(IPC.jobSelfIntroSave, (_event, jobId: string, draft: SelfIntroDraft) =>
    saveSelfIntro(active().jobs, jobId, draft),
  );

  // —— 面试语料库（工作空间级 corpus.json）：问答卡片手动维护与待确认建议 ——
  ipcMain.handle(IPC.corpusList, () => active().corpus.snapshot());
  ipcMain.handle(IPC.corpusCreate, (_event, draft: CorpusDraft) => active().corpus.create(draft));
  ipcMain.handle(IPC.corpusUpdate, (_event, id: string, draft: CorpusDraft) =>
    active().corpus.update(id, draft),
  );
  ipcMain.handle(IPC.corpusDelete, (_event, id: string) => {
    const session = active();
    // 删除卡片时先停掉它正在跑的优化任务：晚到结果不写回、不复活卡片。
    session.tasks.cancelForTarget(id);
    session.corpus.remove(id);
  });
  ipcMain.handle(IPC.corpusDiscardSuggestion, (_event, id: string) =>
    active().corpus.discardSuggestion(id),
  );
  ipcMain.handle(IPC.corpusOverwriteAnswer, (_event, id: string, draft: CorpusOverwriteDraft) =>
    active().corpus.overwriteSuggestion(id, draft),
  );

  // 流水线：设置区 UI（下一期）从这里读写；读取永远给可用配置（缺省时是默认流水线）。
  ipcMain.handle(IPC.pipelineGet, () => active().pipeline.get());
  ipcMain.handle(IPC.pipelineSave, (_event, draft: PipelineDraft) => active().pipeline.save(draft));

  // —— 模拟面试（P3 / 复盘升级）：记录增删、重试复盘；结束与轮次由面试官 Agent 经工具写回 ——
  ipcMain.handle(IPC.interviewsList, () => active().interviews.list());
  ipcMain.handle(IPC.interviewsCreate, (_event, input: InterviewCreateInput) =>
    active().interviews.create(input),
  );
  ipcMain.handle(IPC.interviewsRetryReview, (_event, id: string) => {
    const session = active();
    return session.interviewReview.retry(id);
  });
  ipcMain.handle(IPC.interviewsRemove, (_event, id: string) => {
    // 会话里的 run / 独立复盘生成可能还在跑：先取消再删，连 interview:<id> 的所有对话一起清。
    const session = active();
    session.interviewReview.cancel(id);
    // 正在跑的语料整理任务也取消：晚到结果不写回；已入库的语料卡片保留。
    session.tasks.cancelForTarget(id);
    session.runtime.abort(`interview:${id}`);
    session.interviews.remove(id);
    session.conversations.removeScope(`interview:${id}`);
  });
}

/**
 * 招呼语的保存（P6-E）：编辑 / 确认共用一条路径。
 *
 * CAS 语义（对齐 BossHunter `greeting-review.md` 的状态规则）：
 * - 已人工确认的正文只能被「带着匹配的 expectedText」的写入覆盖，AI 生成永远走不进来；
 * - `expectedConfirmedAt` 让界面能表达「只改未确认的草稿」；
 * - 冲突时抛错（界面提示刷新），不静默覆盖用户刚确认的版本。
 */
function saveGreeting(jobs: JobsStore, jobId: string, draft: GreetingDraft): Job {
  const job = jobs.get(jobId);
  if (job === null) throw new Error(`岗位不存在：${jobId}`);

  const current = job.greeting;
  const currentText = current?.text ?? "";
  const currentConfirmedAt = current?.confirmedAt ?? null;

  if (draft.expectedText !== undefined && draft.expectedText !== currentText) {
    throw new Error("招呼语已经被改过了（可能是另一处编辑或 Agent 生成），请刷新后再改。");
  }
  if (draft.expectedConfirmedAt !== undefined && draft.expectedConfirmedAt !== currentConfirmedAt) {
    throw new Error("招呼语的确认状态已经变了，请刷新后再改。");
  }

  const confirm = draft.confirm === true;
  const greeting = normalizeGreeting(
    draft.text,
    draft.source === "manual" ? "manual" : "ai",
    confirm || currentConfirmedAt !== null,
    jobs.recentGreetingOpeners(GREETING_DUPLICATE_WINDOW).filter(
      (opener) => greetingOpener(currentText) !== opener,
    ),
  );
  // 已确认的记录保留原确认时间（再次保存正文 = 改稿，不算「重新确认」）。
  if (currentConfirmedAt !== null && !confirm) {
    greeting.confirmedAt = currentConfirmedAt;
  }
  return jobs.setGreeting(jobId, greeting);
}

/**
 * 保存自我介绍的同一套 CAS 规则：
 * - `expectedText` / `expectedConfirmedAt` 任一不匹配就抛人话错误，提示刷新后再改；
 * - 已人工确认后的手动编辑保留原 confirmedAt（再次保存正文不是重新确认）；
 * - 首次确认（confirm=true 且原本未确认）写入 confirmedAt；source 归一为 manual / ai；
 * - 错误文案与质量提醒都说「自我介绍」，不复用招呼语字段或 IPC。
 */
function saveSelfIntro(jobs: JobsStore, jobId: string, draft: SelfIntroDraft): Job {
  const job = jobs.get(jobId);
  if (job === null) throw new Error(`岗位不存在：${jobId}`);

  const current = job.selfIntro;
  const currentText = current?.text ?? "";
  const currentConfirmedAt = current?.confirmedAt ?? null;

  if (draft.expectedText !== undefined && draft.expectedText !== currentText) {
    throw new Error("自我介绍已经被改过了（可能是另一处编辑或 Agent 生成），请刷新后再改。");
  }
  if (draft.expectedConfirmedAt !== undefined && draft.expectedConfirmedAt !== currentConfirmedAt) {
    throw new Error("自我介绍的确认状态已经变了，请刷新后再改。");
  }

  const confirm = draft.confirm === true;
  const existingGreeting = job.greeting?.text ?? "";
  const selfIntro = normalizeSelfIntro(
    draft.text,
    draft.source === "manual" ? "manual" : "ai",
    confirm || currentConfirmedAt !== null,
    existingGreeting,
  );
  // 已确认后的手动编辑保留原确认时间（再次保存正文 = 改稿，不算重新确认）。
  if (currentConfirmedAt !== null) {
    selfIntro.confirmedAt = currentConfirmedAt;
  }
  return jobs.setSelfIntro(jobId, selfIntro);
}
