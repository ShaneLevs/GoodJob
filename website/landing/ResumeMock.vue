<script setup>
/**
 * 简历页示意：左边 Markdown 源码，右边模板预览，中间一条可拖的分隔线。
 * 内容用一小段真实的中文 Markdown 片段，不是截图。
 */
const source = [
  ['# 林知远', 'h1'],
  ['求职意向：资深前端工程师 · 上海', 'meta'],
  ['', ''],
  ['## 工作经历', 'h2'],
  ['**字节跳动** · 前端工程师 · 2021 – 至今', 'b'],
  ['- 主导增长中台微前端拆分，构建时长下降 41%', 'li'],
  ['- 搭建首屏性能预算，LCP 从 2.6s 压到 1.2s', 'li'],
  ['', ''],
  ['## 技能', 'h2'],
  ['TypeScript / React / Vite / Node.js / 性能优化', 'meta'],
]
</script>

<template>
  <div class="gw-resume" aria-label="简历页示意：Markdown 源码与模板预览">
    <header class="gw-resume__head">
      <span class="gw-resume__tabs"><b>编辑</b><span>预览</span></span>
      <span class="gw-resume__status"><i />已保存</span>
      <span class="gw-resume__chip">评测</span>
      <span class="gw-resume__chip">PDF</span>
    </header>

    <div class="gw-resume__body">
      <div class="gw-resume__code">
        <div class="gw-resume__gutter" aria-hidden="true">
          <span v-for="n in source.length" :key="n">{{ n }}</span>
        </div>
        <pre class="gw-resume__src"><code><span
          v-for="(line, i) in source"
          :key="i"
          class="gw-resume__line"
          :class="'is-' + line[1]"
        >{{ line[0] || ' ' }}</span></code></pre>
      </div>

      <span class="gw-resume__grip" aria-hidden="true" />

      <article class="gw-resume__paper">
        <p class="gw-resume__paper-name">林知远</p>
        <p class="gw-resume__paper-sub">资深前端工程师 · 上海 · 6 年经验</p>
        <p class="gw-resume__paper-label">工作经历</p>
        <p class="gw-resume__paper-row"><b>字节跳动</b> 前端工程师<span>2021 – 至今</span></p>
        <ul class="gw-resume__paper-list">
          <li>主导增长中台微前端拆分，构建时长下降 41%</li>
          <li>搭建首屏性能预算，LCP 从 2.6s 压到 1.2s</li>
        </ul>
        <p class="gw-resume__paper-label">技能</p>
        <p class="gw-resume__paper-tags">
          <span>TypeScript</span><span>React</span><span>Vite</span><span>性能优化</span>
        </p>
        <p class="gw-resume__paper-note">岗位定制稿 · job_8f2a · 覆盖前已快照</p>
      </article>
    </div>
  </div>
</template>

<style scoped>
.gw-resume {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--gw-line-strong);
  border-radius: 12px;
  background: var(--gw-bg-soft);
  overflow: hidden;
  box-shadow: 0 30px 70px -40px rgba(0, 0, 0, 0.7);
  font-size: 11.5px;
  text-align: left;
  user-select: none;
}

.gw-resume__head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-resume__tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  border: 1px solid var(--gw-line);
  font-size: 10px;
  color: var(--gw-text-3);
}

.gw-resume__tabs b {
  padding: 2px 9px;
  border-radius: 5px;
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
  font-weight: 500;
}

.gw-resume__tabs span {
  padding: 2px 9px;
}

.gw-resume__status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--gw-mono);
  font-size: 9px;
  color: var(--gw-text-3);
}

.gw-resume__status i {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--gw-good);
}

.gw-resume__chip {
  margin-left: auto;
  padding: 3px 9px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 999px;
  font-size: 9.5px;
  color: var(--gw-text-2);
}

.gw-resume__chip + .gw-resume__chip {
  margin-left: 0;
}

.gw-resume__body {
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) 9px minmax(0, 0.94fr);
  min-height: 300px;
}

.gw-resume__code {
  display: flex;
  gap: 10px;
  padding: 12px 10px 12px 0;
  overflow: hidden;
}

.gw-resume__gutter {
  display: flex;
  flex-direction: column;
  padding: 0 4px 0 10px;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  line-height: 1.75;
  color: var(--gw-text-3);
  opacity: 0.55;
  text-align: right;
}

.gw-resume__src {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  font-family: var(--gw-mono);
  font-size: 10px;
  line-height: 1.75;
  color: var(--gw-text-2);
}

.gw-resume__line {
  display: block;
  white-space: pre;
}

.gw-resume__line.is-h1 {
  color: var(--gw-text-1);
  font-weight: 600;
}

.gw-resume__line.is-h2 {
  margin-top: 3px;
  color: var(--gw-gold);
}

.gw-resume__line.is-b {
  color: var(--gw-text-1);
}

.gw-resume__line.is-li {
  color: var(--gw-text-2);
}

.gw-resume__line.is-meta {
  color: var(--gw-text-3);
}

.gw-resume__grip {
  background: var(--gw-line);
}

.gw-resume__paper {
  padding: 16px 16px 14px;
  background: var(--gw-panel);
  overflow: hidden;
}

.gw-resume__paper-name {
  margin: 0;
  font-family: var(--gw-serif);
  font-size: 17px;
  font-weight: 700;
  color: var(--gw-text-1);
}

.gw-resume__paper-sub {
  margin: 3px 0 0;
  font-size: 9.5px;
  color: var(--gw-text-3);
}

.gw-resume__paper-label {
  margin: 14px 0 0;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--gw-line);
  font-family: var(--gw-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  color: var(--gw-gold);
}

.gw-resume__paper-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 8px 0 0;
  font-size: 10px;
  color: var(--gw-text-2);
}

.gw-resume__paper-row b {
  color: var(--gw-text-1);
  font-size: 10.5px;
}

.gw-resume__paper-row span {
  margin-left: auto;
  font-family: var(--gw-mono);
  font-size: 8.5px;
  color: var(--gw-text-3);
}

.gw-resume__paper-list {
  margin: 6px 0 0;
  padding-left: 14px;
  font-size: 9.5px;
  line-height: 1.75;
  color: var(--gw-text-2);
}

.gw-resume__paper-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 8px 0 0;
}

.gw-resume__paper-tags span {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--gw-line);
  font-size: 8.5px;
  color: var(--gw-text-2);
}

.gw-resume__paper-note {
  margin: 14px 0 0;
  font-family: var(--gw-mono);
  font-size: 8.5px;
  color: var(--gw-text-3);
}

@media (max-width: 560px) {
  .gw-resume__body {
    grid-template-columns: minmax(0, 1fr);
  }

  .gw-resume__grip {
    height: 1px;
  }

  .gw-resume__paper {
    border-top: 1px solid var(--gw-line);
  }
}
</style>
