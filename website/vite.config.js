import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'

// 产品首页（home/ 的 Vue 单页）。产物进 home/dist，VitePress 只负责 docs/ 下的手册；
// 最终由 scripts/assemble-site.mjs 合并成 website/dist。
// 站点挂在 GitHub Pages 的项目路径 https://shanelevs.github.io/GoodJob/ 下，资源用相对路径。
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'home'),
  base: './',
  publicDir: 'public',
  plugins: [vue()],
  server: { watch: { ignored: ['**/.ssr/**', '**/dist/**'] } },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'home/src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets/home',
  },
})
