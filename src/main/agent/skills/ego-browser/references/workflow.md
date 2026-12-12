# 浏览器操作流程（脚本模式）

## 一轮脚本的形状

```js
const task = await useTaskSpace(`${process.env.GOODJOB_EGO_SPACE_PREFIX} 查岗位`);
// 已有 http(s) 页面就接着用；只有 chrome://newtab 之类不可操作的页面时才新建。
const existing = (await task.tabs()).find((tab) => /^https?:/i.test(tab.url));
const page = existing?.page ?? await task.newPage();
await page.goto("https://www.liepin.com/");
await page.waitForSelector("loc=role:link", { timeout: 15000 }).catch(() => undefined);
console.log(await page.snapshot());
```

站点只是示例（这里用猎聘），BOSS 直聘 / 智联招聘 / 前程无忧 / 拉勾同样适用。把「动作 → 等待 → 观察」放进同一轮，snapshot 打在最后。下一轮从 EGO 输出的最后一行 TaskSpace 摘要恢复页面。

## 等待

判断标准只有一条：你要读的东西是否已经出现。

- 导航：`goto()` 已经等 `load`，别再补一个固定等待。
- 新页面 / 新面板：`waitForSelector` 等目标元素出现，或等旧元素 `state: "hidden"`。
- URL 变化：`waitForURL`。
- 其他页面状态：`waitForFunction`。它返回 true，不返回函数结果；要读值用 `evaluate`。
- 不要用 `waitForTimeout` 代替可观测条件；等不到就说明判断错了，回头 snapshot。

## ref 的生命周期

| 事件 | 旧 ref |
| --- | --- |
| `goto` / `reload` / 前进后退 | 全部失效 |
| 切标签 / 关标签 | 全部失效 |
| 页面自身路由跳转、弹层打开、列表重渲染 | 多数失效 |
| 单纯滚动 | 保留 |

失效的表现通常是「找不到元素」。处理方式只有一个：重新 `snapshot()`，用新的 ref。不要重试同一个 ref 三次。

## 定位元素

1. snapshot 里的 ref（`@12` / `ref=12`）——首选。
2. `loc=role:button[name='登录']`——语义定位，最抗改版。
3. `loc=css:...` / 裸 CSS——结构稳定时用。
4. `text=...`——可见文案；太常见（「提交」「确定」）时先用 snapshot 看上下文。
5. `xpath=...`——最后手段。

`click` / `fill` / `hover` 会自动把目标滚入视口，不用先滚。

## 表单

- 输入框：`fill`（整体覆写）或 `keyboard.type`（模拟逐字输入）。
- 下拉框：`selectOption`，可以传 value、`{ label }` 或索引；多选传数组，`null` / `[]` 清空。
- 勾选框：点 ref 或用 `loc=role:checkbox`；不确定状态先 snapshot。
- 提交前重新 snapshot 确认字段都在——页面经常在填下一项时清掉上一项。

## 弹窗与标签

- DOM 弹层：snapshot 里能看到，按普通节点点关闭。
- 原生对话框：`page.acceptDialog()` / `page.dismissDialog()`。
- 新窗口 / 新标签：先挂 `const popupPromise = page.waitForEvent("popup")`，再点击，然后 `const popup = await popupPromise`；popup 的 label 在下一行 TaskSpace 摘要里。
- 多站点：一个网站一个标签，用 `task.newPage()` / `task.page(label)`，不要在同一标签来回覆盖。

## 上传与下载

- 上传：见 SKILL.md「附件」。
- 下载：`const downloadPromise = page.waitForEvent("download")`，点击触发后取下载对象。**不要**用 fs 把下载内容挪到别处。

## 收尾

- 目标完成：`task.finish({ keep: [] })` 关掉自己的空间（硬性要求，别把 TaskSpace 留在 EGO LITE 里）；需要留给用户看的结果页才写 `keep: ["p2"]`。
- 确认放弃 / 不再重试 / 用户说停：同样 finish 关掉，并在回复里说明。
- 把结果如实讲出来：打开了哪个页面、读到了什么、哪些没读到。
- 有产出（JD、公司信息、调研结论）用对应业务工具落进工作空间。
- 没做完的说清楚卡在哪：登录、验证码、页面结构不一样、被限速。
- 不要为了「看起来完整」补写没读到的内容。
