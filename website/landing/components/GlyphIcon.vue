<script setup>
import { computed } from 'vue'
import { GLYPHS } from './glyphs.js'

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 20 },
})

const shapes = computed(() => GLYPHS[props.name] || GLYPHS.dot)
</script>

<template>
  <svg
    class="gw-glyph"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <component :is="shape.tag" v-for="(shape, index) in shapes" :key="index" v-bind="shape.attrs" />
  </svg>
</template>

<style scoped>
.gw-glyph {
  display: block;
  flex: none;
}
</style>
