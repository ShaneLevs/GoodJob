<script setup>
import SiteNav from './components/SiteNav.vue'
import SiteFooter from './components/SiteFooter.vue'
import SiteRail from './components/SiteRail.vue'
import GlareShot from './components/GlareShot.vue'
import SoftAurora from './vue-bits/SoftAurora.vue'
import ShinyText from './vue-bits/ShinyText.vue'
import FadeContent from './vue-bits/FadeContent.vue'
import { onBeforeUnmount, onMounted, ref } from 'vue'

/* 右侧页签圆点：每节一个，当前节拉长为胶囊并显示整页进度 */
const railItems = [
  { label: '概览' },
  { label: '一个聊天框' },
  { label: '条件筛选' },
  { label: '语音面试' },
  { label: '下载安装' },
  { label: '开始使用' },
]
const active = ref(0)
const progress = ref(0)
const light = ref(false)

/* 翻页：桌面（≥1280）每节正好一屏，滚轮一格、方向键一次就翻一节（CSS scroll-snap 兜底）；
   触控板与触屏交给系统原生滚动加 scroll-snap；右侧圆点可直接点。 */
let stopPager = () => {}
let goToPage = () => {}
onMounted(() => {
  const desktop = window.matchMedia('(min-width: 1280px)')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const pages = () => [...document.querySelectorAll('main > section, footer.closing')]
  const topOf = (s) => s.getBoundingClientRect().top + window.scrollY
  const LOCK = 640, THRESH = 40
  let lastAt = 0, acc = 0, smoothArmed = true, lockedUntil = 0, frame = 0

  const fullScreens = () => {
    const list = pages()
    return list.length > 0 && list.every((s) => Math.abs(s.getBoundingClientRect().height - window.innerHeight) < 2)
  }

  const update = () => {
    frame = 0
    const list = pages()
    if (!list.length) return
    const vh = window.innerHeight
    let best = 0, bestArea = -1
    list.forEach((s, i) => {
      const r = s.getBoundingClientRect()
      const vis = Math.min(r.bottom, vh) - Math.max(r.top, 0)
      if (vis > bestArea) { bestArea = vis; best = i }
    })
    active.value = best
    light.value = list[best].classList.contains('ground-inverse')
    const doc = document.documentElement
    progress.value = doc.scrollHeight > 0 ? Math.min(1, Math.max(0, (window.scrollY + vh) / doc.scrollHeight)) : 0
  }
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }

  const currentIndex = () => {
    const list = pages()
    const y = window.scrollY
    let cur = 0
    for (let i = 1; i < list.length; i++) if (Math.abs(topOf(list[i]) - y) < Math.abs(topOf(list[cur]) - y)) cur = i
    return cur
  }

  const goTo = (index) => {
    const list = pages()
    if (!list.length) return
    const next = Math.max(0, Math.min(list.length - 1, index))
    window.scrollTo({ top: topOf(list[next]), behavior: reduceMotion.matches ? 'auto' : 'smooth' })
  }
  goToPage = goTo

  const onWheel = (e) => {
    if (!desktop.matches || reduceMotion.matches) return
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
    if (!fullScreens()) return
    e.preventDefault()
    const now = performance.now()
    const gap = now - lastAt
    lastAt = now
    // 鼠标滚轮一格是离散事件；触控板是连续小增量，用「停下来 120ms」识别新手势
    const discrete = Math.abs(e.deltaY) >= 60 || e.deltaMode === 1
    if (now < lockedUntil) { acc = 0; return }
    if (gap > 120) { acc = 0; smoothArmed = true }
    if (!discrete && !smoothArmed) return
    acc += e.deltaY
    if (Math.abs(acc) < THRESH) return
    const dir = acc > 0 ? 1 : -1
    const list = pages()
    const cur = currentIndex()
    const next = Math.max(0, Math.min(list.length - 1, cur + dir))
    acc = 0
    lockedUntil = now + LOCK
    smoothArmed = false
    if (next !== cur) goTo(next)
  }

  const onKey = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (!desktop.matches || !fullScreens()) return
    const target = e.target
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
    const list = pages()
    if (!list.length) return
    const cur = currentIndex()
    if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); goTo(cur + 1) }
    else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); goTo(cur - 1) }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0) }
    else if (e.key === 'End') { e.preventDefault(); goTo(list.length - 1) }
  }

  window.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onKey)
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onScroll, { passive: true })
  update()
  stopPager = () => {
    window.removeEventListener('wheel', onWheel)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('scroll', onScroll)
    window.removeEventListener('resize', onScroll)
    if (frame) cancelAnimationFrame(frame)
  }
})
onBeforeUnmount(() => stopPager())
</script>

<template>
<SiteNav />
<SiteRail :items="railItems" :active="active" :progress="progress" :light="light" @select="goToPage" />

<main id="top">
  <section class="hero hero--centred hero--aurora" data-enter aria-labelledby="hero-h">
    <SoftAurora
      class="layer hero__fx"
      :speed="0.5"
      :scale="1.35"
      :brightness="1.05"
      color1="#d9a94c"
      color2="#6d4514"
      :noise-frequency="2.4"
      :noise-amplitude="1.1"
      :band-height="0.22"
      :band-spread="1.35"
      :octave-decay="0.12"
      :color-speed="0.6"
      :spectrum="0.65"
      :tilt="-8"
      :enable-mouse-interaction="true"
      :mouse-influence="0.26"
      :click-pulse="false"
      :intro="true"
      :light-mode="false"
      :opacity="0.78"
    />
    <FadeContent class="wrap">
      <div class="hero-text">
        <div class="hero__c">
          <p class="pill"><span>macOS 与 Windows · 开源免费 · 数据只存你自己的电脑</span></p>
          <h1 id="hero-h" class="hero__title">装在你自己电脑上的 <ShinyText text="AI 求职 Agent" color="#d9a94c" shine-color="#fff4d6" :speed="1.2" :shine-width="55" :softness="0.75" :glow="0" trigger="hover" :angle="115" /></h1>
          <p class="hero__lead">从改简历到拿 Offer，都在一个聊天框里完成。跟它说一句话，它去干活；数据只写进你电脑里的文件夹，AI 用你自己申请的账号。</p>
          <div class="btn-row">
            <a class="btn btn--primary" href="https://github.com/ShaneLevs/GoodJob/releases">下载安装包<svg class="m-arrow" viewBox="0 0 12 12" aria-hidden="true"><path class="m-arrow__stem" d="M1 6h8"/><path class="m-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5"/></svg></a>
            <a class="btn btn--secondary" href="https://shanelevs.github.io/GoodJob/docs/">先看 5 分钟上手手册</a>
          </div>
        </div>
        <div class="hero__window" role="img" aria-label="GoodJob 主界面：左边是对话与功能入口，中间是唯一的 Agent 对话，右边是岗位面板">
          <div class="ly-piece">
            <GlareShot src="assets/captures/agent-job-light.jpg" alt="" :width="1100" :height="687" loading="eager" priority="high" />
          </div>
        </div>
      </div>
    </FadeContent>
  </section>

  <section class="section" id="product" aria-labelledby="product-h">
    <FadeContent class="wrap grid grid--top">
      <div class="span-5">
        <div class="section-head">
          <h2 id="product-h">一个聊天框，搞定求职全流程</h2>
        </div>
        <p class="t-lead">改简历、找岗位、算匹配度、记投递、练面试，都在这里。打字说一句，它去干活，结果直接出现在右边；你切页签、放大面板，都不会打断它。</p>
        <ul class="rows">
          <li><span class="rows__name">改简历<small>按岗位改一版，一键导出 PDF</small></span><span class="rows__value">直接改</span></li>
          <li><span class="rows__name">找岗位<small>读 JD、算匹配度，放进岗位库</small></span><span class="rows__value">自动做</span></li>
          <li><span class="rows__name">记投递<small>投了哪家、到哪一步，一条时间线</small></span><span class="rows__value">自动记</span></li>
          <li><span class="rows__name">练面试<small>按岗位提问，语音作答，练完给总评</small></span><span class="rows__value">陪你练</span></li>
        </ul>
        <p><a class="link" href="https://shanelevs.github.io/GoodJob/docs/10-agent-chat.html">看 Agent 怎么用</a></p>
      </div>
      <div class="span-6 start-7 split-media">
        <GlareShot src="assets/captures/jobs-list-light.jpg" alt="岗位表：五个岗位、匹配度徽标、投递阶段与右栏页签条" :width="1100" :height="687" />
      </div>
    </FadeContent>
  </section>

  <section class="section ground-surface" id="preferences" aria-labelledby="preferences-h">
    <FadeContent class="wrap grid grid--top">
      <div class="span-5">
        <div class="section-head">
          <h2 id="preferences-h">不合适的岗位，先跳过</h2>
        </div>
        <p class="t-lead">先说清你要什么：薪资范围、城市、不想去的公司、标题里不想看到的词。不符合的岗位直接跳过，不消耗你在 AI 服务商那里的额度；表里会写明为什么跳过。</p>
        <ul class="rows">
          <li><span class="rows__name">薪资与城市<small>薪资下限、城市，不符合的直接跳过</small></span><span class="rows__value">直接跳过</span></li>
          <li><span class="rows__name">公司与标题词<small>不想去的公司、标题里不想看到的词</small></span><span class="rows__value">直接跳过</span></li>
          <li><span class="rows__name">岗位类型<small>实习、校招、社招、全职，自己勾</small></span><span class="rows__value">自己选</span></li>
          <li><span class="rows__name">跳过原因<small>每个被跳过的岗位都会写明为什么</small></span><span class="rows__value">可查</span></li>
        </ul>
        <p><a class="link" href="https://shanelevs.github.io/GoodJob/docs/13-search-and-filter.html">看筛选规则</a></p>
      </div>
      <div class="span-6 start-7 split-media">
        <GlareShot src="assets/captures/preferences-light.jpg" alt="求职偏好页：薪资区间、岗位类型开关与排除条件" />
      </div>
    </FadeContent>
  </section>

  <section class="section" id="interview" aria-labelledby="interview-h">
    <FadeContent class="wrap grid grid--top">
      <div class="span-5">
        <div class="section-head">
          <h2 id="interview-h">面试前，先语音练几轮</h2>
        </div>
        <p class="t-lead">在岗位页面点「模拟面试」，AI 面试官按这个岗位的 JD 和你为它改的那版简历提问。优先语音面试：它念题，你用麦克风回答，自动转成文字；没配好语音就用文本。</p>
        <ul class="rows">
          <li><span class="rows__name">按岗出题<small>这个岗位的 JD，加上你为它改的那版简历</small></span><span class="rows__value">不限题数</span></li>
          <li><span class="rows__name">语音面试<small>它念题，你开口答，自动转文字</small></span><span class="rows__value">优先</span></li>
          <li><span class="rows__name">文本面试<small>没配好语音也能直接打字练</small></span><span class="rows__value">备选</span></li>
          <li><span class="rows__name">练完总评<small>表达、深度、结构、匹配度，加风险提示</small></span><span class="rows__value">四维</span></li>
        </ul>
        <p><a class="link" href="https://shanelevs.github.io/GoodJob/docs/09-interview.html">看模拟面试怎么用</a></p>
      </div>
      <div class="span-6 start-7 split-media">
        <GlareShot src="assets/captures/interview-light.jpg" alt="模拟面试页：左边是面试列表，中间逐轮问答，右边是四维总评与风险" />
      </div>
    </FadeContent>
  </section>

  <section class="section ground-surface" id="download" aria-labelledby="download-h">
    <FadeContent class="wrap grid grid--top">
      <div class="span-5">
        <div class="section-head section-head--split">
          <div>
            <h2 id="download-h">下载安装包</h2>
            <p>开源免费（MIT），macOS 与 Windows 都有。装好后三步就能用起来。</p>
          </div>
        </div>
        <ul class="rows">
          <li><span class="rows__name">装好软件<small>下载安装包，第一次启动自动建好工作区</small></span><span class="rows__value">01</span></li>
          <li><span class="rows__name">填上模型 Key<small>设置 → 模型设置，填你自己申请的 Key</small></span><span class="rows__value">02</span></li>
          <li><span class="rows__name">上传旧简历<small>PDF、Word、Markdown 都行，会整理成可编辑的简历</small></span><span class="rows__value">03</span></li>
        </ul>
        <p class="download-foot"><a class="link" href="https://github.com/ShaneLevs/GoodJob/releases">去 GitHub Releases 下载</a></p>
        <p class="t-small download-note">macOS arm64 / x64 · Windows x64 · 安装包与更新日志都在 GitHub Releases，Mac 第一次打开按手册点一次「仍要打开」。第一次用可以先看 <a class="link" href="https://shanelevs.github.io/GoodJob/docs/">5 分钟上手手册</a>。</p>
      </div>
      <div class="span-6 start-7 split-media">
        <GlareShot src="assets/captures/card-resume.jpg" alt="简历页签：上传旧简历后整理成可编辑的简历，三套模板可预览，一键导出 PDF" :width="840" :height="630" />
      </div>
    </FadeContent>
  </section>
</main>

<SiteFooter />
</template>
