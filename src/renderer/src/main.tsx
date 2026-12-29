import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { ExportRoute } from "@/routes/ExportRoute";
import { LiveAssistOverlay } from "@/routes/LiveAssistOverlay";
import "./globals.css";

const container = document.getElementById("root");
if (container === null) throw new Error("#root is missing from index.html");

/*
 * 三个入口共用一份 bundle：
 * - `#export`：PDF 导出路由（main 的 pdf-export.ts 起隐藏窗口加载），
 *   不挂 App、不碰 window.goodjob——导出窗口故意不给 preload。
 * - `#live-assist`：实时听题悬浮答案窗（main 的 LiveAssistOverlay 加载）。
 * - 其余：主界面。
 */
if (window.location.hash === "#export") {
  createRoot(container).render(<ExportRoute />);
} else if (window.location.hash === "#live-assist") {
  document.documentElement.classList.add("overlay-root");
  createRoot(container).render(<LiveAssistOverlay />);
} else {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
