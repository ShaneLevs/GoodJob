/**
 * 审批卡片的纯展示逻辑（不依赖 React，可被 jiti 直跑的冒烟脚本覆盖）。
 *
 * 单独拆出来是因为 `local_file_read` / `local_file_list` 的路径展示是安全承诺的一部分：
 * main 在 `approval.requestReason` 里给出解析软链接后的真实路径，卡片必须显示它，
 * 而不是模型传入的原始 path（可能是符号链接，指向别处）。
 */

export interface ApprovalView {
  title: string;
  detail: string;
  reason: string;
  browser: boolean;
  skillRun?: boolean;
}

function clamp(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function rec(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function values(value: unknown): string {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").join(" / ") : "";
}

/** 浏览器写动作 → 一句人话（“点击 @e12”比一段 JSON 有用得多）。 */
export function describeAct(input: unknown): string {
  const action = rec(input);
  const ref = str(action.ref);
  switch (str(action.kind)) {
    case "click":
      return `点击元素 ${ref}${action.newTab === true ? "（在新标签打开链接）" : ""}`;
    case "dblclick":
      return `双击元素 ${ref}`;
    case "fill":
      return `把「${clamp(str(action.text), 60)}」填进 ${ref}`;
    case "type":
      return `在 ${ref} 里输入「${clamp(str(action.text), 60)}」`;
    case "press":
      return `按键 ${str(action.key)}`;
    case "hover":
      return `把鼠标移到 ${ref} 上`;
    case "focus":
      return `聚焦到 ${ref}`;
    case "check":
      return `勾选 ${ref}`;
    case "uncheck":
      return `取消勾选 ${ref}`;
    case "select":
      return `在 ${ref} 里选择「${values(action.values)}」`;
    case "keyboard":
      return `键盘动作 ${str(action.op)}${str(action.text) === "" ? "" : `「${clamp(str(action.text), 40)}」`}`;
    case "mouse":
      return `鼠标动作 ${str(action.op)}`;
    case "find":
      return `按 ${str(action.strategy)} 定位「${str(action.value)}」并 ${str(action.action)}`;
    default:
      return "在页面上执行一个操作";
  }
}

export function viewOf(
  toolName: string,
  input: unknown,
  requestReason: string | undefined,
  labelOf: (name: string) => string,
): ApprovalView {
  const data = rec(input);
  const fallbackReason = requestReason ?? "这个动作在等你批准后才会执行。";

  switch (toolName) {
    case "browser_act":
      return {
        title: "要操作这个页面吗？",
        detail: describeAct(input),
        reason: "批准后对应浏览器窗口会显示操作页面，你能看见它点的位置。",
        browser: true,
      };
    case "browser_submit": {
      const summary = str(data.summary);
      return {
        title: "要提交这个表单吗？",
        detail: summary === "" ? "提交当前页面" : clamp(summary, 200),
        reason: "提交是对外动作（可能已投出简历 / 发出消息），批准后能看到对应浏览器页面。",
        browser: true,
      };
    }
    case "ego_run": {
      const purpose = str(data.purpose);
      const code = str(data.code);
      return {
        title: "要在 EGO LITE 里执行这段脚本吗？",
        detail: [purpose === "" ? "" : clamp(purpose, 120), clamp(code, 360)]
          .filter((part) => part !== "")
          .join("\n"),
        reason:
          "脚本会在 EGO LITE 的 Node 运行时里执行，可以打开页面、点击、填写与提交；确认它只做你要求的事。",
        browser: true,
      };
    }
    case "notify":
      return {
        title: "要发送这封邮件吗？",
        detail: clamp(str(data.summary), 200),
        reason: "会发到你配置的邮箱，发出后不可撤回。",
        browser: false,
      };
    case "skill_run":
      return {
        title: `要在本机运行 Skill「${str(data.name) || "未知"}」的脚本吗？`,
        detail: "",
        reason:
          "脚本会在你的电脑上以当前用户身份运行，能读写本地文件、访问网络，且每次都需要你亲自批准（自动通过开关对它无效）。请核对上面的命令、参数与源码。",
        browser: false,
        skillRun: true,
      };
    case "local_file_read":
      return {
        title: "要读取这个本机文件吗？",
        // main 生成的 requestReason 里含解析软链接后的真实路径；原始 path 可能是符号链接。
        detail: requestReason ?? str(data.path),
        reason:
          "只读取文件内容（不会修改 / 删除文件），内容会交给当前模型；每次读取都需要你亲自批准（自动通过开关对它无效）。确认文件路径不是敏感文件。",
        browser: false,
      };
    case "local_file_list":
      return {
        title: "要查看这个本机目录吗？",
        detail: requestReason ?? str(data.path),
        reason:
          "只列出目录里的文件名与大小（不会修改文件）；每次查看都需要你亲自批准（自动通过开关对它无效）。",
        browser: false,
      };
    default:
      return {
        title: `要运行「${labelOf(toolName)}」吗？`,
        detail: "",
        reason: fallbackReason,
        browser: false,
      };
  }
}
