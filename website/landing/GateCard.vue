<script setup>
/**
 * 「人在环上」：一个可玩的审批卡。默认是待批准的浏览器提交，
 * 点「批准」或「拒绝」后卡片给出对应结局，并附一行护栏计数。
 * 纯前端状态，不连任何后端。
 */
import { ref } from 'vue'
import GlyphIcon from './components/GlyphIcon.vue'

const state = ref('pending')

function decide(next) {
  state.value = next
}

function reset() {
  state.value = 'pending'
}
</script>

<template>
  <div class="gw-gate" :data-state="state" aria-live="polite">
    <header class="gw-gate__head">
      <span class="gw-gate__icon"><GlyphIcon name="shield" :size="16" /></span>
      <div>
        <p class="gw-gate__title">要提交这个表单吗？</p>
        <p class="gw-gate__sub">EGO LITE · boss 直聘 · 今日该站提交 2 / 10</p>
      </div>
      <span class="gw-gate__tag">{{ state === 'pending' ? '等待批准' : state === 'approved' ? '已批准' : '已拒绝' }}</span>
    </header>

    <dl class="gw-gate__body">
      <div><dt>岗位</dt><dd>资深前端工程师</dd></div>
      <div><dt>简历</dt><dd>tailored/job_8f2a.md</dd></div>
      <div><dt>招呼语</dt><dd>您好，我有 6 年前端经验，主导过微前端…</dd></div>
    </dl>

    <div v-if="state === 'pending'" class="gw-gate__actions">
      <button type="button" class="gw-gate__btn gw-gate__btn--no" @click="decide('rejected')">
        <GlyphIcon name="close" :size="15" /><span>拒绝</span>
      </button>
      <button type="button" class="gw-gate__btn gw-gate__btn--yes" @click="decide('approved')">
        <GlyphIcon name="check" :size="15" /><span>批准</span>
      </button>
    </div>

    <div v-else class="gw-gate__result">
      <p v-if="state === 'approved'" class="gw-gate__result-text">
        <span class="is-good">提交成功</span> · 已写入时间线「已投递」· 审计落 logs/agent.log
      </p>
      <p v-else class="gw-gate__result-text">
        <span class="is-bad">已取消</span> · 模型收到「已拒绝」，停下来说明情况
      </p>
      <button type="button" class="gw-gate__again" @click="reset">再试一次</button>
    </div>

    <p class="gw-gate__foot">
      写动作逐步审批 · 提交双重门 · 离场改走邮件确认（10 分钟内回信放行）
    </p>
  </div>
</template>

<style scoped>
.gw-gate {
  width: 100%;
  max-width: 440px;
  border: 1px solid var(--gw-line-strong);
  border-radius: 14px;
  background: var(--gw-panel);
  box-shadow: 0 24px 60px -34px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}

.gw-gate__head {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--gw-line);
}

.gw-gate__icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--gw-gold-soft);
  color: var(--gw-gold);
}

.gw-gate__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--gw-text-1);
}

.gw-gate__sub {
  margin: 3px 0 0;
  font-family: var(--gw-mono);
  font-size: 10px;
  color: var(--gw-text-3);
}

.gw-gate__tag {
  margin-left: auto;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--gw-line-strong);
  font-family: var(--gw-mono);
  font-size: 9.5px;
  color: var(--gw-gold);
  white-space: nowrap;
}

.gw-gate[data-state='approved'] .gw-gate__tag {
  border-color: color-mix(in srgb, var(--gw-good) 45%, transparent);
  color: var(--gw-good);
}

.gw-gate[data-state='rejected'] .gw-gate__tag {
  border-color: color-mix(in srgb, var(--gw-bad) 45%, transparent);
  color: var(--gw-bad);
}

.gw-gate__body {
  margin: 0;
  padding: 6px 16px;
}

.gw-gate__body div {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--gw-line);
  font-size: 11.5px;
}

.gw-gate__body div:last-child {
  border-bottom: none;
}

.gw-gate__body dt {
  color: var(--gw-text-3);
}

.gw-gate__body dd {
  margin: 0;
  color: var(--gw-text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gw-gate__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 4px 16px 14px;
}

.gw-gate__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  border-radius: 8px;
  border: 1px solid var(--gw-line-strong);
  background: transparent;
  color: var(--gw-text-1);
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.gw-gate__btn--no:hover {
  border-color: var(--gw-bad);
  color: var(--gw-bad);
}

.gw-gate__btn--yes {
  border-color: transparent;
  background: var(--gw-gold);
  color: #171307;
}

.gw-gate__btn--yes:hover {
  background: #ffd166;
}

.gw-gate__btn:focus-visible,
.gw-gate__again:focus-visible {
  outline: 2px solid var(--gw-gold);
  outline-offset: 2px;
}

.gw-gate__result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 6px 16px 14px;
}

.gw-gate__result-text {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--gw-text-2);
}

.is-good {
  color: var(--gw-good);
  font-weight: 600;
}

.is-bad {
  color: var(--gw-bad);
  font-weight: 600;
}

.gw-gate__again {
  border: none;
  background: none;
  padding: 0;
  font-size: 11.5px;
  color: var(--gw-gold);
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.gw-gate__foot {
  margin: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--gw-line);
  background: var(--gw-bg-soft);
  font-family: var(--gw-mono);
  font-size: 9.5px;
  line-height: 1.6;
  color: var(--gw-text-3);
}

@media (prefers-reduced-motion: reduce) {
  .gw-gate__btn {
    transition: none;
  }
}
</style>
