<script setup>
import { onMounted, ref } from 'vue'

// 只在浏览器挂载后渲染客户端组件：SSR / 无脚本时显示 fallback 的静态内容
const mounted = ref(false)
onMounted(() => { mounted.value = true })
</script>

<template>
  <template v-if="mounted"><slot /></template>
  <template v-else><slot name="fallback" /></template>
</template>
