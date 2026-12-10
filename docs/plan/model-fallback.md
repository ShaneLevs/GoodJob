# 模型自动切换（auto fallback）

> 状态：2026-12-10 已实现并验收。本文件是 spec，不是实施记录；偏差回写到本文件头部。
> 实施偏差：设置页拖动排序用原生 HTML5 `draggable` + `GripVertical` 手柄，未引入
> dnd-kit（功能一致，只少了键盘排序）；`toolCall: false` 现在会原样落盘并被候选链跳过，
> `undefined` 仍按可用处理。
> 上游：`docs/ARCHITECTURE.md` §4（AgentRuntime）与 §8（分期任务）、
> `docs/PRODUCT.md` §7（路线图）、`AGENTS.md` 的「AI 能力只走 AI SDK」与验证约定。
> 本文使用的词汇：主 Agent、子 Agent、工作流、会话 key（`ConversationKey`）、
> 当前模型、候选链、生效模型、自动切换。

## Problem Statement

用户配置了多个模型（通常是同一家中转的多个模型，或主供应商 + 备用供应商）之后，
一条长任务跑到一半突然报错——Key 失效、模型下线、429、网关 5xx、单次请求超时——
现在只能整轮失败，用户重新选模型、重新发指令，前面几十步工具调用白做。

需求是：**在单次对话里执行长任务（包括子 Agent）时，某个模型调用报错就自动切到下一个可用模型；
切换只对当前对话有效，不改变用户选择的默认模型，下次新对话仍然用用户选的模型。**

这不是「catch 到 error 就重跑整轮」：长任务里有大量已经完成的工具调用与落库结果，
外层重跑会丢进度，还可能重复写简历 / 重复建岗位 / 重复提交。切换必须发生在**模型调用层**，
并且只在**失败前没有产出正文 / 工具调用**时安全重放。

## 已拍板决策

1. **作用域：会话级**。按 `ConversationKey` 保存在 main 内存里，不写 `models.json`。
   同一对话后续消息继续用切过去的模型；新对话 / 新线程回到全局默认；重启 / 切工作区清空。
2. **默认开启**。`models.json` 增加 `autoFallback` 字段，默认 `true`；设置页提供开关。
3. **顺序直接复用设置页可见顺序**。供应商按左栏从上到下，供应商内部按模型列表从上到下；
   候选链 = 当前模型优先，其余按这个嵌套顺序拍平。停用 / 缺 Key / 能力不满足的跳过。
4. **设置页支持拖动排序**：供应商列表与模型列表都可以拖，顺序就是权重。
   `models.json` 不需要新增 `order` 字段——数组顺序本来就是顺序。
5. **本期范围只覆盖聊天链路**：主 Agent + 子 Agent。后台评分任务（匹配度 / 完整性 /
   招呼语）与日报没有会话 key，继续用全局默认模型；如果以后要覆盖，需要单独的「全局候选链」。

## 行为规格

### 1. 什么错误才切换

| 情况 | 处理 |
| --- | --- |
| 连接失败 / DNS / TLS / 网络错误 | 切换 |
| 单次 AI 调用超时（现有 `AiCallTimeoutError`，重试用尽后） | 切换 |
| 401 / 403 / 404 / 429 / 5xx | 切换 |
| 供应商流里的 `error` part（还没出正文） | 切换 |
| 模型不支持当前请求（如不支持 tools） | 切换 |
| 用户主动中止（`abortSignal` / 用户点停止） | 不切换，原样结束 |
| 工具执行错误 / 工具参数错误 | 不切换，让模型看到错误自己修 |
| 结构化输出校验失败（`NoObjectGeneratedError`） | 不切换，后台任务有自己的纠正重试 |
| Prompt / 类型校验失败（我们自己的 bug） | 不切换，换模型也救不了 |
| 内容安全拦截 / 输出长度截断（`length`） | 不切换，不是传输失败 |

实现上用一个集中分类函数 `isFallbackEligibleError(error, signal)`，不要在各处零散判断。
`APICallError.statusCode`、`RetryError`（取内部错误）、`AiCallTimeoutError` 都要覆盖。

### 2. 候选链怎么来

起点：

- 该会话已有生效模型 → 从它开始；
- 否则 `defaultModel`；
- 否则 `pickActive()`（第一个启用供应商的第一个启用模型）。
- 生效模型已被删除 / 停用 / 缺 Key 时：起点回退到 `defaultModel`，
  再不可用则第一个启用模型；不要让会话卡在已失效的模型上。

展开顺序：

1. 起点模型；
2. 所有启用供应商（按 `models.json` 数组顺序）；
3. 每个供应商内所有启用模型（按数组顺序）；
4. 去掉起点重复项。

过滤：

- 供应商 `enabled`、模型 `enabled`；
- `missingApiKey === false`（远程供应商必须有 Key）；
- 当前消息带图片时 `vision === true`；
- `toolCall` 目前未填时是 `undefined`：**未知按可用处理**，不要因为没填就排除；
- 同 `providerId + modelId` 去重。

`autoFallback === false` 时只返回起点一个候选，其余逻辑不变。

候选链为空时沿用现有报错：`llm_not_configured` 或「供应商还没有填写 API Key」。

### 3. 单次调用内怎么切

**非流式 `doGenerate`**：失败且可切换 → 直接试下一个候选；成功即返回。

**流式 `doStream`**：

- 先缓冲「还没出内容」的 part：`stream-start`、`response-metadata`、`text-start`、
  `reasoning-start`、`tool-input-start`、`raw`。
- 一旦已经出现 `text-delta` / `reasoning-delta` / `tool-call` 等正文或工具内容，
  **不再切换**，按失败结束——避免界面出现「前半段答案 + 后半段重来」。
- 失败发生在出内容之前：取消当前 reader、丢弃缓冲 part、切到下一个候选重新开流。
- 所有候选都失败：把最后一个错误 / 聚合错误交回上层，至少让用户看到每家失败的原因。
- 用户中止：立刻结束，不切换。

这套逻辑与 `src/main/agent/model-timeout.ts` 里的 `createRetryingStream` 同源。
**复用/抽取 `isContentOrTerminalPart` 判断，不要复制两份。**

### 4. 切换后的参数适配

候选模型能力可能不同，切换时按候选修正参数：

- `maxOutputTokens = min(当前参数, candidate.maxOutputTokens)`；
- 候选不是推理模型时去掉 `reasoning`（否则严格中转会 400）；
- `providerOptions` 原样传；不同供应商的 key 自然被忽略；
- 图片：候选链在构建时已经过滤掉非视觉模型；
- 上下文预算：`prepareStep` 里按**当前生效候选**的 `contextWindow` 算阈值，
  不要一直拿初始模型窗口去套备用模型。

### 5. 会话状态与生命周期

`ModelSessionStore`（main 内存）保存 `ConversationKey → 生效模型`：

- **可用才提交**：非流式成功返回；流式在首次出正文时视为该候选可用并提交
  （即使随后断裂也保留，下一轮仍从它开始；如果下一轮开头就失败，再自动切）。
  没出内容就失败的候选不提交。
- 子 Agent 与主 Agent 共用同一个 `ModelSessionStore`，子 Agent 切成功也会写回；
- 并发子 Agent 不做全局锁：每个 model 实例有自己的局部 index，成功才 commit。
  两个任务各自切到不同可用模型时，后提交的生效；两者都是可用模型，不需要回滚。
- 以下时机清空：
  - 用户手动在 Composer 选模型（`modelsSelect`）→ 清空全部，手动选择优先；
  - 删除对话 → 清该 key；
  - 切换工作区 → 清空全部；
  - 应用重启 → 内存自然清空。
- **永远不写 `models.json` 的 `defaultModel`**。新对话继续用用户原来选的模型。

### 6. 子 Agent 继承

现状：`WorkflowService.executeSubagent()` 调 `requireActiveModel(this.deps.models)`，读全局默认。
改为：

- `executeSubagent(...)` 增加 `key: ConversationKey`（发起对话的 key）；
- `runSubagent()` 增加 `key`，由 `subagent_run` 工具传入；
- `subagent_dispatch` / `workflow_dispatch` / `workflow_run` 已经有 key，继续传递；
- 子 Agent 的模型也走 `createLanguageModelChain(...)`，共享同一个会话状态。

这样主 Agent 切到 B 后，后续子 Agent 从 B 开始；子 Agent 自己失败也会切，并把成功模型写回同一会话。

### 7. 用户可见性

主 Agent 切换时，在流里插入一条 `data-model-fallback` part：

```ts
{
  type: "data-model-fallback",
  data: {
    from: { providerName: string; modelName: string },
    to: { providerName: string; modelName: string },
    reason: string,
  },
}
```

- 不加 `transient`，让它随消息落盘，重新打开对话也能看到「本次对话已切换」。
- `convertToModelMessages` 默认忽略未知 data part，不会进模型上下文。
- `ChatPanel` 增加一行和「上下文已压缩」同级的系统提示，例如：
  「供应商 A / 模型 X 调用失败，本次对话已切换到供应商 B / 模型 Y」。
- 子 Agent 的切换写 `model:fallback` 日志；实时弹窗可选加一条提示（v1 不做也不影响功能）。

### 8. 日志

统一写 `logEvent` 与 `chat.log`：

```
event: "model:fallback"
source: "agent" | "subagent"
trace: runId / 子任务 key
from: { provider, model }
to: { provider, model }
mode: "generate" | "stream"
error: 截断后的错误文本
```

这样日志页能按来源筛出「今天哪些模型被切掉过」。

## 架构与数据流

```
AgentRuntime.send
  └─ ModelSessionStore.chainFor(key, { needsVision })
       └─ ModelsStore.resolveChain(start, { autoFallback, needsVision })
            └─ ResolvedModel[]
                 └─ createLanguageModelChain(targets, ctx, state, callbacks)
                      ├─ candidate 0: withLogging(withCallTimeout(buildModel))
                      ├─ candidate 1: withLogging(withCallTimeout(buildModel))
                      └─ withModelFallback(targets, state, onSwitch, onSuccess)
                           └─ ToolLoopAgent / generateText
```

关键点：

- **不在 `AgentRuntime` 外层 catch 后重跑整轮**。外层重跑会丢 step 与工具结果。
- AI SDK 的 `streamRetries` 会重跑当前 step，但复用同一个 `stepModel`，不能换模型；
- `prepareStep` 可以按 step 换 `model`，但失败的这次调用不会重新走 `prepareStep`。
  所以主方案必须是模型中间件。

## 开工前阅读顺序

新会话接手时按这个顺序读，避免凭记忆写 AI SDK 7：

1. `AGENTS.md` 的硬约束 8 / 知识库 / 验证一节。
2. `docs/ARCHITECTURE.md` §4（AgentRuntime）与 §8（分期任务）。
3. `src/main/agent/model-provider.ts`、`src/main/agent/model-timeout.ts`。
4. `src/main/agent/runtime.ts` 的 `send` / `maybeCompact` / `context` / `compact`。
5. `src/main/agent/workflow.ts` 的 `executeSubagent` / `runSubagent` / `runDetached`。
6. `src/main/stores/models.ts` 的 `pickActive` / `toResolved` / `save`。
7. `src/main/agent/tools/orchestrator.ts`、`src/main/app/context.ts`。
8. `src/renderer/src/components/settings/ModelsSettings.tsx`。
9. `src/renderer/src/components/chat/ChatPanel.tsx`。
10. AI SDK 7 文档：`node_modules/ai/docs/03-ai-sdk-core/40-middleware.mdx`、
    `node_modules/ai/docs/03-agents/04-loop-control.mdx`。
11. `scripts/p11-model-timeout-smoke.mjs` 作为 mock 模型 / jiti 冒烟模板。

## 实施阶段

### 阶段 1：模型层与会话状态

- `src/main/stores/models.ts`
  - `ModelsConfig` / `StoredModels` 增加 `autoFallback`（读默认 true，保存时省略则保留旧值）。
  - 增加 `resolveChain(start, { autoFallback, needsVision })`。
  - 暴露当前默认选择（`defaultSelection()` 或复用 `pickActive()` 的公开版本）。
- `src/shared/types/models.ts`
  - `ModelsConfig.autoFallback: boolean`
  - `ModelsDraft.autoFallback?: boolean`
- 新文件 `src/main/agent/model-fallback.ts`
  - `isFallbackEligibleError(error, signal)`
  - `ModelSessionStore`（`chainFor` / `commit` / `reset` / `resetAll`）
  - `withModelFallback(...)`：`wrapGenerate` / `wrapStream`，缓冲、切换、参数适配
  - `createLanguageModelChain(...)` 或把 chain 组装放在 `model-provider.ts`
- `src/main/agent/model-provider.ts`
  - 保留现有 `createLanguageModel(target, ctx)`；
  - 新增 chain 版本：每个候选各自挂 timeout + logging，最外层挂 fallback。

### 阶段 2：主 Agent 接入

- `src/main/agent/runtime.ts`
  - `send()`：先取会话链，再决定 `target`；图片在选模型前先算出来。
  - `prepareStep`：按当前候选算上下文预算。
  - `onSwitch`：写日志 + 发 `data-model-fallback` 提示。
  - `onSuccess`：`ModelSessionStore.commit(key, target)`。
  - `maybeCompact` / `context` / `compact`：使用会话生效模型，而不是 `models.resolveActive()`。
- `src/main/agent/deps.ts` / `src/main/app/context.ts`
  - 注入 `modelSessions`（或 `modelRouter`）。
- `src/main/ipc/chat.ts`
  - 删除对话时 `modelSessions.reset(key)`。
- `src/main/ipc/workspace.ts`
  - 切工作区时 `modelSessions.resetAll()`。
- `src/main/ipc/settings.ts`
  - `modelsSelect` 时 `modelSessions.resetAll()`。

### 阶段 3：子 Agent 接入

- `src/main/agent/workflow.ts`
  - `executeSubagent` 接收 `key`，用会话链建模型。
  - `runSubagent` 增加 `key`；`runDetached` / `runWorkflow` 传递 key。
- `src/main/agent/tools/orchestrator.ts`
  - `subagent_run` / `workflow_run` 把当前 `key` 传下去。
- 子 Agent 的 `onSwitch` 只写日志；可选在 `TaskLiveTrace` 里加一条提示。

### 阶段 4：设置 UI（开关 + 拖动排序）

- `src/renderer/src/components/settings/ModelsSettings.tsx`
  - 顶部（自动压缩按钮旁）加 `autoFallback` 开关：
    「主模型报错时自动切换备用模型」。说明顺序 = 下方列表顺序，切换不改变默认模型。
  - `ModelsSnapshot` 增加 `autoFallback`；`save()` 调
    `window.goodjob.models.save({ providers, autoFallback })`。
  - 供应商列表：`DndContext` + `SortableContext` + `useSortable`，左侧 `GripVertical` 手柄；
    `dragEnd` 后 `arrayMove` 并 `scheduleSave(next)`。
  - 模型列表：同一套，拖完 `patchProvider(provider.id, { models: next })`。
  - 传感器：`PointerSensor`（`activationConstraint: { distance: 4 }`，避免点击选中被拖走）
    + `KeyboardSensor` + `sortableKeyboardCoordinates`。
  - 拖动只改本地数组，走现有 autosave；不需要新 IPC。
- 依赖：`@dnd-kit/core`、`@dnd-kit/sortable`、`@dnd-kit/utilities`。
  如果与当前 React 19 的类型 / 运行时冲突，退回原生 HTML5 `draggable` + 手柄，
  功能不变（牺牲一点键盘排序体验）。
- 注意：Composer 的模型下拉也按这个顺序分组，所以拖动会同时改变选择器顺序和 fallback 顺序。

### 阶段 5：提示与测试

- `src/renderer/src/components/chat/ChatPanel.tsx`
  - 渲染 `data-model-fallback` 系统行（样式参考 `CompactNoticeRow`）。
- `scripts/p13-model-fallback-smoke.mjs`
  - 用 jiti 直跑 main TS，mock `LanguageModelV4`，不启动 Electron、不连真模型。
- 更新 `AGENTS.md` 验证清单与 `docs/plan/README.md`。

## 文件改动清单

| 文件 | 改动 |
| --- | --- |
| `src/main/stores/models.ts` | `autoFallback` 读写；`resolveChain`；默认选择公开 |
| `src/shared/types/models.ts` | `ModelsConfig.autoFallback`；`ModelsDraft.autoFallback` |
| `src/main/agent/model-fallback.ts` | **新增**：错误分类、会话状态、fallback 中间件 |
| `src/main/agent/model-provider.ts` | chain 版本的模型组装 |
| `src/main/agent/runtime.ts` | 主 Agent 接入、预算、通知、commit |
| `src/main/agent/workflow.ts` | 子 Agent 接入、key 传递 |
| `src/main/agent/tools/orchestrator.ts` | `subagent_run` / `workflow_run` 传 key |
| `src/main/agent/deps.ts` | 注入模型会话状态 |
| `src/main/app/context.ts` | 实例化并接线 |
| `src/main/ipc/chat.ts` | 删除对话清状态 |
| `src/main/ipc/workspace.ts` | 切工作区清空 |
| `src/main/ipc/settings.ts` | 手动选模型清空 |
| `src/renderer/src/components/settings/ModelsSettings.tsx` | 开关 + 两处拖动排序 |
| `src/renderer/src/components/chat/ChatPanel.tsx` | 切换提示行 |
| `package.json` / `pnpm-lock.yaml` | dnd-kit 三件套 |
| `scripts/p13-model-fallback-smoke.mjs` | **新增**冒烟 |
| `AGENTS.md` / `docs/plan/README.md` | 验证清单与计划索引 |

## 测试计划

### 纯函数 / 中间件冒烟（不启动 Electron）

`node scripts/p13-model-fallback-smoke.mjs` 至少覆盖：

1. 第一个模型 401 → 第二个成功；`defaultModel` 没被改写。
2. 所有候选都失败 → 聚合错误包含每个候选的原因。
3. 用户主动中止 → 不切换、只调用一次。
4. 流式失败在 `stream-start` 之后、正文之前 → 丢弃缓冲、切第二个成功。
5. 流式已经出 `text-delta` 后失败 → 不重放，按失败结束。
6. 带图片消息 → 非视觉候选被跳过。
7. 推理模型切换到非推理模型 → 参数里去掉 `reasoning`。
8. `autoFallback: false` → 只有起点一个候选。
9. 候选链顺序 = `resolveChain` 的输入顺序；停用 / 缺 Key 被跳过。
10. 子 Agent 与主 Agent 共享会话状态：子 Agent 切到 B 后，主 Agent 下一次从 B 开始。

### 回归

- `node scripts/p11-model-timeout-smoke.mjs`（timeout 与 fallback 组合后仍成立）
- `node scripts/p9-step-limit-smoke.mjs`
- `node scripts/p6-inbox-dispatch-smoke.mjs`
- `node scripts/p11-subagent-abort-smoke.mjs`（子 Agent 中止不被 fallback 吞掉）

### 构建与界面

```bash
pnpm typecheck
pnpm build
```

浅色 / 深色各看一遍：

- 设置 → 模型设置：自动切换开关、供应商拖动、模型拖动、关闭弹窗重开顺序保持。
- 主对话：模拟 A 失败切 B，提示行出现；下一条消息不再撞 A；新对话回到 A。
- 子 Agent：活动条 / 实时弹窗里子任务继续完成；主对话下一条从 B 开始。

## 边界与非目标

- **不改** `models.json` 的 `defaultModel`。
- **不把** fallback 状态持久化到 `conversations/*.json` 或 `models.json`；重启即回默认。
- **不做** 后台评分任务 / 日报的 fallback（没有会话 key）。
- **不做** 跨供应商的独立备用列表；顺序就是设置页列表顺序。
- **不做** 已经出正文后的无痕重放；这种情况按失败结束。
- **不做** 供应商级健康探测 / 熔断；只有真实调用失败才切。
- 429 这类瞬时错误 v1 采用「立即切」；如果日志里发现频繁误切，再给每个候选加一次重试。

## 验收标准

1. 配置 A、B 两个模型，A 返回 401：第一轮自动切到 B 并继续跑完，界面看到切换提示。
2. 同一对话下一条消息直接从 B 开始，不再先撞 A。
3. 新开对话 / 重启应用后，默认模型仍是 A（或用户原本选择的模型）。
4. 子 Agent 内部模型失败也会切，结果照常回到主对话；主对话后续使用切换后的模型。
5. `autoFallback` 关闭时，行为与现在一致（A 的报错直接呈现）。
6. 已经输出正文后失败：不重放、不重复工具调用，错误如实上报。
7. 供应商 / 模型拖动排序落盘；模型下拉顺序、候选链顺序、`pickActive` 顺序一致。
8. `pnpm typecheck && pnpm build` 通过；新增冒烟与现有相关冒烟全绿。

## 开放实现细节（不是产品决策，实施时按代码现状定）

- 429 / 5xx 是否每个候选先重试一次再切：v1 先立即切，日志观察后再调。
- `prepareStep` 是否直接读取 `ModelSessionStore` 的当前候选，还是在 model 中间件里暴露
  `currentTarget()`：两种都能做，优先选择不把状态散落到多个闭包里的写法。
- 子 Agent 切换是否在实时弹窗里显示：v1 只写日志，不影响功能。
- 设置页拖动排序是否抽成 `SortableList` 小组件：只有两处使用，先内联，重复第三次再抽。
