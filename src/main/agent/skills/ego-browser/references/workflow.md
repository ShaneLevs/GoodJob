# 浏览器操作流程

## 一次动作的完整形状

```json
{ "kind": "open", "url": "https://www.zhipin.com/job_detail/xxx.html" }
```

工具入参是**一个对象**，`kind` 决定其余字段。没有「批量」入口：一次调用只做一件事。

## 顺序与等待

最难的部分不是点击，是「什么时候该等」。判断标准只有一条：**你要读的东西是否已经出现**。

- 导航之后要读内容：`snapshot` 之前用 `wait` 的 `load: "load"`，或直接 snapshot 看是否已经有目标节点。SPA 首屏经常在 `load` 之后才渲染，snapshot 拿到空壳就补一次 `wait` 的 `text`。
- 点击后要等新页面 / 新面板：先 `wait` 的 `text`（等目标文案出现），再 snapshot。
- 只等元素出现 / 可点：`wait` 的 `ref`。
- 明确知道要等多久（很罕见）：`wait` 的 `ms`，上限 15 秒。不要用它替代可观测条件。

不要用固定 sleep 堆时间。等不到就说明判断错了，回头 snapshot 看页面实际停在哪。

## ref 的生命周期

| 事件 | 旧 ref |
| --- | --- |
| `open` / `reload` / `back` / `forward` | 全部失效 |
| `browser_tab` 的 `new` / `switch` / `close` | 全部失效 |
| 页面自身的路由跳转、弹层打开、列表重渲染 | 多数失效 |
| 单纯 `scroll` | 保留 |
| 同一页面内的 `get` / `is` | 保留 |

失效的表现通常是「找不到元素」或点到了别的节点。处理方式只有一个：重新 snapshot，用新的 ref。**不要**把同一个 ref 重试三次。

## 定位元素的四条路

1. snapshot 里的 ref —— 首选，最稳。
2. `get` 的 `selector`（CSS）—— 读文字 / 属性 / 数量 / 位置。
3. `browser_act` 的 `find` —— 不知道 CSS 时按语义找：`role`（如 `button`）、`text`（可见文案）、`placeholder`、`label`、`testid`，再给一个 `action`（`click` / `fill` / `type` / `hover` / `focus` / `check` / `uncheck`）。
4. 坐标点击（`mouse`）—— 最后手段，只在 canvas / 地图 / 富文本编辑器这类没有 DOM 语义的页面用。

`find` 的 `text` 匹配是子串匹配，多个候选会报歧义。文案太常见时（「提交」「确定」）先用 snapshot 看上下文，再补 `role` 或 `name` 收窄。

## 表单

- 输入框：`fill`（整体覆写，推荐）或 `type`（模拟逐字输入，触发输入法 / 联想时用）。
- 下拉框：`select`，`values` 传可见文本或 value 都行，多选传数组。
- 勾选框：`check` / `uncheck`。不知道当前状态时先 snapshot 看 `checked`。
- 提交前必须重新 snapshot 一次，确认所有字段都填对了——表单经常在你填下一个字段时清掉上一个。
- 提交走 `browser_submit`，不要用 `browser_act` 的 `click` 点提交按钮。

## iframe

EGO LITE 的 snapshot 会把可见 iframe 的内容一起打出来。ref 在那个 iframe 的子树里有效；跨 iframe 用 `find` 时，顶层文档找不到才会搜 frame。遇到 iframe 里的表单填不进去，先确认 snapshot 里有没有它的节点。

## 弹窗与对话框

- 页面内的 DOM 弹层（同意条款、引导蒙层）：snapshot 里能看到，按普通节点处理（点关闭按钮）。
- 浏览器原生对话框（`alert` / `confirm` / `prompt`）：会中断脚本，必须处理。内嵌后端不提供对话框工具——遇到时停下，把情况告诉用户。
- 新窗口 / 新标签：`browser_act` 的 `click` 传 `newTab: true` 会把链接开成我们的新标签，然后 `browser_tab` 的 `list` 确认。

## 滚动

- 想读折叠以下的内容：`scroll` 向下，再 snapshot。
- 想点折叠以下的元素：EGO LITE 的 `click` / `fill` / `hover` 会自动滚入视口，不用先滚。内嵌后端可能需要 `scrollintoview` 再重新 snapshot。
- snapshot 末尾出现「还有内容在视口下方」时，说明节点被省略了，不是没有。

## 多站点任务

一个网站一个标签。顺序：

1. `browser_tab` 的 `list` 看现有标签。
2. 目标站已有标签就 `switch`，没有就 `new`（带 url）。
3. 每个站点的操作自成一段，段落之间不要混用 ref。

## 收尾

任务做完要做的三件事：

- 把结果如实讲出来：打开了哪个页面、读到了什么、哪些没读到。
- 有产出（JD、公司信息、调研结论）就用对应模块的工具落进工作区，别只留在对话里。
- 没做完的部分说清楚卡在哪：登录、验证码、页面结构不一样、被限速。

不要为了「看起来完整」而补写没读到的内容。
