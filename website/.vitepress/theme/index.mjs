import DefaultTheme from 'vitepress/theme'
import LandingPage from '../../landing/LandingPage.vue'
import PipelineSection from '../../landing/PipelineSection.vue'
import HeroConsole from '../../landing/HeroConsole.vue'
import GateCard from '../../landing/GateCard.vue'
import RevealBox from '../../landing/RevealBox.vue'
import './custom.css'

// 落地页与文档页共用默认主题的导航、搜索、外观切换与页脚；
// 落地页只把正文区域换成整幅自绘版式（index.md 里 layout: page + sidebar: false）。
export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('LandingPage', LandingPage)
    app.component('PipelineSection', PipelineSection)
    app.component('HeroConsole', HeroConsole)
    app.component('GateCard', GateCard)
    app.component('RevealBox', RevealBox)
  },
}
