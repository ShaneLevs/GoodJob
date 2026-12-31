import { useCallback, useEffect, useRef, useState } from "react";

import { Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, PanelRight } from "lucide-react";

import egoLiteLogo from "@/assets/ego-lite.png";

import {
  DEFAULT_MARKDOWN_THEME_ID,
  DEFAULT_PANEL_RATIO,
  defaultPanelFilters,
  defaultWorkspaceUi,
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  panelIdFor,
  type AppearanceSettings,
  type BrowserBackendStatus,
  type ChatFocus,
  type ConversationKey,
  type MarkdownSettings,
  type ModelSelection,
  type ModelsConfig,
  type PanelFilterUpdate,
  type PanelFilters,
  type PanelRef,
  type TaskState,
  type TodoAction,
  type UploadedFileMeta,
  type VoiceSettings,
  type WorkspaceUiState,
  type WorkspacesState,
} from "@shared/types";
import { DEFAULT_CUSTOM_COLOR } from "@shared/theme-color";

import { MarkdownThemeProvider } from "@/components/document/MarkdownTheme";
import { RecordNavigationContext } from "@/components/chat/RecordNavigation";
import type { RecordLinkTarget } from "@/lib/record-id";
import { getDocumentTemplate } from "@/components/document/templates";
import { OnboardingDialog } from "@/components/onboarding/OnboardingDialog";
import { SettingsModal, type SettingsSection } from "@/components/settings/SettingsModal";
import { PanelDock } from "@/components/shell/PanelDock";
import { TaskFlightLayer } from "@/components/shell/task-flight";
import { Sidebar } from "@/components/shell/Sidebar";
import { TasksBadge } from "@/components/shell/TasksBadge";
import { ThemeApplier } from "@/components/shell/ThemeApplier";
import { UpdateReadyDialog } from "@/components/shell/UpdateReadyDialog";
import { WindowControls } from "@/components/shell/WindowControls";
import { ModuleActiveContext } from "@/components/modules/shared/module-page";
import { CorpusPage } from "@/components/modules/corpus/CorpusPage";
import { InterviewPage } from "@/components/modules/interview/InterviewPage";
import { JobSearchPage } from "@/components/modules/job-search/JobSearchPage";
import { MemoryPage } from "@/components/modules/memory/MemoryPage";
import { StatsPage } from "@/components/modules/stats/StatsPage";
import { TodoPage } from "@/components/modules/todos/TodoPage";
import { AgentPage } from "@/components/modules/orchestrator/AgentPage";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ModuleKey } from "@/config/modules";
import {
  applyAgentStepEvent,
  resolveTopbarMode,
  statusLabel,
  type BrowserTopbarMode,
} from "@/lib/browser-backend";
import {
  firstIncompleteStep,
  ONBOARDING_TOTAL,
  onboardingCompletedCount,
  type OnboardingSignals,
} from "@/lib/onboarding";
import { resolveDark } from "@/lib/theme";

const UI_SAVE_DELAY_MS = 250;

/**
 * 三栏布局的宽度门槛：左栏 174 + 对话 380 + 右栏 600 + 间距 ≈ 1180，留一点余量。
 * 窗口窄于这个值时右栏改成浮层抽屉，不挤压对话列（见渲染层的 `narrow` 分支）。
 */
const NARROW_LAYOUT_WIDTH = 1280;

export function App() {
  const [models, setModels] = useState<ModelsConfig | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspacesState | null>(null);
  const [appearance, setAppearance] = useState<AppearanceSettings>({
    themeMode: "system",
    colorTheme: "neutral",
    customColor: DEFAULT_CUSTOM_COLOR,
    fontSize: 13,
    markdownPreviewDark: false,
    closeToTray: true,
  });
  const [markdown, setMarkdown] = useState<MarkdownSettings>({
    themeId: DEFAULT_MARKDOWN_THEME_ID,
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 设置弹窗落点：侧边栏进来是外观，对话区的模型菜单进来直接看模型。 */
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("appearance");
  /**
   * 外观改动的落盘队列：本地状态即时生效，连续改动（拖色盘、敲字号）防抖后
   * 合并成一次保存；只让最新一次响应回写，避免旧响应把刚选的颜色盖回去。
   */
  const appearanceSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAppearancePatch = useRef<Partial<AppearanceSettings>>({});
  const appearanceSaveSeq = useRef(0);

  /** 新手引导：看过一次后不再自动打开（标记在 preferences.json）。 */
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingInitialStep, setOnboardingInitialStep] = useState(0);
  /** 语音面试的配置状态：既用来判断引导第 3 步，也用来算设置里的 n/总数。 */
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  /**
   * 当前主简历是否已经有真实内容：引导第 5 步的完成判据。新建工作空间自带一份
   * starter，所以不能只看简历条数；上传后 Agent 写入 / 手动编辑会把它变成 true。
   */
  const [resumeStarted, setResumeStarted] = useState(false);
  /** 是否已经授权过导出目录：引导第 4 步的完成判据，全局设置。 */
  const [exportReady, setExportReady] = useState(false);
  /**
   * 要**直接发给**主 Agent 的一条消息（自动开始一轮，不经过输入框）。等 AgentPage
   * 的对话加载好再发，发完由它清空（App 不直接碰 useChat）。
   *
   * 目前只有新手引导选完简历后的第一条消息会直接发送。
   * 面板里的按钮（含简历面板的「写入在线简历」）都只填输入框（`chatDraft`），
   * 由用户补充目标网站 / 确认后自己按下发送。
   */
  const [autoSend, setAutoSend] = useState<{
    id: string;
    text: string;
    uploads: UploadedFileMeta[];
  } | null>(null);

  /** 右栏页签状态：main 是唯一的落盘方，这里是它的编辑器（改动节流回写）。 */
  const [ui, setUi] = useState<WorkspaceUiState>(() => defaultWorkspaceUi());
  const uiSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最近一次「Agent 点亮页签」的令牌：PanelDock 据此闪一次，不重复闪。 */
  const [panelPulse, setPanelPulse] = useState<{ id: string; token: number } | null>(null);
  const panelPulseToken = useRef(0);
  const panelPulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 岗位 / 公司列表的筛选条件：住在 App 里而不是面板组件里。
   * 这样切页签、关掉右栏都不会丢，Agent 的 `panel_filter` 也能在面板没挂载时先把条件放好。
   */
  const [panelFilters, setPanelFilters] = useState<PanelFilters>(() => defaultPanelFilters());
  /** 事件回调里取最新 ui，避免连续两条 main 推送互相覆盖。 */
  const uiRef = useRef(ui);
  uiRef.current = ui;

  /** 当前模块：`agent`（唯一对话入口）/ `interview` / `jobSearch` / `corpus` / `memory` / `stats`。 */
  const [activeModule, setActiveModule] = useState<ModuleKey>("agent");
  /*
   * 模块页常驻（懒挂载一次，之后只切可见性）：会话状态住在页面里的 useChat 实例上，
   * 卸载一次就等于把这个会话的流打断、消息丢在内存里——切模块不该有这种副作用。
   */
  const [mountedModules, setMountedModules] = useState<ModuleKey[]>(() => ["agent"]);
  /** 面试模块的一次性定位：从岗位面板发起后跳过去并选中这场面试，选中即清。 */
  const [interviewFocus, setInterviewFocus] = useState<string | null>(null);
  /** 对话里点击记录 ID 时，跳到模块页并定位到对应记录的待处理请求。 */
  const [corpusFocus, setCorpusFocus] = useState<string | null>(null);
  const [todoFocus, setTodoFocus] = useState<string | null>(null);
  const [cityProfileFocus, setCityProfileFocus] = useState<string | null>(null);
  /** 填进主对话输入框的提示词（不自动发送）；由 AgentPage 消费一次。 */
  const [chatDraft, setChatDraft] = useState<string | null>(null);
  /** 待办备注「前往面试」的一次性请求：切到主 Agent 岗位面板后自动弹出模拟面试发起弹窗。 */
  const [todoInterviewRequest, setTodoInterviewRequest] = useState<{
    jobId: string;
    token: number;
  } | null>(null);
  const todoInterviewToken = useRef(0);
  /**
   * 主 Agent 页当前选中的对话 key（由 AgentPage 上报）。
   * 右栏「任务流」页签按它订阅工作流；null 表示对话还没加载出来。
   */
  const [activeConversationKey, setActiveConversationKey] = useState<ConversationKey | null>(null);
  /** 是否有浏览器任务在跑（agent:step 的 status 事件）：顶栏胶囊据此显示「执行中」。 */
  const [agentRunning, setAgentRunning] = useState(false);
  /**
   * main 的 EGO LITE 检测结果（`agent.getBackendStatus`）：决定顶栏右侧胶囊
   * 显示「已就绪 / 未安装」。null = 还没测出来 / 测失败。
   */
  const [backendStatus, setBackendStatus] = useState<BrowserBackendStatus | null>(null);
  /** 后台任务注册表快照（顶栏「任务」角标汇总用）。 */
  const [tasks, setTasks] = useState<TaskState[]>([]);
  /**
   * 窗口是否窄于三栏门槛：窄窗时右栏改成浮层抽屉，不挤压对话列。
   * 读 `innerWidth` 而不是 `devicePixelRatio` 缩放前的主区宽度——主区宽度会跟着
   * 左栏开合与面板宽度变，而浮动抽屉的判据应该只跟"窗口本身装不装得下三栏"有关。
   */
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.innerWidth < NARROW_LAYOUT_WIDTH,
  );
  /**
   * 右栏属于主 Agent：求职偏好与模拟面试是独立页面，不展示数据面板。
   * 页签状态照旧留在 `ui` 里，切回 GoodJob 时原样恢复。
   */
  const panelsVisible = ui.panelOpen && activeModule === "agent";

  useEffect(() => {
    void window.goodjob.models.get().then(setModels);
    void window.goodjob.workspace.get().then(setWorkspaces);
    void window.goodjob.appearance.get().then(setAppearance);
    void window.goodjob.onboarding.get().then((state) => {
      if (!state.completed) setOnboardingOpen(true);
    });
    void window.goodjob.voice.getSettings().then(setVoice).catch(() => undefined);
    void window.goodjob.resume
      .list()
      .then((state) => setResumeStarted(state.started))
      .catch(() => undefined);
    void window.goodjob.exports
      .folders()
      .then((state) => setExportReady(state.folders.length > 0))
      .catch(() => undefined);
    // 旧版 / 已下线主题的 id 在这里收敛成当前注册表里的 id，顺手写回偏好；
    // 否则设置页下拉的 value 与存储值不一致，重选同一个主题不会触发保存。
    void window.goodjob.markdown.get().then((settings) => {
      const themeId = getDocumentTemplate(settings.themeId).id;
      setMarkdown({ ...settings, themeId });
      if (themeId !== settings.themeId) {
        void window.goodjob.markdown.save({ themeId }).then(setMarkdown);
      }
    });
    void window.goodjob.ui.get().then(setUi);
  }, []);

  // 页签状态写回：整份覆写 + 节流（拖宽度时每一帧都写一次没必要）。
  const changeUi = useCallback((next: WorkspaceUiState): void => {
    uiRef.current = next;
    setUi(next);
    if (uiSaveTimer.current !== null) clearTimeout(uiSaveTimer.current);
    uiSaveTimer.current = setTimeout(() => {
      uiSaveTimer.current = null;
      void window.goodjob.ui.save(next);
    }, UI_SAVE_DELAY_MS);
  }, []);

  /** 让右栏页签闪一次（App 持有事件订阅，右栏收起时也不会丢消息）。 */
  const pulsePanel = useCallback((id: string): void => {
    panelPulseToken.current += 1;
    setPanelPulse({ id, token: panelPulseToken.current });
    // 闪完就清掉：避免之后因布局切换 / 重新挂载把同一次点亮又闪一遍。
    if (panelPulseTimer.current !== null) clearTimeout(panelPulseTimer.current);
    panelPulseTimer.current = setTimeout(() => {
      panelPulseTimer.current = null;
      setPanelPulse(null);
    }, 1800);
  }, []);

  /** 面板里手动改筛选（清空 / 换城市）：与 Agent 的 panel_filter 写同一份状态。 */
  const updatePanelFilter = useCallback((update: PanelFilterUpdate): void => {
    setPanelFilters((prev) =>
      update.kind === "jobs"
        ? { ...prev, jobs: update.filter }
        : { ...prev, companies: update.filter },
    );
  }, []);

  /**
   * 把「用户此刻在看什么」（右栏页签 / 是否可见 / 列表筛选）实时推给 main，
   * 由主 Agent 的 `panel_list` 工具按需查询；不再随每条消息贴进上下文。
   */
  useEffect(() => {
    const focus: ChatFocus = {
      active: ui.panels.find((panel) => panel.id === ui.activePanelId) ?? null,
      open: ui.panels,
      filters: panelFilters,
      visible: panelsVisible,
    };
    window.goodjob.ui.reportFocus(focus);
  }, [ui.panels, ui.activePanelId, panelFilters, panelsVisible]);

  /**
   * Agent 的面板事件在 App 处理：右栏可能正收着（PanelDock 未挂载），
   * 订阅放在常驻的 App 里才不会丢。`panel_open` 现在真的会切到那个页签，
   * 但已经正看着时不重复闪；筛选条件也先落在 App，等面板挂载后原样套用。
   */
  useEffect(() => {
    const offOpen = window.goodjob.ui.onPanelOpen((panel: PanelRef) => {
      const previous = uiRef.current;
      const known = previous.panels.some((item) => item.id === panel.id);
      const switched = previous.activePanelId !== panel.id;
      if (!known || !previous.panelOpen || switched) {
        changeUi({
          ...previous,
          panelOpen: true,
          panels: known ? previous.panels : [...previous.panels, panel],
          activePanelId: panel.id,
        });
        pulsePanel(panel.id);
      }
    });
    const offClose = window.goodjob.ui.onPanelClose((panel: PanelRef) => {
      const previous = uiRef.current;
      // 不关当前聚焦那个：那会在用户眼皮底下抽走他正在看的东西。
      if (previous.activePanelId === panel.id) return;
      if (!previous.panels.some((item) => item.id === panel.id)) return;
      changeUi({
        ...previous,
        panels: previous.panels.filter((item) => item.id !== panel.id),
      });
    });
    const offFilter = window.goodjob.ui.onPanelFilter((update: PanelFilterUpdate) => {
      updatePanelFilter(update);
    });
    return () => {
      offOpen();
      offClose();
      offFilter();
    };
  }, [changeUi, pulsePanel, updatePanelFilter]);

  // 退出时别把定时器留在后面（它只影响一次视觉脉冲）。
  useEffect(
    () => () => {
      if (panelPulseTimer.current !== null) clearTimeout(panelPulseTimer.current);
    },
    [],
  );

  // 主简历内容状态：引导第 5 步与设置里的 n/总数 都看它；Agent 写入 / 手动编辑后推送。
  useEffect(() => {
    const refresh = (): void => {
      void window.goodjob.resume
        .list()
        .then((state) => setResumeStarted(state.started))
        .catch(() => undefined);
    };
    refresh();
    return window.goodjob.resume.onFileChanged(refresh);
  }, []);

  // 后台任务：挂载取一次注册表，事件增量更新（任务只在内存，切工作空间会清空重取）。
  useEffect(() => {
    void window.goodjob.tasks.list().then(setTasks);
    return window.goodjob.tasks.onEvent((event) => {
      setTasks((prev) => [event.task, ...prev.filter((task) => task.id !== event.task.id)]);
    });
  }, []);

  // "跟随系统"要能实时响应系统外观的变化。
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);

  // 窄窗判据跟着窗口尺寸走：拉宽到 1280 以上自动回到三栏，拖窄立刻改浮层抽屉。
  useEffect(() => {
    const onResize = (): void => setNarrow(window.innerWidth < NARROW_LAYOUT_WIDTH);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 浮层抽屉（窄窗）与三栏模式都用 Esc 收起右栏（只看主 Agent 页面时才管用）。
  useEffect(() => {
    if (!panelsVisible) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") changeUi({ ...ui, panelOpen: false });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panelsVisible, ui, changeUi]);

  // 工作空间切换由 main 广播：重读模型配置与任务注册表；模块页通过 remount key 换整套数据。
  // 页签指向的是旧工作空间的数据，一并重读该工作空间的 ui.json。
  useEffect(
    () =>
      window.goodjob.workspace.onChanged((state) => {
        setWorkspaces(state);
        // 新工作空间的页签指向旧空间数据：切模块时重挂，先回到主 Agent 页。
        setActiveModule("agent");
        setInterviewFocus(null);
        setCorpusFocus(null);
        setTodoFocus(null);
        setCityProfileFocus(null);
        setChatDraft(null);
        setAutoSend(null);
        setTodoInterviewRequest(null);
        // 旧对话 key 属于旧空间：任务流页签等 AgentPage 重新上报。
        setActiveConversationKey(null);
        // 列表筛选是界面状态、跟着当前页面走；换空间先回默认，避免上一个空间的
        // 城市 / 行业把新空间的列表筛空。
        setPanelFilters(defaultPanelFilters());
        setPanelPulse(null);
        void window.goodjob.models.get().then(setModels);
        void window.goodjob.tasks.list().then(setTasks);
        void window.goodjob.ui.get().then(setUi);
        void window.goodjob.resume
          .list()
          .then((state) => setResumeStarted(state.started))
          .catch(() => undefined);
      }),
    [],
  );

  // 只改索引（改名 / 删除后台空间 / 新建）不动当前页面，只更新列表与「工作中」。
  useEffect(() => {
    const offList = window.goodjob.workspace.onListChanged(setWorkspaces);
    const offBusy = window.goodjob.workspace.onBusy(({ id, busy }) => {
      setWorkspaces((prev) => {
        if (prev === null) return prev;
        const busyIds = new Set(prev.busyIds ?? []);
        if (busy) busyIds.add(id);
        else busyIds.delete(id);
        return { ...prev, busyIds: [...busyIds] };
      });
    });
    return () => {
      offList();
      offBusy();
    };
  }, []);

  const flushAppearanceSave = useCallback((): void => {
    if (appearanceSaveTimer.current !== null) {
      clearTimeout(appearanceSaveTimer.current);
      appearanceSaveTimer.current = null;
    }
    const patch = pendingAppearancePatch.current;
    if (Object.keys(patch).length === 0) return;
    pendingAppearancePatch.current = {};
    const seq = ++appearanceSaveSeq.current;
    void window.goodjob.appearance
      .save(patch)
      .then((saved) => {
        const hasNewer = Object.keys(pendingAppearancePatch.current).length > 0;
        if (seq === appearanceSaveSeq.current && !hasNewer) setAppearance(saved);
      })
      .catch(() => undefined);
  }, []);

  const changeAppearance = (patch: Partial<AppearanceSettings>): void => {
    // 先本地生效（主题/字号要即时反馈），再防抖落盘。
    setAppearance((prev) => ({ ...prev, ...patch }));
    pendingAppearancePatch.current = { ...pendingAppearancePatch.current, ...patch };
    if (appearanceSaveTimer.current !== null) clearTimeout(appearanceSaveTimer.current);
    appearanceSaveTimer.current = setTimeout(() => {
      appearanceSaveTimer.current = null;
      flushAppearanceSave();
    }, 250);
  };

  // 卸载 / 关窗前把还压在防抖里的外观改动补写一次。
  useEffect(
    () => () => {
      flushAppearanceSave();
    },
    [flushAppearanceSave],
  );

  const changeMarkdown = (patch: Partial<MarkdownSettings>): void => {
    // 主题切换同样先本地生效，预览与设置页里的示例立刻换装。
    setMarkdown((prev) => ({ ...prev, ...patch }));
    void window.goodjob.markdown.save(patch).then(setMarkdown);
  };

  const switchWorkspace = async (id: string): Promise<void> => {
    const state = await window.goodjob.workspace.switchTo(id);
    setWorkspaces(state);
    void window.goodjob.models.get().then(setModels);
  };

  const createWorkspace = async (name: string): Promise<void> => {
    const state = await window.goodjob.workspace.create(name);
    setWorkspaces(state);
    void window.goodjob.models.get().then(setModels);
  };

  const renameWorkspace = async (id: string, name: string): Promise<void> => {
    setWorkspaces(await window.goodjob.workspace.rename(id, name));
  };

  const removeWorkspace = async (id: string, confirmName: string): Promise<void> => {
    setWorkspaces(await window.goodjob.workspace.remove(id, confirmName));
  };

  // 对话侧选模型：main 落盘后回传整份配置，activeModel 也就跟着变了。
  const selectModel = (selection: ModelSelection): void => {
    void window.goodjob.models.selectDefault(selection).then(setModels);
  };

  // 全局自动压缩阈值：设置页与对话区的模型弹层共用同一个落盘入口。
  const setCompactionThreshold = (value: number): void => {
    void window.goodjob.models.setCompactionThreshold(value).then(setModels);
  };

  const openSettings = (section: SettingsSection = "appearance"): void => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  /** 新手引导的实时进度：只看真实配置，不看用户是从哪里完成的。 */
  const onboardingSignals: OnboardingSignals = {
    backendStatus,
    models,
    voice,
    resumeStarted,
    exportReady,
  };
  const onboardingCompleted = onboardingCompletedCount(onboardingSignals);

  /** 关闭设置时重读引导依赖的状态：用户可能刚在里面装 / 配好了东西。 */
  const closeSettings = (): void => {
    setSettingsOpen(false);
    void window.goodjob.voice.getSettings().then(setVoice).catch(() => undefined);
    void window.goodjob.resume
      .list()
      .then((state) => setResumeStarted(state.started))
      .catch(() => undefined);
    void window.goodjob.exports
      .folders()
      .then((state) => setExportReady(state.folders.length > 0))
      .catch(() => undefined);
    void window.goodjob.agent
      .refreshBackendStatus()
      .then(setBackendStatus)
      .catch(() => undefined);
  };

  /** 写「已看过」：关闭 / 完成 / 退出引导都走这里，之后启动不再自动弹出。 */
  const finishOnboarding = (): void => {
    setOnboardingOpen(false);
    void window.goodjob.onboarding.save({ completed: true });
  };

  /** 设置里的「新手引导 n/总数」：关闭设置，从第一个没完成的步骤继续。 */
  const startOnboardingFromSettings = (): void => {
    setSettingsOpen(false);
    setOnboardingInitialStep(firstIncompleteStep(onboardingSignals));
    setOnboardingOpen(true);
  };

  /** 强制重新探测 EGO LITE（引导第 1 步的「重新检测」）。 */
  const refreshBackendForOnboarding = async (): Promise<void> => {
    try {
      setBackendStatus(await window.goodjob.agent.refreshBackendStatus());
    } catch {
      setBackendStatus(null);
    }
  };

  /**
   * 引导第 5 步：选简历 → 落工作空间 uploads/ → 记下待发消息。真正的发送由
   * AgentPage 在对话加载好之后做（App 不碰 useChat）。用户取消时返回 false。
   *
   * 这是引导的最后一步，成功时**不关闭引导**：停在这一步等 Agent 建好简历（完成按钮
   * 随之可用），用户点完成后才看到对话框里正在生成的简历。
   */
  const uploadResumeFromOnboarding = async (): Promise<boolean> => {
    // 引导只认一份主简历：额度显式给 1，多选也只收第一个（与输入框共用同一套上限）。
    const picked = await window.goodjob.chat.upload(activeConversationKey ?? "agent", 1);
    if (picked === null || picked.uploaded.length === 0) return false;
    const uploaded = picked.uploaded;
    const names = uploaded.map((file) => `「${file.fileName}」`).join("、");
    setAutoSend({
      id: crypto.randomUUID(),
      text: `我上传了简历文件${names}。请先读取这份文件，再根据其中的信息为我创建我的简历。`,
      uploads: uploaded,
    });
    setActiveModule("agent");
    return true;
  };

  /*
   * 放大：右栏占满主区，中栏对话用 invisible 藏着（不卸载）——
   * 滚动锚定、流式中的消息都还在，缩回来是原样。开关在顶栏，和面板开关并排。
   */
  const expanded = panelsVisible && ui.panelExpanded;

  const dark = resolveDark(appearance.themeMode, systemDark);
  /** 文档预览只在深色界面下才换深色纸面；开关关着时保持模板的浅色排版。 */
  const previewDark = dark && appearance.markdownPreviewDark;

  /*
   * 顶栏一条 48px：左栏开关贴左，右边是「任务角标 + EGO LITE 状态 + 右栏开关」。
   * 左右留白按平台走：
   * - macOS：让出交通灯（实测窗口 x 16–75 / y 19–30.5，中心 y≈24.5 在 48px 中线上）；
   * - Windows：无边框窗口，左侧不留交通灯位，最右边补三颗自绘窗控（最小化 / 最大化 / 关闭）；
   * - Linux：保留系统边框，顶栏只按普通 8px 留白。
   *
   * 右侧是一枚只读状态胶囊：浏览器任务只在用户本机安装的 EGO LITE 里执行，
   * 应用里没有内嵌浏览器，所以那里没有可点击的入口（见 lib/browser-backend.ts）。
   *
   * 内容区不要加 no-drag：-webkit-app-region 会继承给后代，而 Blink 计算拖拽区域时
   * 不按滚动容器的裁剪处理。消息流往上滚后，内容的布局盒会伸进顶栏，整片 no-drag
   * 区域就在顶栏上挖出一个洞，表现为「对话上方的顶栏拖不动窗口」。
   */
  const platform = window.goodjob.app.platform;
  const isMac = platform === "darwin";
  const isWindows = platform === "win32";
  const topbarMode = resolveTopbarMode({ status: backendStatus, running: agentRunning });
  const topbar = (
    <div
      className={cn(
        "drag flex h-12 shrink-0 items-center gap-0.5",
        isMac ? "pr-2 pl-[92px]" : "pl-2",
        // Windows 的窗控要贴住窗口右上角，这一侧不留 padding；其它平台照旧 8px。
        isWindows ? "pr-0" : "pr-2",
      )}
    >
      <IconToggle
        label={ui.sidebarOpen ? "收起侧边栏" : "展开侧边栏"}
        active={ui.sidebarOpen}
        onClick={() => changeUi({ ...ui, sidebarOpen: !ui.sidebarOpen })}
      >
        {ui.sidebarOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
      </IconToggle>
      <div className="flex-1" />
      <div className="no-drag mr-1">
        <TasksBadge tasks={tasks} />
      </div>
      {topbarMode.kind === "probing" && (
        // 首次检测还没回来：留一块同高占位，别把「未安装」闪出来又换掉。
        <span className="no-drag h-7 w-24" aria-hidden />
      )}
      {topbarMode.kind === "pill" && <BackendPill mode={topbarMode} />}
      {/* 右栏只属于主 Agent：其它模块页不展示面板，顶栏也不给这块按钮。
          放大 / 退出放大也放在这里，和面板开关并排——页签条上不再有第二个开关。 */}
      {activeModule === "agent" && (
        <>
          {ui.panelOpen && !narrow && (
            <IconToggle
              label={expanded ? "退出放大" : "放大面板"}
              active={expanded}
              onClick={() => changeUi({ ...ui, panelExpanded: !ui.panelExpanded })}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </IconToggle>
          )}
          <IconToggle
            label={
              ui.panelOpen
                ? narrow
                  ? "收起数据面板（浮层）"
                  : "收起数据面板"
                : narrow
                  ? "展开数据面板（浮层）"
                  : "展开数据面板"
            }
            active={ui.panelOpen}
            onClick={() => changeUi({ ...ui, panelOpen: !ui.panelOpen })}
          >
            <PanelRight />
          </IconToggle>
        </>
      )}
      {/* Windows 无边框窗口：标题栏窗控永远在最右，贴住窗口右上角。 */}
      {isWindows && <WindowControls />}
    </div>
  );

  // 模块页公共 props：模型选择与浮层上报都来自 App。
  const moduleProps = {
    models,
    onSelectModel: selectModel,
    onOpenModelSettings: () => openSettings("models"),
    onSetCompactionThreshold: setCompactionThreshold,
    onOpenVoiceSettings: () => openSettings("voice"),
  };

  // 切工作空间 = 换一整套数据：模块页按 workspaceId remount，会话和简历全部重载。
  const workspaceVersion = workspaces?.currentId ?? "loading";
  const renderModule = (key: ModuleKey) => {
    switch (key) {
      case "agent":
        return (
          <AgentPage
            key={workspaceVersion}
            {...moduleProps}
            draftPrompt={chatDraft}
            onDraftConsumed={() => setChatDraft(null)}
            autoSend={autoSend}
            onAutoSendConsumed={() => setAutoSend(null)}
            onActiveKeyChange={setActiveConversationKey}
          />
        );
      case "todo":
        return (
          <TodoPage
            key={workspaceVersion}
            onOpenAction={openTodoAction}
            focusId={todoFocus}
            onFocusConsumed={() => setTodoFocus(null)}
          />
        );
      case "jobSearch":
        return (
          <JobSearchPage
            key={workspaceVersion}
            focusId={cityProfileFocus}
            onFocusConsumed={() => setCityProfileFocus(null)}
          />
        );
      case "corpus":
        return (
          <CorpusPage
            key={workspaceVersion}
            focusId={corpusFocus}
            onFocusConsumed={() => setCorpusFocus(null)}
          />
        );
      case "memory":
        return <MemoryPage key={workspaceVersion} />;
      case "stats":
        return <StatsPage key={workspaceVersion} />;
      case "interview":
        return (
          <InterviewPage
            key={workspaceVersion}
            focusId={interviewFocus}
            onFocusConsumed={() => setInterviewFocus(null)}
            {...moduleProps}
          />
        );
    }
  };

  // 第一次进入某模块时把它挂上，之后不再卸载。
  useEffect(() => {
    setMountedModules((prev) => (prev.includes(activeModule) ? prev : [...prev, activeModule]));
  }, [activeModule]);

  /*
   * 渲染列表当场就带上当前模块。mountedModules 的追加发生在 effect（提交之后），
   * 只靠它会有一帧"旧页已经 invisible、新页还没挂"的空白。切走之后模块仍在
   * mountedModules 里常驻，会话照旧不卸载。
   */
  const renderedModules = mountedModules.includes(activeModule)
    ? mountedModules
    : [...mountedModules, activeModule];

  // EGO LITE 检测：挂载测一次，窗口重新获得焦点再测一次（用户可能刚装完 EGO LITE
  // 切回来）。main 侧有 30s 检测缓存，重取只是读缓存，不会真的重跑 `--version`。
  // 失败按「没测出来」处理并停在 probing：宁可先不画胶囊，也不画一个「未安装」又换回来。
  useEffect(() => {
    let alive = true;
    const refresh = (): void => {
      void window.goodjob.agent
        .getBackendStatus()
        .then((next) => {
          if (alive) setBackendStatus(next);
        })
        .catch(() => {
          if (alive) setBackendStatus(null);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      alive = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  // 浏览器任务在跑（agent:step 的 status 心跳）：顶栏胶囊据此显示「执行中」。
  // 审计 step 事件不驱动状态（它在收尾 status(false) 之后才到，会把已结束的任务重新点亮）。
  useEffect(
    () =>
      window.goodjob.agent.onStep((event) => {
        setAgentRunning((running) => applyAgentStepEvent(running, event));
      }),
    [],
  );

  /** 切回主 Agent 并在右栏打开 / 切到对应面板。 */
  const showPanel = useCallback(
    (panel: PanelRef): void => {
      setActiveModule("agent");
      const previous = uiRef.current;
      const known = previous.panels.some((item) => item.id === panel.id);
      changeUi({
        ...previous,
        panelOpen: true,
        panels: known ? previous.panels : [...previous.panels, panel],
        activePanelId: panel.id,
      });
      pulsePanel(panel.id);
    },
    [changeUi, pulsePanel],
  );

  /** 对话里的记录 ID：按 ID 类型跳到对应面板 / 模块页并定位到那条记录。 */
  const openRecord = useCallback(
    (target: RecordLinkTarget): void => {
      switch (target.kind) {
        case "job":
          showPanel({ id: panelIdFor("job", target.id), kind: "job", targetId: target.id });
          return;
        case "company":
          showPanel({
            id: panelIdFor("company", target.id),
            kind: "company",
            targetId: target.id,
          });
          return;
        case "resume":
          showPanel({ id: panelIdFor("resume"), kind: "resume" });
          return;
        case "workflow":
          showPanel({ id: panelIdFor("workflow"), kind: "workflow" });
          return;
        case "interview":
          setInterviewFocus(target.id);
          setActiveModule("interview");
          return;
        case "corpus":
          setCorpusFocus(target.id);
          setActiveModule("corpus");
          return;
        case "todo":
          setTodoFocus(target.id);
          setActiveModule("todo");
          return;
        case "cityProfile":
          setCityProfileFocus(target.id);
          setActiveModule("jobSearch");
          return;
      }
    },
    [showPanel],
  );

  /** 待办备注里的按钮：切回主 Agent 并在右栏打开对应面板（岗位 / 公司 / 简历…或关联岗位的面试）。 */
  const openTodoAction = useCallback(
    (action: TodoAction): void => {
      let panel: PanelRef;
      if (action.type === "interview") {
        panel = { id: panelIdFor("job", action.jobId), kind: "job", targetId: action.jobId };
        todoInterviewToken.current += 1;
        setTodoInterviewRequest({ jobId: action.jobId, token: todoInterviewToken.current });
      } else if (action.panel === "job" || action.panel === "company") {
        const targetId = action.targetId ?? "";
        panel = { id: panelIdFor(action.panel, targetId), kind: action.panel, targetId };
      } else {
        panel = { id: panelIdFor(action.panel), kind: action.panel };
      }
      showPanel(panel);
    },
    [showPanel],
  );

  /** 面板里发起模拟面试成功：跳到面试模块并选中这场面试。 */
  const openInterview = useCallback((interviewId: string): void => {
    setInterviewFocus(interviewId);
    setActiveModule("interview");
  }, []);

  const modelReady = models?.activeModel?.ready === true;

  /** 面板内部的钩子：父级提供对话输入框 / 面试跳转 / 模型门禁入口，`onCloseSelf` 由 PanelDock 补。 */
  const panelHost = {
    onPromptDraft: (text: string): void => {
      setChatDraft(text);
      setActiveModule("agent");
    },
    onOpenInterview: openInterview,
    modelReady,
    onOpenModelSettings: () => openSettings("models"),
    onOpenVoiceSettings: () => openSettings("voice"),
    onOpenMapSettings: () => openSettings("map"),
  };

  return (
    <MarkdownThemeProvider themeId={markdown.themeId} previewDark={previewDark}>
      <RecordNavigationContext.Provider value={openRecord}>
        <TooltipProvider delayDuration={300}>
        <ThemeApplier
          dark={dark}
          fontSize={appearance.fontSize}
          colorTheme={appearance.colorTheme}
          customColor={appearance.customColor}
        />
        {/* 后台任务起飞的落点层：`flyToTasks()` 在这里渲染幽灵，落地后脉冲顶栏角标。 */}
        <TaskFlightLayer />
        {/*
         * 窗口 = 48px 顶栏（交通灯 + 我们的操作按钮）+ 下面分块的内容。
         * 左栏直接铺在窗口底色上（没有卡片、没有描边）；中栏是对话卡，右栏是数据面板卡，
         * 两块都是白色卡片。层级因此是：窗口底 → 侧栏（导航）→ 内容卡。
         */}
        <div className="flex h-screen flex-col overflow-hidden bg-shell text-foreground">
          {topbar}

          <div className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
            {ui.sidebarOpen && (
              <div className="w-(--sidebar-width) shrink-0 overflow-hidden">
                <Sidebar
                  activeModule={activeModule}
                  onSelectModule={setActiveModule}
                  workspaces={workspaces?.items ?? []}
                  busyIds={workspaces?.busyIds ?? []}
                  currentWorkspace={
                    workspaces?.items.find((item) => item.id === workspaces.currentId) ?? null
                  }
                  onOpenSettings={() => openSettings()}
                  onSwitchWorkspace={switchWorkspace}
                  onCreateWorkspace={createWorkspace}
                  onRenameWorkspace={renameWorkspace}
                  onRemoveWorkspace={removeWorkspace}
                />
              </div>
            )}

            {/*
              中栏对话 + 右栏面板共处一个定位上下文：放大时面板是 absolute inset-0，
              对话只隐身不缩宽——布局宽度、滚动锚定、流式中的消息都原样等着缩回来。
              这个上下文也是模块层的边界：模块层是 absolute inset-0，少一层 relative
              就会逃到 body，以整窗尺寸盖上左栏。
            */}
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <main
                className={cn(
                  "relative min-h-0 min-w-0 flex-1",
                  expanded && "invisible pointer-events-none",
                )}
                aria-hidden={expanded}
              >
                {renderedModules.map((key) => (
                  <div
                    key={`${workspaceVersion}:${key}`}
                    // 非活动模块只隐身不卸载：visibility 会保留布局，滚动位置与
                    // 消息滚动锚定都还在；invisible 同时也是不可聚焦的。
                    // 活动模块不能写 visible：那会把上层 main 的 invisible 重新打开。
                    // isolate：模块内部的 z-10（对话区左上角的历史 / 新建）关在这一层里。
                    className={cn(
                      "absolute inset-0 isolate",
                      key !== activeModule && "invisible pointer-events-none",
                    )}
                    aria-hidden={key !== activeModule}
                  >
                    <ModuleActiveContext.Provider value={key === activeModule}>
                      {renderModule(key)}
                    </ModuleActiveContext.Provider>
                  </div>
                ))}
              </main>

              {panelsVisible && !narrow && (
                <div
                  className={cn("min-h-0 shrink-0", expanded && "absolute inset-0")}
                  style={
                    expanded
                      ? undefined
                      : ui.panelWidthAuto
                        ? { width: `${DEFAULT_PANEL_RATIO * 100}%` }
                        : { width: ui.panelWidth }
                  }
                >
                  <PanelDock
                    state={ui}
                    onChange={changeUi}
                    host={panelHost}
                    narrow={false}
                    conversationKey={activeConversationKey}
                    filters={panelFilters}
                    onFilterChange={updatePanelFilter}
                    pulse={panelPulse}
                    interviewRequest={todoInterviewRequest}
                    onInterviewRequestConsumed={(token) =>
                      setTodoInterviewRequest((prev) => (prev?.token === token ? null : prev))
                    }
                  />
                </div>
              )}

              {/*
                窄窗（< 1280）：右栏不再挤压对话列，改成盖在主区上的浮层抽屉。
                底下对话照旧挂载，关掉抽屉就回到原样（不卸载、不打断流式）。
              */}
              {panelsVisible && narrow && (
                <div className="absolute inset-0 z-20 flex justify-end">
                  <button
                    type="button"
                    aria-label="关闭数据面板"
                    className="absolute inset-0 cursor-default bg-foreground/25 outline-none"
                    onClick={() => changeUi({ ...ui, panelOpen: false })}
                  />
                  <div
                    className="relative flex h-full min-w-0 flex-col"
                    style={{
                      width: Math.min(
                        MAX_PANEL_WIDTH,
                        Math.max(MIN_PANEL_WIDTH, window.innerWidth - 32),
                      ),
                    }}
                  >
                    <PanelDock
                      state={ui}
                      onChange={changeUi}
                      host={panelHost}
                      narrow
                      conversationKey={activeConversationKey}
                      filters={panelFilters}
                      onFilterChange={updatePanelFilter}
                      pulse={panelPulse}
                      interviewRequest={todoInterviewRequest}
                      onInterviewRequestConsumed={(token) =>
                        setTodoInterviewRequest((prev) => (prev?.token === token ? null : prev))
                      }
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <OnboardingDialog
          open={onboardingOpen}
          initialStep={onboardingInitialStep}
          backendStatus={backendStatus}
          models={models}
          voice={voice}
          resumeStarted={resumeStarted}
          exportReady={exportReady}
          onRefreshBackend={refreshBackendForOnboarding}
          onOpenModelSettings={() => openSettings("models")}
          onOpenVoiceSettings={() => openSettings("voice")}
          onOpenExportSettings={() => openSettings("exports")}
          onUploadResume={uploadResumeFromOnboarding}
          onFinish={finishOnboarding}
        />

        <SettingsModal
          open={settingsOpen}
          models={models}
          appearance={appearance}
          markdown={markdown}
          initialSection={settingsSection}
          onboardingCount={onboardingCompleted}
          onboardingTotal={ONBOARDING_TOTAL}
          onStartOnboarding={startOnboardingFromSettings}
          onClose={closeSettings}
          onSaved={setModels}
          onAppearanceChange={changeAppearance}
          onMarkdownChange={changeMarkdown}
        />

        <UpdateReadyDialog />
        </TooltipProvider>
      </RecordNavigationContext.Provider>
    </MarkdownThemeProvider>
  );
}

/**
 * 顶栏的 EGO LITE 状态胶囊。
 *
 * 它是状态展示，不是入口：这里没有 onClick、没有 hover 背景、没有 pointer 手势，
 * 因为任务在 EGO LITE 自己的窗口里跑，点本窗口任何东西都到不了那个页面。
 * 版本 / 安装路径 / 在哪完成登录都放进 tooltip（键盘 focus 也能读）。
 */
function BackendPill({
  mode,
}: {
  mode: Extract<BrowserTopbarMode, { kind: "pill" }>;
}) {
  const status = mode.installed ? statusLabel(mode.running) : "未安装";
  const label = "ego lite";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="status"
          aria-live="polite"
          tabIndex={0}
          className={
            mode.running
              ? "no-drag inline-flex shrink-0 cursor-default items-center gap-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              : "no-drag inline-flex shrink-0 cursor-default items-center gap-1.5 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          }
        >
          <img
            src={egoLiteLogo}
            alt=""
            aria-hidden
            draggable={false}
            className="size-4 shrink-0 rounded-[4px]"
          />
          <span className="font-semibold tracking-wide">{label}</span>
          <span aria-hidden>·</span>
          <span>{status}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">
        <div className="flex flex-col gap-1 text-left">
          <span className="font-medium">
            {mode.installed && mode.version !== null ? `${label} ${mode.version}` : label}
          </span>
          {mode.installed && mode.command !== null && (
            <span className="break-all text-[11px] text-background/70">{mode.command}</span>
          )}
          <span className="text-[11px] text-background/70">
            {mode.installed
              ? "浏览器任务在 EGO LITE 独立窗口执行，登录 / 验证码请在那个窗口完成"
              : "未检测到 EGO LITE。请到 设置 → 浏览器 安装并重新检测；浏览器任务在安装前不可用"}
          </span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function IconToggle({
  label,
  active = false,
  className,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { label: string; active?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={active ? "secondary" : "ghost"}
          size="icon-sm"
          className={cn("no-drag text-muted-foreground", active && "text-foreground", className)}
          aria-label={label}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
