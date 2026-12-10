import { Notification, type BrowserWindow } from "electron";

export interface SystemNotifyInput {
  title: string;
  body: string;
  /** 绕过「窗口已聚焦就不弹」的抑制：默认不绕。 */
  force?: boolean;
}

export interface SystemNotifierOptions {
  getWindow: () => BrowserWindow | null;
  /** 点通知 / 需要把窗口叫回来时调用（含从托盘隐藏 / 最小化状态恢复）。 */
  onActivate: () => void;
}

/**
 * 系统通知（macOS 通知中心 / Windows 通知横幅）。
 *
 * 用在 Agent 的关键节点：一轮执行结束、需要用户批准写动作、后台子任务完成。
 * 窗口已经在前台时不弹——界面本身已经能看到状态，再响一次只会重复。
 */
export class SystemNotifier {
  constructor(private readonly options: SystemNotifierOptions) {}

  notify(input: SystemNotifyInput): void {
    const win = this.options.getWindow();
    const focused = win !== null && !win.isDestroyed() && win.isFocused();
    if (focused && input.force !== true) return;
    if (!Notification.isSupported()) return;

    const notification = new Notification({
      title: input.title,
      body: input.body,
    });
    notification.on("click", () => this.options.onActivate());
    notification.show();
  }
}
