/**
 * p40 悬浮窗选项冒烟的 electron 桩：只记录 BrowserWindow 构造参数与方法调用，
 * 用来断言提词器悬浮窗用 macOS 非激活 panel + skipTransformProcessType，
 * 不会触发会把主窗口藏起来的 DockHide / 进程类型转换。
 */
export const instances = [];

export class BrowserWindow {
  constructor(options = {}) {
    this.options = options;
    this.calls = [];
    this.listeners = new Map();
    this.visible = options.show === true;
    this.destroyed = false;
    this.bounds = {
      x: 0,
      y: 0,
      width: options.width ?? 800,
      height: options.height ?? 600,
    };
    const contentsListeners = new Map();
    this.webContents = {
      on: (event, listener) => {
        contentsListeners.set(event, listener);
      },
      setWindowOpenHandler: () => undefined,
      isDestroyed: () => this.destroyed,
      send: (...args) => this.record("webContents.send", ...args),
      __emit: (event, ...args) => {
        contentsListeners.get(event)?.(...args);
      },
    };
    instances.push(this);
  }

  record(name, ...args) {
    this.calls.push([name, ...args]);
  }

  callOf(name) {
    return this.calls.filter(([method]) => method === name);
  }

  on(event, listener) {
    this.listeners.set(event, listener);
  }

  once(event, listener) {
    this.listeners.set(event, listener);
  }

  isDestroyed() {
    return this.destroyed;
  }

  isVisible() {
    return this.visible;
  }

  showInactive() {
    this.visible = true;
    this.record("showInactive");
  }

  hide() {
    this.visible = false;
    this.record("hide");
  }

  destroy() {
    this.destroyed = true;
    this.record("destroy");
  }

  setAlwaysOnTop(...args) {
    this.record("setAlwaysOnTop", ...args);
  }

  setVisibleOnAllWorkspaces(...args) {
    this.record("setVisibleOnAllWorkspaces", ...args);
  }

  setContentProtection(...args) {
    this.record("setContentProtection", ...args);
  }

  getBounds() {
    return { ...this.bounds };
  }

  setBounds(bounds) {
    this.bounds = { ...bounds };
    this.record("setBounds", bounds);
  }

  setPosition(x, y) {
    this.bounds = { ...this.bounds, x, y };
    this.record("setPosition", x, y);
  }

  loadURL(url) {
    this.record("loadURL", url);
  }

  loadFile(file, options) {
    this.record("loadFile", file, options);
  }
}

export const screen = {
  getPrimaryDisplay: () => ({
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
  }),
  getDisplayMatching: () => ({
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
  }),
};

export const session = {};
export const shell = {};
