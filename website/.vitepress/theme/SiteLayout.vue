<script setup>
import DefaultTheme from 'vitepress/theme'
import { useData } from 'vitepress'
import LandingPage from './components/landing/LandingPage.vue'

const { frontmatter } = useData()
</script>

<template>
  <LandingPage v-if="frontmatter.layout === false" />
  <DefaultTheme.Layout v-else />
</template>
