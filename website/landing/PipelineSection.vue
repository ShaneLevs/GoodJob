<script setup>
/**
 * 「主简历派生一切」：把产品的心脏画成一棵文件树。
 * 线条与节点全部 DOM 绘制，进入视口时依次点亮；纯展示，不依赖 canvas。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { pipeline } from './content.js'
import RevealBox from './RevealBox.vue'
import GlyphIcon from './components/GlyphIcon.vue'

const root = ref(null)
const lit = ref(false)
let observer = null

onMounted(() => {
  const node = root.value
  if (!node) return
  if (typeof IntersectionObserver === 'undefined') {
    lit.value = true
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        lit.value = true
        observer?.disconnect()
      }
    },
    { threshold: 0.2 },
  )
  observer.observe(node)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <section id="pipeline" ref="root" class="gw-section gw-tree" :class="{ 'is-lit': lit }">
    <RevealBox>
      <p class="gw-eyebrow">{{ pipeline.eyebrow }}</p>
      <h2 class="gw-h2">{{ pipeline.title }}</h2>
      <p class="gw-lead">{{ pipeline.lead }}</p>
    </RevealBox>

    <div class="gw-tree__grid">
      <RevealBox :delay="80" class="gw-tree__stage">
        <div class="gw-file gw-file--root">
          <span class="gw-file__badge"><GlyphIcon name="spark" :size="14" /></span>
          <div>
            <p class="gw-file__path">{{ pipeline.root.path }}</p>
            <p class="gw-file__label">{{ pipeline.root.label }}</p>
            <p class="gw-file__note">{{ pipeline.root.note }}</p>
          </div>
        </div>

        <ul class="gw-file__children">
          <li v-for="(node, i) in pipeline.nodes" :key="node.path" class="gw-file-child" :style="{ '--i': i }">
            <span class="gw-file-child__link" />
            <div class="gw-file-card">
              <p class="gw-file-card__path">{{ node.path }}</p>
              <p class="gw-file-card__label">{{ node.label }}</p>
              <p class="gw-file-card__note">{{ node.note }}</p>
            </div>
          </li>
        </ul>

        <div class="gw-file-joint">
          <span class="gw-file-joint__line" />
          <span class="gw-file-joint__tag">派生</span>
        </div>

        <div class="gw-file gw-file--job">
          <span class="gw-file__badge"><GlyphIcon name="terminal" :size="14" /></span>
          <div>
            <p class="gw-file__path">{{ pipeline.job.path }}</p>
            <p class="gw-file__label">{{ pipeline.job.label }}</p>
            <p class="gw-file__note">{{ pipeline.job.note }}</p>
          </div>
        </div>
      </RevealBox>

      <RevealBox :delay="160" class="gw-tree__notes">
        <article class="gw-note">
          <p class="gw-note__index">A</p>
          <h3 class="gw-note__title">人机共编，不藏格式</h3>
          <p class="gw-note__text">
            保存的是纯文本，不存在隐藏格式。你点保存时先把旧版快照进 history/ 再写入；Agent 写同一份文件时，编辑器会实时热更新，冲突时给出「载入新版 / 保留我的」两条路。
          </p>
        </article>
        <article class="gw-note">
          <p class="gw-note__index">B</p>
          <h3 class="gw-note__title">引用存 id，删除不级联</h3>
          <p class="gw-note__text">
            公司、岗位、面试各是一个 JSON 文件，引用存 id 不存内容。删了一条记录，另一侧留下悬空引用由界面提示，不会连带删掉你的简历。
          </p>
        </article>
        <article class="gw-note">
          <p class="gw-note__index">C</p>
          <h3 class="gw-note__title">工作区 = 一个文件夹</h3>
          <p class="gw-note__text">
            切换工作区就是换一个目录，设置全局通用、数据跟着工作区走。备份只需要拷贝 ~/.goodjob/workspaces/&lt;id&gt;/。
          </p>
        </article>
      </RevealBox>
    </div>
  </section>
</template>

<style scoped>
.gw-tree__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 44px;
  margin-top: 44px;
  align-items: start;
}

.gw-tree__stage {
  position: relative;
  padding: 6px 0 0;
}

.gw-file {
  display: flex;
  gap: 13px;
  align-items: flex-start;
  padding: 16px 18px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 12px;
  background: var(--gw-panel);
}

.gw-file--root {
  border-color: color-mix(in srgb, var(--gw-gold) 45%, var(--gw-line-strong));
  background: linear-gradient(160deg, var(--gw-gold-soft), transparent 62%), var(--gw-panel);
}

.gw-file--job {
  margin-left: 30px;
}

.gw-file__badge {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--gw-line-strong);
  color: var(--gw-gold);
  background: var(--gw-bg-soft);
}

.gw-file__path {
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 12px;
  color: var(--gw-gold);
}

.gw-file__label {
  margin: 4px 0 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-file__note {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--gw-text-3);
}

.gw-file__children {
  margin: 0;
  padding: 0 0 0 30px;
  list-style: none;
}

.gw-file-child {
  position: relative;
  padding: 16px 0 0 26px;
  opacity: 0.35;
  transform: translateX(-4px);
  transition: opacity 480ms ease, transform 480ms ease;
  transition-delay: calc(var(--i) * 90ms + 120ms);
}

.gw-tree.is-lit .gw-file-child {
  opacity: 1;
  transform: none;
}

.gw-file-child__link {
  position: absolute;
  left: 0;
  top: 0;
  width: 20px;
  height: 40px;
  border-left: 1px solid var(--gw-line-strong);
  border-bottom: 1px solid var(--gw-line-strong);
  border-bottom-left-radius: 8px;
}

.gw-file-child:last-child .gw-file-child__link {
  height: 40px;
}

.gw-file-card {
  padding: 11px 14px;
  border: 1px solid var(--gw-line);
  border-radius: 10px;
  background: var(--gw-bg-soft);
}

.gw-file-card__path {
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 11.5px;
  color: var(--gw-text-2);
}

.gw-file-card__label {
  margin: 4px 0 0;
  font-size: 13px;
  font-weight: 560;
  color: var(--gw-text-1);
}

.gw-file-card__note {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--gw-text-3);
}

.gw-file-joint {
  position: relative;
  height: 34px;
  margin-left: 15px;
}

.gw-file-joint__line {
  position: absolute;
  left: 14px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: repeating-linear-gradient(
    to bottom,
    var(--gw-line-strong) 0 4px,
    transparent 4px 8px
  );
}

.gw-file-joint__tag {
  position: absolute;
  left: 40px;
  top: 50%;
  transform: translateY(-50%);
  font-family: var(--gw-mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--gw-text-3);
}

.gw-tree__notes {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.gw-note {
  position: relative;
  padding: 18px 20px 18px 56px;
  border: 1px solid var(--gw-line);
  border-radius: 12px;
  background: var(--gw-bg-soft);
}

.gw-note__index {
  position: absolute;
  left: 20px;
  top: 20px;
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 12px;
  color: var(--gw-gold);
}

.gw-note__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-note__text {
  margin: 7px 0 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--gw-text-2);
}

@media (max-width: 980px) {
  .gw-tree__grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 32px;
  }
}
</style>
