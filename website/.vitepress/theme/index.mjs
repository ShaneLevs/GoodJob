import DefaultTheme from 'vitepress/theme'
import SiteLayout from './SiteLayout.vue'
import './custom.css'
import './landing.css'

export default {
  extends: DefaultTheme,
  Layout: SiteLayout,
}
