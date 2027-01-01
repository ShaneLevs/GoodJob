import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// 站点部署在 GitHub Pages 的项目路径下：https://shanelevs.github.io/GoodJob/
// 首页在根（/），用户手册在 /docs/（文件名带 .html，沿用旧外链）。
const BASE = '/GoodJob/'
const SITE = `https://shanelevs.github.io${BASE}`
const REPO = 'https://github.com/ShaneLevs/GoodJob'
const RELEASES = `${REPO}/releases`

// 构建时从根 package.json 读取版本，拼出对应安装包直链（不发版时也能本地预览）。
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const VERSION = process.env.GOODJOB_SITE_VERSION || pkg.version
const TAG = `v${VERSION}`
const dl = (file) => `${RELEASES}/download/${TAG}/${file}`

const DEV_DOCS = [
  ['product.md', 'PRODUCT.md'],
  ['architecture.md', 'ARCHITECTURE.md'],
  ['stack.md', 'STACK.md'],
  ['browser-agent.md', 'BROWSER-AGENT.md'],
  ['conventions.md', '../AGENTS.md'],
]

const sidebar = [
  {
    text: '开始',
    items: [
      { text: '概览与目录', link: '/docs/' },
      { text: '01 安装与启动', link: '/docs/01-install-and-start' },
      { text: '02 首次配置', link: '/docs/02-first-setup' },
      { text: '03 界面与导航', link: '/docs/03-interface' },
      { text: '04 主要工作流', link: '/docs/04-workflows' },
    ],
  },
  {
    text: '模块',
    items: [
      { text: '05 简历', link: '/docs/05-resume' },
      { text: '06 公司与调研', link: '/docs/06-companies' },
      { text: '07 岗位库', link: '/docs/07-jobs' },
      { text: '08 投递与 Offer', link: '/docs/08-applications' },
      { text: '09 模拟面试', link: '/docs/09-interview' },
    ],
  },
  {
    text: 'Agent',
    items: [
      { text: '10 Agent 对话', link: '/docs/10-agent-chat' },
      { text: '11 GoodJob 工作流', link: '/docs/11-orchestrator' },
      { text: '12 浏览器与自动化', link: '/docs/12-browser' },
      { text: '13 搜索与筛选', link: '/docs/13-search-and-filter' },
      { text: '14 邮件与通知', link: '/docs/14-notifications' },
    ],
  },
  {
    text: '参考',
    items: [
      { text: '15 设置与自定义', link: '/docs/15-settings' },
      { text: '16 数据与导出', link: '/docs/16-data-and-export' },
      { text: '17 限制与故障排查', link: '/docs/17-troubleshooting' },
      { text: '18 常见问题', link: '/docs/18-faq' },
      { text: '19 术语表', link: '/docs/19-glossary' },
    ],
  },
  {
    text: '开发',
    items: DEV_DOCS.map(([file]) => ({
      text:
        file === 'product.md'
          ? '产品方案'
          : file === 'architecture.md'
            ? '技术架构'
            : file === 'stack.md'
              ? '技术选型'
              : file === 'browser-agent.md'
                ? '浏览器控制'
                : '开发约定',
      link: `/docs/dev/${file.replace(/\.md$/, '')}`,
    })),
  },
]

export default defineConfig({
  base: BASE,
  srcDir: '.',
  outDir: 'dist',
  lang: 'zh-CN',
  title: 'GoodJob',
  description:
    '本地优先的求职全流程桌面 Agent：主简历、岗位定制、浏览器投递与 AI 语音模拟面试（独立复盘与语料库），数据留在你自己的电脑上。',
  titleTemplate: ':title · GoodJob',
  cleanUrls: false,
  lastUpdated: true,
  appearance: true,
  // 生成文件与脚本目录不当作页面；dev 文档在 buildStart 同步进 docs/dev/
  srcExclude: ['node_modules/**', 'dist/**', '.temp/**', 'scripts/**', '.vitepress/**', 'home/**'],
  ignoreDeadLinks: [/^\/assets\//],
  vite: {
    resolve: {
      // 保证业务组件与主题里 import 的 vue 和 VitePress 内部用的是同一份实例
      dedupe: ['vue'],
    },
    define: {
      __GOODJOB_SITE__: JSON.stringify({
        version: VERSION,
        releaseUrl: RELEASES,
        download: {
          arm64: dl(`GoodJob-${VERSION}-arm64.dmg`),
          x64: dl(`GoodJob-${VERSION}-x64.dmg`),
          win: dl(`GoodJob-${VERSION}-x64-setup.exe`),
        },
      }),
    },
    build: {
      rollupOptions: {
        input: {
          // 只让 VitePress 打包入口和 Markdown 页面；public 静态文件走原样复制
        },
      },
    },
  },
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: `${BASE}logo.png` }],
    ['meta', { name: 'theme-color', content: '#faf7f0' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'GoodJob' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    [
      'link',
      {
        rel: 'preconnect',
        href: 'https://fonts.googleapis.com',
      },
    ],
    [
      'link',
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..500&display=swap',
      },
    ],
  ],
  transformPageData(pageData) {
    if (pageData.relativePath === 'index.md') {
      pageData.title = '本地优先的 AI 求职 Agent'
      pageData.titleTemplate = false
      pageData.description =
        'GoodJob：装在你自己电脑上的 AI 求职 Agent。改简历、找岗位、跟投递、练面试都在一个聊天框里完成，数据只存本机。'
      pageData.frontmatter.head = [
        [
          'meta',
          {
            property: 'og:title',
            content: 'GoodJob：装在你自己电脑上的 AI 求职 Agent',
          },
        ],
        [
          'meta',
          {
            property: 'og:description',
            content: '从改简历到拿 Offer，都在一个聊天框里完成。开源免费，数据只存你自己的电脑。',
          },
        ],
        [
          'meta',
          {
            property: 'og:image',
            content: `${SITE}assets/captures/agent-job-light.jpg`,
          },
        ],
      ]
    } else {
      pageData.frontmatter.head = [
        [
          'meta',
          {
            property: 'og:title',
            content: pageData.title ? `${pageData.title} · GoodJob` : 'GoodJob',
          },
        ],
        ...(pageData.description
          ? [['meta', { property: 'og:description', content: pageData.description }]]
          : []),
        ['meta', { property: 'og:image', content: `${SITE}logo.png` }],
      ]
    }
  },
  themeConfig: {
    logo: '/logo.png',
    siteTitle: 'GoodJob',
    nav: [
      { text: '产品首页', link: '/' },
      { text: '用户手册', link: '/docs/', activeMatch: '^/docs/(?!dev/)' },
      { text: '开发文档', link: '/docs/dev/product', activeMatch: '^/docs/dev/' },
      { text: '下载', link: 'https://shanelevs.github.io/GoodJob/#download' },
    ],
    sidebar: {
      '/docs/': sidebar.filter((group) => group.text !== '开发'),
      '/docs/dev/': sidebar,
    },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPO }],
    editLink: {
      // 注意：此函数会被序列化到客户端 bundle，内部不能引用外层闭包常量。
      pattern: (page) => {
        const filePath = page.filePath || ''
        const map = {
          'docs/dev/product.md': 'docs/PRODUCT.md',
          'docs/dev/architecture.md': 'docs/ARCHITECTURE.md',
          'docs/dev/stack.md': 'docs/STACK.md',
          'docs/dev/browser-agent.md': 'docs/BROWSER-AGENT.md',
          'docs/dev/conventions.md': 'AGENTS.md',
        }
        const target = map[filePath] || `website/${filePath}`
        return `https://github.com/ShaneLevs/GoodJob/edit/main/${target}`
      },
      text: '在 GitHub 上编辑此页',
    },
    externalLinkIcon: true,
    footer: {
      message: 'MIT License · 数据默认保存在本机',
      copyright: 'Copyright © GoodJob',
    },
    docFooter: { prev: '上一章', next: '下一章' },
    outline: { label: '本页目录', level: [2, 3] },
    lastUpdated: { text: '最后更新' },
    darkModeSwitchLabel: '外观',
    sidebarMenuLabel: '目录',
    returnToTopLabel: '回到顶部',
    notFound: {
      title: '页面不存在',
      quote: '链接可能已经变了，回手册目录看看。',
      linkLabel: '返回手册',
      linkText: '返回手册',
    },
  },
  sitemap: { hostname: SITE },
  buildEnd({ outDir }) {
    // 关掉 GitHub Pages 的 Jekyll 处理，避免下划线 / 点开头的静态资源被忽略。
    fs.writeFileSync(path.join(outDir, '.nojekyll'), '')
  },
  markdown: {
    config: (md) => {
      // 开发文档里 `jobs/` 与 `.json` 之间常夹着 `<id>` 占位符，会被 Markdown 当作
      // 内联 HTML 交给 Vue 编译并报「missing end tag」。只放行排版用的白名单标签。
      const defaultHtmlInline = md.renderer.rules.html_inline
      md.renderer.rules.html_inline = (tokens, idx, options, env, self) => {
        const content = tokens[idx].content
        if (/^<\/?(br|details|summary)\s*\/?>$/i.test(content) || content.startsWith('&')) {
          return defaultHtmlInline
            ? defaultHtmlInline(tokens, idx, options, env, self)
            : self.renderToken(tokens, idx, options)
        }
        return content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      }
    },
  },
})
