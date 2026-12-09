<script setup>
/**
 * 模拟面试的示意卡：一场绑定岗位的语音面试，右栏是四维总评。
 * 用 DOM 画而不是截图，深浅两套主题都能自动适配。
 */
import GlyphIcon from './components/GlyphIcon.vue'
</script>

<template>
  <div class="gw-interview" aria-label="模拟面试示意：逐轮问答与四维总评">
    <header class="gw-interview__head">
      <span class="gw-interview__badge">模拟面试</span>
      <span class="gw-interview__meta">资深前端工程师 · 语音 · 第 3 / 5 轮</span>
      <span class="gw-interview__live"><i />录音中 00:42</span>
    </header>

    <div class="gw-interview__body">
      <div class="gw-interview__flow">
        <div class="gw-interview__q">
          <span class="gw-interview__who">面试官</span>
          <p>你提到把首屏时间压到了 1.2 秒。能拆一下这个数字里，哪些来自缓存、哪些来自渲染路径的改动吗？</p>
        </div>
        <div class="gw-interview__a">
          <span class="gw-interview__who">你</span>
          <p>大概六成来自 SSR 直出和接口聚合，剩下四成是路由级拆包加上图片预加载……</p>
        </div>
        <div class="gw-interview__q gw-interview__q--follow">
          <span class="gw-interview__who">面试官 · 追问</span>
          <p>聚合接口失败时，降级是怎么做的？</p>
        </div>
        <div class="gw-interview__wave" aria-hidden="true">
          <i v-for="n in 22" :key="n" :style="{ '--h': ((n * 37) % 16) + 4 + 'px' }" />
          <span>正在听你的回答</span>
        </div>
      </div>

      <aside class="gw-interview__score">
        <p class="gw-interview__score-title">四维总评</p>
        <div v-for="dim in [['表达', 82], ['结构', 76], ['深度', 88], ['匹配', 80]]" :key="dim[0]" class="gw-interview__dim">
          <span>{{ dim[0] }}</span>
          <div class="gw-interview__bar"><i :style="{ width: dim[1] + '%' }" /></div>
          <b>{{ dim[1] }}</b>
        </div>
        <div class="gw-interview__tips">
          <p><GlyphIcon name="check" :size="12" />亮点：量化了优化来源</p>
          <p><GlyphIcon name="arrow" :size="12" />建议：补一句降级兜底的指标</p>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.gw-interview {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--gw-line-strong);
  border-radius: 12px;
  background: var(--gw-bg-soft);
  overflow: hidden;
  box-shadow: 0 30px 70px -40px rgba(0, 0, 0, 0.7);
  font-size: 11.5px;
  color: var(--gw-text-2);
  text-align: left;
  user-select: none;
}

.gw-interview__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 13px;
  border-bottom: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-interview__badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
  font-size: 10px;
}

.gw-interview__meta {
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gw-interview__live {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-2);
  white-space: nowrap;
}

.gw-interview__live i {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--gw-bad);
  animation: gw-rec 1.4s ease-in-out infinite;
}

.gw-interview__body {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
}

.gw-interview__flow {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
}

.gw-interview__q,
.gw-interview__a {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-interview__a {
  margin-left: 26px;
  border-color: color-mix(in srgb, var(--gw-gold) 30%, var(--gw-line));
}

.gw-interview__q--follow {
  border-style: dashed;
}

.gw-interview__who {
  display: block;
  margin-bottom: 5px;
  font-family: var(--gw-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--gw-text-3);
}

.gw-interview__flow p {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--gw-text-1);
}

.gw-interview__wave {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-interview__wave i {
  width: 2px;
  height: var(--h, 8px);
  border-radius: 999px;
  background: var(--gw-gold);
  opacity: 0.75;
}

.gw-interview__wave span {
  margin-left: 8px;
  font-family: var(--gw-mono);
  font-size: 9px;
  color: var(--gw-text-3);
  white-space: nowrap;
}

.gw-interview__score {
  padding: 14px;
  border-left: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-interview__score-title {
  margin: 0 0 10px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-interview__dim {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) 24px;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 10px;
  color: var(--gw-text-3);
}

.gw-interview__bar {
  height: 3px;
  border-radius: 999px;
  background: var(--gw-line);
  overflow: hidden;
}

.gw-interview__bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--gw-gold);
}

.gw-interview__dim b {
  font-family: var(--gw-mono);
  font-weight: 500;
  color: var(--gw-text-1);
  text-align: right;
}

.gw-interview__tips {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--gw-line);
}

.gw-interview__tips p {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0 0 5px;
  font-size: 10px;
  line-height: 1.5;
  color: var(--gw-text-2);
}

.gw-interview__tips :deep(svg) {
  margin-top: 2px;
  color: var(--gw-gold);
}

@keyframes gw-rec {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

@media (max-width: 560px) {
  .gw-interview__body {
    grid-template-columns: minmax(0, 1fr);
  }

  .gw-interview__score {
    border-left: none;
    border-top: 1px solid var(--gw-line);
  }
}

@media (prefers-reduced-motion: reduce) {
  .gw-interview__live i {
    animation: none;
  }
}
</style>
