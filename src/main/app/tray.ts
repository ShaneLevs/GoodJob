import { Menu, Notification, Tray, nativeImage } from "electron";

export interface TrayControllerOptions {
  /** macOS 用 18pt 菜单栏模板图；Windows 用彩色蜜蜂标记（64px，按 DPI 缩到托盘尺寸）。 */
  iconPath: string;
  /** 点图标 / 菜单「显示主窗口」：恢复并聚焦窗口（已销毁则重建）。 */
  onShow: () => void;
  /** 菜单「退出 GoodJob」：真正退出，不再拦截关窗。 */
  onQuit: () => void;
}

/**
 * 常驻托盘（macOS 上是菜单栏图标）。
 *
 * 只在「关闭窗口时留在后台」开着时创建：关窗被 `close` 事件拦下、窗口 hide，
 * 用户从这里把窗口找回来，或明确退出。设置里关掉这个偏好时整体销毁。
 */
export class TrayController {
  private readonly tray: Tray;

  constructor({ iconPath, onShow, onQuit }: TrayControllerOptions) {
    const image = nativeImage.createFromPath(iconPath);
    if (process.platform === "darwin") {
      // 模板图：系统按菜单栏明暗自动反色；@2x 同名文件会被 nativeImage 自动带上。
      image.setTemplateImage(true);
    }

    this.tray = new Tray(image);
    this.tray.setToolTip("GoodJob");
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "显示主窗口", click: onShow },
        { type: "separator" },
        { label: "退出 GoodJob", click: onQuit },
      ]),
    );

    // Windows 习惯是单击切回窗口；macOS 点图标展开菜单，不再额外绑点击。
    if (process.platform !== "darwin") {
      this.tray.on("click", onShow);
      this.tray.on("double-click", onShow);
    }
  }

  /** 第一次进托盘时的说明通知。Windows 用托盘气泡（不依赖 AppUserModelID），其余用系统通知。 */
  notify(title: string, body: string): void {
    if (process.platform === "win32") {
      this.tray.displayBalloon({ title, content: body });
      return;
    }
    if (!Notification.isSupported()) return;
    new Notification({ title, body, silent: true }).show();
  }

  destroy(): void {
    this.tray.destroy();
  }
}
