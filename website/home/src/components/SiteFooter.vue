<script setup>
import FadeContent from '../vue-bits/FadeContent.vue'
</script>

<template>
<footer class="footer closing" id="contact" aria-labelledby="close-h">
  <FadeContent class="wrap">
    <div class="closing__cta close--word">
      <div class="section-head section-head--split">
        <div>
          <h2 id="close-h">下一份工作，别再靠记性和十几个表格</h2>
          <p class="t-small muted">macOS 与 Windows · 开源免费（MIT）· 数据只存本机</p>
        </div>
        <div class="btn-row">
          <a class="btn btn--primary" href="https://github.com/ShaneLevs/GoodJob/releases">下载安装包<svg class="m-arrow" viewBox="0 0 12 12" aria-hidden="true"><path class="m-arrow__stem" d="M1 6h8"/><path class="m-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5"/></svg></a>
        </div>
      </div>
      <p class="close__word" aria-hidden="true">GoodJob</p>
    </div>
    <div class="closing__links">
      <div class="grid">
        <div class="span-4">
          <a class="nav__logo" href="#top"><img class="nav__mark" :src="'assets/brand/logo-64.png'" alt="" width="26" height="26">GoodJob</a>
          <p class="footer__lede">从简历到 Offer，都跑在你自己的电脑上。</p>
          <a class="footer__author" href="https://github.com/ShaneLevs">ShaneLevs · GitHub</a>
        </div>
        <div class="span-4 footer__col">
          <h3>手册</h3>
          <ul>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/">目录</a></li>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/01-install-and-start.html">安装与启动</a></li>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/10-agent-chat.html">Agent 对话</a></li>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/12-browser.html">浏览器与自动化</a></li>
          </ul>
        </div>
        <div class="span-4 footer__col">
          <h3>开发</h3>
          <ul>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/dev/product.html">产品方案</a></li>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/dev/architecture.html">技术架构</a></li>
            <li><a href="https://shanelevs.github.io/GoodJob/docs/dev/stack.html">技术选型</a></li>
            <li><a href="https://github.com/ShaneLevs/GoodJob">GitHub</a></li>
          </ul>
        </div>
      </div>
      <div class="footer__legal">
        <span>© 2026 GoodJob · MIT License</span>
        <span>数据默认保存在本机 <span class="mono">~/.goodjob</span></span>
        <span>Product names and logos are trademarks of their owners</span>
      </div>
    </div>
  </FadeContent>
</footer>
</template>
