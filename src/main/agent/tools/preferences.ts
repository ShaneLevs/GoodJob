import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";

/**
 * 求职偏好的工具面：这是 Agent 能直接读写的**独立配置文件**
 * （`<工作空间>/job-search.json`，左栏「求职偏好」页编辑的是同一份）。
 *
 * 为什么单独一个文件：它同时被「岗位 / 投递」与「简历」两类会话需要。
 * 简历 Agent 每写完一版简历都要回头看一遍偏好是否需要跟着改（城市、薪资、
 * 关键词、排除词往往就是从简历里长出来的），所以工具不能只挂在岗位会话里。
 *
 * 排除条件分两个模块（与页面分区一致）：
 * - `filters.job`：岗位侧（薪资、岗位类型、标题 / JD 排除词、活跃度、城市）；
 * - `filters.company`：企业侧（屏蔽公司、公司规模、双休、最晚下班、劳动争议）。
 *
 * 读永远给归一化后的完整配置；写只走 `JobSearchStore.apply`——
 * 列表增量（add / remove）+ 整字段 patch，两条路最后都过同一套清洗。
 */
export function preferenceTools(deps: AgentDeps): ToolSet {
  const { jobSearch } = deps;

  const jobFilters = z
    .object({
      keywords: z.array(z.string()).optional().describe("搜索关键词（会带进招呼语作为关注点）"),
      cities: z.array(z.string()).optional().describe("期望城市（开启 matchCities 后才参与硬筛）"),
      matchCities: z.boolean().optional().describe("只接受 Base 地命中 cities 的岗位"),
      salary: z
        .object({
          min: z.number().nullable(),
          max: z.number().nullable(),
        })
        .nullable()
        .optional()
        .describe(
          "期望月薪区间（单位 K）；单边留空 = 那一边不限（只填 min = 至少这么多）。null = 完全不限",
        ),
      allowUnparsedSalary: z.boolean().optional().describe("放行面议 / 日薪周薪这类无法解析的薪资"),
      allowInternship: z.boolean().optional().describe("接受实习 / 管培岗位"),
      allowOutsourcing: z.boolean().optional().describe("接受外包 / 驻场岗位"),
      excludeTitleWords: z.array(z.string()).optional().describe("标题排除词（子串匹配）"),
      excludeJdWords: z.array(z.string()).optional().describe("JD 排除词（子串匹配）"),
      hrActiveMaxDays: z
        .number()
        .nullable()
        .optional()
        .describe("招聘者活跃度上限（天）；null = 不限"),
    })
    .optional()
    .describe("岗位侧排除条件");

  const companyFilters = z
    .object({
      excludeCompanies: z
        .array(z.string())
        .optional()
        .describe("屏蔽公司（归一化后完整相等才命中，避免误伤同名小公司）"),
      scale: z
        .object({ min: z.number().nullable(), max: z.number().nullable() })
        .nullable()
        .optional()
        .describe("可接受的公司规模（人数区间）；null = 不限"),
      weekend: z
        .enum(["any", "double"])
        .optional()
        .describe('双休要求："any" = 不限，"double" = 只接受 JD 能识别为双休的岗位'),
      latestOffWork: z
        .number()
        .nullable()
        .optional()
        .describe("最晚下班时间（分钟数，19:00 = 1140）；null = 不限。从 JD 文本解析，解析不到看 allowUnknown"),
      maxLaborDisputes: z
        .number()
        .nullable()
        .optional()
        .describe("公司与员工的劳动争议案件数上限；null = 不限。只对调研过司法风险的公司生效"),
      allowUnknown: z
        .boolean()
        .optional()
        .describe("企业侧条件拿不到数据时放行（默认 true）；false 则缺数据也跳过"),
    })
    .optional()
    .describe("企业侧排除条件");

  return {
    job_search_preferences: tool({
      description:
        "读取这个工作空间的求职偏好（Agent 可直接编辑的独立配置文件：默认方案 + 按城市覆盖的 cityProfiles、岗位侧 / 企业侧两套排除条件、薪资期望、关键词城市、最低匹配分、二次复核）。" +
        "cityProfiles 里只存与默认方案不同的字段；评估岗位时按岗位 Base 地自动匹配城市方案，没配的城市用默认方案。" +
        "用户问「为什么这个岗位被跳过」、让你按他的要求改偏好、或让你判断某个岗位值不值得投时先读这里。",
      inputSchema: z.object({}),
      execute: () => jobSearch.get(),
    }),
    job_search_preferences_update: tool({
      description:
        "修改求职偏好（工作空间级 job-search.json）。用户说「以后别推外包」「薪资至少 25-40」「屏蔽这几家」「只要双休」「公司不要小于 100 人」「期望城市改成上海」这类要求时用它，改完把改动结论告诉用户。" +
        "两种写法：patch 整字段替换（数组整体替换，适合明确要改成什么）；add / remove 只动列表里的少数几项（更稳，适合「加一条 / 删一条」）。" +
        "patch.filters 分两块：job（岗位侧）/ company（企业侧），只传要改的字段。" +
        "add / remove 的 key 只有 keywords / cities / excludeCompanies / excludeTitleWords / excludeJdWords 五个（excludeCompanies 落在企业侧，其余在岗位侧）。" +
        "**按城市区分**：用户说「南昌可以放宽到 20 人以上」「杭州只接受 500 人以上」这类城市差异时，用 cityProfile（单城市增量），不要动 patch.filters。" +
        "cityProfile 按城市名定位（没有就新建），job / company 里只传与默认不同的字段；用 inherit 把某个字段恢复成继承默认；remove=true 删除这个城市方案。" +
        "城市方案按岗位 Base 地自动匹配（如 Base「杭州·余杭」命中 city「杭州」），没配的城市走默认方案；方案里的城市会自动并进期望城市清单，不改「只看这些城市」开关。" +
        "注意：allowInternship / allowOutsourcing / matchCities 是「是否放行」的开关（false 才拦）；weekend 传 \"double\" 才是「只要双休」；" +
        "salary / scale 传 null 表示不限；企业侧条件依赖数据（公司规模、JD 里的双休与上下班文字），allowUnknown=true 时拿不到数据就放行。" +
        "改完这些条件会让之后发起的简历评估重新预筛（命中就跳过、不花 token），已评估过的岗位不会自动重算。",
      inputSchema: z.object({
        patch: z
          .object({
            filters: z
              .object({
                job: jobFilters,
                company: companyFilters,
              })
              .optional()
              .describe("整字段替换：省略的字段保持原值"),
            scoring: z
              .object({
                minMatchScore: z
                  .number()
                  .nullable()
                  .optional()
                  .describe("最低匹配分（低于此分在岗位表标警示色）；null = 不标"),
                secondReview: z.boolean().optional().describe("临界分（68–79）二次复核"),
              })
              .optional(),
          })
          .optional()
          .describe("整字段替换：省略的字段保持原值"),
        add: z
          .object({
            keywords: z.array(z.string()).optional(),
            cities: z.array(z.string()).optional(),
            excludeCompanies: z.array(z.string()).optional(),
            excludeTitleWords: z.array(z.string()).optional(),
            excludeJdWords: z.array(z.string()).optional(),
          })
          .optional()
          .describe("往列表里追加（自动去重）"),
        remove: z
          .object({
            keywords: z.array(z.string()).optional(),
            cities: z.array(z.string()).optional(),
            excludeCompanies: z.array(z.string()).optional(),
            excludeTitleWords: z.array(z.string()).optional(),
            excludeJdWords: z.array(z.string()).optional(),
          })
          .optional()
          .describe("从列表里删除（先删后加）"),
        cityProfile: z
          .object({
            city: z.string().describe("城市方案定位用的城市名（如「南昌」）；没有就新建"),
            cities: z
              .array(z.string())
              .optional()
              .describe("替换这个方案的适用城市；省略 = 不变（新建时默认只有 city）"),
            job: jobFilters.optional().describe("覆盖默认的岗位侧字段：只传不同的，省略的继承默认"),
            company: companyFilters.optional().describe("覆盖默认的企业侧字段"),
            inherit: z
              .object({
                job: z
                  .array(
                    z.enum([
                      "keywords",
                      "cities",
                      "matchCities",
                      "salary",
                      "allowUnparsedSalary",
                      "allowInternship",
                      "allowOutsourcing",
                      "excludeTitleWords",
                      "excludeJdWords",
                      "hrActiveMaxDays",
                    ]),
                  )
                  .optional()
                  .describe("恢复继承默认的岗位侧字段名"),
                company: z
                  .array(
                    z.enum([
                      "excludeCompanies",
                      "scale",
                      "weekend",
                      "latestOffWork",
                      "maxLaborDisputes",
                      "allowUnknown",
                    ]),
                  )
                  .optional()
                  .describe("恢复继承默认的企业侧字段名"),
              })
              .optional()
              .describe("把字段恢复成继承默认（先清掉覆盖，再应用 job / company）"),
            remove: z.boolean().optional().describe("true = 删除这个城市方案"),
          })
          .optional()
          .describe("按城市覆盖：只改一个城市的差异项，不影响默认方案和别的城市"),
      }),
      execute: (ops) => {
        const before = jobSearch.get();
        const after = jobSearch.apply(ops);
        if (JSON.stringify(before) === JSON.stringify(after)) {
          return {
            changed: false,
            preferences: after,
            note: "这些操作没有带来实际变化（可能已经是这样）。",
          };
        }
        return { changed: true, preferences: after };
      },
    }),
  };
}
