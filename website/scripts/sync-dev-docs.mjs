/**
 * 把仓库根目录的开发文档同步到 website/docs/dev/，避免手抄副本过期。
 * 由 `npm run build` / `npm run dev` 自动调用；生成文件不入库（见 .gitignore）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WEBSITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = path.resolve(WEBSITE, '..')
const OUT_DIR = path.join(WEBSITE, 'docs', 'dev')

const DEV_DOCS = [
  { from: 'docs/PRODUCT.md', to: 'product.md', title: '产品方案' },
  { from: 'docs/ARCHITECTURE.md', to: 'architecture.md', title: '技术架构' },
  { from: 'docs/STACK.md', to: 'stack.md', title: '技术选型' },
  { from: 'docs/BROWSER-AGENT.md', to: 'browser-agent.md', title: '浏览器控制' },
  { from: 'AGENTS.md', to: 'conventions.md', title: '开发约定' },
]

fs.mkdirSync(OUT_DIR, { recursive: true })

for (const doc of DEV_DOCS) {
  const raw = fs.readFileSync(path.join(ROOT, doc.from), 'utf8')
  // 去掉源文件自己的 H1，用统一的中文标题；根目录文档互链改指同步后的页面。
  const body = raw
    .replace(/^#\s+[^\n]+\n+/, '')
    .replace(/\]\(docs\/PRODUCT\.md(#[^)]*)?\)/g, '](/docs/dev/product$1)')
    .replace(/\]\(docs\/ARCHITECTURE\.md(#[^)]*)?\)/g, '](/docs/dev/architecture$1)')
    .replace(/\]\(docs\/STACK\.md(#[^)]*)?\)/g, '](/docs/dev/stack$1)')
    .replace(/\]\(docs\/BROWSER-AGENT\.md(#[^)]*)?\)/g, '](/docs/dev/browser-agent$1)')
    .replace(/\]\(AGENTS\.md(#[^)]*)?\)/g, '](/docs/dev/conventions$1)')

  const header = [
    '---',
    `title: ${doc.title}`,
    'lastUpdated: false',
    '---',
    '',
    `<!-- 此文件由 scripts/sync-dev-docs.mjs 从 ${doc.from} 自动生成，请勿直接编辑 -->`,
    '',
    `# ${doc.title}`,
    '',
  ].join('\n')

  fs.writeFileSync(path.join(OUT_DIR, doc.to), header + body.trimStart())
}

console.log(`sync-dev-docs: synced ${DEV_DOCS.length} files into docs/dev/`)
