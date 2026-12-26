<script setup>
defineProps({
  items: { type: Array, required: true },
  active: { type: Number, default: 0 },
  progress: { type: Number, default: 0 },
  light: { type: Boolean, default: false },
})
defineEmits(['select'])

const pad = (n) => String(n).padStart(2, '0')
</script>

<template>
  <nav class="rail" :class="{ 'is-light': light }" aria-label="页面导航">
    <ol class="rail__list">
      <li v-for="(item, index) in items" :key="item.label">
        <button
          type="button"
          class="rail__btn"
          :class="{ 'is-current': active === index }"
          :aria-current="active === index ? 'true' : undefined"
          :aria-label="`${pad(index + 1)} ${item.label}`"
          :title="item.label"
          @click="$emit('select', index)"
        >
          <span class="rail__dot" aria-hidden="true">
            <span
              v-if="active === index"
              class="rail__fill"
              :style="{ height: `${Math.round(progress * 100)}%` }"
            />
          </span>
        </button>
      </li>
    </ol>
  </nav>
</template>
