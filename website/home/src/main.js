import { createApp } from 'vue'
import App from './App.vue'
import { bootKit } from './kit'
import './styles/app.css'

// 直接挂在 body 上：页面壳层就是 body > header / main / footer（不额外套一层 div）
createApp(App).mount(document.body)
bootKit()
