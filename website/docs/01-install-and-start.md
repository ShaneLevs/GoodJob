---
title: 开始使用与安装
---

# 01 · 开始使用与安装

## 这是什么

GoodJob 是一个本地优先的求职工作台桌面应用。左栏是「GoodJob（Agent 首页）/ 求职偏好 / 模拟面试 / 面试语料库 / 记忆」五项，中栏是唯一常驻的 Agent 对话卡，简历、岗位、公司与任务流作为右栏页签出现在 GoodJob 首页右侧。它能读写你的 Markdown 简历、维护公司与岗位库、推进投递状态、生成面试话术、主持模拟面试，并在你批准后驱动浏览器抓取 JD、填表投递。

所有业务数据保存在本机 `~/.goodjob/` 目录里，只有你自己配置的模型 API、邮箱服务器和浏览器会接触网络。

## 系统要求

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| macOS | Apple Silicon（M 系列） | `GoodJob-<版本>-arm64.dmg` |
| macOS | Intel | `GoodJob-<版本>-x64.dmg` |
| Windows | 10 / 11 x64 | `GoodJob-<版本>-x64-setup.exe` |

安装包从 GitHub Releases 下载：<https://github.com/ShaneLevs/GoodJob/releases>。页面上的文件按「平台 + 架构」区分，实际安装的版本以「设置 → 关于」里显示的为准。

窗口最小尺寸为 1280 × 760。右栏默认 600 宽，可拖到 760；窄于 1280 时右栏会改成浮层抽屉。

## 安装 macOS 版本

1. 打开 `.dmg`，把 GoodJob 拖进「应用程序」。
2. 首次启动可能提示「无法验证开发者」或「已损坏，无法打开」。安装包没有 Apple Developer ID 签名（CI 用一张固定的自签证书签名，为的是让后续版本能自动更新），所以下载后的首次放行仍会被 Gatekeeper 拦住。处理方式：
   - 在「系统设置 → 隐私与安全性」里点「仍要打开」；或
   - 在终端执行：

     ```bash
     xattr -dr com.apple.quarantine /Applications/GoodJob.app
     open /Applications/GoodJob.app
     ```

   - 系统仍拒绝时，在本机补一个 ad-hoc 签名再打开：

     ```bash
     codesign --force --deep --sign - /Applications/GoodJob.app
     open /Applications/GoodJob.app
     ```

   这次放行只需要做一次；之后的版本通过自动更新安装，不再经过下载隔离检查。

3. 浏览器自动化依赖你本机安装的 EGO LITE：装好 GoodJob 后去「设置 → 浏览器」按提示安装并重新检测。

## 安装 Windows 版本

运行 `setup.exe`，按向导选择安装目录。若出现 SmartScreen 提示，点「更多信息 → 仍要运行」。

## 第一次启动会发生什么

1. 应用在用户目录下创建 `~/.goodjob/`，目录权限 0700、文件权限 0600。
2. 若工作区索引为空，自动创建一个名为「默认工作区」的工作区。
3. 该工作区里自动生成一份名为「我的简历」的主简历，内容是一份 Markdown 骨架（姓名、专业技能、工作经历等占位小节）。
4. 左栏默认停在「GoodJob」，中栏是空的对话卡，右栏默认出现简历页签。此时还没有配置模型，发送消息会得到「还没有可用的模型（llm_not_configured）」的提示，先按 [02 首次配置](./02-first-setup) 配一个模型。

## 同时运行多个实例

应用使用单实例锁：再次打开会聚焦已有窗口。需要并行试用（例如对照测试配置）时，用仓库里的 `./start-test.command --isolated` 启动隔离实例，它把数据放到仓库内的 `.tmp/test-home`，不会碰真实的 `~/.goodjob/`。

不带参数的 `./start-test.command` 用于手动走查开发构建：直接读取并写入正式数据 `~/.goodjob/`，但 Electron profile 仍放在 `.tmp/test-home`，不会和正式安装抢单实例锁。

```bash
./start-test.command             # 校验 + 构建 + 启动（直接使用正式数据）
./start-test.command --no-build  # 跳过构建直接启动
./start-test.command --isolated  # 启动隔离实例（数据在 .tmp/test-home）
./start-test.command --fresh     # 先清空 .tmp/test-home 再启动（配合 --isolated）
./start-test.command --check     # 只做类型检查与构建，不启动
```

## 自动更新

设置里的「关于」页负责版本信息与更新：

- 打包版本启动约 15 秒后自动检查一次 GitHub Releases，之后每 6 小时检查一次（可在「关于」里关掉「启动时自动检查」）。
- 发现新版本会自动在后台下载；下载完成后「关于」页出现「重启并安装」，退出应用时也会自动安装。
- 更新包要和当前安装的版本由**同一张证书**签名，macOS 才允许替换安装。早期 ad-hoc 签名的版本无法自动升级，需要手动覆盖安装一次带证书签名的版本，之后才能自动更新。
- 更新只访问 GitHub。简历、岗位、对话数据始终留在本机。
- 开发模式（未打包）下检查入口显示「开发模式」并禁用，这是预期行为。
- 检查超时为 30 秒；失败时「关于」页显示失败原因，可以稍后手动点「检查更新」。

## 卸载与数据

卸载应用不会删除 `~/.goodjob/`。要彻底清理，先退出应用，再手动删除该目录。删除前请确认里面没有你还要用的简历或岗位记录，删除后无法从应用内恢复。详见 [16 数据、持久化与导出](./16-data-and-export)。

## 下一步

- 配置模型并开始第一次对话：[02 首次配置](./02-first-setup)
- 认识界面布局：[03 界面与导航](./03-interface)
