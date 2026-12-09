<script setup>
/**
 * 进入视口时给内容一个上浮淡入。只做一次，SSR 下默认可见，
 * 客户端挂载后才把未进入视口的元素收起来，避免无 JS 时整页空白。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  delay: { type: Number, default: 0 },
})

const el = ref(null)
const shown = ref(false)
let observer = null

onMounted(() => {
  const node = el.value
  if (!node) return
  if (typeof IntersectionObserver === 'undefined') {
    shown.value = true
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        shown.value = true
        observer?.disconnect()
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
  )
  observer.observe(node)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="el"
    class="gw-reveal"
    :class="{ 'is-shown': shown }"
    :style="{ '--gw-delay': delay + 'ms' }"
  >
    <slot />
  </div>
</template>

<style scoped>
.gw-reveal {
  opacity: 1;
  transform: none;
}

@supports (animation-timeline: view()) {
  /* 渐进增强：支持滚动驱动动画的浏览器不做移动，保留淡入 */
}

@media (prefers-reduced-motion: no-preference) {
  .gw-reveal {
    opacity: 0;
    transform: translateY(18px);
    transition: opacity 620ms cubic-bezier(0.2, 0.7, 0.2, 1),
      transform 620ms cubic-bezier(0.2, 0.7, 0.2, 1);
    transition-delay: var(--gw-delay, 0ms);
  }

  .gw-reveal.is-shown {
    opacity: 1;
    transform: none;
  }
}
</style>
