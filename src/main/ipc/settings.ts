import { ipcMain } from "electron";

import {
  IPC,
  type AppearanceSettings,
  type BrowserAgentSettingsDraft,
  type MarkdownSettings,
  type ModelCatalogQuery,
  type ModelSelection,
  type ModelsDraft,
  type NotificationDraft,
  type NotifyTestRequest,
  type OnboardingState,
  type PdfExportPayload,
  type ResumePdfSettings,
  type TaskRunOptions,
  type TaskType,
} from "@shared/types";

import { resolveExportTemplateId } from "../services/export-template";
import { listSystemFonts } from "../services/fonts";
import { exportPdf, fitPdfToOnePage, previewPdf } from "../services/pdf-export";
import { decodeConfigBundle, encodeConfigBundle, type ConfigBundle } from "../services/config-bundle";
import { lookupModelCatalog } from "../services/model-catalog";
import { readUsageStats } from "../services/usage-stats";
import { fetchModelList, testModel } from "../services/model-probe";
import type { IpcDeps } from "./deps";

export function registerSettingsIpc(deps: IpcDeps): void {
  const {
    notify,
    notifyStore,
    browser,
    browserSettings,
    models,
    preferences,
    root,
    getWindow,
  } = deps;
  const tasks = () => deps.manager.active().tasks;

  // —— 后台任务：状态事件主动推，重跑 / 发起用 invoke 拿即时回执 ——
  ipcMain.handle(IPC.tasksList, () => tasks().list());
  ipcMain.handle(
    IPC.tasksRun,
    (_event, type: TaskType, target: string, options?: TaskRunOptions) =>
      tasks().run(type, target, options),
  );
  ipcMain.handle(
    IPC.tasksRerun,
    (_event, taskId: string, options?: TaskRunOptions) => tasks().rerun(taskId, options),
  );

  // —— PDF 导出：隐藏窗口走渲染层 #export 路由（约定见 pdf-export.ts 文件头）——
  // 调用方没指定模板时跟随设置里的 Markdown 主题：预览与成品用同一套排版。
  // 排版参数没随 payload 带上来时用当前工作空间记住的那份（Agent 导出同一条路）。
  const pdfPayload = (payload: PdfExportPayload): PdfExportPayload => {
    const resumePdf = deps.manager.active().resumePdf;
    const templateId = resolveExportTemplateId(
      payload.templateId,
      preferences.markdown.themeId,
    );
    return {
      ...payload,
      templateId,
      layout: payload.layout ?? resumePdf.get(templateId),
    };
  };
  ipcMain.handle(IPC.pdfExport, (_event, payload: PdfExportPayload) =>
    exportPdf(getWindow(), pdfPayload(payload)),
  );
  ipcMain.handle(IPC.resumePdfGet, (_event, templateId?: string) =>
    deps.manager
      .active()
      .resumePdf.get(
        resolveExportTemplateId(templateId, preferences.markdown.themeId),
      ),
  );
  ipcMain.handle(
    IPC.resumePdfSave,
    (_event, settings: ResumePdfSettings, templateId?: string) =>
      deps.manager
        .active()
        .resumePdf.save(
          settings,
          resolveExportTemplateId(templateId, preferences.markdown.themeId),
        ),
  );
  ipcMain.handle(IPC.resumePdfFonts, () => listSystemFonts());
  ipcMain.handle(IPC.resumePdfPreview, (_event, payload: PdfExportPayload) =>
    previewPdf(pdfPayload(payload)),
  );
  ipcMain.handle(IPC.resumePdfFit, (_event, payload: PdfExportPayload) =>
    fitPdfToOnePage(pdfPayload(payload)),
  );

  // —— 通知（P3 M3）：配置 / 连通性测试。密码只在 main 解密，不回渲染层 ——
  ipcMain.handle(IPC.notifyGet, () => notifyStore.toPublic());
  ipcMain.handle(IPC.notifySave, (_event, draft: NotificationDraft) => notifyStore.save(draft));
  ipcMain.handle(IPC.notifyTest, (_event, request: NotifyTestRequest) =>
    notify.testConnection(request),
  );

  // —— 浏览器自动化（P4）：中止 + 设置（审计日志仍逐条写 logs/agent.log）——
  ipcMain.on(IPC.agentAbort, () => browser.abort());
  ipcMain.handle(IPC.agentSettingsGet, () => browserSettings.toPublic());
  ipcMain.handle(IPC.agentSettingsSave, (_event, draft: BrowserAgentSettingsDraft) =>
    browserSettings.save(draft),
  );
  ipcMain.handle(IPC.agentBackendGet, () => browser.backendStatus());
  ipcMain.handle(IPC.agentBackendRefresh, () => browser.backendStatus(true));
  // 护栏：设置页打开时拉一次；「解除锁定」只在用户明确点按后放开。
  ipcMain.handle(IPC.agentGuardGet, () =>
    browserSettings.guardStatus(Date.now(), browser.currentHost() || null),
  );
  ipcMain.handle(IPC.agentGuardUnlock, () => browserSettings.unlockGuard());

  // —— 配置分享：模型 + 语音（内含明文 Key）编成一段可粘贴字符串，只在 main 编解码 ——
  ipcMain.handle(IPC.configShareExport, async () => {
    const bundle: ConfigBundle = {};
    const sharedModels = await models.exportConfig();
    if (sharedModels !== null) bundle.models = sharedModels;
    const sharedVoice = await deps.voiceSettings.exportConfig();
    if (sharedVoice !== null) bundle.voice = sharedVoice;
    if (bundle.models === undefined && bundle.voice === undefined) {
      throw new Error("还没有可导出的模型或语音配置。");
    }
    return encodeConfigBundle(bundle);
  });
  ipcMain.handle(IPC.configShareImport, async (_event, text: unknown) => {
    if (typeof text !== "string") throw new Error("先粘贴配置分享字符串。");
    const bundle = decodeConfigBundle(text);
    const modelStats =
      bundle.models === undefined ? null : await models.importConfig(bundle.models);
    const voiceStats =
      bundle.voice === undefined ? null : await deps.voiceSettings.importConfig(bundle.voice);
    return {
      models: await models.toPublic(),
      voice: await deps.voiceSettings.toPublic(),
      summary: {
        providers: modelStats?.providers ?? 0,
        models: modelStats?.models ?? 0,
        voice: voiceStats !== null,
        keys: (modelStats?.keys ?? 0) + (voiceStats?.keys ?? 0),
      },
    };
  });

  ipcMain.handle(IPC.modelsGet, () => models.toPublic());
  ipcMain.handle(IPC.modelsSave, (_event, draft: ModelsDraft) => models.save(draft));
  ipcMain.handle(IPC.modelsSelect, (_event, selection: ModelSelection | null) => {
    // 手动选模型优先：清掉所有工作空间会话的自动切换结果。
    deps.manager.resetModelSessions();
    return models.selectDefault(selection);
  });
  // 子 Agent 默认模型与对话生效模型互不影响，不需要清会话状态。
  ipcMain.handle(IPC.modelsSelectSubagent, (_event, selection: ModelSelection | null) =>
    models.selectSubagentDefault(selection),
  );

  // —— 设置页的两个「试一下」：拉模型列表 + 测连通性。
  // 两者都只用已存配置：设置页在发请求前会先 flush 一次自动保存，
  // 所以用户刚敲进去的 Base URL / Key 已经在盘上了。
  ipcMain.handle(IPC.modelsProbeList, async (_event, providerId: string) => {
    const provider = await models.resolveProvider(providerId);
    if (provider === null) throw new Error("这个供应商还没有保存，稍等一下再试。");
    return fetchModelList(provider);
  });
  ipcMain.handle(IPC.modelsProbeTest, async (_event, providerId: string, modelId: string) => {
    const target = await models.resolveModel(providerId, modelId);
    if (target === null) throw new Error("这个模型还没有保存，稍等一下再试。");
    return testModel(target);
  });
  // models.dev 模型库：设置页输入 / 选中模型 ID 后查基础信息（不需要 Key）。
  ipcMain.handle(IPC.modelsCatalog, (_event, query: ModelCatalogQuery) =>
    lookupModelCatalog(root, query),
  );
  ipcMain.handle(IPC.modelsSetCompaction, (_event, value: number) =>
    models.setCompactionThreshold(value),
  );

  ipcMain.handle(IPC.appearanceGet, () => preferences.appearance);
  ipcMain.handle(IPC.appearanceSave, (_event, patch: Partial<AppearanceSettings>) =>
    preferences.saveAppearance(patch),
  );

  ipcMain.handle(IPC.onboardingGet, () => preferences.onboarding);
  ipcMain.handle(IPC.onboardingSave, (_event, patch: Partial<OnboardingState>) =>
    preferences.saveOnboarding(patch),
  );

  ipcMain.handle(IPC.markdownGet, () => preferences.markdown);
  ipcMain.handle(IPC.markdownSave, (_event, patch: Partial<MarkdownSettings>) =>
    preferences.saveMarkdown(patch),
  );

  // Token 用量统计（设置 → 用量统计）：不传 workspaceId 时跨工作空间合并；
  // 数据统计页传当前工作空间 id，只看这个空间的用量。
  ipcMain.handle(IPC.usageStatsGet, (_event, workspaceId?: unknown) => {
    const all = deps.workspaces.state().items.map((item) => item.id);
    const target =
      typeof workspaceId === "string" && all.includes(workspaceId) ? [workspaceId] : all;
    return readUsageStats(target);
  });
}
