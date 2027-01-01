import {
  conversationScope,
  interviewKeyTarget,
  type ConversationKey,
  type SkillScenario,
  type SubagentRole,
} from "@shared/types";
import type { ToolSet } from "ai";

import type { AgentDeps } from "../deps";
import type { Skill } from "../skills/types";
import { conversationTools } from "./conversation";
import { corpusTools } from "./corpus";
import { historyTools } from "./history";
import { companyTools, jobTools } from "./domain";
import { egoTools } from "./ego";
import { exportTools } from "./export";
import { interviewReadTools, interviewSessionTools } from "./interview";
import { jobWorkbenchTools } from "./job";
import { localFileTools } from "./local-files";
import { mainAgentTools } from "./orchestrator";
import { panelTools } from "./panels";
import { planTools } from "./plan";
import { preferenceTools } from "./preferences";
import { resumeTools, scoringTools, skillTools } from "./resume";
import {
  browserTools,
  memoryReadTools,
  memoryTools,
  notifyTools,
  uploadTools,
  uploadToolsAt,
} from "./shared";
import { skillLibraryTools, skillManageTools, skillRunTools, subagentSkillTools } from "./skills";
import { todoTools } from "./todos";

/**
 * 主 Agent 的工具面（P8）。
 *
 * 分层依据是「有没有实时性要求 / 有没有审批门」，不是按业务领域切：
 * - **简历共编**（read / write / 定制稿 / 话术）留在主 Agent：`ResumeEditorCard`
 *   就是为人机共编设计的（冲突条 / 自动快照 / 未保存提示）。派给子 agent 会让
 *   每次小改变成 3 次 LLM 往返，用户在右栏盯着却 10~20 秒看不到变化。
 * - **浏览器与邮件**必须留在主 Agent：AI SDK 的子 agent 不支持 `toolApproval`，
 *   写动作进来会绕过审批门（硬约束 7）。
 * - **求职偏好**是即时配置（"以后别推外包"），派一圈反而怪。
 * - **面板**只有主 Agent 能碰 UI。
 * - **岗位 / 公司 CRUD、流水线、招呼语、评分任务**也留给主 Agent：本地数据写入
 *   不经过审批门，一条数据的建档 / 改档 / 推进本来一步就能做完——以前全派给子
 *   agent，连「把这条岗位标记已投递」都要绕一轮，明显更慢。子 agent 的工具面仍然
 *   保留同一套，供确实需要后台批量处理的场景使用。
 */
export function toolsFor(
  deps: AgentDeps,
  key: ConversationKey,
  _lastActivityAt: () => number,
  selectedSkills: readonly Skill[] = [],
): ToolSet {
  // 场景决定工具集；key 里的线程后缀只影响会话落盘 / 浏览器任务绑定。
  const scope = conversationScope(key);

  // 面试会话：限定人格 + 面试工具，不给记忆 / 派发 / 浏览器 / 面板。
  const interviewKey = interviewKeyTarget(scope);
  if (interviewKey !== null) {
    return {
      ...conversationTools(deps, key),
      ...uploadTools(deps, key),
      ...skillLibraryTools(key),
      ...interviewSessionTools(deps, interviewKey),
    };
  }

  // 只有 `agent` 是主 Agent：它是唯一从渲染层可达的 scope（面试在上面的分支里）。
  // 其它残留 key（旧 scope / 子 agent 内部 key）不该经由 runtime 拿到审批类工具——写动作
  // 必须走主会话的审批门，所以这里退化成只读上下文，绝不回落到完整主 Agent 工具面。
  if (scope !== "agent") {
    return {
      ...conversationTools(deps, key),
      ...uploadTools(deps, key),
      ...skillLibraryTools(key),
    };
  }

  // 主 Agent（`agent`）：唯一对话入口。
  return {
    // 上下文：会话回查 / 记忆 / 上传 / 技能
    ...conversationTools(deps, key),
    // 历史对话：列对话 / 读指定对话 / 跨对话搜关键词（只读）
    ...historyTools(deps, key),
    ...memoryTools(deps),
    ...uploadTools(deps, key),
    ...skillLibraryTools(key, selectedSkills),
    ...skillManageTools(deps),
    ...skillRunTools(deps, key, selectedSkills),
    // 本机文件只读（主 Agent 独享，每次强制审批）：读 Skill 脚本写在任意位置的产物
    ...localFileTools(),
    // 模拟面试记录：主 Agent 只读查看全部面试的逐轮问答与复盘总评（不能改）
    ...interviewReadTools(deps),
    // 派发（workspace_overview + 后台 / 阻塞两种派发 + 状态 / 中止）
    ...mainAgentTools(deps, key),
    // 任务清单（To Do 清单）：主 Agent 长任务的工作计划，显示在输入框上方
    ...planTools(deps, key),
    // 面板
    ...panelTools(deps),
    // 求职偏好
    ...preferenceTools(deps),
    // 岗位 / 公司本地数据：简单建档 / 改档 / 推进自己直接做，不绕子 Agent
    ...companyTools(deps),
    ...scoringTools(deps),
    ...jobTools(deps),
    // 面试语料库：主 Agent 完整读写与批量生成（corpus_list / get / create / create_many / update / delete）
    ...corpusTools(deps),
    // 待办事项：主 Agent 完整读写（提醒 / 备注按钮 / 时间均可设定）
    ...todoTools(deps),
    // 审批类：浏览器原始脚本（ego_skill / ego_run）+ 邮件两件
    ...egoTools(deps, key),
    ...notifyTools(deps),
    // 简历共编（主简历 / 定制稿 / 话术）
    ...resumeTools(deps),
    ...skillTools(deps),
    // 导出（任意内容 → 用户授权目录；写动作挂审批）
    ...exportTools(deps),
  };
}

/**
 * 子 agent 的工具集：按角色复用对应模块的业务工具。
 *
 * 不含 conversation / notify / 面板，记忆只有只读面（memory_read / worklog_list / worklog_read）：
 * - 子 agent 的上下文是独立的，没有「当前对话」可查；记忆写入口只留在主 Agent，
 *   因为「只有用户要求时才记住」这条规则在无人对话的子 agent 里无法生效；
 * - AI SDK 的子 agent 不支持 toolApproval，浏览器写动作与邮件外发若进来会绕过
 *   现有审批门（AGENTS.md 硬约束 7）。所以浏览器只给**只读面**
 *   （browser_read / browser_tab）：抓 JD、查公司、看页面都在能力范围内，
 *   写动作与提交由主 Agent 回到有审批门的会话里做。
 *
 * 上传与主 Agent 读同一份：按发起对话隔离，子 Agent 读的是 originKey 对应对话的
 * uploads 子目录，不必再解释「你读不到那个目录」。
 */
export function subagentToolsFor(
  deps: AgentDeps,
  role: SubagentRole,
  targetId: string | null,
  /** 子 agent 自己的浏览器会话 key（与模块会话分开，按角色稳定）。 */
  browserKey: ConversationKey,
  /** 发起这次派发的对话 key：上传目录按它取，子 agent 才读得到用户刚传的文件。 */
  originKey?: ConversationKey,
): ToolSet {
  const common = {
    // 记忆与工作日志是工作空间级、父子共用的一份：子 agent 只有只读面（没有记忆写入口）。
    ...memoryReadTools(deps),
    ...uploadToolsAt(
      deps.uploadDir(originKey),
      originKey === undefined
        ? "工作空间 uploads/ 目录"
        : "本次任务所属对话上传的文件（只读）",
    ),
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
      return { ...jobTools(deps), ...preferenceTools(deps), ...common };
    case "resume":
      return {
        ...resumeTools(deps),
        ...skillTools(deps),
        ...scoringTools(deps),
        ...preferenceTools(deps),
        ...common,
      };
  }
}

/** 子 agent 的系统提示技能索引（与 `subagentToolsFor` 同一份集合）。 */
export { subagentSkillIndex } from "./skills";
