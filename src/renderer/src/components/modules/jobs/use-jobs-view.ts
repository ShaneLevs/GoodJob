import { useCallback, useEffect, useState } from "react";

import type {
  Company,
  Job,
  JobSearchPreferences,
  PipelineConfig,
  ScriptDoc,
  TaskState,
} from "@shared/types";

import { useDomainChange } from "@/components/modules/shared/use-domain-change";

/**
 * 岗位数据的读取与订阅，岗位列表面板与岗位详情面板共用这一份。
 *
 * 为什么拆出来：两处面板都需要「岗位 / 公司 / 流水线 / 偏好 / 定制稿 / 话术 / 任务」
 * 这一整套，而且都要跟着 Agent 的写入实时刷新。放在一个 hook 里，右侧两个面板
 * 看见的永远是同一份事实。
 */
export interface JobsView {
  jobs: Job[] | null;
  companies: Company[];
  pipeline: PipelineConfig | null;
  prefs: JobSearchPreferences | null;
  tailoredKeys: Set<string>;
  scripts: ScriptDoc[];
  tasks: TaskState[];
  error: string | null;
  reload: () => void;
  reloadPrefs: () => void;
  companyName: (companyId: string | null) => { name: string; dangling: boolean };
  evaluating: (jobId: string) => TaskState | null;
  scriptOf: (jobId: string) => ScriptDoc | null;
  stageOf: (job: Job) => { name: string; index: number; final: boolean; at: string | null };
}

export function useJobsView(): JobsView {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [pipeline, setPipeline] = useState<PipelineConfig | null>(null);
  const [prefs, setPrefs] = useState<JobSearchPreferences | null>(null);
  const [tailoredKeys, setTailoredKeys] = useState<Set<string>>(new Set());
  const [scripts, setScripts] = useState<ScriptDoc[]>([]);
  const [tasks, setTasks] = useState<TaskState[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** 定制稿与话术：详情面板的简历状态、列表的话术状态都看这一份。 */
  const reloadResumeState = useCallback((): void => {
    void window.goodjob.resume
      .listTailored()
      .then((docs) => setTailoredKeys(new Set(docs.map((doc) => doc.name))))
      .catch(() => setTailoredKeys(new Set()));
    void window.goodjob.resume.scripts
      .list()
      .then((docs) => setScripts(docs))
      .catch(() => setScripts([]));
  }, []);

  const reloadPrefs = useCallback((): void => {
    void window.goodjob.jobSearch.get().then(setPrefs).catch(() => setPrefs(null));
  }, []);

  const reload = useCallback((): void => {
    setError(null);
    void window.goodjob.jobs
      .list()
      .then(setJobs)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    void window.goodjob.companies
      .list()
      .then(setCompanies)
      .catch(() => setCompanies([]));
    void window.goodjob.pipeline.get().then(setPipeline).catch(() => setPipeline(null));
    reloadPrefs();
    reloadResumeState();
  }, [reloadPrefs, reloadResumeState]);

  useEffect(() => reload(), [reload]);
  // Agent 写入岗位 / 公司：列表与详情都跟着刷新，不用切面板。
  useDomainChange(["jobs", "companies"], reload);
  // 偏好页改了配置：只重读偏好（最低分警示与漏斗立刻跟着变）。
  useDomainChange(["job-search"], reloadPrefs);
  // Agent 在对话里改了偏好：广播带整份配置，直接替换。
  useEffect(() => window.goodjob.jobSearch.onChanged(setPrefs), []);
  // Agent 写了定制稿 / 话术：文件变化直接推过来，标记实时更新。
  useEffect(
    () =>
      window.goodjob.resume.onFileChanged((event) => {
        if (event.kind === "main") return;
        reloadResumeState();
      }),
    [reloadResumeState],
  );

  // 任务注册表：挂载取一次，事件增量更新；评估完成时匹配度已写回岗位，重拉岗位表。
  useEffect(() => {
    void window.goodjob.tasks.list().then(setTasks);
    return window.goodjob.tasks.onEvent((event) => {
      setTasks((prev) => [event.task, ...prev.filter((task) => task.id !== event.task.id)]);
      if (
        event.type === "finish" &&
        (event.task.type === "job-match" ||
          event.task.type === "job-greeting" ||
          event.task.type === "job-self-intro")
      ) {
        void window.goodjob.jobs.list().then(setJobs);
      }
    });
  }, []);

  const companyName = useCallback(
    (companyId: string | null): { name: string; dangling: boolean } => {
      if (companyId === null) return { name: "", dangling: false };
      const company = companies.find((item) => item.id === companyId);
      if (company === undefined) return { name: "公司已删除", dangling: true };
      return { name: company.name, dangling: false };
    },
    [companies],
  );

  const evaluating = useCallback(
    (jobId: string): TaskState | null =>
      tasks.find(
        (task) => task.type === "job-match" && task.target === jobId && task.status === "running",
      ) ?? null,
    [tasks],
  );

  const scriptOf = useCallback(
    (jobId: string): ScriptDoc | null => scripts.find((doc) => doc.jobId === jobId) ?? null,
    [scripts],
  );

  /** 当前投递状态 = 时间线最后一条；空时间线 = 还没投。 */
  const stageOf = useCallback(
    (job: Job): { name: string; index: number; final: boolean; at: string | null } => {
      const last = job.timeline.at(-1) ?? null;
      if (last === null) return { name: "未投递", index: -1, final: false, at: null };
      const stages = pipeline?.stages ?? [];
      const index = stages.findIndex((stage) => stage.name === last.stage);
      return { name: last.stage, index, final: stages[index]?.final ?? false, at: last.at };
    },
    [pipeline],
  );

  return {
    jobs,
    companies,
    pipeline,
    prefs,
    tailoredKeys,
    scripts,
    tasks,
    error,
    reload,
    reloadPrefs,
    companyName,
    evaluating,
    scriptOf,
    stageOf,
  };
}
