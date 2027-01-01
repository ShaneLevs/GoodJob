# 创建 / 更新用户 Skill

把一个已经在对话里验证过的流程（或者用户明确描述的做法）整理成可复用的用户 Skill，保存到当前工作空间的 `skills/<name>/SKILL.md`。以后用户在 GoodJob 主对话输入 `/name` 选中它，Agent 才会读取并按它执行。

## 先判断要做什么

1. 如果用户说「把刚才那套操作整理成 Skill / 做成以后一键能用」：从当前对话上下文里提取实际做过的步骤、用到的 GoodJob 工具、对象（简历 / 岗位 / 公司 / 语料库等）、检查项、输出格式与边界。不要编造上下文里不存在的工具或能力。
2. 如果用户描述的是新流程：先确认目标、触发场景、输入、期望产出和不可做的事；缺少关键一步时简短追问，不要自己猜。
3. 如果用户想修改已有 Skill：先用 `skill_list` 看名字，再用 `skill_get` 读原文，合并修改后用 `skill_update` 写回；不要丢掉原有有效内容。

## 命名

- `name` 用简短、稳定、可读的英文小写 kebab-case（例如 `weekly-job-summary`、`boss-jd-import`），最长 64 字符；不能是内置名字（`skill-creator` / `resume-writing` / `resume-review` / `interview-prep` / `ego-browser`）。
- 同名的用户 Skill 会冲突：先用 `skill_list` 检查；已存在时要么换名字，要么走更新。
- 标题用简短中文，一句话摘要写清「什么时候用」。

## SKILL.md 格式（必须）

把完整 Markdown 放在 `skill_create` / `skill_update` 的 `content` 字段里，第一段是 frontmatter，然后是正文：

```markdown
---
name: weekly-job-summary
title: 每周岗位进展周报
description: 用户说「整理这周投递进展 / 生成周报」时使用
---

# 每周岗位进展周报

## 适用场景
...

## 输入
用户给出的时间范围 / 筛选条件；需要时先读岗位库与投递记录。

## 步骤
1. 调用 ...（写清工具名与关键参数）
2. ...
3. 按下面的格式输出

## 输出格式
...

## 边界与检查
- 只读取 / 只修改 ...；不发送邮件、不提交投递，除非用户明确要求并走审批。
- 不确定的数据如实说明，不编造。
```

写作要求：

- **可执行**：每条步骤直接对应 GoodJob 现有工具或明确的判断规则，不写空泛的「根据情况灵活处理」。
- **短而准**：只写真正影响结果的信息；长参考资料放到附加文件（`files` 里传 `references/xxx.md`），正文用一行指向它。
- **边界清楚**：说明哪些动作不做、哪些信息必须来自工具结果、哪些对外副作用需要确认。Skill 只是方法论，不会增加工具权限；不要把「调用不存在的工具」写进去。
- **不含敏感信息**：不要写密码、API Key、Cookie 或任何个人隐私凭据。

## 带脚本的 Skill

- 可以把 Python / Shell / Node 或其它脚本放进 `files`（如 `scripts/fetch.py`、`scripts/run.sh`），在 SKILL.md 步骤里写清相对路径与参数含义。
- 用户选中该 Skill 后，主 Agent 用 `skill_run({ name: "<skill名>", script: "scripts/fetch.py", args: [...] })` 执行（不限制脚本扩展名：优先按扩展名识别解释器，其次看首行 `#!` shebang，最后直接执行有可执行权限的文件）。
- 每次 `skill_run` 都会向用户展示完整命令、参数和脚本源码并弹审批，SKILL.md 里要写清「用户批准后运行」。脚本需要输出结果给 Agent 看时，优先提醒脚本把结果 `print` 到标准输出；脚本写到文件的产物（不管写在 /tmp、脚本工作目录还是别处）由主 Agent 用 `local_file_list` / `local_file_read` 只读读回（每次弹审批），所以 SKILL.md 要写清输出文件路径怎么给（参数或 stdout 里打印保存路径）。
- 不要写「调用 bash 工具」——GoodJob 没有通用 shell 工具，只有针对选中用户 Skill 的 `skill_run`。

## 工具

- `skill_list()`：列出已有用户 Skill（name / title / summary）。
- `skill_get({ name })`：读取某个用户 Skill 的完整文件，更新前先读。
- `skill_create({ name, content, files? })`：新建 Skill；`content` 是完整 SKILL.md，`files` 可选（`[{ path, content }]`，path 用相对路径，如 `references/checklist.md`）。
- `skill_update({ name, content, files? })`：更新已有 Skill 的 SKILL.md（需要时同时写附加文件）。
- `skill_delete({ name })`：删除 Skill；只有用户明确要求删除时才调用，删除前先确认名字。

## 完成后回复

- 告诉用户已经创建 / 更新了 `/name`（标题 + 一句话摘要），并说明以后在主对话输入 `/name` 选中它再描述任务即可。
- 如果只是更新，简述改了什么。
- 工具没有成功返回时如实报错，不要说已经创建完成。
