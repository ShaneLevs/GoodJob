import { dialog, ipcMain } from "electron";

import {
  IPC,
  MAX_UPLOAD_FILES,
  UPLOAD_DOCUMENT_EXTENSIONS,
  UPLOAD_EXTENSIONS,
  UPLOAD_IMAGE_EXTENSIONS,
  conversationScope,
  isConversationScope,
  type ChatSendPayload,
  type ConversationKey,
  type ConversationScope,
  type DispatchAbortPayload,
  type PastedUploadFile,
  type WireMessage,
} from "@shared/types";

import {
  readUploadImageDataUrl,
  saveUploadBytes,
  saveUploadFile,
} from "../workspace/uploads";
import type { IpcDeps, SendToUi } from "./deps";

/** 对话里的图片缩略图宽度：气泡内只显示 32px，320px 在高分屏上也不糊。 */
const UPLOAD_PREVIEW_WIDTH = 320;

/** 本次还能收几个：缺省按上限，越界（0 / NaN / 小数）收敛到 1..MAX 之间。 */
function clampUploadCount(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return MAX_UPLOAD_FILES;
  return Math.max(1, Math.min(MAX_UPLOAD_FILES, Math.floor(limit)));
}

export function registerChatIpc(deps: IpcDeps, sendToUi: SendToUi): void {
  const { getWindow } = deps;
  const active = () => deps.manager.active();

  ipcMain.handle(IPC.chatSend, async (_event, payload: ChatSendPayload) => {
    // Fire and forget：chunk 流走 IPC.chatChunk，UI 保持响应。
    // 只把当前活动空间这一轮的 chunk 送给渲染层：切走之后由后台落盘接管，
    // 不能让 A 的流继续往 B 的对话里灌。
    const session = active();
    void session.runtime.send(payload, (event) => {
      // 只有「当前活动 + 渲染层自己发起」的这一轮才走 chunk；被 main 接管的
      // run 由 chat:progress 续显示，避免新页面收到一条它没有 transport 的流。
      if (
        deps.manager.activeId === session.paths.id &&
        !session.runtime.isOwned(payload.key)
      ) {
        sendToUi(IPC.chatChunk, event);
      }
    });
  });
  ipcMain.on(IPC.chatAbort, (_event, key: ConversationKey, runId?: string) =>
    active().runtime.abort(key, runId),
  );
  ipcMain.on(IPC.chatDetach, (_event, key: ConversationKey, workspaceId?: string) => {
    // 按会话所属工作空间精确投递：切换与卸载 IPC 的到达顺序不保证。
    const session =
      workspaceId === undefined ? active() : deps.manager.session(workspaceId);
    if (session === null) return;
    const runtime = session.runtime;
    runtime.markDetached(key);
    if (runtime.hasRunning()) runtime.takeOver(key);
  });
  ipcMain.handle(IPC.chatLive, (_event, key: ConversationKey) => {
    const session = active();
    const runtime = session.runtime;
    const snapshot = runtime.liveSnapshot(key);
    // 挂载时还有 run 在跑 = 这个页面不是发起者（切回来 / 重载）：交给 main 落盘。
    if (snapshot.running && !snapshot.owned) runtime.takeOver(key);
    return { ...runtime.liveSnapshot(key), workspaceId: session.paths.id };
  });
  ipcMain.handle(IPC.chatContext, (_event, key: ConversationKey) => active().runtime.context(key));
  ipcMain.handle(IPC.chatCompact, (_event, key: ConversationKey) => active().runtime.compact(key));

  // GoodJob 工作流：渲染层按当前对话 key 拉最近一次快照；执行中的增量走 workflow:event。
  ipcMain.handle(IPC.workflowGet, (_event, key: ConversationKey) => active().workflow.get(key));
  // 后台派发的子任务不随主 run 停：中止只针对这条对话。
  ipcMain.on(IPC.workflowAbort, (_event, key: ConversationKey) => active().workflow.abort(key));

  // 子任务回执：挂载时拉快照；变化（新回执 / 已投递）单向推送。
  ipcMain.handle(IPC.inboxGet, (_event, key: ConversationKey) => active().inbox.state(key));
  ipcMain.handle(IPC.inboxTake, (_event, key: ConversationKey) => active().inbox.takePending(key));

  // 派发活动：派发那一刻起就有东西可看（活动 + 回执一次取齐），之后靠事件增量。
  ipcMain.handle(IPC.dispatchGet, (_event, key: ConversationKey) => active().dispatchSnapshot(key));
  // 用户手动终止某个子 Agent：只停那一个任务；回执照常写回主对话。
  ipcMain.on(IPC.dispatchAbort, (_event, payload: DispatchAbortPayload) => {
    active().workflow.abortTask(payload.key, payload.activityId, payload.taskId);
  });

  ipcMain.handle(IPC.conversationsGet, (_event, key: ConversationKey) => {
    const session = active();
    const doc = session.conversations.get(key);
    return {
      key,
      messages: doc.messages,
      title: doc.title,
      updatedAt: doc.updatedAt,
      workspaceId: session.paths.id,
    };
  });
  ipcMain.handle(IPC.conversationsList, (_event, scope: ConversationScope) => {
    if (!isConversationScope(scope)) return [];
    return active().conversations.list(scope);
  });
  ipcMain.handle(IPC.conversationsCreate, (_event, scope: ConversationScope) => {
    if (!isConversationScope(scope)) throw new Error(`未知的会话场景：${String(scope)}`);
    return active().conversations.create(scope);
  });
  ipcMain.handle(IPC.conversationsRemove, (_event, key: ConversationKey) => {
    if (!isConversationScope(conversationScope(key))) return;
    const session = active();
    // 先停掉正在跑的 run，避免删除后还有 chunk / 收尾写入把文件补回来。
    session.runtime.abort(key);
    // 后台派发的子任务也停：它们不挂在 run 上，删完对话还会继续写收件箱。
    session.workflow.abort(key);
    session.workflow.dropActivities(key);
    session.inbox.remove(key);
    session.conversations.remove(key);
    // 会话的生效模型跟着对话一起消失，不留到下一次同 key 的新对话。
    session.modelSessions.reset(key);
  });
  // 写入带工作空间校验：页面卸载时的收尾写入可能晚于「切换工作空间」发生，那时绝不能
  // 把上一个工作空间的消息写进新工作空间。id 对不上就静默丢弃。
  ipcMain.handle(
    IPC.conversationsSync,
    (_event, key: ConversationKey, messages: WireMessage[], workspaceId?: string) => {
      const session = active();
      if (workspaceId !== undefined && workspaceId !== session.paths.id) return;
      // main 已接管这条 run 的落盘：页面卸载时的旧快照不能把它覆盖回去。
      if (session.runtime.isOwned(key) || session.runtime.hasOwnedSnapshot(key)) return;
      session.conversations.updateMessages(key, messages);
    },
  );

  // 上传 = 原样落盘到工作空间的 uploads/（唯一落点，父子 agent 与面试共用），
  // 不做任何解析；内容由 Agent 用 upload_list / upload_read 工具按需读取。
  ipcMain.handle(IPC.chatUpload, async (_event, limit?: number) => {
    const win = getWindow();
    const options = {
      title: "上传参考文件或图片",
      filters: [
        // 白名单只有一份（shared/types/chat.ts）：粘贴走同一套校验。
        { name: "文档与图片", extensions: [...UPLOAD_EXTENSIONS] },
        { name: "图片", extensions: [...UPLOAD_IMAGE_EXTENSIONS] },
        { name: "文档", extensions: [...UPLOAD_DOCUMENT_EXTENSIONS] },
      ],
      properties: ["openFile" as const, "multiSelections" as const],
    };
    const picked =
      win === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(win, options);
    if (picked.canceled || picked.filePaths.length === 0) return null;
    const session = active();
    const dir = session.paths.uploads;
    // 单次数量上限：先截断再落盘，超出的文件不复制进 uploads/。
    const take = clampUploadCount(limit);
    const chosen = picked.filePaths.slice(0, take);
    const uploaded = chosen.map((filePath) => saveUploadFile(dir, filePath));
    if (uploaded.length > 0) session.markActivity();
    return { uploaded, skipped: picked.filePaths.length - chosen.length };
  });

  // 粘贴进输入框的文件：内容随 IPC 发过来（渲染层没有文件路径），
  // 落点 / 命名 / 白名单 / 大小上限与上面的选择框完全一致。
  ipcMain.handle(
    IPC.chatUploadPasted,
    (_event, files: PastedUploadFile[]) => {
      const session = active();
      const dir = session.paths.uploads;
      // 渲染层已经按剩余额度截过，这里是硬上限兜底。
      const saved = files.slice(0, MAX_UPLOAD_FILES).map((file) => {
        try {
          return saveUploadBytes(dir, file.name, file.bytes);
        } catch (cause: unknown) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          throw new Error(`「${file.name}」上传失败：${reason}`);
        }
      });
      if (saved.length > 0) session.markActivity();
      return saved;
    },
  );

  // 对话里已发出的图片缩略图：只读工作空间 uploads/ 内的 png / jpg / jpeg，
  // main 缩到 320px 再给 data URL，渲染层不需要文件系统权限。
  ipcMain.handle(IPC.chatUploadPreview, (_event, fileName: string) =>
    readUploadImageDataUrl(active().paths.uploads, fileName, UPLOAD_PREVIEW_WIDTH),
  );
}
