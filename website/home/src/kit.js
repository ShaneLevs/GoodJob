// 渲染完成后启动 taste-skill 的页面行为（导航面板、tabs、moments、grounds 等）。
// 这些是 public/assets 下的原始模块文件，按当前页面地址加载，开发与构建一致。
export async function bootKit() {
  if (typeof document === 'undefined') return
  const load = (file) => import(/* @vite-ignore */ new URL(`assets/${file}`, document.baseURI).href)
  await load('system.js')
  await load('layout/layout.js')
}
