<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DOCS_URL, EGO_URL, GITHUB_URL, SITE_META } from './release-meta.js'

const ASSET = '/GoodJob/assets'
const logoPng = `${ASSET}/brand/logo-64.png`
const heroShot = `${ASSET}/captures/agent-job-light.jpg`
const jobsShot = `${ASSET}/captures/jobs-list-light.jpg`
const resumeShot = `${ASSET}/captures/card-resume.jpg`
const workflowShot = `${ASSET}/captures/card-workflow.jpg`
const approvalShot = `${ASSET}/captures/card-approval.jpg`
const prefsShot = `${ASSET}/captures/preferences-light.jpg`
const interviewLiveShot = `${ASSET}/captures/interview-voice-live.jpg`
const interviewScoreShot = `${ASSET}/captures/interview-light.jpg`
const interviewRoundsShot = `${ASSET}/captures/interview-review-rounds.jpg`
const corpusShot = `${ASSET}/captures/corpus-light.jpg`

/* ---------------------------------------------------------------- 顶部导航 */
const mobileMenu = ref(false)
const navScrolled = ref(false)

function closeMenu() {
  mobileMenu.value = false
}

/* ---------------------------------------------------------------- Hero 下载 */
// SSR 首屏用中性文案指向 #download，挂载后再识别平台，避免水合不一致。
const heroDownload = ref({ label: '下载安装包', href: '#download', direct: false })
const activePlatform = ref('') // 'arm64' | 'x64' | 'win' | ''

onMounted(() => {
  const ua = navigator.userAgent
  if (/Windows/i.test(ua)) {
    activePlatform.value = 'win'
    heroDownload.value = { label: '下载 Windows 版', href: SITE_META.download.win, direct: true }
  } else if (/Mac/i.test(ua)) {
    activePlatform.value = 'arm64'
    heroDownload.value = { label: '下载 macOS 版', href: SITE_META.download.arm64, direct: true }
  }

  const onScroll = () => {
    navScrolled.value = window.scrollY > 24
  }
  window.addEventListener('scroll', onScroll, { passive: true })

  // 轻量入场动画：默认不隐藏（无 JS 与 reduced-motion 下全可见）
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('lp-motion')
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in')
            io.unobserve(entry.target)
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
    )
    document.querySelectorAll('.lp-reveal').forEach((el) => io.observe(el))
    onBeforeUnmount(() => {
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
      document.documentElement.classList.remove('lp-motion')
    })
  } else {
    onBeforeUnmount(() => window.removeEventListener('scroll', onScroll))
  }
})

/* ---------------------------------------------------------------- 工作流演示切换 */
const showcaseTabs = [
  {
    key: 'agent',
    tag: '对话入口',
    title: '说一句，剩下的交给它拆',
    desc: '在唯一的对话里交代目标：「把这些岗位筛一遍，匹配度高的定制简历」。主 Agent 会把调研、评分、改简历拆成子任务并行推进，进度实时可见。',
    shot: heroShot,
    alt: 'GoodJob 主界面：左栏模块、中间 Agent 对话、右栏岗位面板',
    link: '/GoodJob/docs/10-agent-chat.html',
    linkText: '看 Agent 对话说明',
  },
  {
    key: 'jobs',
    tag: '岗位库',
    title: '每个岗位一张档案，状态一眼看清',
    desc: '公司、薪资、JD、匹配度、定制稿与投递时间线收在同一条记录里。过了硬筛的岗位才调模型评分，省下的都是 API 额度。',
    shot: jobsShot,
    alt: '岗位库：匹配度评分、投递阶段与状态标签',
    link: '/GoodJob/docs/07-jobs.html',
    linkText: '看岗位库怎么用',
  },
  {
    key: 'approval',
    tag: '安全门控',
    title: '进浏览器干活前，先给你看脚本',
    desc: '浏览器任务只在你本机安装的 EGO LITE 里运行，应用里不内嵌网页。主 Agent 每执行一段浏览器脚本都弹出审批卡，你点头它才动手。',
    shot: approvalShot,
    alt: '浏览器脚本审批卡：拒绝或批准由你决定',
    link: '/GoodJob/docs/12-browser.html',
    linkText: '看浏览器安全边界',
  },
  {
    key: 'workflow',
    tag: '并行任务',
    title: '多个子 Agent 同时干，结果进收件箱',
    desc: '公司调研、JD 抓取、简历评估派给子 Agent 在后台跑，交付摘要自动汇总回主对话。切到别的模块再切回来，正在跑的一轮不会断。',
    shot: workflowShot,
    alt: '任务流页签：子 Agent 并行任务与交付摘要',
    link: '/GoodJob/docs/11-orchestrator.html',
    linkText: '看工作流编排',
  },
]
const activeTab = ref(0)
const currentTab = computed(() => showcaseTabs[activeTab.value])

/* ---------------------------------------------------------------- 模拟面试展示 */
const interviewViews = [
  {
    key: 'review',
    label: '四维总评与证据引用',
    title: '分数怎么来的，指给你看',
    desc: '表达、深度、结构、岗位匹配四个维度各自独立评分，每项分数下面直接挂题号和候选人原话摘录。证据不足的维度显示「未考察到」，不拿 0 分充数。',
    shot: interviewScoreShot,
    alt: '模拟面试四维总评：每项分数附题号与原话引用',
  },
  {
    key: 'rounds',
    label: '逐题复盘与参考思路',
    title: '不只说哪里差，还给改写示范',
    desc: '逐题标出「表现突出 / 表现一般 / 待提升」与缺失点。关键失分题提供参考回答思路——只基于你真实的简历经历重组表达，缺数据的地方提示你补真实数据，绝不替你编数字。',
    shot: interviewRoundsShot,
    alt: '模拟面试逐题复盘：缺什么清单与参考回答思路',
  },
]
const activeInterviewView = ref(0)
const currentInterviewView = computed(() => interviewViews[activeInterviewView.value])

/* ---------------------------------------------------------------- 复制命令 */
const MAC_CMD = 'xattr -dr com.apple.quarantine /Applications/GoodJob.app'
const copied = ref(false)
let copyTimer = null
async function copyMacCmd() {
  try {
    await navigator.clipboard.writeText(MAC_CMD)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => (copied.value = false), 2200)
  } catch {
    copied.value = false
  }
}
</script>

<template>
  <div class="lp">
    <!-- ============================================================ 导航 -->
    <header class="lp-nav" :class="{ 'is-scrolled': navScrolled }">
      <div class="lp-container lp-nav__bar">
        <a class="lp-brand" href="/GoodJob/" aria-label="GoodJob 首页">
          <img :src="logoPng" alt="" width="30" height="30" />
          <span>GoodJob</span>
        </a>

        <nav class="lp-nav__links" aria-label="主导航">
          <a href="#workflow">怎么干活</a>
          <a href="#interview">模拟面试</a>
          <a href="#features">核心能力</a>
          <a href="#privacy">数据与安全</a>
          <a :href="DOCS_URL">用户手册</a>
        </nav>

        <div class="lp-nav__actions">
          <a class="lp-icon-btn" :href="GITHUB_URL" target="_blank" rel="noopener" aria-label="GitHub 仓库" title="GitHub">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.92.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.75 2.69 1.25 3.35.95.1-.74.4-1.25.72-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.26 5.67.41.35.77 1.05.77 2.12 0 1.53-.01 2.77-.01 3.14 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>
          </a>
          <a class="lp-btn lp-btn--gold lp-btn--sm" href="#download">下载</a>
          <button
            class="lp-menu-btn"
            type="button"
            :aria-expanded="mobileMenu"
            aria-label="打开菜单"
            @click="mobileMenu = !mobileMenu"
          >
            <span></span><span></span>
          </button>
        </div>
      </div>
      <div v-if="mobileMenu" class="lp-nav__drawer" @click="closeMenu">
        <a href="#workflow">怎么干活</a>
        <a href="#interview">模拟面试</a>
        <a href="#features">核心能力</a>
        <a href="#privacy">数据与安全</a>
        <a :href="DOCS_URL">用户手册</a>
        <a :href="GITHUB_URL">GitHub 仓库</a>
      </div>
    </header>

    <!-- ============================================================ Hero -->
    <section class="lp-hero">
      <div class="lp-hero__glow" aria-hidden="true"></div>
      <div class="lp-container lp-hero__inner">
        <a class="lp-badge" :href="`${SITE_META.releaseUrl}`" target="_blank" rel="noopener">
          <span class="lp-badge__dot"></span>
          v{{ SITE_META.version }} · 开源免费 · macOS 与 Windows
        </a>
        <h1>装在你自己电脑上的<br /><span class="lp-gold-text">AI 求职 Agent</span></h1>
        <p class="lp-hero__lead">
          从改简历、筛岗位到语音练面试，都在一个聊天框里完成。<br class="lp-desktop-br" />
          数据只写进你电脑里的文件夹，模型用你自己申请的 Key。
        </p>
        <div class="lp-btn-row">
          <a class="lp-btn lp-btn--gold lp-btn--lg" :href="heroDownload.href">
            {{ heroDownload.label }}
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2v9m0 0L4 7m4 4 4-4M3 14h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </a>
          <a class="lp-btn lp-btn--ghost-dark lp-btn--lg" :href="DOCS_URL">先看 5 分钟上手手册</a>
        </div>
        <p class="lp-hero__sub">
          需要自备模型 API Key；浏览器自动操作需安装
          <a :href="EGO_URL" target="_blank" rel="noopener">EGO LITE</a>
          · <a href="#download">Intel Mac 及其他版本 ↓</a>
        </p>

        <div class="lp-hero__shot-wrap">
          <div class="lp-window">
            <div class="lp-window__bar" aria-hidden="true">
              <span class="lp-window__dots"><i></i><i></i><i></i></span>
              <span class="lp-window__title">GoodJob · 本地工作空间</span>
              <span class="lp-window__pill">EGO LITE</span>
            </div>
            <img :src="heroShot" alt="GoodJob 主界面：左栏模块、中间 Agent 对话、右栏岗位工作台" width="1100" height="687" fetchpriority="high" />
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================ 信任条 -->
    <div class="lp-trustbar">
      <div class="lp-container lp-trustbar__row">
        <div><strong>100% 本地存储</strong><span>简历与岗位只存 <code>~/.goodjob</code></span></div>
        <div><strong>凭据加密</strong><span>Key 经系统钥匙串加密落盘</span></div>
        <div><strong>人工审批门</strong><span>浏览器脚本逐段给你确认</span></div>
        <div><strong>MIT 开源</strong><span>代码公开，可自由审查与修改</span></div>
      </div>
    </div>

    <!-- ============================================================ 01 工作流 -->
    <section id="workflow" class="lp-section lp-section--paper">
      <div class="lp-container">
        <div class="lp-sec-head lp-reveal">
          <p class="lp-eyebrow">01 · 它怎么替你干活</p>
          <h2>求职是一条流水线，不是一个空聊天框</h2>
          <p class="lp-sec-lead">
            左边是你下达的指令，右边是它实打实改出来的数据。下面是真实工作流里的四个关键环节。
          </p>
        </div>

        <div class="lp-showcase lp-reveal">
          <div class="lp-showcase__tabs" role="tablist" aria-label="核心工作流">
            <button
              v-for="(tab, i) in showcaseTabs"
              :key="tab.key"
              type="button"
              role="tab"
              :aria-selected="activeTab === i"
              class="lp-showcase__tab"
              :class="{ 'is-active': activeTab === i }"
              @click="activeTab = i"
            >
              <span class="lp-showcase__num">0{{ i + 1 }}</span>
              <div>
                <div class="lp-showcase__tab-title">{{ tab.title }}</div>
                <p class="lp-showcase__tab-desc">{{ tab.desc }}</p>
                <span class="lp-showcase__more">查看详情 →</span>
              </div>
            </button>
          </div>

          <div class="lp-showcase__stage">
            <div class="lp-stage__label">
              <span class="lp-dot-live"></span>
              {{ currentTab.tag }}
            </div>
            <Transition name="lp-fade" mode="out-in">
              <a
                :key="currentTab.key"
                :href="currentTab.link"
                class="lp-stage__shot"
                :title="currentTab.linkText"
              >
                <img :src="currentTab.shot" :alt="currentTab.alt" width="1100" height="687" loading="lazy" />
              </a>
            </Transition>
            <p class="lp-stage__foot">
              <a :href="currentTab.link">{{ currentTab.linkText }} →</a>
            </p>
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================ 02 模拟面试（重点） -->
    <section id="interview" class="lp-section lp-section--iv">
      <div class="lp-container">
        <div class="lp-sec-head lp-sec-head--wide lp-reveal">
          <p class="lp-eyebrow">02 · 模拟面试</p>
          <h2>进面试间之前，先在这里开口练熟</h2>
          <p class="lp-sec-lead">
            不是随机丢给你 20 道题的题库，而是一个读完了这个岗位 JD、你的简历和公司资料的 AI 面试官。它会追问、会听你怎么讲，结束后交给另一个独立的评估器逐句复盘。
          </p>
        </div>

        <!-- 2.1 语音面试：左文案 + 右大图 -->
        <div class="lp-iv-feature lp-reveal">
          <div class="lp-iv-feature__copy">
            <span class="lp-iv-tag">语音优先 · 像真面试一样开口说</span>
            <h3>它会念题、听你答，也会把麦克风让给你</h3>
            <p>
              配好语音识别（ASR）与语音合成（TTS）后，语音面试排在第一位、默认开启。面试官的提问会自动朗读，读完自动打开麦克风等你回答；支持阿里云百炼、火山引擎（豆包语音）和 AssemblyAI 三家语音供应商。
            </p>
            <ul class="lp-iv-list">
              <li><strong>朗读可跳过：</strong>熟悉题型不想听完？一键「跳过朗读」，直接点「开始回答」。</li>
              <li><strong>打字随时接管：</strong>遇到专业名词懒得发音或想先改两句，直接在输入框打字——发送时自动停麦，不打乱节奏。</li>
              <li><strong>草稿优先不抢麦：</strong>输入框里已有手打内容时，朗读完不会自动开麦覆盖；点「继续说」可把语音接在草稿后面。</li>
              <li><strong>没配语音也能练：</strong>未配置语音模型时自动回落到文本面试，问答与复盘流程完全一致。</li>
            </ul>
            <p class="lp-iv-note">
              语音服务 Key 单独在「设置 → 语音模型」里加密保存；正文评估只针对你回答的内容与逻辑，不评口音、语速或口头禅。
            </p>
          </div>
          <figure class="lp-iv-feature__media">
            <div class="lp-shot-card">
              <div class="lp-shot-card__bar"><span>模拟面试 · 语音模式进行中</span><span class="lp-shot-card__pill">面试列表 2</span></div>
              <img :src="interviewLiveShot" alt="GoodJob 语音模拟面试进行中：左侧场次列表，中间问答记录，底部语音面试已就绪与开始回答按钮" width="1600" height="1000" loading="lazy" />
            </div>
            <figcaption>真实界面截图：语音状态球、自动朗读提示与「开始回答」都在同一个输入框卡片里</figcaption>
          </figure>
        </div>

        <!-- 2.2 自由提问机制：三列小卡 -->
        <div class="lp-iv-pillars lp-reveal">
          <article class="lp-iv-pillar">
            <div class="lp-iv-pillar__num">01</div>
            <h4>不设轮次，跟着你的回答走</h4>
            <p>
              面试官先读岗位档案与 JD、基准简历（有定制稿读定制稿，否则读主简历）和公司档案，再开始提问。覆盖自我介绍、项目深挖、岗位能力、行为面、动机与反问，一次只问一题，你答完它能顺着细节连续追问，也能收束进入下一题。
            </p>
          </article>
          <article class="lp-iv-pillar">
            <div class="lp-iv-pillar__num">02</div>
            <h4>可以指定「这场重点练什么」</h4>
            <p>
              发起时可填「本次侧重点」（比如「多追指标口径与性能优化，少问基础八股」），第一题就生效，整场持续注入。面试官每次提问都会把题目与追问落账成结构化记录，中途随时可以点「结束并出总评」提前收尾。
            </p>
          </article>
          <article class="lp-iv-pillar">
            <div class="lp-iv-pillar__num">03</div>
            <h4>面试官只管问，权限被锁死</h4>
            <p>
              面试官是独立会话的 Agent：只能读本场相关资料、写面试记录。它不能改你的简历、岗位和公司档案，没有浏览器和邮件权限，也不联网检索——提问依据严格限定在你给的资料里。
            </p>
          </article>
        </div>

        <!-- 2.3 独立复盘器：双 Tab 大图展示 -->
        <div class="lp-iv-review lp-reveal">
          <div class="lp-iv-review__head">
            <div>
              <span class="lp-iv-tag">独立复盘器 · 不让面试官给自己打分</span>
              <h3>面试一结束，换一个独立评估器逐句重读</h3>
            </div>
            <p>
              面试官的工具列表里没有写总评的入口。点击结束后，主进程单独起一个只读评估器，重读完整对话原文、题目记录、JD 与简历——对话原文永远优先于面试官记的摘要。
            </p>
          </div>

          <div class="lp-iv-review__tabs" role="tablist" aria-label="复盘能力切换">
            <button
              v-for="(view, i) in interviewViews"
              :key="view.key"
              type="button"
              role="tab"
              :aria-selected="activeInterviewView === i"
              class="lp-iv-review__tab"
              :class="{ 'is-active': activeInterviewView === i }"
              @click="activeInterviewView = i"
            >
              {{ view.label }}
            </button>
          </div>

          <div class="lp-iv-review__panel">
            <Transition name="lp-fade" mode="out-in">
              <div :key="currentInterviewView.key" class="lp-iv-review__content">
                <div class="lp-iv-review__media">
                  <img :src="currentInterviewView.shot" :alt="currentInterviewView.alt" width="1600" height="1000" loading="lazy" />
                </div>
                <div class="lp-iv-review__copy">
                  <h4>{{ currentInterviewView.title }}</h4>
                  <p>{{ currentInterviewView.desc }}</p>
                  <ul class="lp-iv-checks">
                    <li v-if="activeInterviewView === 0">四维固定口径：表达、深度、结构、岗位匹配</li>
                    <li v-if="activeInterviewView === 0">每条证据带题号 + 原话摘录，不编造原话</li>
                    <li v-if="activeInterviewView === 0">零有效作答时总分如实显示「未评分」，不硬凑</li>
                    <li v-if="activeInterviewView === 1">逐题给出好 / 差在哪与下次怎么改</li>
                    <li v-if="activeInterviewView === 1">「缺什么」列成清单，针对性补漏</li>
                    <li v-if="activeInterviewView === 1">参考思路标注「不是标准答案」，不篡改经历</li>
                  </ul>
                </div>
              </div>
            </Transition>
            <div class="lp-iv-review__follow">
              <span class="lp-dot-live"></span>
              复盘生成后对话框继续开放：可以接着追问「第 3 题如果按 STAR 重答该怎么讲」，它会基于已保存的复盘回答，不重写分数。
            </div>
          </div>
        </div>

        <!-- 2.4 语料库闭环 -->
        <div class="lp-iv-corpus lp-reveal">
          <div class="lp-iv-corpus__media">
            <img :src="corpusShot" alt="面试语料库：问答卡片、标签筛选、优化回答与来源标记" width="1600" height="1000" loading="lazy" />
          </div>
          <div class="lp-iv-corpus__copy">
            <span class="lp-iv-tag">练一次，沉淀一次</span>
            <h3>面完一键「整理到面试语料库」，把经验变成题库</h3>
            <p>
              好回答不该随面试结束丢掉。已结束的面试可以一键交给后台任务，自动整理成问答卡片（含追问）。在左栏「面试语料库」里能按标签和关键词检索、手动新增，或点「优化回答」让 AI 改写——改写稿要先经你确认覆盖才生效。
            </p>
            <p>
              更有意思的是：语料库会回流进下一场模拟面试。面试官可通过只读工具从语料库随机抽题作为出题灵感，但不会把卡片里的旧答案透露给你。
            </p>
            <a class="lp-text-link" href="/GoodJob/docs/09-interview.html">细读模拟面试完整说明 →</a>
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================ 03 核心能力 Bento -->
    <section id="features" class="lp-section lp-section--sand">
      <div class="lp-container">
        <div class="lp-sec-head lp-reveal">
          <p class="lp-eyebrow">03 · 核心能力</p>
          <h2>一份主简历，撑起后面每一步</h2>
          <p class="lp-sec-lead">
            不用为每个岗位维护十几份互相打架的 Word。主简历是唯一源，定制稿、话术和模拟面试都从它派生。
          </p>
        </div>

        <div class="lp-bento">
          <article class="lp-card lp-bento__wide lp-reveal">
            <div class="lp-card__body">
              <h3>主简历与岗位定制稿 1:1</h3>
              <p>上传 PDF / Word / Markdown 旧简历整理成 Markdown 源文件。每个岗位生成独立定制稿，覆盖前自动留快照，三套主题一键导出 PDF。</p>
              <a class="lp-text-link" href="/GoodJob/docs/05-resume.html">简历与定制稿 →</a>
            </div>
            <div class="lp-card__media">
              <img :src="resumeShot" alt="简历页签：Markdown 预览与 PDF 导出" loading="lazy" />
            </div>
          </article>

          <article class="lp-card lp-bento__half lp-reveal">
            <div class="lp-card__body">
              <h3>不合适的岗位，先跳过</h3>
              <p>薪资下限、城市、排除公司、标题黑名单先硬筛，不花一分钱 AI 额度；被跳过的岗位写明原因，条件可随时让 Agent 改。</p>
            </div>
            <div class="lp-card__media lp-card__media--tall">
              <img :src="prefsShot" alt="求职偏好页：薪资与排除条件" loading="lazy" />
            </div>
            <a class="lp-card__link" href="/GoodJob/docs/13-search-and-filter.html" aria-label="了解求职偏好筛选"></a>
          </article>

          <article class="lp-card lp-bento__half lp-reveal">
            <div class="lp-card__body">
              <h3>浏览器自动操作，每一段脚本先给你过目</h3>
              <p>抓取 JD、填表沟通都在你本机的 EGO LITE 浏览器里执行，应用不内嵌网页。每段脚本弹出审批卡说明要做什么，可逐次批准，也可显式开启「永久允许浏览器操作」。</p>
            </div>
            <div class="lp-card__media lp-card__media--tall">
              <img :src="approvalShot" alt="浏览器脚本审批卡：显示操作目的与脚本代码，可批准、拒绝或永久允许" loading="lazy" />
            </div>
            <a class="lp-card__link" href="/GoodJob/docs/12-browser.html" aria-label="了解浏览器安全边界"></a>
          </article>
        </div>
      </div>
    </section>

    <!-- ============================================================ 03 数据与安全 -->
    <section id="privacy" class="lp-section lp-section--paper">
      <div class="lp-container">
        <div class="lp-privacy-grid">
          <div class="lp-reveal">
            <p class="lp-eyebrow">04 · 数据与安全</p>
            <h2 class="lp-privacy-title">你的求职记录，<br />不必交给任何云端平台</h2>
            <p class="lp-sec-lead">
              GoodJob 是装在你电脑上的桌面软件。没有官方服务器接收你的简历，也没有第三方账号体系。断掉外网，你依然能看简历、查岗位、整理面试笔记。
            </p>
            <ul class="lp-check-list">
              <li>
                <strong>Key 只在本地加密保存</strong>
                <span>模型 Key、邮箱密码、语音 Key 使用系统 safeStorage 加密后写入，权限 0600，不进渲染层、不进日志。</span>
              </li>
              <li>
                <strong>不伪造、不偷偷跑</strong>
                <span>没配模型会明确提示 <code>llm_not_configured</code>，绝不拿示例数据冒充结果；浏览器脚本不经过你的批准不会执行。</span>
              </li>
              <li>
                <strong>EGO LITE 独立浏览器</strong>
                <span>招聘网站在你本机 EGO LITE 独立窗口里打开，登录态归它自己管；不用内嵌浏览器去撞平台风控。</span>
              </li>
            </ul>
          </div>

          <div class="lp-dir-card lp-reveal">
            <div class="lp-dir-card__bar">
              <span>本机数据目录</span>
              <code>~/.goodjob/</code>
            </div>
            <pre class="lp-dir-card__tree">~/.goodjob/
├── workspaces.json          <em># 工作空间索引</em>
├── models.json              <em># API Key（系统钥匙串加密）</em>
├── preferences.json         <em># 全局外观与通用设置</em>
└── workspaces/
    └── &lt;空间 ID&gt;/
        ├── resume/          <em># 主简历 + 各岗位定制稿</em>
        │   ├── resume.md
        │   ├── tailored/    <em># 一岗一稿，含历史快照</em>
        │   └── history/     <em># 每次写入前的自动备份</em>
        ├── jobs.json        <em># 岗位档案、匹配度、Offer</em>
        ├── companies.json   <em># 公司与调研快照</em>
        ├── interviews/      <em># 模拟面试逐题记录与总评</em>
        ├── skills/          <em># 你的工作空间专属 Skill</em>
        └── Memory/          <em># Memory.md 长期记忆 + worklog 日志</em></pre>
            <p class="lp-dir-card__note">
              想备份？退出应用后直接复制整个 <code>~/.goodjob</code> 文件夹即可。卸载软件也不会替你删它。
            </p>
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================ 04 下载安装 -->
    <section id="download" class="lp-section lp-section--sand">
      <div class="lp-container">
        <div class="lp-sec-head lp-reveal">
          <p class="lp-eyebrow">05 · 下载与安装</p>
          <h2>三步装好，马上开始第一版简历</h2>
          <p class="lp-sec-lead">
            当前正式版 <strong>v{{ SITE_META.version }}</strong> · 开源免费（MIT）。后续版本可在应用内「设置 → 关于」自动更新。
          </p>
        </div>

        <div class="lp-dl-grid lp-reveal">
          <a class="lp-dl-card" :class="{ 'is-rec': activePlatform === 'arm64' }" :href="SITE_META.download.arm64">
            <div class="lp-dl-card__top">
              <span class="lp-dl-card__os">macOS</span>
              <span v-if="activePlatform === 'arm64'" class="lp-dl-card__tag">你的设备</span>
            </div>
            <h3>Apple Silicon</h3>
            <p class="lp-dl-card__arch">M1 / M2 / M3 / M4 系列芯片</p>
            <span class="lp-dl-card__btn">下载 .dmg</span>
          </a>

          <a class="lp-dl-card" :class="{ 'is-rec': activePlatform === 'x64' }" :href="SITE_META.download.x64">
            <div class="lp-dl-card__top">
              <span class="lp-dl-card__os">macOS</span>
              <span v-if="activePlatform === 'x64'" class="lp-dl-card__tag">你的设备</span>
            </div>
            <h3>Intel</h3>
            <p class="lp-dl-card__arch">x64 架构 Mac 电脑</p>
            <span class="lp-dl-card__btn">下载 .dmg</span>
          </a>

          <a class="lp-dl-card" :class="{ 'is-rec': activePlatform === 'win' }" :href="SITE_META.download.win">
            <div class="lp-dl-card__top">
              <span class="lp-dl-card__os">Windows</span>
              <span v-if="activePlatform === 'win'" class="lp-dl-card__tag">你的设备</span>
            </div>
            <h3>Windows x64</h3>
            <p class="lp-dl-card__arch">Windows 10 / 11 64 位</p>
            <span class="lp-dl-card__btn">下载 .exe</span>
          </a>
        </div>

        <div class="lp-install-notes lp-reveal">
          <div class="lp-note-card">
            <h3>Mac 第一次打开提示「无法验证开发者」？</h3>
            <p>安装包用自签证书签名（保证跨版本自动更新可用），首次下载会被 Gatekeeper 拦一次。拖进「应用程序」后，在终端执行下面这行命令放行即可，以后更新不用再跑：</p>
            <div class="lp-cmd-box">
              <code>{{ MAC_CMD }}</code>
              <button type="button" @click="copyMacCmd">{{ copied ? '已复制 ✓' : '复制' }}</button>
            </div>
            <p class="lp-note-muted">也可以在「系统设置 → 隐私与安全性」里点「仍要打开」。Windows 出现 SmartScreen 时点「更多信息 → 仍要运行」。</p>
          </div>
          <div class="lp-note-card">
            <h3>装好后还需要准备两样东西</h3>
            <ol class="lp-prep-list">
              <li><strong>一个模型 API Key</strong>：支持 DeepSeek、OpenAI、Claude、Gemini 或任意 OpenAI 兼容端点（如 Ollama）。填入「设置 → 模型设置」即可。</li>
              <li><strong>本机安装 EGO LITE</strong>：需要 Agent 帮你上网读 JD、调研公司、填表时，去 <a :href="EGO_URL" target="_blank" rel="noopener">lite.ego.app</a> 安装。不装也能用简历、岗位管理和模拟面试。</li>
            </ol>
            <a class="lp-text-link" :href="DOCS_URL">打开图文版 5 分钟上手手册 →</a>
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================ 深色 CTA + Footer -->
    <section class="lp-cta">
      <div class="lp-container">
        <div class="lp-cta__box lp-reveal">
          <div>
            <p class="lp-eyebrow lp-eyebrow--dark">开始用好你的工作台</p>
            <h2>下一份工作，别再靠记性<br />和十几个 Excel 表格</h2>
            <p class="lp-cta__sub">macOS 与 Windows · 开源免费（MIT）· 数据只存你自己的电脑</p>
          </div>
          <div class="lp-btn-row">
            <a class="lp-btn lp-btn--gold lp-btn--lg" href="#download">免费下载安装</a>
            <a class="lp-btn lp-btn--ghost-dark lp-btn--lg" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub 给个 Star ★</a>
          </div>
        </div>

        <footer class="lp-footer">
          <div class="lp-footer__top">
            <div class="lp-footer__brand">
              <a class="lp-brand lp-brand--dark" href="/GoodJob/">
                <img :src="logoPng" alt="" width="28" height="28" />
                <span>GoodJob</span>
              </a>
              <p>本地优先的求职全流程桌面 Agent。</p>
            </div>
            <div class="lp-footer__cols">
              <div>
                <h4>使用手册</h4>
                <a :href="DOCS_URL">手册目录</a>
                <a href="/GoodJob/docs/01-install-and-start.html">安装与启动</a>
                <a href="/GoodJob/docs/12-browser.html">浏览器与 EGO LITE</a>
                <a href="/GoodJob/docs/18-faq.html">常见问题</a>
              </div>
              <div>
                <h4>项目</h4>
                <a :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
                <a :href="`${SITE_META.releaseUrl}`" target="_blank" rel="noopener">全部版本与更新日志</a>
                <a href="/GoodJob/docs/dev/product.html">开发文档</a>
              </div>
            </div>
          </div>
          <div class="lp-footer__bottom">
            <span>© 2026 GoodJob · MIT License</span>
            <span>本地数据默认保存在 ~/.goodjob · 第三方平台与模型服务归各自所有者</span>
          </div>
        </footer>
      </div>
    </section>
  </div>
</template>
