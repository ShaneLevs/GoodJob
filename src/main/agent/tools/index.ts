import {
  conversationScope,
  interviewKeyTarget,
  jobKeyTarget,
  type ConversationKey,
  type ConversationScope,
  type SkillScenario,
  type SubagentRole,
} from "@shared/types";
import type { ToolSet } from "ai";

import type { AgentDeps } from "../deps";
import { conversationTools } from "./conversation";
import { companyTools, jobTools } from "./domain";
import { interviewSessionTools } from "./interview";
import { jobWorkbenchTools } from "./job";
import { orchestratorTools } from "./orchestrator";
import { preferenceTools } from "./preferences";
import { resumeTools, skillTools } from "./resume";
import { browserTools, memoryTools, notifyTools, uploadTools, uploadToolsAt } from "./shared";
import { skillLibraryTools, subagentSkillTools } from "./skills";

/**
 * 有浏览器工具的场景：GoodJob 主会话 + 公司 / 岗位投递会话。
 * 与 `skills/ego-browser` 的 scenarios 保持一致；岗位工作台与模拟面试不给浏览器
 * （工作台是「给这个岗位改材料」的窄会话，拉页面会让 ref 与材料上下文互相干扰）。
 */
function browserAllowed(scope: ConversationScope): boolean {
  return scope === "orchestrator" || scope === "companies" || scope === "jobs";
}

/**
 * 工具注册表：按会话 key 分发（模块会话 + `job:<jobId>` 岗位工作台 +
 * `interview:<id>` 模拟面试）。写操作的枚举 / 引用校验在 store 里做，
 * 抛出的错误会作为 tool-error 带回模型自行纠正。memory 工具所有会话都有
 * （面试会话除外——面试官是限定角色，不给写记忆的能力）。
 */
export function toolsFor(
  deps: AgentDeps,
  key: ConversationKey,
  lastActivityAt: () => number,
  /** 子任务运行期间重置流式看门狗；普通模块会话不需要。 */
  touch: () => void = () => {},
): ToolSet {
  // 场景决定工具集；key 里的线程后缀只影响会话落盘 / 浏览器任务绑定。
  const scope = conversationScope(key);
  const memory = memoryTools(deps);
  // 上传的参考文件：每个会话都有（落各自模块的 upload/，GoodJob 落工作区 uploads/）。
  const upload = uploadTools(deps, key);
  // 压缩后的旧上下文回查：只读当前会话，所有角色都可用。
  const conversation = conversationTools(deps, key);
  // 技能库：按会话场景过滤，没有适用技能的会话拿到空对象。
  const skills = skillLibraryTools(key);
  // 浏览器（P6-F）：与模块无关，只要用户开着浏览器自动化就能用。GoodJob 主会话
  // 也一样——「帮我打开这个链接看看」是最常见的入口，不能一上来就派给子 agent。
  const browser = browserAllowed(scope) ? browserTools(deps, key, lastActivityAt) : {};

  // GoodJob 负责分析 / 拆分 / 派发，也能自己动手（浏览器、上传、会话查询、求职偏好）。
  if (scope === "orchestrator") {
    return {
      ...conversation,
      ...upload,
      ...skills,
      ...browser,
      ...orchestratorTools(deps, key, touch),
      ...preferenceTools(deps),
    };
  }

  const jobKey = jobKeyTarget(scope);
  if (jobKey !== null) {
    return {
      ...conversation,
      ...memory,
      ...upload,
      ...skills,
      ...jobWorkbenchTools(deps, jobKey),
    };
  }

  const interviewKey = interviewKeyTarget(scope);
  if (interviewKey !== null) {
    return {
      ...conversation,
      ...upload,
      ...skills,
      ...interviewSessionTools(deps, interviewKey),
    };
  }

  switch (scope) {
    case "companies":
      // 公司调研（P4）：浏览器只读动作辅助调研，快照整理进 research。
      return {
        ...conversation,
        ...memory,
        ...upload,
        ...skills,
        ...companyTools(deps),
        ...browser,
      };
    case "jobs":
      // 岗位 + 投递合并在同一个会话：抓 JD / 搜索（只读浏览）、状态推进、
      // 通知与邮件确认门、填表投递（browser_act / browser_submit 双重门 + 限速）。
      return {
        ...conversation,
        ...memory,
        ...upload,
        ...skills,
        ...jobTools(deps),
        ...notifyTools(deps),
        ...browser,
      };
    default:
      // resume：简历协作工具（P1）+ 话术 + 评分技能（后台任务）+ 技能库。
      // 求职偏好也在这里：每次改完简历都要主动回看偏好是否需要跟着改（见简历指令）。
      return {
        ...conversation,
        ...memory,
        ...upload,
        ...skills,
        ...resumeTools(deps),
        ...skillTools(deps),
        ...preferenceTools(deps),
      };
  }
}

/**
 * 子 agent 的工具集：按角色复用对应模块的业务工具。
 *
 * 不含 conversation / memory / notify：
 * - 子 agent 的上下文是独立的，没有「当前对话」可查；
 * - AI SDK 的子 agent 不支持 toolApproval，浏览器写动作与邮件外发若进来会绕过
 *   现有审批门（AGENTS.md 硬约束 7 / 架构 §4）。所以浏览器只给**只读面**
 *   （browser_read / browser_tab）：抓 JD、查公司、看页面都在能力范围内，
 *   写动作与提交由 GoodJob 回到有审批门的会话里做。
 *
 * 上传只给只读的一对工具（upload_list / upload_read），固定读 GoodJob 会话的
 * 工作区 uploads/：子 agent 自己开会话时看不到那边，但派发它的任务常带着附件。
 */
export function subagentToolsFor(
  deps: AgentDeps,
  role: SubagentRole,
  targetId: string | null,
  /** 子 agent 自己的浏览器会话 key（与模块会话分开，按角色稳定）。 */
  browserKey: ConversationKey,
): ToolSet {
  const common = {
    ...uploadToolsAt(deps.uploadDir("orchestrator"), " GoodJob 会话的 uploads/ 目录"),
    // 子 agent 的技能集按角色算（role 本身就是场景名），不看 key 的后缀。
    ...subagentSkillTools(role as SkillScenario),
    ...browserTools(deps, browserKey, () => Date.now(), "read-only"),
  };
  switch (role) {
    case "job":
      return { ...jobWorkbenchTools(deps, targetId!), ...preferenceTools(deps), ...common };
    case "companies":
      return { ...companyTools(deps), ...common };
    case "jobs":
      return { ...jobTools(deps), ...common };
    case "resume":
      return { ...resumeTools(deps), ...skillTools(deps), ...preferenceTools(deps), ...common };
  }
}

/** 子 agent 的系统提示技能索引（与 `subagentToolsFor` 同一份集合）。 */
export { subagentSkillIndex } from "./skills";
