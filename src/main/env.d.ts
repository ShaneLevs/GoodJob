/** Vite 的 `?raw`：把 Markdown 原文作为字符串打进主进程产物。 */
declare module "*.md?raw" {
  const content: string;
  export default content;
}

/** Vite 的 `?asset`：把图片等静态资源拷进主进程产物，返回运行时路径。 */
declare module "*?asset" {
  const filePath: string;
  export default filePath;
}
