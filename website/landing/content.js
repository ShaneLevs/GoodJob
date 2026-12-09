/**
 * 落地页文案与共享数据。
 *
 * 视觉方向："深夜控制台 + 蜂蜜金"——近黑底色，单一蜂蜜金强调色，
 * 等宽字体打标签，衬线/无衬线混排标题。所有段落文案集中在这里，组件只管版式。
 */
const REPO = 'https://github.com/ShaneLevs/GoodJob'
const RELEASES = `${REPO}/releases`
const LATEST = 'v0.2.5'

export const brand = {
  name: 'GoodJob',
  logo: '/logo.png',
  repo: REPO,
  releases: RELEASES,
  latest: LATEST,
  license: 'MIT License',
}

export const hero = {
  eyebrow: '本地优先 · 求职全流程 · 桌面 Agent',
  title: ['把求职', '跑成一条', '流水线'],
  lead: '主简历是一份 Markdown，人和 Agent 共编。岗位、定制稿、评分、话术、投递时间线与模拟面试都从它派生——全部留在本机，模型由你自备。',
  primary: { label: '下载 v0.2.5', href: RELEASES },
  secondary: { label: '读用户手册', href: '/docs/' },
  facts: ['macOS · Windows', 'Electron 44 + React 19', 'AI SDK 7', 'MIT License'],
}

export const metrics = [
  { value: '1', unit: '份', label: '主简历是唯一源', note: '其余内容都是它的派生物' },
  { value: '0', unit: '台', label: '服务端中转', note: '模型请求直连你填的端点' },
  { value: '4', unit: '个', label: '内置能力协议', note: 'OpenAI 兼容 / Responses / Anthropic / Google' },
  { value: '7', unit: '条', label: '典型工作流', note: '从旧简历到 Offer 的完整链路' },
]

export const modules = [
  {
    id: 'resume',
    index: '01',
    name: '简历',
    tag: 'Markdown 唯一源',
    title: '一份主简历，所有人机共编都落在它上面',
    desc: '上传 PDF / DOCX 旧简历，Agent 解析成 Markdown；你在编辑器里改，Agent 通过工具改同一份文件，文件变更实时回推。每次写入前自动快照，历史可回溯。',
    bullets: ['源码编辑 + 模板预览 + PDF 导出', '岗位定制稿与岗位 1:1', '完整性评分报告', '冲突条处理并发编辑'],
    mock: 'resume',
    shotAlt: '简历：Markdown 编辑、模板预览与 Agent 对话',
  },
  {
    id: 'jobs',
    index: '02',
    name: '岗位与投递',
    tag: '手动优先 · 强门控',
    title: '一条岗位记录，承载 JD、匹配度、定制稿和投递时间线',
    desc: '岗位与公司分离：公司库存调研快照，岗位库里是 JD、评分、话术与投递状态。判重靠来源平台 + 平台内 id，不靠标题。流水线阶段可以自己增删。',
    bullets: ['公司库 + 岗位表 + 岗位工作台', 'JD 匹配度后台评分', '自定义投递阶段与 Offer 对比', 'JSON / CSV 单向导出'],
    shot: '/shots/jobs-light.png',
    shotDark: '/shots/jobs-dark.png',
    shotAlt: '岗位表：匹配度、投递状态与右栏页签',
  },
  {
    id: 'interview',
    index: '03',
    name: '模拟面试',
    tag: '文本 / 语音',
    title: '绑定岗位的追问式面试，结束出四维总评',
    desc: '从岗位页发起，用该岗位的 JD 和定制简历当材料。每轮一个主问题加 0–2 个追问，逐轮可回看；语音模式下面试官朗读问题、麦克风转写回答，与文本共用同一份记录。',
    bullets: ['轮次自定', '四维总评 + 亮点与风险', '阿里云百炼 TTS / ASR', '逐轮记录可复盘'],
    mock: 'interview',
    shotAlt: '模拟面试：逐轮问答与四维总评',
  },
]

export const pipeline = {
  eyebrow: '核心对象',
  title: '主简历派生一切',
  lead: '产品的心脏是一份 Markdown 文件。岗位定制稿、话术、评分报告、上传附件都挂在它下面；删掉导出，根还在。',
  root: { path: 'resumes/<id>/resume.md', label: '主简历', note: '用户手编 + Agent 工具写' },
  nodes: [
    { path: 'tailored/<jobId>.md', label: '岗位定制稿', note: '与岗位 1:1，覆盖前留快照' },
    { path: 'scripts/<jobId>.md', label: '面试话术', note: '可定稿锁定供引用的版本' },
    { path: 'reports/', label: '评分报告', note: '完整性 / JD 匹配度，可再生成' },
    { path: 'history/', label: '历史快照', note: '每次写入前留档，可回溯' },
  ],
  job: { path: 'jobs/<id>.json', label: '岗位记录', note: 'JD + 匹配度 + 投递时间线 + Offer' },
}

export const privacy = {
  eyebrow: '安全边界',
  title: '数据不出本机，凭据不进渲染层',
  lead: '没有账号，不中转模型请求，不内置 mock 供应商——没配模型就说没配，不伪造回复。',
  points: [
    {
      title: '本地工作区',
      desc: '数据写在 ~/.goodjob/ 下的工作区目录（0700 / 0600），卸载应用不删除，备份就是拷一个文件夹。',
    },
    {
      title: '凭据加密落盘',
      desc: '模型 API Key、邮箱密码、语音 Key 经 Electron safeStorage 加密，渲染层只看得到「是否已配置」。',
    },
    {
      title: '渲染层不碰 Node',
      desc: 'sandbox + contextIsolation 全开，nodeIntegration 关闭；新增能力一律走 main + preload 窄接口。',
    },
    {
      title: '浏览器在执行时才介入',
      desc: '没有内嵌浏览器。任务在你安装的 EGO LITE 里跑，用你自己的登录态；动作白名单禁用 eval / cookie / 存储与网络劫持。',
    },
  ],
}

export const automation = {
  eyebrow: '人在环上',
  title: '会自动，但不替你按下提交',
  lead: '浏览器任务唯一的执行路径是你本机安装的 EGO LITE，独立窗口独立资料。每一步写动作先出现审批卡；离场时改用邮件确认。',
  steps: [
    { key: 'read', label: '读', desc: '打开、读取、滚动、截图', gate: '免审批' },
    { key: 'write', label: '写', desc: '点击、填写、按键、选择', gate: '逐步审批' },
    { key: 'submit', label: '提交', desc: '提交表单或按键提交', gate: '双重门' },
    { key: 'audit', label: '审计', desc: '逐步写 logs/agent.log', gate: '可追溯' },
  ],
  note: '护栏规则可调：发送时段、单站每日提交与导航额度、期望间隔；失败熔断跨重启生效。',
}

export const stack = [
  { layer: '桌面外壳', pick: 'Electron 44' },
  { layer: '构建', pick: 'electron-vite 6 + electron-builder 26' },
  { layer: '界面', pick: 'React 19 + shadcn/ui + Tailwind CSS 4' },
  { layer: '模型调用', pick: 'Vercel AI SDK 7（main 进程）' },
  { layer: '浏览器', pick: 'EGO LITE（唯一执行路径）' },
  { layer: '存储', pick: 'JSON 文件 + safeStorage' },
  { layer: '语言', pick: 'TypeScript 5.9' },
]

export const downloads = {
  eyebrow: '下载',
  title: '选一个装上',
  lead: '安装包没有 Apple Developer ID 签名，首次打开需要按手册放行一次；之后版本自动更新。',
  items: [
    { os: 'macOS', arch: 'Apple Silicon', file: 'GoodJob-0.2.5-arm64.dmg', href: `${RELEASES}/download/v0.2.5/GoodJob-0.2.5-arm64.dmg` },
    { os: 'macOS', arch: 'Intel', file: 'GoodJob-0.2.5-x64.dmg', href: `${RELEASES}/download/v0.2.5/GoodJob-0.2.5-x64.dmg` },
    { os: 'Windows', arch: '10 / 11 x64', file: 'GoodJob-0.2.5-x64-setup.exe', href: `${RELEASES}/download/v0.2.5/GoodJob-0.2.5-x64-setup.exe` },
  ],
  note: '首次启动会自动创建「默认工作区」。模型未配置时，所有 AI 操作会明确返回 llm_not_configured 并引导去设置。',
}

export const footer = {
  links: [
    { label: '用户手册', href: '/docs/' },
    { label: '安装', href: '/docs/01-install-and-start.html' },
    { label: '常见问题', href: '/docs/18-faq.html' },
    { label: '产品方案', href: '/docs/dev/product.html' },
    { label: 'GitHub', href: REPO, external: true },
    { label: 'Releases', href: RELEASES, external: true },
  ],
}
