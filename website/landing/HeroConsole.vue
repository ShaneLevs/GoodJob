<script setup>
/**
 * 首屏的「产品窗口」示意：纯 DOM 复刻 GoodJob 的三栏结构（顶栏 / 左栏 / 对话卡 / 右栏页签）。
 * 不用截图，深色浅色都跟着主题令牌走；只有一处循环动画——Agent 正在改写定制稿。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import GlyphIcon from './components/GlyphIcon.vue'

const typed = ref('')
const phrase = '把这个岗位的 JD 存进岗位库，并按它改一版定制简历'
let timer = null
let index = 0

onMounted(() => {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  if (reduced) {
    typed.value = phrase
    return
  }
  const tick = () => {
    index += 1
    typed.value = phrase.slice(0, index)
    if (index >= phrase.length) {
      index = 0
      timer = setTimeout(() => {
        typed.value = ''
        timer = setTimeout(tick, 520)
      }, 2600)
      return
    }
    timer = setTimeout(tick, 46)
  }
  timer = setTimeout(tick, 700)
})

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="gw-console" role="img" aria-label="GoodJob 窗口示意：左栏模块、Agent 对话与右栏岗位面板">
    <div class="gw-console__chrome">
      <span class="gw-console__dot" />
      <span class="gw-console__dot" />
      <span class="gw-console__dot" />
      <span class="gw-console__title">GoodJob · 默认工作区</span>
      <span class="gw-console__status"><i />EGO LITE · 已就绪</span>
    </div>

    <div class="gw-console__body">
      <aside class="gw-console__rail">
        <div class="gw-console__brand is-active">
          <img src="/logo.png" alt="" width="18" height="18" />
          <span>GoodJob</span>
        </div>
        <div class="gw-console__item"><GlyphIcon name="spark" :size="13" /><span>求职偏好</span></div>
        <div class="gw-console__item"><GlyphIcon name="terminal" :size="13" /><span>模拟面试</span></div>
        <div class="gw-console__rail-foot">
          <span>默认工作区</span>
          <GlyphIcon name="dot" :size="12" />
        </div>
      </aside>

      <section class="gw-console__chat">
        <div class="gw-console__chat-head">
          <span class="gw-console__chip">对话</span>
          <span class="gw-console__chip">+</span>
        </div>

        <div class="gw-console__stream">
          <div class="gw-msg gw-msg--user">
            把这个岗位的 JD 存进岗位库，再按它改一版定制简历
          </div>

          <div class="gw-msg gw-msg--agent">
            <div class="gw-tool">
              <span class="gw-tool__name">job_create</span>
              <span class="gw-tool__arg">字节跳动 · 资深前端工程师</span>
              <span class="gw-tool__ok">完成</span>
            </div>
            <div class="gw-tool">
              <span class="gw-tool__name">resume_write</span>
              <span class="gw-tool__arg">tailored/job_8f2a.md</span>
              <span class="gw-tool__ok">已写入</span>
            </div>
            <p class="gw-msg__text">
              JD 已入库，匹配度 <b>78</b>，定制稿覆盖了「微前端」「性能优化」两段。右栏可以逐条复核。
            </p>
            <div class="gw-task">
              <span class="gw-task__dot" />
              <span>后台任务 · 简历完整性评分</span>
              <span class="gw-task__pct">64%</span>
            </div>
          </div>
        </div>

        <div class="gw-composer">
          <span class="gw-composer__plus">+</span>
          <span class="gw-composer__text">{{ typed }}<i class="gw-caret" /></span>
          <span class="gw-composer__model">deepseek-chat</span>
          <span class="gw-composer__send">↑</span>
        </div>
      </section>

      <aside class="gw-console__panel">
        <div class="gw-console__tabs">
          <span class="gw-tab">简历</span>
          <span class="gw-tab is-active">岗位</span>
          <span class="gw-tab">job_8f2a</span>
          <span class="gw-tab gw-tab--plus">+</span>
        </div>
        <div class="gw-panel-body">
          <p class="gw-panel-kicker">资深前端工程师 · 字节跳动</p>
          <p class="gw-panel-meta">未关联公司 · 35–60K · 更新于 12-09 20:07</p>
          <div class="gw-panel-actions">
            <span class="gw-pill gw-pill--gold">简历评估</span>
            <span class="gw-pill">模拟面试</span>
            <span class="gw-pill">话术</span>
          </div>
          <dl class="gw-panel-list">
            <div><dt>匹配度</dt><dd class="gw-panel-score">78</dd></div>
            <div><dt>定制简历</dt><dd>已生成 · 可回溯</dd></div>
            <div><dt>投递状态</dt><dd>未投递</dd></div>
            <div><dt>来源</dt><dd class="gw-panel-link">zhipin.com/job_detail/…</dd></div>
          </dl>
          <div class="gw-panel-jd">
            <span>JD 原文</span>
            <i /><i /><i class="is-short" />
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.gw-console {
  position: relative;
  width: 100%;
  border: 1px solid var(--gw-line-strong);
  border-radius: 16px;
  background: var(--gw-bg-soft);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.04) inset,
    0 40px 90px -40px rgba(0, 0, 0, 0.75),
    0 0 0 9px rgba(255, 255, 255, 0.018);
  overflow: hidden;
  font-size: 12px;
  line-height: 1.5;
  color: var(--gw-text-2);
  text-align: left;
  user-select: none;
}

.gw-console__chrome {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 14px;
  border-bottom: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-console__dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--gw-line-strong);
}

.gw-console__dot:first-child {
  background: #e0736b;
}

.gw-console__dot:nth-child(2) {
  background: #f2c14e;
}

.gw-console__dot:nth-child(3) {
  background: #7fd49a;
}

.gw-console__title {
  margin-left: 8px;
  font-family: var(--gw-mono);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--gw-text-3);
}

.gw-console__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 3px 9px;
  border: 1px solid var(--gw-line);
  border-radius: 999px;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--gw-text-2);
}

.gw-console__status i {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--gw-good);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gw-good) 22%, transparent);
}

.gw-console__body {
  display: grid;
  grid-template-columns: 138px minmax(0, 1fr) 252px;
  min-height: 430px;
}

/* 左栏 */
.gw-console__rail {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 18px 10px 12px;
  border-right: 1px solid var(--gw-line);
}

.gw-console__brand,
.gw-console__item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 9px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--gw-text-2);
}

.gw-console__brand {
  margin-bottom: 6px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-console__brand img {
  border-radius: 5px;
}

.gw-console__brand.is-active {
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
}

.gw-console__item :deep(svg) {
  opacity: 0.7;
}

.gw-console__rail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: auto;
  padding: 0 9px;
  font-size: 10.5px;
  color: var(--gw-text-3);
}

/* 对话 */
.gw-console__chat {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 14px 16px 14px;
}

.gw-console__chat-head {
  display: flex;
  gap: 6px;
  margin-bottom: 12px;
}

.gw-console__chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border: 1px solid var(--gw-line);
  border-radius: 999px;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
}

.gw-console__stream {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
}

.gw-msg {
  border-radius: 10px;
  padding: 10px 12px;
}

.gw-msg--user {
  align-self: flex-end;
  max-width: 82%;
  background: var(--gw-panel-2);
  border: 1px solid var(--gw-line);
  color: var(--gw-text-1);
  font-size: 11.5px;
}

.gw-msg--agent {
  display: flex;
  flex-direction: column;
  gap: 7px;
  border: 1px dashed var(--gw-line);
  background: color-mix(in srgb, var(--gw-panel) 55%, transparent);
}

.gw-tool {
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--gw-mono);
  font-size: 10px;
  color: var(--gw-text-3);
}

.gw-tool__name {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
}

.gw-tool__arg {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gw-tool__ok {
  margin-left: auto;
  color: var(--gw-good);
}

.gw-msg__text {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--gw-text-2);
}

.gw-msg__text b {
  color: var(--gw-gold);
  font-weight: 600;
}

.gw-task {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 7px;
  background: var(--gw-panel-2);
  border: 1px solid var(--gw-line);
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
}

.gw-task__dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--gw-gold);
  animation: gw-pulse 1.6s ease-in-out infinite;
}

.gw-task__pct {
  margin-left: auto;
  color: var(--gw-gold);
}

.gw-composer {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 12px;
  background: var(--gw-panel);
  font-size: 11px;
}

.gw-composer__plus {
  color: var(--gw-text-3);
  font-size: 14px;
  line-height: 1;
}

.gw-composer__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--gw-text-1);
}

.gw-caret {
  display: inline-block;
  width: 1.5px;
  height: 12px;
  margin-left: 1px;
  vertical-align: -2px;
  background: var(--gw-gold);
  animation: gw-blink 1.1s steps(1) infinite;
}

.gw-composer__model {
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
}

.gw-composer__send {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--gw-gold);
  color: #171307;
  font-size: 13px;
  font-weight: 700;
}

/* 右栏 */
.gw-console__panel {
  border-left: 1px solid var(--gw-line);
  background: var(--gw-panel);
  min-width: 0;
}

.gw-console__tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--gw-line);
  overflow: hidden;
}

.gw-tab {
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 10.5px;
  color: var(--gw-text-3);
  white-space: nowrap;
}

.gw-tab.is-active {
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
}

.gw-tab--plus {
  margin-left: auto;
  color: var(--gw-text-3);
}

.gw-panel-body {
  padding: 14px 14px 16px;
}

.gw-panel-kicker {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-panel-meta {
  margin: 4px 0 0;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
}

.gw-panel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 10px;
}

.gw-pill {
  padding: 3px 8px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 999px;
  font-size: 9.5px;
  color: var(--gw-text-2);
}

.gw-pill--gold {
  border-color: transparent;
  background: var(--gw-gold);
  color: #171307;
  font-weight: 600;
}

.gw-panel-list {
  margin: 14px 0 0;
  border-top: 1px solid var(--gw-line);
}

.gw-panel-list div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px solid var(--gw-line);
  font-size: 10.5px;
}

.gw-panel-list dt {
  color: var(--gw-text-3);
}

.gw-panel-list dd {
  margin: 0;
  color: var(--gw-text-1);
}

.gw-panel-score {
  font-family: var(--gw-mono);
  color: var(--gw-gold) !important;
  font-weight: 600;
}

.gw-panel-link {
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--gw-text-2) !important;
  font-family: var(--gw-mono);
  font-size: 9.5px;
}

.gw-panel-jd {
  margin-top: 14px;
  padding: 10px;
  border: 1px solid var(--gw-line);
  border-radius: 8px;
  background: var(--gw-bg-soft);
}

.gw-panel-jd span {
  display: block;
  margin-bottom: 8px;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: var(--gw-text-3);
}

.gw-panel-jd i {
  display: block;
  height: 5px;
  margin-top: 6px;
  border-radius: 999px;
  background: var(--gw-line-strong);
  opacity: 0.55;
}

.gw-panel-jd i.is-short {
  width: 62%;
}

@keyframes gw-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

@keyframes gw-blink {
  0%,
  49% {
    opacity: 1;
  }
  50%,
  100% {
    opacity: 0;
  }
}

@media (max-width: 1080px) {
  .gw-console__body {
    grid-template-columns: 118px minmax(0, 1fr);
  }

  .gw-console__panel {
    display: none;
  }
}

@media (max-width: 620px) {
  .gw-console__body {
    grid-template-columns: minmax(0, 1fr);
    min-height: 380px;
  }

  .gw-console__rail {
    display: none;
  }

  .gw-console__title {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gw-task__dot,
  .gw-caret {
    animation: none;
  }
}
</style>
