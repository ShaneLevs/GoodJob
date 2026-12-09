import DefaultTheme from 'vitepress/theme'
import './custom.css'

// 首页是 site/ 里的静态页面（taste-skill 产出），VitePress 只负责 /docs/ 下的手册。
export default {
  extends: DefaultTheme,
}
