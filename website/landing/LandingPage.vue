<script setup>
/**
 * 落地页正文。
 * 顶部导航、搜索与外观切换由 VitePress 默认主题提供；这里接管从导航栏到页脚之间的内容。
 * 版式骨架走 custom.css 的 .gw-* 令牌，组件只负责各自段落。
 */
import { withBase } from 'vitepress'
import HeroConsole from './HeroConsole.vue'
import PipelineSection from './PipelineSection.vue'
import GateCard from './GateCard.vue'
import ResumeMock from './ResumeMock.vue'
import InterviewMock from './InterviewMock.vue'
import RevealBox from './RevealBox.vue'
import GlyphIcon from './components/GlyphIcon.vue'
import {
  automation,
  brand,
  downloads,
  footer,
  hero,
  metrics,
  modules,
  privacy,
  stack,
} from './content.js'

const asset = (path) => withBase(path)
</script>

<template>
  <div class="gw-landing">
    <!-- 首屏 -->
    <section class="gw-hero">
      <div class="gw-hero__copy">
        <p class="gw-eyebrow">{{ hero.eyebrow }}</p>
        <h1 class="gw-hero__title">
          <span v-for="(line, i) in hero.title" :key="line" class="gw-hero__line" :style="{ '--i': i }">
            {{ line }}
          </span>
        </h1>
        <p class="gw-hero__lead">{{ hero.lead }}</p>

        <div class="gw-hero__actions">
          <a class="gw-btn gw-btn--primary" :href="hero.primary.href" target="_blank" rel="noreferrer">
            <GlyphIcon name="download" :size="17" />
            <span>{{ hero.primary.label }}</span>
          </a>
          <a class="gw-btn gw-btn--ghost" :href="withBase(hero.secondary.href)">
            <GlyphIcon name="book" :size="17" />
            <span>{{ hero.secondary.label }}</span>
          </a>
        </div>

        <ul class="gw-hero__facts">
          <li v-for="fact in hero.facts" :key="fact">{{ fact }}</li>
        </ul>
      </div>

      <div class="gw-hero__stage">
        <HeroConsole />
      </div>
    </section>

    <!-- 数字 -->
    <section class="gw-metrics" aria-label="关键数字">
      <div v-for="m in metrics" :key="m.label" class="gw-metric">
        <p class="gw-metric__value">
          {{ m.value }}<span class="gw-metric__unit">{{ m.unit }}</span>
        </p>
        <p class="gw-metric__label">{{ m.label }}</p>
        <p class="gw-metric__note">{{ m.note }}</p>
      </div>
    </section>

    <!-- 模块 -->
    <section class="gw-section" aria-labelledby="gw-modules-title">
      <RevealBox>
        <p class="gw-eyebrow">三个入口，一条流水线</p>
        <h2 id="gw-modules-title" class="gw-h2">简历、岗位、面试在同一张桌面上流转</h2>
        <p class="gw-lead">
          左栏只有三项；岗位、公司与简历都挂在右栏页签里，中栏永远是那条带上下文的 Agent 对话。开合面板、切页签、放大都不打断流式回复。
        </p>
      </RevealBox>

      <div class="gw-modules">
        <RevealBox v-for="(mod, i) in modules" :key="mod.id" :delay="i * 60" class="gw-module" :class="{ 'is-reverse': i % 2 === 1 }">
          <div class="gw-module__copy">
            <p class="gw-module__index"><span>{{ mod.index }}</span>{{ mod.tag }}</p>
            <h3 class="gw-module__title">{{ mod.title }}</h3>
            <p class="gw-module__desc">{{ mod.desc }}</p>
            <ul class="gw-module__bullets">
              <li v-for="b in mod.bullets" :key="b">
                <GlyphIcon name="check" :size="13" />
                <span>{{ b }}</span>
              </li>
            </ul>
          </div>

          <div v-if="mod.mock" class="gw-module__mock">
            <ResumeMock v-if="mod.mock === 'resume'" />
            <InterviewMock v-else />
            <p class="gw-module__mock-cap">{{ mod.shotAlt }}</p>
          </div>

          <figure v-else class="gw-shot">
            <div class="gw-shot__chrome">
              <span class="gw-shot__dot" />
              <span class="gw-shot__dot" />
              <span class="gw-shot__dot" />
              <span class="gw-shot__url">~/.goodjob/workspaces/ws_91c2…</span>
            </div>
            <img
              class="gw-shot__img gw-shot__img--light"
              :src="asset(mod.shot)"
              :alt="mod.shotAlt"
              width="1032"
              height="604"
              loading="lazy"
              decoding="async"
            />
            <img
              v-if="mod.shotDark"
              class="gw-shot__img gw-shot__img--dark"
              :src="asset(mod.shotDark)"
              :alt="mod.shotAlt"
              width="1032"
              height="604"
              loading="lazy"
              decoding="async"
            />
            <figcaption class="gw-shot__cap">{{ mod.shotAlt }}</figcaption>
          </figure>
        </RevealBox>
      </div>
    </section>

    <!-- 主简历派生一切 -->
    <PipelineSection class="gw-section--rule" />

    <!-- 人在环上 -->
    <section class="gw-section gw-section--rule" aria-labelledby="gw-auto-title">
      <div class="gw-auto">
        <RevealBox class="gw-auto__copy">
          <p class="gw-eyebrow">{{ automation.eyebrow }}</p>
          <h2 id="gw-auto-title" class="gw-h2">{{ automation.title }}</h2>
          <p class="gw-lead">{{ automation.lead }}</p>

          <ol class="gw-steps">
            <li v-for="step in automation.steps" :key="step.key" class="gw-step">
              <span class="gw-step__label">{{ step.label }}</span>
              <span class="gw-step__desc">{{ step.desc }}</span>
              <span class="gw-step__gate">{{ step.gate }}</span>
            </li>
          </ol>

          <p class="gw-auto__note">{{ automation.note }}</p>
        </RevealBox>

        <RevealBox :delay="120" class="gw-auto__demo">
          <GateCard />
        </RevealBox>
      </div>
    </section>

    <!-- 隐私 -->
    <section class="gw-section gw-section--rule" aria-labelledby="gw-privacy-title">
      <RevealBox>
        <p class="gw-eyebrow">{{ privacy.eyebrow }}</p>
        <h2 id="gw-privacy-title" class="gw-h2">{{ privacy.title }}</h2>
        <p class="gw-lead">{{ privacy.lead }}</p>
      </RevealBox>

      <div class="gw-privacy">
        <RevealBox v-for="(p, i) in privacy.points" :key="p.title" :delay="i * 50" class="gw-privacy__item">
          <p class="gw-privacy__num">0{{ i + 1 }}</p>
          <h3 class="gw-privacy__title">{{ p.title }}</h3>
          <p class="gw-privacy__desc">{{ p.desc }}</p>
        </RevealBox>
      </div>
    </section>

    <!-- 技术栈 -->
    <section class="gw-section gw-section--rule gw-stack" aria-labelledby="gw-stack-title">
      <RevealBox class="gw-stack__copy">
        <p class="gw-eyebrow">技术选型</p>
        <h2 id="gw-stack-title" class="gw-h2">能少一层依赖就少一层</h2>
        <p class="gw-lead">
          模型调用、流式、工具循环与结构化输出全走 AI SDK；存储是 JSON 文件加 safeStorage，不引原生数据库；浏览器能力完全交给 EGO LITE。
        </p>
        <p class="gw-stack__more">
          <a :href="withBase('/docs/dev/stack.html')">读完整选型理由 <GlyphIcon name="arrow" :size="14" /></a>
        </p>
      </RevealBox>

      <RevealBox :delay="100">
        <dl class="gw-stack__table">
          <div v-for="row in stack" :key="row.layer" class="gw-stack__row">
            <dt>{{ row.layer }}</dt>
            <dd>{{ row.pick }}</dd>
          </div>
        </dl>
      </RevealBox>
    </section>

    <!-- 下载 -->
    <section id="download" class="gw-section gw-section--rule" aria-labelledby="gw-dl-title">
      <RevealBox>
        <p class="gw-eyebrow">{{ downloads.eyebrow }}</p>
        <h2 id="gw-dl-title" class="gw-h2">{{ downloads.title }}</h2>
        <p class="gw-lead">{{ downloads.lead }}</p>
      </RevealBox>

      <div class="gw-downloads">
        <RevealBox v-for="(item, i) in downloads.items" :key="item.file" :delay="i * 50" class="gw-dl">
          <p class="gw-dl__os">{{ item.os }} <span>{{ item.arch }}</span></p>
          <p class="gw-dl__file">{{ item.file }}</p>
          <a class="gw-btn gw-btn--ghost gw-dl__btn" :href="item.href" target="_blank" rel="noreferrer">
            <GlyphIcon name="download" :size="15" />
            <span>下载</span>
          </a>
        </RevealBox>
      </div>

      <div class="gw-downloads__foot">
        <p>{{ downloads.note }}</p>
        <p class="gw-downloads__links">
          <a :href="withBase('/docs/01-install-and-start.html')">安装与首次放行</a>
          <span aria-hidden="true">·</span>
          <a :href="brand.releases" target="_blank" rel="noreferrer">所有版本与更新日志</a>
        </p>
      </div>
    </section>

    <!-- 收尾 -->
    <section class="gw-section gw-cta">
      <div class="gw-cta__inner">
        <div class="gw-cta__copy">
          <img class="gw-cta__logo" :src="asset(brand.logo)" alt="" width="56" height="56" loading="lazy" />
          <h2 class="gw-cta__title">把下一份简历，交给一个会记住上下文的助手</h2>
          <p class="gw-cta__lead">下载桌面版，或者先翻一遍手册再决定。</p>
        </div>
        <div class="gw-cta__actions">
          <a class="gw-btn gw-btn--primary" :href="brand.releases" target="_blank" rel="noreferrer">
            <GlyphIcon name="download" :size="17" /><span>下载 {{ brand.latest }}</span>
          </a>
          <a class="gw-btn gw-btn--ghost" :href="withBase('/docs/')">
            <GlyphIcon name="book" :size="17" /><span>用户手册</span>
          </a>
        </div>
      </div>
    </section>

    <footer class="gw-footer">
      <div class="gw-footer__inner">
        <a class="gw-footer__brand" :href="brand.repo" target="_blank" rel="noreferrer">
          <img :src="asset(brand.logo)" alt="" width="22" height="22" loading="lazy" />
          <span>{{ brand.name }}</span>
        </a>

        <nav class="gw-footer__links" aria-label="页脚导航">
          <a
            v-for="link in footer.links"
            :key="link.label"
            :href="link.external ? link.href : withBase(link.href)"
            :target="link.external ? '_blank' : undefined"
            :rel="link.external ? 'noreferrer' : undefined"
          >
            {{ link.label }}
          </a>
        </nav>

        <p class="gw-footer__meta">
          <span>{{ brand.license }}</span>
          <span aria-hidden="true">·</span>
          <span>数据默认保存在本机</span>
        </p>
      </div>
    </footer>
  </div>
</template>

<style scoped>
/* ---------- 首屏 ---------- */
.gw-hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 0.92fr) minmax(0, 1.08fr);
  align-items: center;
  gap: 44px;
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
  padding: 60px 28px 88px;
}

.gw-hero__title {
  margin: 0;
  font-family: var(--gw-serif);
  font-size: clamp(46px, 6.4vw, 82px);
  line-height: 1.02;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--gw-text-1);
}

.gw-hero__line {
  display: block;
  opacity: 0;
  transform: translateY(16px);
  animation: gw-rise 720ms cubic-bezier(0.2, 0.7, 0.2, 1) forwards;
  animation-delay: calc(var(--i) * 110ms + 80ms);
}

.gw-hero__line:nth-child(2) {
  color: var(--gw-gold);
}

.gw-hero__lead {
  max-width: 470px;
  margin: 24px 0 0;
  font-size: 15.5px;
  line-height: 1.8;
  color: var(--gw-text-2);
}

.gw-hero__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 30px;
}

.gw-hero__facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin: 24px 0 0;
  padding: 0;
  list-style: none;
  font-family: var(--gw-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--gw-text-3);
}

.gw-hero__facts li {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.gw-hero__facts li::before {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: var(--gw-gold);
  opacity: 0.7;
}

.gw-hero__stage {
  min-width: 0;
  transform: perspective(1600px) rotateY(-3deg) rotateX(1.5deg);
  transform-origin: 50% 60%;
}

/* ---------- 数字 ---------- */
.gw-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
  padding: 0 28px;
}

.gw-metric {
  padding: 20px 20px 22px;
  border-left: 1px solid var(--gw-line);
}

.gw-metric:first-child {
  border-left: none;
  padding-left: 0;
}

.gw-metric__value {
  margin: 0;
  font-family: var(--gw-mono);
  font-size: clamp(30px, 3vw, 40px);
  font-weight: 500;
  line-height: 1;
  color: var(--gw-gold);
}

.gw-metric__unit {
  margin-left: 4px;
  font-size: 13px;
  color: var(--gw-text-3);
}

.gw-metric__label {
  margin: 10px 0 0;
  font-size: 13px;
  font-weight: 560;
  color: var(--gw-text-1);
}

.gw-metric__note {
  margin: 3px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--gw-text-3);
}

/* ---------- 模块 ---------- */
.gw-modules {
  display: flex;
  flex-direction: column;
  gap: 28px;
  margin-top: 52px;
}

.gw-module {
  display: grid;
  grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr);
  gap: 36px;
  align-items: center;
  padding: 32px;
  border: 1px solid var(--gw-line);
  border-radius: 18px;
  background: linear-gradient(180deg, var(--gw-panel), var(--gw-bg-soft));
}

.gw-module.is-reverse {
  grid-template-columns: minmax(0, 1.18fr) minmax(0, 0.82fr);
}

.gw-module.is-reverse .gw-module__copy {
  order: 2;
}

.gw-module__index {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin: 0 0 14px;
  font-family: var(--gw-mono);
  font-size: 10.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--gw-text-3);
}

.gw-module__index span {
  font-size: 26px;
  letter-spacing: 0;
  color: var(--gw-gold);
}

.gw-module__title {
  margin: 0;
  font-size: clamp(21px, 2.2vw, 27px);
  line-height: 1.3;
  font-weight: 640;
  letter-spacing: -0.018em;
  color: var(--gw-text-1);
  text-wrap: balance;
}

.gw-module__desc {
  margin: 14px 0 0;
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--gw-text-2);
}

.gw-module__bullets {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  margin: 20px 0 0;
  padding: 18px 0 0;
  border-top: 1px solid var(--gw-line);
  list-style: none;
}

.gw-module__bullets li {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--gw-text-2);
}

.gw-module__bullets :deep(svg) {
  margin-top: 2px;
  color: var(--gw-gold);
}

.gw-shot {
  margin: 0;
  border: 1px solid var(--gw-line-strong);
  border-radius: 12px;
  background: var(--gw-bg-soft);
  overflow: hidden;
  box-shadow: 0 30px 70px -40px rgba(0, 0, 0, 0.7);
}

.gw-shot__chrome {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--gw-line);
  background: var(--gw-panel);
}

.gw-shot__dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--gw-line-strong);
}

.gw-shot__dot:first-child {
  background: #e0736b;
}

.gw-shot__dot:nth-child(2) {
  background: #f2c14e;
}

.gw-shot__dot:nth-child(3) {
  background: #7fd49a;
}

.gw-shot__url {
  margin-left: 8px;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gw-shot__img {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1032 / 604;
  object-fit: cover;
  object-position: top left;
}

.gw-shot__img--dark {
  display: none;
}

html.dark .gw-shot__img--light {
  display: none;
}

html.dark .gw-shot__img--dark {
  display: block;
}

.gw-shot__cap {
  padding: 0;
  height: 0;
  overflow: hidden;
  position: absolute;
  clip-path: inset(50%);
}

.gw-module__mock {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.gw-module__mock-cap {
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 9.5px;
  letter-spacing: 0.05em;
  color: var(--gw-text-3);
  text-align: right;
}

/* ---------- 人在环上 ---------- */
.gw-auto {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.9fr);
  gap: 48px;
  align-items: center;
}

.gw-steps {
  margin: 30px 0 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--gw-line);
}

.gw-step {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px solid var(--gw-line);
}

.gw-step__label {
  font-family: var(--gw-serif);
  font-size: 20px;
  color: var(--gw-text-1);
}

.gw-step__desc {
  font-size: 12.5px;
  color: var(--gw-text-2);
}

.gw-step__gate {
  font-family: var(--gw-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--gw-gold);
  white-space: nowrap;
}

.gw-auto__note {
  margin: 18px 0 0;
  font-size: 12px;
  line-height: 1.75;
  color: var(--gw-text-3);
}

.gw-auto__demo {
  display: flex;
  justify-content: center;
}

/* ---------- 隐私 ---------- */
.gw-privacy {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
  margin-top: 44px;
}

.gw-privacy__item {
  position: relative;
  padding: 22px 20px;
  border: 1px solid var(--gw-line);
  border-radius: 14px;
  background: var(--gw-bg-soft);
}

.gw-privacy__num {
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 11px;
  color: var(--gw-gold);
}

.gw-privacy__title {
  margin: 12px 0 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-privacy__desc {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--gw-text-2);
}

/* ---------- 技术栈 ---------- */
.gw-stack {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 52px;
  align-items: center;
}

.gw-stack__more {
  margin: 24px 0 0;
}

.gw-stack__more a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--gw-gold);
  text-decoration: none;
  border-bottom: 1px solid transparent;
  padding-bottom: 2px;
  transition: border-color 140ms ease, gap 140ms ease;
}

.gw-stack__more a:hover {
  gap: 9px;
  border-bottom-color: var(--gw-gold);
}

.gw-stack__table {
  margin: 0;
  border-top: 1px solid var(--gw-line-strong);
}

.gw-stack__row {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 16px;
  padding: 13px 0;
  border-bottom: 1px solid var(--gw-line);
}

.gw-stack__row dt {
  font-family: var(--gw-mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--gw-text-3);
  padding-top: 2px;
}

.gw-stack__row dd {
  margin: 0;
  font-size: 13.5px;
  color: var(--gw-text-1);
}

/* ---------- 下载 ---------- */
.gw-downloads {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-top: 40px;
}

.gw-dl {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 22px;
  border: 1px solid var(--gw-line);
  border-radius: 14px;
  background: var(--gw-panel);
  transition: border-color 160ms ease, transform 160ms ease;
}

.gw-dl:hover {
  border-color: var(--gw-gold);
  transform: translateY(-2px);
}

.gw-dl__os {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-dl__os span {
  margin-left: 6px;
  font-weight: 400;
  font-size: 12px;
  color: var(--gw-text-3);
}

.gw-dl__file {
  margin: 0 0 10px;
  font-family: var(--gw-mono);
  font-size: 10.5px;
  color: var(--gw-text-3);
  overflow-wrap: anywhere;
}

.gw-dl__btn {
  margin-top: auto;
  align-self: flex-start;
  min-height: 34px;
  padding: 0 14px;
  font-size: 12.5px;
}

.gw-downloads__foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 28px;
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid var(--gw-line);
}

.gw-downloads__foot p {
  margin: 0;
  max-width: 620px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--gw-text-3);
}

.gw-downloads__links {
  display: flex;
  gap: 8px;
  white-space: nowrap;
}

.gw-downloads__links a {
  color: var(--gw-text-2);
  text-decoration: none;
  border-bottom: 1px solid var(--gw-line-strong);
}

.gw-downloads__links a:hover {
  color: var(--gw-gold);
  border-bottom-color: var(--gw-gold);
}

/* ---------- 收尾 ---------- */
.gw-cta {
  padding-top: 40px;
  padding-bottom: 96px;
}

.gw-cta__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 32px;
  padding: 44px 44px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 20px;
  background:
    radial-gradient(420px 220px at 88% 20%, var(--gw-gold-soft), transparent 70%),
    var(--gw-panel);
}

.gw-cta__logo {
  border-radius: 13px;
}

.gw-cta__title {
  margin: 18px 0 0;
  max-width: 560px;
  font-family: var(--gw-serif);
  font-size: clamp(24px, 2.8vw, 32px);
  line-height: 1.3;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--gw-text-1);
}

.gw-cta__lead {
  margin: 8px 0 0;
  font-size: 13.5px;
  color: var(--gw-text-2);
}

.gw-cta__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

/* ---------- 页脚 ---------- */
.gw-footer {
  border-top: 1px solid var(--gw-line);
}

.gw-footer__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 28px;
  max-width: 1180px;
  margin: 0 auto;
  padding: 26px 28px;
}

.gw-footer__brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--gw-text-1);
  text-decoration: none;
}

.gw-footer__brand img {
  border-radius: 6px;
}

.gw-footer__links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
}

.gw-footer__links a {
  font-size: 12.5px;
  color: var(--gw-text-2);
  text-decoration: none;
}

.gw-footer__links a:hover {
  color: var(--gw-gold);
}

.gw-footer__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-family: var(--gw-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--gw-text-3);
}

@keyframes gw-rise {
  to {
    opacity: 1;
    transform: none;
  }
}

/* ---------- 响应式 ---------- */
@media (max-width: 1080px) {
  .gw-hero {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
    padding-top: 40px;
  }

  .gw-hero__stage {
    transform: none;
  }

  .gw-module,
  .gw-module.is-reverse {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }

  .gw-module.is-reverse .gw-module__copy {
    order: 0;
  }

  .gw-auto,
  .gw-stack {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
  }

  .gw-privacy {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .gw-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0;
  }

  .gw-metric:nth-child(3) {
    border-left: none;
    padding-left: 0;
  }

  .gw-metric:nth-child(n + 3) {
    border-top: 1px solid var(--gw-line);
  }

  .gw-downloads {
    grid-template-columns: minmax(0, 1fr);
  }

  .gw-privacy {
    grid-template-columns: minmax(0, 1fr);
  }

  .gw-module {
    padding: 22px 18px;
  }

  .gw-module__bullets {
    grid-template-columns: minmax(0, 1fr);
  }

  .gw-cta {
    padding-bottom: 64px;
  }

  .gw-cta__inner {
    padding: 30px 22px;
  }

  .gw-footer__inner {
    flex-direction: column;
    align-items: flex-start;
  }
}

@media (max-width: 520px) {
  .gw-hero {
    padding: 28px 18px 56px;
  }

  .gw-hero__actions {
    width: 100%;
    flex-direction: column;
  }

  .gw-hero__actions .gw-btn {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gw-hero__line {
    opacity: 1;
    transform: none;
    animation: none;
  }

  .gw-dl {
    transition: none;
  }
}
</style>
