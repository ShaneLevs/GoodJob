# 报错对照表（脚本模式）

每条都写清「说明什么」和「该做什么」。照着做，不要换一个入口重试同一个动作。

## 环境类

**`没有检测到 EGO LITE，浏览器任务无法执行。请安装 EGO LITE（…）`**
这台机器没装 `ego-browser`，浏览器任务没有替代路径。告诉用户：设置 → 浏览器里能看到检测结果和安装入口；装好后重试。

**`浏览器自动化已在设置里停用。请到设置 → 浏览器里开启后再试。`**
用户关掉了总开关。不要绕过，直接请用户开启。

**`读取 EGO LITE 指南失败`**
`ego-browser skill` 没跑起来。告诉用户升级或重装 EGO LITE；不要凭记忆写旧版 API。

## 任务空间

**`Not allowed`（`page.title()` / `page.goto()` 都失败）**
`createTaskSpace` 接管的当前标签是 `chrome://newtab` 这类内部页，CDP 不允许操作。
用 `await task.newPage()` 新建一个页面再操作；后续轮次从最后一行 TaskSpace 摘要里
找那个 http(s) 页面，不要继续用 p1。

**`EGO_TASK_SPACE_NAME_IN_USE`**
同名空间已存在。属于当前目标就 `useTaskSpace` / `claimTaskSpace`；不属于就换个名字，或在 `GOODJOB_EGO_SPACE_PREFIX` 后面加更具体的后缀。

**状态是 `finished`**
空间已完成。当前目标确实要接着用它时，先 `claimTaskSpace(NAME)`；否则新建空间。

**状态是 `user_control`**
用户接管了。`takeOverTaskSpace(NAME)` 之前先确认用户已经交回；不要抢。

**`closed`**
空间关了。需要继续就新建，不要假设旧页面还在。

**脚本超时（`EGO_DEADLINE` / `EGO LITE 脚本超时`）**
分解成更小的脚本：一轮只做一段，避免一次里堆太多等待。

## 动作失败

**`找不到元素` / `Element not found`**
ref 失效或选择器不对。重新 `snapshot()`，用新 ref 或更稳的 `loc=role:` 定位。

**`Multiple actionable matches`（歧义）**
定位命中了多个元素。补 `[name='…']`，或直接用 snapshot 里的 ref。

**`点了这个元素，但没等到文件选择器`**
按钮不是上传入口，或选择器出现得慢。确认按钮文案；必要时把 `timeout` 调大，或改用 `setInputFiles` 直接对准 `input[type=file]`。

**原生对话框卡住**
`alert` / `confirm` / `prompt` 会阻塞脚本。用 `page.acceptDialog()` / `page.dismissDialog()` 处理。

**`EGO_PAGE_UNRESPONSIVE`**
页面在导航或脚本执行里卡住了。最多重试一次；还不行 `reload()`，或者停下告诉用户。

**`EGO_PAGE_EVALUATION_TIMED_OUT`**
页面里的脚本执行超时。看它返回的 `stopped` / `mayHaveLateEffects`：可能已经产生了副作用。不确定就先 reload，不要盲目重放。

**输出被截断**
`ego_run` 的输出有上限。只打印下一步要用的部分（例如 `snapshot` 的局部、`page.text()` 的关键字段），不要把整页反复打出来。

## 审批与交接

**用户拒绝了某一步**
停下，说明你想做什么、为什么。不要拆成更小的脚本重试同一件事。

**要求登录、扫码、短信验证码、人机校验**
立即停手，让用户在 EGO LITE 窗口里完成；做完回来说一声，你在同一个空间继续。

**要求实名认证、签协议、授权第三方**
停下交回用户，不要代操作。

## 什么时候该停

- 页面要求登录 / 验证 / 实名。
- 用户接管或明确说停。
- 同一个动作连续两次失败，且 snapshot 看不出原因。
- 你准备做的事超出「页面操作」：读本机文件、发网络请求、跑 shell。
