<script setup>
defineProps({
  src: { type: String, required: true },
  alt: { type: String, default: '' },
  width: { type: Number, default: 1100 },
  height: { type: Number, default: 687 },
  loading: { type: String, default: 'lazy' },
  priority: { type: String, default: undefined },
})
</script>

<template>
  <div class="shot">
    <img class="shot__img" :src="src" :alt="alt" :width="width" :height="height" :loading="loading" :fetchpriority="priority">
  </div>
</template>
