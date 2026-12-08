import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";

/**
 * 求职偏好的工具面：这是 Agent 能直接读写的**独立配置文件**
 * （`<工作区>/job-search.json`，左栏「求职偏好」页编辑的是同一份）。
 *
 * 为什么单独一个文件：它同时被「岗位 / 投递」与「简历」两类会话需要。
 * 简历 Agent 每写完一版简历都要回头看一遍偏好是否需要跟着改（城市、薪资、
 * 关键词、排除词往往就是从简历里长出来的），所以工具不能只挂在岗位会话里。
 *
 * 读永远给归一化后的完整配置；写只走 `JobSearchStore.apply`——
 * 列表增量（add / remove）+ 整字段 patch，两条路最后都过同一套清洗。
 */
export function preferenceTools(deps: AgentDeps): ToolSet {
  const { jobSearch } = deps;

  return {
    job_search_preferences: tool({
      description:
        "读取这个工作区的求职偏好（Agent 可直接编辑的独立配置文件：硬筛条件 / 薪资期望 / 关键词城市 / 最低匹配分 / 二次复核）。" +
        "用户问「为什么这个岗位被跳过」、让你按他的要求改偏好、或让你判断某个岗位值不值得投时先读这里。",
      inputSchema: z.object({}),
      execute: () => jobSearch.get(),
    }),
    job_search_preferences_update: tool({
      description:
        "修改求职偏好（工作区级 job-search.json）。用户说「以后别推外包」「薪资至少 25-40」「屏蔽这几家」「期望城市改成上海」这类要求时用它，改完把改动结论告诉用户。" +
        "两种写法：patch 整字段替换（数组整体替换，适合明确要改成什么）；add / remove 只动列表里的少数几项（更稳，适合「加一条 / 删一条」）。" +
        "add / remove 的 key 只有 keywords / cities / excludeCompanies / excludeTitleWords / excludeJdWords 五个。" +
        "注意：allowInternship / allowOutsourcing 是「是否放行」的开关（false 才拦），salary 传 null 表示不限；" +
        "条件留空 / 关闭的项不参与硬筛。只传真要改的字段，不要整份覆盖。" +
        "改完这些条件会让之后发起的简历评估重新预筛（命中就跳过、不花 token），已评估过的岗位不会自动重算。",
      inputSchema: z.object({
        patch: z
          .object({
            filters: z
              .object({
                keywords: z.array(z.string()).optional().describe("搜索关键词（会带进招呼语作为关注点）"),
                cities: z.array(z.string()).optional().describe("期望城市（目前只保存，不参与预筛）"),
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
                allowUnparsedSalary: z
                  .boolean()
                  .optional()
                  .describe("放行面议 / 日薪周薪这类无法解析的薪资"),
                allowInternship: z.boolean().optional().describe("接受实习 / 管培岗位"),
                allowOutsourcing: z.boolean().optional().describe("接受外包 / 驻场岗位"),
                excludeCompanies: z
                  .array(z.string())
                  .optional()
                  .describe("屏蔽公司（归一化后完整相等才命中）"),
                excludeTitleWords: z.array(z.string()).optional().describe("标题排除词（子串匹配）"),
                excludeJdWords: z.array(z.string()).optional().describe("JD 排除词（子串匹配）"),
                hrActiveMaxDays: z
                  .number()
                  .nullable()
                  .optional()
                  .describe("招聘者活跃度上限（天）；null = 不限"),
              })
              .optional(),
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
