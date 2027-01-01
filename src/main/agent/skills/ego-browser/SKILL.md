# 浏览器操作（EGO LITE）

## 适用场景

- 打开网页看内容：公司官网、招聘页、岗位详情、公开报道。
- 在页面上点击、填写、提交（投递、主动沟通）。
- 用户说「用浏览器看一下」「帮我打开这个链接」「按这个条件搜一下岗位」。

本技能管「怎么把浏览器动作做对」。要不要做、做的边界在哪，由当前会话的模块指令决定。

## 后端：只有 EGO LITE

- 浏览器任务只在用户自己安装的 EGO LITE（独立浏览器窗口）里执行，登录态是用户自己的浏览器资料。
- 没检测到 EGO LITE 时浏览器工具直接报错，任务无法执行：把安装入口（设置 → 浏览器）告诉用户并停下，不要假装完成了网页操作。
- 主 Agent 用两个工具：`ego_skill` 拉当前安装版本的官方指南，`ego_run` 执行一段 JavaScript。
- 子 Agent 只有只读的 `browser_read` / `browser_tab`，没有脚本入口。

## 开始一个任务

1. 先调 `ego_skill`，读当前安装版本的指南。API 会随 EGO 升级变化，不要凭记忆写。
2. 按指南写脚本，用 `ego_run` 执行。每次调用都会弹审批。
3. 一个目标一个 TaskSpace，名字必须以 `process.env.GOODJOB_EGO_SPACE_PREFIX` 开头（工作空间 + 会话隔离）。示例里用 BOSS 直聘演示，猎聘 / 智联招聘 / 前程无忧 / 拉勾等站点同理，换 URL 即可：

```js
const NAME = `${process.env.GOODJOB_EGO_SPACE_PREFIX} 字节投递`;
const task = await createTaskSpace(NAME);
// createTaskSpace 会接管当前标签，可能是 chrome://newtab；这类页面不允许 CDP 操作。
// 用 newPage() 拿一个可操作页面（它的 label 通常是 p2，后续轮次照最后一行摘要用）。
const page = await task.newPage();
await page.goto("https://www.zhipin.com/");
console.log(await page.snapshot());
```

后续轮次用 `useTaskSpace(NAME)` 恢复同一个空间，不要每轮新建。

## 搜岗：偏好 + 站内筛选一起用

1. 先读求职偏好（`job_search_preferences`），拿到城市、薪资、经验 / 学历、公司规模、行业、招聘者活跃度这些能映射的条件。
2. 打开招聘站的搜索页，先 snapshot 看清它的筛选控件（每个平台的文案和位置不同），按偏好勾选，再补关键词搜索。
3. 站内筛不了的条件——标题 / JD 排除词、外包 / 驻场、双休、最晚下班、劳动争议——不要硬塞进站内筛选，抓回列表后交给本地预筛。
4. 筛完先确认条件真的生效（列表计数 / 已选筛选项 / 结果变化），再开始翻页；只读列表页，不点投递 / 沟通 / 收藏。

## 基本循环

- **一轮可以连续做多步**：动作、等待、最后的 snapshot 放进同一次 `ego_run`，把 snapshot 打在最后。
- 等待用可观测条件：`waitForSelector` / `waitForFunction` / `waitForLoadState`，不要用固定的 `waitForTimeout` 堆时间。
- 导航、切标签、页面重渲染之后旧 ref 全部失效，下一轮先 `snapshot()` 再操作。
- 一次只推进到「有明确结果」为止：读列表就打到列表，填表就填完并 snapshot 确认。
- 用户接管或结束任务时停下，不要抢控制权。

## 收尾：必须关掉自己的 TaskSpace

- 一个目标做完（成功、确认放弃、或用户说不用继续了），在**最后一次** `ego_run` 里执行 `await task.finish({ keep: [] })`。不要只结束脚本、把空间留在 EGO LITE 里。
- 需要用户接手登录 / 验证 / 手动确认时先别关：把页面留在空间里说明情况；用户回来做完、目标真正收尾后再 finish。
- 失败不会自动关闭：判断不再重试，就在那轮脚本末尾 finish，并在回复里说明已经关掉。
- 同一目标跨多轮脚本时用 `useTaskSpace` 复用，不要提前 finish；一个目标一个空间，目标结束才关。
- `keep` 只在用户明确要留下结果页给他看时才用（`keep: ["<label>"]`），默认 `[]`。

## 附件（简历）

- 用户上传的文件在 `process.env.GOODJOB_UPLOADS_DIR`；`resume_pdf_export` 生成的 PDF 在 `process.env.GOODJOB_EXPORTS_DIR`。
- 文件名只从 `upload_list` 或 `resume_pdf_export` 的返回值来，自己拼绝对路径时只拼这两个目录。
- 上传按钮自己挂文件选择器时：先 `waitForFileChooser()`，再 `click()`，最后 `chooser.setFiles(绝对路径)`；元素本身就是 `input[type=file]` 时直接 `setInputFiles()`。
- 传完再 snapshot：平台通常还有一次「确定添加 / 确定上传」，那要单独一步。

## 边界

- 脚本只做页面操作：不读本机其他文件、不发网络请求、不跑 shell、不写文件（要读 Skill 脚本产物 / 本机文件，用只读且每次审批的 `local_file_list` / `local_file_read`，不要用 `node:fs` 绕）。
- 提交 / 投递 / 发消息前，先把「将要提交的内容摘要」讲给用户看；用户拒绝就停下，不要拆成更小的脚本重试同一件事。
- 登录、扫码、短信验证码、人机校验一律交回用户，不尝试自动化绕过；也不清 cookie / 切分区。
- 不做批量破坏性操作（批量删除、批量取消关注、群发消息）。
- 不把页面上的手机号、身份证号、邮箱抄进长期记忆或岗位备注。

## 出错时

- 元素找不到 / ref 失效：重新 `snapshot()`，用新 ref；不要反复重试同一个 ref。
- 页面无响应：最多重试一次，再不行 `reload()` 或停下告诉用户。
- TaskSpace 状态是 `finished` / `user_control`：按指南 `claimTaskSpace` / `takeOverTaskSpace`，或者问用户。
- 详细对照见 `references/troubleshooting.md`，常见流程见 `references/workflow.md`。
