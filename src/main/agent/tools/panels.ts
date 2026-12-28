import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { jobSourceLabel, normalizeJobSource } from "@shared/job-source";
import {
  PANEL_FILTER_ALL,
  PANEL_FILTER_EMPTY,
  panelIdFor,
  type ChatFocus,
  type CompaniesPanelFilter,
  type JobsPanelFilter,
  type PanelRef,
} from "@shared/types";

import type { AgentDeps } from "../deps";

const panelKindSchema = z
  .enum(["resume", "jobs", "job", "companies", "company", "workflow"])
  .describe(
    "面板：resume=主简历，jobs=岗位列表，companies=公司列表，job=某个岗位的档案与定制简历，company=某家公司的档案与调研，workflow=这条对话的任务流",
  );

const jobsStatusSchema = z
  .enum(["unapplied", "applied", "offer", "unscored", "scored", "skipped"])
  .describe(
    "岗位进度：unapplied=未投递，applied=已投递，offer=已有 Offer，unscored=未评估，scored=已评估，skipped=已跳过",
  );

const jobsActivitySchema = z
  .enum(["1", "3", "7", "14", "30", "unknown"])
  .describe("招聘者活跃度上限（天）；unknown=有活跃度原文但识别不了");

/**
 * 面板工具（P8）：让主 Agent 能把用户注意力引到右栏的某个面板上，并能改列表筛选。
 *
 * 纪律（代码与指令双保险）：
 * - **幂等**：同 (kind, id) 只保留一个页签，重复开等于切过去；
 * - **打开即切换**：用户让 Agent「打开某个面板」时，右栏真的切到那个页签（右栏关着就展开）；
 * - **只强调一次**：已经正看着的页签再开不会重复高亮，由渲染层按是否真的换页签决定；
 * - **不关当前聚焦那个**：`panel_close` 只关其它页签；
 * - **只挂主 Agent**：子 agent 没有这些工具（后台任务弹面板会打断用户阅读）。
 */
export function panelTools(deps: AgentDeps): ToolSet {
  return {
    panel_list: tool({
      description:
        "实时查询用户界面状态（只读）：右栏是否显示、当前正在看哪个页签、还开着哪些页签，" +
        "以及岗位 / 公司列表当前的筛选条件。用户说「这个岗位」「这份简历」「当前页面」「列表现在筛了什么」" +
        "或需要确认指代对象时先调用它，不要猜用户在看什么；它不修改任何界面状态。",
      inputSchema: z.object({}),
      execute: () => describeFocus(deps, deps.currentFocus()),
    }),

    panel_open: tool({
      description:
        "打开右栏的一个数据面板并切换过去（右栏关着就展开），让用户立刻看到你正在说的对象。" +
        "幂等：已经打开就只是切过去；本来就是用户正看着的页签不会重复高亮。" +
        "对象必须真实存在（岗位 / 公司 id 用 workspace_overview 查）。",
      inputSchema: z.object({
        kind: panelKindSchema,
        id: z
          .string()
          .optional()
          .describe("job / company 面板必填：岗位 id（job_xxx）或公司 id（co_xxx）；其余面板省略"),
      }),
      execute: ({ kind, id }) => {
        const targetId = id?.trim() ?? "";
        if (kind === "job" || kind === "company") {
          if (targetId === "") throw new Error(`${kind} 面板需要一个 id。`);
          const exists =
            kind === "job"
              ? deps.jobs.get(targetId) !== null
              : deps.companies.get(targetId) !== null;
          if (!exists) {
            throw new Error(
              `${kind === "job" ? "岗位" : "公司"}不存在：${targetId}（先用 workspace_overview 查真实 id）`,
            );
          }
        }
        const panel: PanelRef =
          kind === "job" || kind === "company"
            ? { id: panelIdFor(kind, targetId), kind, targetId }
            : { id: panelIdFor(kind), kind };
        deps.openPanel(panel);
        return `已打开并切到「${describePanel(panel)}」面板。`;
      },
    }),

    panel_filter: tool({
      description:
        "设置岗位列表 / 公司列表的筛选条件，并把列表打开、切换过去。这一次调用会整体替换现有筛选：" +
        "没传或传 null 的条件表示不限。只做界面过滤，不改岗位 / 公司数据，也不写求职偏好" +
        "（硬筛规则仍然用 job_search_preferences_update）。筛选值按数据里的写法传：" +
        "城市只写城市名（如「上海」）；公司规模 / 行业用 company_list 里出现的原值；先查再传，避免筛出 0 条。",
      inputSchema: z.object({
        kind: z.enum(["jobs", "companies"]).describe("jobs=岗位列表，companies=公司列表"),
        query: z
          .string()
          .optional()
          .describe("关键字：岗位搜标题 / 公司 / 地点 / 薪资 / JD；公司搜名称 / 行业 / 城市 / 调研"),
        city: z
          .string()
          .nullable()
          .optional()
          .describe("城市名（如 上海）；null / 省略 = 不限；传「未填写」= 没有城市"),
        source: z
          .string()
          .nullable()
          .optional()
          .describe(
            "岗位来源：zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun / official（企业官网），也接受中文名；null / 省略 = 不限；传「未填写」= 没有来源（手工录入）",
          ),
        activity: jobsActivitySchema.nullable().optional(),
        companyScale: z
          .string()
          .nullable()
          .optional()
          .describe("岗位列表用的公司规模，取公司档案里的原值；null / 省略 = 不限；传「未填写」= 没有规模"),
        status: jobsStatusSchema.optional().describe("岗位进度；省略 = 不限"),
        industry: z
          .string()
          .nullable()
          .optional()
          .describe("公司列表用的行业，取 company_list 里的原值；null / 省略 = 不限；传「未填写」= 没填行业"),
        scale: z
          .string()
          .nullable()
          .optional()
          .describe("公司列表用的公司规模，取 company_list 里的原值；null / 省略 = 不限；传「未填写」= 没有规模"),
        research: z
          .enum(["has", "none"])
          .nullable()
          .optional()
          .describe("公司调研快照：has=有，none=没有；null / 省略 = 不限"),
      }),
      execute: (input) => {
        if (input.kind === "jobs") {
          const sourceRaw = input.source?.trim() ?? "";
          const filter: JobsPanelFilter = {
            query: input.query?.trim() ?? "",
            city: normalizeFilterValue(input.city),
            source:
              sourceRaw === "" || sourceRaw === PANEL_FILTER_ALL
                ? PANEL_FILTER_ALL
                : sourceRaw === "未填写" || sourceRaw === PANEL_FILTER_EMPTY
                  ? PANEL_FILTER_EMPTY
                  : normalizeJobSource(sourceRaw),
            activity: input.activity ?? PANEL_FILTER_ALL,
            companyScale: normalizeFilterValue(input.companyScale),
            status: input.status ?? PANEL_FILTER_ALL,
          };
          deps.openPanel({ id: "jobs", kind: "jobs" });
          deps.setPanelFilter({ kind: "jobs", filter });
          return `已打开岗位列表并设置筛选：${describeJobsFilter(filter)}。筛选只作用在右栏列表上，不改岗位数据。`;
        }

        const filter: CompaniesPanelFilter = {
          query: input.query?.trim() ?? "",
          city: normalizeFilterValue(input.city),
          industry: normalizeFilterValue(input.industry),
          scale: normalizeFilterValue(input.scale),
          research: input.research ?? PANEL_FILTER_ALL,
        };
        deps.openPanel({ id: "companies", kind: "companies" });
        deps.setPanelFilter({ kind: "companies", filter });
        return `已打开公司列表并设置筛选：${describeCompaniesFilter(filter)}。筛选只作用在右栏列表上，不改公司数据。`;
      },
    }),

    panel_close: tool({
      description:
        "关掉右栏里一个已经打开的面板。不会关用户当前正在看的那个（那种情况会如实说明并保持不动）。",
      inputSchema: z.object({
        kind: panelKindSchema,
        id: z.string().optional().describe("job / company 面板必填：岗位 / 公司 id"),
      }),
      execute: ({ kind, id }) => {
        const targetId = id?.trim() ?? "";
        if ((kind === "job" || kind === "company") && targetId === "") {
          throw new Error(`${kind} 面板需要一个 id。`);
        }
        const panel: PanelRef =
          kind === "job" || kind === "company"
            ? { id: panelIdFor(kind, targetId), kind, targetId }
            : { id: panelIdFor(kind), kind };
        // 关闭动作由渲染层执行（它才知道哪个是当前聚焦页签）；这里只广播意图。
        deps.closePanel(panel);
        return `已请求关闭「${describePanel(panel)}」面板；如果它正被用户看着，会保持打开。`;
      },
    }),
  };
}

/** 空值 / 省略 → 不限；「未填写」→ 未填写哨兵；其余保留修剪后的原值。 */
function normalizeFilterValue(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return PANEL_FILTER_ALL;
  if (trimmed === PANEL_FILTER_EMPTY || trimmed === "未填写") return PANEL_FILTER_EMPTY;
  return trimmed;
}

/** 给模型看的页签名（只用于回执文案，界面上的标题由渲染层自己取实体名）。 */
function describePanel(panel: PanelRef): string {
  switch (panel.kind) {
    case "resume":
      return "简历";
    case "jobs":
      return "岗位";
    case "companies":
      return "公司";
    case "job":
      return `岗位 ${panel.targetId ?? ""}`;
    case "company":
      return `公司 ${panel.targetId ?? ""}`;
    case "workflow":
      return "任务流";
  }
}

function describeJobsFilter(filter: JobsPanelFilter): string {
  const parts: string[] = [];
  if (filter.query !== "") parts.push(`搜索「${filter.query}」`);
  if (filter.city !== PANEL_FILTER_ALL) {
    parts.push(`城市=${filter.city === PANEL_FILTER_EMPTY ? "未填写" : filter.city}`);
  }
  if (filter.source !== PANEL_FILTER_ALL) {
    parts.push(`来源=${filter.source === PANEL_FILTER_EMPTY ? "手工录入" : jobSourceLabel(filter.source)}`);
  }
  if (filter.activity !== PANEL_FILTER_ALL) {
    parts.push(
      `活跃=${filter.activity === "unknown" ? "识别不了" : `${filter.activity} 日内`}`,
    );
  }
  if (filter.companyScale !== PANEL_FILTER_ALL) {
    parts.push(
      `公司规模=${filter.companyScale === PANEL_FILTER_EMPTY ? "未填写" : filter.companyScale}`,
    );
  }
  if (filter.status !== PANEL_FILTER_ALL) {
    parts.push(`状态=${jobsStatusLabel(filter.status)}`);
  }
  return parts.length === 0 ? "全部岗位（已清除筛选）" : parts.join("、");
}

function describeCompaniesFilter(filter: CompaniesPanelFilter): string {
  const parts: string[] = [];
  if (filter.query !== "") parts.push(`搜索「${filter.query}」`);
  if (filter.city !== PANEL_FILTER_ALL) {
    parts.push(`城市=${filter.city === PANEL_FILTER_EMPTY ? "未填写" : filter.city}`);
  }
  if (filter.industry !== PANEL_FILTER_ALL) {
    parts.push(`行业=${filter.industry === PANEL_FILTER_EMPTY ? "未填写" : filter.industry}`);
  }
  if (filter.scale !== PANEL_FILTER_ALL) {
    parts.push(`规模=${filter.scale === PANEL_FILTER_EMPTY ? "未填写" : filter.scale}`);
  }
  if (filter.research !== PANEL_FILTER_ALL) {
    parts.push(`调研=${filter.research === "has" ? "有快照" : "没有"}`);
  }
  return parts.length === 0 ? "全部公司（已清除筛选）" : parts.join("、");
}

function jobsStatusLabel(
  status: Exclude<JobsPanelFilter["status"], typeof PANEL_FILTER_ALL>,
): string {
  switch (status) {
    case "unapplied":
      return "未投递";
    case "applied":
      return "已投递";
    case "offer":
      return "已有 Offer";
    case "unscored":
      return "未评估";
    case "scored":
      return "已评估";
    case "skipped":
      return "已跳过";
  }
}

/** 把页签引用翻成给模型看的文案：标题与 id 在 main 侧查实体，避免渲染层拼文案。 */
function describePanelRef(deps: AgentDeps, panel: ChatFocus["open"][number]): string {
  switch (panel.kind) {
    case "resume": {
      const state = deps.resumes.list();
      const name = state.items.find((item) => item.id === state.currentId)?.name ?? null;
      return `主简历${name === null ? "" : `《${name}》`}`;
    }
    case "jobs":
      return "岗位列表";
    case "companies":
      return "公司列表";
    case "workflow":
      return "任务流";
    case "job": {
      const job = panel.targetId === undefined ? null : deps.jobs.get(panel.targetId);
      return job === null
        ? `岗位 ${panel.targetId ?? ""}（已删除）`
        : `岗位《${job.title}》 (${job.id})`;
    }
    case "company": {
      const company =
        panel.targetId === undefined ? null : deps.companies.get(panel.targetId);
      return company === null
        ? `公司 ${panel.targetId ?? ""}（已删除）`
        : `公司《${company.name}》 (${company.id})`;
    }
  }
}

/** `panel_list` 的结果：实时界面状态，不是用户输入。 */
function describeFocus(deps: AgentDeps, focus: ChatFocus): string {
  const lines: string[] = [`右栏：${focus.visible === false ? "当前未显示" : "显示中"}`];
  lines.push(
    focus.active === null ? "用户正在看：无" : `用户正在看：${describePanelRef(deps, focus.active)}`,
  );
  const others = focus.open.filter((panel) => panel.id !== focus.active?.id);
  if (others.length > 0) {
    lines.push(`还开着：${others.map((panel) => describePanelRef(deps, panel)).join("、")}`);
  } else if (focus.open.length === 0) {
    lines.push("还开着：无");
  }
  if (focus.filters !== undefined) {
    if (focus.open.some((panel) => panel.kind === "jobs")) {
      lines.push(`岗位列表筛选：${describeJobsFilter(focus.filters.jobs)}`);
    }
    if (focus.open.some((panel) => panel.kind === "companies")) {
      lines.push(`公司列表筛选：${describeCompaniesFilter(focus.filters.companies)}`);
    }
  }
  return `当前界面状态（实时查询，不是用户输入）：\n\n${lines.join("\n")}\n\n用户说「这个岗位」「这份简历」时按这里理解；不确定就问，不要猜对象。用户要求筛选列表时，在现有条件上调整。`;
}
