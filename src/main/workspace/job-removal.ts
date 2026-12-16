import type { ConversationKey, ConversationScope } from "@shared/types";

/**
 * 删除岗位的级联依赖：只收结构性接口，session 与冒烟脚本可以各自注入实现。
 * 岗位实体本身由 JobsStore 删；其余是「只属于这个岗位」的派生产物。
 */
export interface JobRemovalDeps {
  jobs: {
    get(id: string): { id: string } | null;
    remove(id: string): void;
  };
  resumes: { removeJobArtifacts(jobId: string): void };
  interviews: {
    list(): Array<{ id: string; jobId: string }>;
    removeByJob(jobId: string): string[];
  };
  /** 删除岗位时取消对应面试的复盘生成（可选：纯函数级测试可省略）。 */
  interviewReview?: { cancel(interviewId: string): void };
  tasks: { cancelForTarget(target: string): void };
  runtime: { abort(key: ConversationKey): void };
  conversations: { removeScope(scope: ConversationScope): void };
}

/**
 * 删除岗位：岗位与投递记录之外，连带清理只属于它的定制稿 / 话术
 * （`ResumeStore.removeJobArtifacts`，含历史快照）与绑定它的模拟面试
 * （含 `interview:<id>` 的全部对话）。后台评分 / 投递文案生成任务（招呼语 / 自我介绍）
 * 先停掉，避免任务尾写落到已删的岗位上。公司引用仍不级联。
 */
export function removeJobCascade(deps: JobRemovalDeps, id: string): void {
  if (deps.jobs.get(id) === null) throw new Error(`岗位不存在：${id}`);

  deps.tasks.cancelForTarget(id);
  const interviewIds = deps.interviews
    .list()
    .filter((interview) => interview.jobId === id)
    .map((interview) => interview.id);
  for (const interviewId of interviewIds) {
    deps.interviewReview?.cancel(interviewId);
    // 这场面试的语料整理任务也要停掉：晚到结果不能写回，已入库的语料卡片不连带删除。
    deps.tasks.cancelForTarget(interviewId);
    deps.runtime.abort(`interview:${interviewId}`);
  }

  deps.jobs.remove(id);
  deps.resumes.removeJobArtifacts(id);
  deps.interviews.removeByJob(id);
  for (const interviewId of interviewIds) {
    deps.conversations.removeScope(`interview:${interviewId}`);
  }
}
