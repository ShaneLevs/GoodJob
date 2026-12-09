import { defineConfig } from 'vitepress'

// 站点部署在 GitHub Pages 的项目路径下：https://shanelevs.github.io/GoodJob/
// 换自定义域名时把 BASE 改成 '/'（同时加 website/public/CNAME）。
const BASE = '/GoodJob/'
const REPO = 'https://github.com/ShaneLevs/GoodJob'
const RELEASES = `${REPO}/releases`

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
    items: [
      { text: '产品方案', link: '/docs/dev/product' },
      { text: '技术架构', link: '/docs/dev/architecture' },
      { text: '技术选型', link: '/docs/dev/stack' },
      { text: '浏览器控制', link: '/docs/dev/browser-agent' },
      { text: '开发约定', link: '/docs/dev/conventions' },
    ],
  },
]

export default defineConfig({
  base: BASE,
  lang: 'zh-CN',
  title: 'GoodJob',
  description: '本地优先的求职全流程桌面 Agent：主简历是唯一源，岗位、投递与面试都从它派生，数据留在你的电脑上。',
  titleTemplate: ':title · GoodJob',
  cleanUrls: false,
  lastUpdated: true,
  appearance: 'dark',
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: `${BASE}logo.png` }],
    ['meta', { name: 'theme-color', content: '#0d0c0a' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'GoodJob' }],
    ['meta', { property: 'og:title', content: 'GoodJob · 把求职跑成一条流水线' }],
    ['meta', { property: 'og:description', content: '本地优先的求职全流程桌面 Agent：简历、岗位、投递、模拟面试，数据留在本机。' }],
    ['meta', { property: 'og:image', content: `https://shanelevs.github.io${BASE}logo.png` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  themeConfig: {
    logo: '/logo.png',
    siteTitle: 'GoodJob',
    nav: [
      { text: '产品', link: '/' },
      { text: '手册', link: '/docs/', activeMatch: '/docs/' },
      { text: '开发', link: '/docs/dev/product' },
      { text: '下载', link: RELEASES },
      { text: 'GitHub', link: REPO },
    ],
    sidebar: {
      '/docs/': sidebar,
    },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPO }],
    editLink: {
      pattern: `${REPO}/edit/main/website/:path`,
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
      linkLabel: '返回首页',
      linkText: '回到手册',
    },
  },
  sitemap: { hostname: 'https://shanelevs.github.io/GoodJob/' },
})
