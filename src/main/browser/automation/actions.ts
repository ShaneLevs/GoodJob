import { z } from "zod";

/**
 * 受控动作枚举（BROWSER-AGENT §3 / M3）：模型工具的 inputSchema 只接受这里的
 * 枚举值与 ref / 文本参数；脚本全部由 main 生成——模型永远拼不了 CLI 字符串。
 *
 * 白名单 = BROWSER-AGENT §3 允许清单（open back forward reload tab snapshot click
 * dblclick fill type press hover focus check uncheck select scroll scrollintoview
 * wait get is find screenshot keyboard mouse）。禁止清单不靠逐条拒绝实现，而是
 * 「枚举之外无命令」：network route / cookies / storage / state / eval / pdf /
 * trace / profiler / dashboard / install / upgrade 在这个类型系统里
 * 根本构造不出来。
 *
 * 本模块保持纯净（只依赖 zod），可以脱离 Electron 单测。
 */

/** 一次工具调用的入参（main 侧的执行单元）。 */
export interface ExecuteInput {
  /** 工具名（审计动作名的前缀）。 */
  tool: "browser_read" | "browser_act" | "browser_submit" | "browser_tab";
  action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction;
  /** 发起会话（ConversationKey；由工作空间会话加前缀隔离）。 */
  key: string;
  /** 任务所属工作空间：日志 / 截图 / 附件按它解析。 */
  workspaceId: string;
  /** 发起对话自己的上传目录（按对话隔离）；缺省回落到工作空间 uploads 根。 */
  uploadDir?: string;
  signal?: AbortSignal;
}

/**
 * 快照 ref。EGO LITE 的 snapshot 里打印 `[ref=12]`，模型很可能连着括号一起抄；
 * 这里归一成裸 ref，只留 `[A-Za-z0-9_-]`，防止它被当成旗标或路径注入。
 */
const REF_INPUT = /^(?:\[ref=(\d+)\]|ref=(\d+)|@?([A-Za-z0-9_][A-Za-z0-9_-]{0,63}))$/;
const refSchema = z
  .string()
  .trim()
  .superRefine((value, context) => {
    if (!REF_INPUT.test(value)) {
      context.addIssue({
        code: "custom",
        message: "ref 必须是 snapshot 返回的形态（12 / @e12 / [ref=12]）",
      });
    }
  })
  .transform((value) => {
    const match = REF_INPUT.exec(value);
    return match?.[1] ?? match?.[2] ?? match?.[3] ?? value;
  });
/** 只允许 http(s)。 */
const urlSchema = z
  .string()
  .max(2048)
  .refine((value) => /^https?:\/\/\S+$/i.test(value), "只允许 http(s) 链接");
/** 位置参数文本：非空、限长、不以 - 开头（脚本里的选择器 / 按键同样不吃 -x）。 */
const textArg = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !value.startsWith("-"), "文本不能以 - 开头");
/** CSS 选择器（snapshot -s / get count 用）。 */
const selectorSchema = textArg(200).refine(
  (value) => !/[<>]/.test(value),
  "选择器里不能有 <>",
);
/**
 * 上传附件的文件名：**只接受单一文件名**，不能带路径。
 *
 * 为什么这么紧：模型能编出的任何路径都要经过这一层。解析发生在 main
 * （`browser/automation/attachments.ts`），只在当前对话 `uploads/<key>/` 与
 * `cache/exports/` 里找，做 realpath 越界校验 + 后缀白名单 + 20MB 上限；
 * 这里先把「带 `/`、`\\`、`..`、以 `-` 开头」这些形态挡在 schema 外。
 */
const uploadFileSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      !/[/\\]/.test(value) && value !== "." && value !== ".." && !value.startsWith("-"),
    "file 只能是不带路径的文件名（例如「我的简历.pdf」）：先放进当前对话 uploads/，或用 resume_pdf_export 生成。",
  );

/** 按键名：Enter / Control+a / Shift / F5 这类组合。 */
const keySchema = z
  .string()
  .regex(/^[A-Za-z0-9]([A-Za-z0-9+_-]*[A-Za-z0-9])?$/, "按键名形如 Enter / Control+a / F5");

/** browser_read：只读动作（导航 / 观测 / 等待 / 滚动——不改变平台侧状态）。 */
export const browserReadActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open"), url: urlSchema }),
  z.object({ kind: z.literal("back") }),
  z.object({ kind: z.literal("forward") }),
  z.object({ kind: z.literal("reload") }),
  z.object({
    kind: z.literal("snapshot"),
    interactive: z.boolean().optional(),
    compact: z.boolean().optional(),
    depth: z.number().int().min(1).max(12).optional(),
    urls: z.boolean().optional(),
    selector: selectorSchema.optional(),
  }),
  z.object({
    kind: z.literal("get"),
    what: z.enum(["text", "value", "attr", "title", "url", "count", "box"]),
    ref: refSchema.optional(),
    selector: selectorSchema.optional(),
    attr: z.string().regex(/^[A-Za-z][A-Za-z-]{0,39}$/).optional(),
  }),
  z.object({ kind: z.literal("is"), what: z.enum(["visible", "enabled", "checked"]), ref: refSchema }),
  z.object({
    kind: z.literal("wait"),
    ref: refSchema.optional(),
    ms: z.number().int().min(50).max(60_000).optional(),
    text: z.string().min(1).max(200).optional(),
    load: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
  }),
  z.object({
    kind: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    px: z.number().int().min(1).max(10_000).optional(),
  }),
  z.object({ kind: z.literal("scrollintoview"), ref: refSchema }),
  z.object({ kind: z.literal("screenshot") }),
]);

/** browser_act：写动作（点击 / 填写等，改变页面或平台状态，每步挂界面审批）。 */
/**
 * 点击时按住 ⌘/Ctrl 或中键会在新标签打开。newTab=true 时 runner 不直接 click，
 * 而是先读链接的 href 再在我们的面板里新建标签（用户看得见）。
 */
export const browserActActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), ref: refSchema, newTab: z.boolean().optional() }),
  z.object({ kind: z.literal("dblclick"), ref: refSchema }),
  z.object({ kind: z.literal("fill"), ref: refSchema, text: textArg(4000) }),
  z.object({ kind: z.literal("type"), ref: refSchema, text: textArg(4000) }),
  z.object({ kind: z.literal("press"), key: keySchema }),
  z.object({ kind: z.literal("hover"), ref: refSchema }),
  z.object({ kind: z.literal("focus"), ref: refSchema }),
  z.object({ kind: z.literal("check"), ref: refSchema }),
  z.object({ kind: z.literal("uncheck"), ref: refSchema }),
  z.object({
    kind: z.literal("select"),
    ref: refSchema,
    values: z.array(textArg(200)).min(1).max(5),
  }),
  z.object({
    kind: z.literal("keyboard"),
    op: z.enum(["type", "inserttext", "press", "keydown", "keyup"]),
    // 位置参数（keyboard <op> <text>），与其他自由文本一样拒绝以 - 开头。
    text: textArg(200).optional(),
  }),
  z.object({
    kind: z.literal("mouse"),
    op: z.enum(["move", "down", "up", "wheel"]),
    x: z.number().int().min(0).max(10_000).optional(),
    y: z.number().int().min(0).max(10_000).optional(),
    dx: z.number().int().min(-10_000).max(10_000).optional(),
    dy: z.number().int().min(-10_000).max(10_000).optional(),
  }),
  z.object({
    kind: z.literal("find"),
    strategy: z.enum(["role", "text", "label", "placeholder", "testid"]),
    value: textArg(200),
    action: z.enum(["click", "fill", "type", "hover", "focus", "check", "uncheck"]),
    text: textArg(4000).optional(),
    name: textArg(200).optional(),
    exact: z.boolean().optional(),
  }),
  /**
   * 上传真实文件（简历 PDF 这类附件）。
   *
   * EGO LITE 有 `setInputFiles` 与 `waitForFileChooser`，所以这条能做；但文件
   * 从哪来必须由 main 决定：`file` 只是文件名，真正的绝对路径在
   * `attachments.ts` 里解析（只认当前对话 uploads/ 与 cache/exports/）。
   *
   * mode：
   * - `chooser`（默认）：点击 ref（按钮 / label），等系统文件选择器出现再塞文件。
   *   招聘站点几乎都是这种——按钮自己挂 chooser，直接给 input 塞文件组件不认。
   * - `input`：ref 就是真正的 `input[type=file]`，直接 setInputFiles。
   */
  z.object({
    kind: z.literal("upload"),
    ref: refSchema,
    file: uploadFileSchema,
    mode: z.enum(["chooser", "input"]).optional(),
  }),
]);

/** browser_submit：提交类动作（点击提交按钮 / 回车），双重审批 + 限速。 */
export const browserSubmitActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), ref: refSchema }),
  z.object({ kind: z.literal("press"), key: keySchema }),
]);

/**
 * tab 工具面（多标签）：list / new / switch / close。
 *
 * 标签的真实落点由 main 生成脚本时决定（见 ego.ts 的 pageAction），模型只能
 * 使用 list 返回的标签 id（tab_xxx），拼不了 EGO 的 page label 或 CDP 概念。
 */
export const tabActionSchema = z.discriminatedUnion("op", [
  z.object({ kind: z.literal("tab"), op: z.literal("list") }),
  z.object({
    kind: z.literal("tab"),
    op: z.literal("new"),
    url: urlSchema.optional(),
  }),
  z.object({
    kind: z.literal("tab"),
    op: z.literal("switch"),
    target: z.string().regex(/^tab_[A-Za-z0-9]{4,32}$/, "target 必须是 tab_list 返回的标签 id"),
  }),
  z.object({
    kind: z.literal("tab"),
    op: z.literal("close"),
    target: z.string().regex(/^tab_[A-Za-z0-9]{4,32}$/, "target 必须是 tab_list 返回的标签 id"),
  }),
]);

export type BrowserReadAction = z.infer<typeof browserReadActionSchema>;
export type BrowserActAction = z.infer<typeof browserActActionSchema>;
export type BrowserSubmitAction = z.infer<typeof browserSubmitActionSchema>;
export type TabAction = z.infer<typeof tabActionSchema>;

/** 提交类动作给审计 / 确认文案用的一句话描述。 */
export function describeSubmitAction(action: BrowserSubmitAction): string {
  return action.kind === "click" ? `点击提交按钮（${action.ref}）` : `按回车提交（${action.key}）`;
}
