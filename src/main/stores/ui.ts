import fs from "node:fs";

import {
  defaultWorkspaceUi,
  reviveWorkspaceUi,
  type WorkspaceUiState,
} from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";

/**
 * 右栏页签状态（`<workspace>/ui.json`，0600）：侧栏 / 右栏开合、右栏宽度、
 * 打开的页签与当前页签。
 *
 * 跟着工作空间走——每个工作空间看的是一批不同的岗位与简历，页签自然不同。
 * 每个会话各持一份（WorkspaceSession 构造时读各自的文件）；文件不存在（首启）
 * 就用默认布局（右侧停着主简历）。
 *
 * 写入是"整份覆写"：状态很小，渲染层每次变更都把完整快照交回来，不做增量合并，
 * 免得两侧各记半份事实。
 */
export class UiStore {
  private workspace: WorkspacePaths;
  private state: WorkspaceUiState | null = null;

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.state = null;
  }

  get(): WorkspaceUiState {
    if (this.state !== null) return this.state;
    this.state = this.read();
    return this.state;
  }

  save(next: WorkspaceUiState): WorkspaceUiState {
    // 再过一遍收敛：渲染层传什么都不能让面板宽度越界或出现重复页签。
    const clean = reviveWorkspaceUi(next);
    writeJsonFile(this.workspace.ui, clean);
    this.state = clean;
    return clean;
  }

  private read(): WorkspaceUiState {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.workspace.ui, "utf8"));
      return reviveWorkspaceUi(raw);
    } catch {
      // 首启 / 文件坏了：给默认布局，下次保存时写出来。
      return defaultWorkspaceUi();
    }
  }
}
