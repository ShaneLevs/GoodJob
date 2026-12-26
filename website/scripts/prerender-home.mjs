/**
 * 把 home/src 的 Vue 页预渲染进 home/dist/index.html：
 * 没有 JavaScript 时也能看到完整内容，同时首屏文案不靠运行时拼。
 *
 *   node website/scripts/prerender-home.mjs
 *
 * 前置：npm run build:home 已跑完 vite build 与 vite build --ssr（产物在 home/.ssr/entry-server.js）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const HOME = path.resolve(HERE, '..', 'home')
const INDEX = path.join(HOME, 'dist', 'index.html')
const SSR = path.join(HOME, '.ssr', 'entry-server.js')
const MARK = '<!--app-html-->'

if (!fs.existsSync(INDEX)) {
  console.error('prerender-home: missing home/dist/index.html (run vite build first)')
  process.exit(1)
}
if (!fs.existsSync(SSR)) {
  console.error('prerender-home: missing home/.ssr/entry-server.js (run the ssr build first)')
  process.exit(1)
}

const { render } = await import(pathToFileURL(SSR).href + `?t=${Date.now()}`)
const html = await render()
const page = fs.readFileSync(INDEX, 'utf8')
if (!page.includes(MARK)) {
  console.error(`prerender-home: ${MARK} marker not found in home/dist/index.html`)
  process.exit(1)
}
fs.writeFileSync(INDEX, page.replace(MARK, html))
console.log(`prerender-home: wrote ${path.relative(process.cwd(), INDEX)} (${html.length} chars)`)
