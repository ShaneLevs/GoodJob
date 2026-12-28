import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";
import { jobSummaries } from "../instructions";
import { preferenceTools } from "./preferences";

/** 工商信息 / 链接 / 司法风险：只传要改的字段，main 做合并与校验。 */
const registrationInput = z
  .object({
    legalName: z.string().optional(),
    creditCode: z.string().optional(),
    legalRepresentative: z.string().optional(),
    registeredCapital: z.string().optional(),
    establishedAt: z.string().optional(),
    status: z.string().optional(),
    registeredAddress: z.string().optional(),
    businessScope: z.string().optional(),
  })
  .optional();

const linksInput = z
  .object({
    boss: z.string().optional(),
    wenshu: z.string().optional(),
  })
  .optional();

const legalInput = z
  .object({
    checkedAt: z.string().nullable().optional(),
    laborDisputeCount: z.number().int().nonnegative().nullable().optional(),
    summary: z.string().optional(),
  })
  .optional();

export function companyTools(deps: AgentDeps): ToolSet {
  const { companies } = deps;

  return {
    company_list: tool({
      description: "列出全部公司（id / 名称 / 行业 / 城市 / 更新时间）。引用或新增前先查。",
      inputSchema: z.object({}),
      execute: () =>
        companies.list().map(({ id, name, industry, city, updatedAt }) => ({
          id,
          name,
          industry,
          city,
          updatedAt,
        })),
    }),
    company_get: tool({
      description:
        "读取一个公司的完整档案：工商信息 registration、外部链接 links、劳动争议摘要 legal、调研快照 research。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        const company = companies.get(id);
        if (company === null) throw new Error(`公司不存在：${id}（可用 company_list 查 id）`);
        return company;
      },
    }),
    company_create: tool({
      description:
        "新建公司（名称必填）。同名公司（忽略大小写 / 空格 / 「有限公司」这类后缀）已存在时不重复建档，" +
        "只把这次传入里**它当前为空**的字段补上（已有内容不覆盖），返回 created=false。",
      inputSchema: z.object({
        name: z.string(),
        industry: z.string().optional(),
        scale: z.string().optional(),
        city: z.string().optional(),
        website: z.string().optional(),
        source: z.string().optional(),
        registration: registrationInput,
        links: linksInput,
        legal: legalInput,
      }),
      execute: (patch) => companies.ensure(patch),
    }),
    company_update: tool({
      description:
        "更新公司资料；只传要改的字段。registration 写工商信息（注册资本 / 注册地 / 法定代表人等）；" +
        "links.boss 写这家公司在招聘平台上的公司主页链接（字段名是历史原因，任何平台都存这里：BOSS 直聘是 /gongsi/<id>.html，猎聘 / 智联 / 前程无忧 用各自的公司页，不要填平台搜索页）；" +
        "website 写公司官网；links.wenshu 写裁判文书网检索页；legal 写劳动争议摘要（案件数 + 要点），main 自动记检索时间；" +
        "research 写调研快照（Markdown，标注来源）。",
      inputSchema: z.object({
        id: z.string(),
        name: z.string().optional(),
        industry: z.string().optional(),
        scale: z.string().optional(),
        city: z.string().optional(),
        website: z.string().optional(),
        source: z.string().optional(),
        registration: registrationInput,
        links: linksInput,
        legal: legalInput,
        research: z.string().optional(),
      }),
      execute: ({ id, ...patch }) => {
        const company = companies.update(id, patch);
        return company;
      },
    }),
    company_delete: tool({
      description: "删除公司。不会级联：引用它的岗位会变成悬空引用，删前先和用户确认。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        companies.remove(id);
        return "已删除。引用它的岗位会显示为悬空引用。";
      },
    }),
  };
}

export function jobTools(deps: AgentDeps): ToolSet {
  const { jobs, pipeline, tasks, removeJob } = deps;

  return {
    ...preferenceTools(deps),
    job_list: tool({
      description:
        "列出全部岗位（id / 标题 / 公司 / 薪资带 / Base地 / 详细工作地点 / 匹配度 / 当前投递状态 / Offer / 更新时间）。" +
        "岗位与投递是同一条记录：timeline 为空表示还没投。",
      inputSchema: z.object({}),
      execute: () => jobSummaries(deps),
    }),
    job_get: tool({
      description: "读取一个岗位的完整档案（JD 原文、匹配度报告、投递时间线、Offer、备注）。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        const job = jobs.get(id);
        if (job === null) throw new Error(`岗位不存在：${id}（可用 job_list 查 id）`);
        return job;
      },
    }),
    job_create: tool({
      description:
        "新建岗位（标题必填）。用户粘贴的 JD 整理成 Markdown 存 jd。" +
        "公司优先用 companyName 传你从 JD / 页面识别出的公司名：main 会按名字去重关联，" +
        "公司库里没有就自动建一条（返回里会说明是新建还是关联）。companyId 只在已经确定要关联哪条档案时用。" +
        "从招聘页面抓的岗位要一并传 hrActive（页面上「N 日内活跃」这类文案），求职偏好的活跃度筛选要用。" +
        "岗位来源默认由 url 自动识别（BOSS 直聘 / 智联招聘 / 猎聘 / 前程无忧 / 拉勾等，其他网站归企业官网）；" +
        "用户明确说是官网或链接识别不了时用 sourcePlatform 传 official / zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun。" +
        "工作地点尽量补明确：baseLocation 写城市（筛选用），locationDetail 只从页面 / JD 抄详细地址（区 / 街道 / 写字楼，不要自己编），" +
        "mapUrl 优先用页面自带的「查看地图 / 导航」链接；只有地址时去百度地图搜「城市 + 地址」，把 POI 详情页链接存进 mapUrl；都没有就省略，界面会按地点生成百度地图搜索入口。" +
        "传了 url 时 main 会按平台 + 平台内 id（或归一化链接）判重：同一岗位已建档就返回原记录（created=false），" +
        "这时要如实告诉用户「这个岗位已经在库里了」，不要再建一条。" +
        "建完要记录投递时，接着用 job_advance 追加第一个阶段。",
      inputSchema: z.object({
        title: z.string(),
        companyName: z.string().optional(),
        companyId: z.string().optional(),
        url: z.string().optional(),
        salaryBand: z.string().optional(),
        baseLocation: z.string().optional(),
        /** 岗位来源：zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun / official（企业官网），也接受中文名；不传就按链接自动识别。 */
        sourcePlatform: z.string().optional(),
        /** 比 Base地 更明确的工作地点（区 / 街道 / 写字楼），从岗位页或 JD 抄录。 */
        locationDetail: z.string().optional(),
        /** 招聘页的地图链接或百度地图 POI 详情页（https）；没有就省略，界面会按地点生成百度搜索。 */
        mapUrl: z.string().optional(),
        jd: z.string().optional(),
        /** 岗位页上的招聘者活跃度文案（如「3 日内活跃」），抓取时一并带上。 */
        hrActive: z.string().optional(),
        note: z.string().optional(),
      }),
      execute: ({ companyName, ...patch }) => {
        const company = ensureCompanyByName(deps, companyName);
        const result = jobs.ensure(company === null ? patch : { ...patch, companyId: company.id });
        return company === null ? result : { ...result, company };
      },
    }),
    job_update: tool({
      description:
        "更新岗位资料，只传要改的字段。匹配度报告由评估任务写入，不在这里改。" +
        "给没关联公司的岗位补关联时传 companyName（同名去重，没有就建）。" +
        "补 Offer 用 offer（salary / equity / note；传 null 清空），投递备注用 note；" +
        "修正历史时间线用 timeline（只建议在用户明确要求时改）。" +
        "岗位来源改错时用 sourcePlatform（zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun / official，也接受中文名；空串按链接自动识别）。",
      inputSchema: z.object({
        id: z.string(),
        companyName: z.string().optional(),
        companyId: z.string().nullable().optional(),
        title: z.string().optional(),
        url: z.string().optional(),
        salaryBand: z.string().optional(),
        baseLocation: z.string().optional(),
        /** 岗位来源：zhipin / zhaopin / liepin / 51job / lagou / maimai / linkedin / indeed / kanzhun / official（企业官网），也接受中文名；空串表示按链接自动识别。 */
        sourcePlatform: z.string().optional(),
        /** 详细工作地点（区 / 街道 / 写字楼）。 */
        locationDetail: z.string().optional(),
        /** 地图 / 导航链接（https，优先招聘页的，其次百度地图 POI 详情页）。 */
        mapUrl: z.string().optional(),
        jd: z.string().optional(),
        /** 招聘者活跃度文案（如「3 日内活跃」）；抓取到就补上，硬筛会用。 */
        hrActive: z.string().optional(),
        note: z.string().optional(),
        offer: z
          .object({ salary: z.string(), equity: z.string(), note: z.string() })
          .nullable()
          .optional(),
        timeline: z
          .array(z.object({ stage: z.string(), at: z.string(), note: z.string() }))
          .optional(),
      }),
      execute: ({ id, companyName, ...patch }) => {
        const company = ensureCompanyByName(deps, companyName);
        const job = jobs.update(id, company === null ? patch : { ...patch, companyId: company.id });
        return company === null ? { job } : { job, company };
      },
    }),
    job_advance: tool({
      description:
        "推进一个岗位的投递状态：追加一条时间线（stage 必须是流水线里的名字，先用 pipeline_list 查；" +
        "时间默认取当前时刻，也可以用 at 传真实发生时间（ISO）；note 写渠道 / 面试官 / 结果等上下文）。" +
        "推进到一面 / 二面 / 终面等面试阶段且时间是未来时，main 会自动生成待办并定时提醒。只顺流推进，不改写历史条目。",
      inputSchema: z.object({
        id: z.string(),
        stage: z.string(),
        note: z.string().optional(),
        at: z.string().optional().describe("发生时间（ISO 8601，带时区）；省略取当前时刻"),
      }),
      execute: ({ id, stage, note, at }) => jobs.advance(id, stage, note ?? "", at),
    }),
    job_delete: tool({
      description:
        "删除岗位：投递时间线与 Offer 随岗位一起删，同时清理只属于它的定制简历、话术与模拟面试（含面试对话）。删前先和用户确认。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        removeJob(id);
        return "已删除。这个岗位的定制简历、话术与模拟面试也已一起清理。";
      },
    }),
    pipeline_list: tool({
      description: "查看这个工作空间的状态流水线（有序阶段 + 终态标记）。推进状态前先查这里。",
      inputSchema: z.object({}),
      execute: () => pipeline.get(),
    }),
    job_greeting_generate: tool({
      description:
        "为某个岗位生成招呼语草稿（不发送）。用户对这次草稿有额外要求（切入点、语气、篇幅等）时通过 requirements 传入；" +
        "生成后要如实把正文念给用户看，并提醒他在岗位详情的「投递文案 → 招呼语」里确认；" +
        "已人工确认过的招呼语不会被覆盖（会直接报错，说明已经锁定）。",
      inputSchema: z.object({
        jobId: z.string(),
        requirements: z
          .string()
          .optional()
          .describe("用户对这次生成 / 重新生成的额外要求（可选），例如突出某段经历、控制在多少字内、语气更口语化。"),
      }),
      execute: async ({ jobId, requirements }) => {
        if (jobs.get(jobId) === null) throw new Error(`岗位不存在：${jobId}`);
        const direction = requirements?.trim() ?? "";
        const task = await tasks.run(
          "job-greeting",
          jobId,
          direction === "" ? undefined : { direction },
        );
        return {
          taskId: task.id,
          message: "招呼语生成任务已发起，不用等它；完成后岗位详情「投递文案 → 招呼语」里会出现草稿。",
        };
      },
    }),
    job_self_intro_generate: tool({
      description:
        "为某个岗位生成岗位定制的自我介绍草稿（用于投递后进一步沟通或填写平台自我介绍栏，不是求职信，不发送）。" +
        "用户对这次草稿有额外要求（切入点、语气、篇幅等）时通过 requirements 传入；" +
        "生成后要如实把正文展示给用户看，并提醒他到岗位详情的「投递文案 → 自我介绍」里确认；" +
        "已人工确认过的自我介绍不会被覆盖（会直接报错，说明已经锁定）。",
      inputSchema: z.object({
        jobId: z.string(),
        requirements: z
          .string()
          .optional()
          .describe("用户对这次生成 / 重新生成的额外要求（可选），例如重点讲某段经历、控制在多少字内、语气更口语化。"),
      }),
      execute: async ({ jobId, requirements }) => {
        if (jobs.get(jobId) === null) throw new Error(`岗位不存在：${jobId}`);
        const direction = requirements?.trim() ?? "";
        const task = await tasks.run(
          "job-self-intro",
          jobId,
          direction === "" ? undefined : { direction },
        );
        return {
          taskId: task.id,
          message: "自我介绍生成任务已发起，不用等它；完成后岗位详情「投递文案 → 自我介绍」里会出现草稿。",
        };
      },
    }),
  };
}

/**
 * 岗位建档时的「公司自动入库」：模型识别出的公司名优先于它给的 id。
 * 返回 null 表示这次没交公司名，让调用方沿用原来的 companyId 语义。
 */
function ensureCompanyByName(
  deps: AgentDeps,
  name: string | undefined,
): { id: string; name: string; created: boolean } | null {
  const trimmed = (name ?? "").trim();
  if (trimmed === "") return null;
  const { company, created } = deps.companies.ensure({ name: trimmed });
  return { id: company.id, name: company.name, created };
}
