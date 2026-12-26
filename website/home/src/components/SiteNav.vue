<template>
<header class="nav">
  <div class="wrap nav__bar">
    <a class="skip-link" href="#top">跳到正文</a>
    <a class="nav__logo" href="#top"><img class="nav__mark" :src="'assets/brand/logo-64.png'" alt="" width="26" height="26">GoodJob</a>
    <nav class="nav__links" aria-label="主导航">
      <div class="nav__item"><a class="nav__link" href="#interview">模拟面试</a></div>
      <div class="nav__item"><a class="nav__link" href="https://shanelevs.github.io/GoodJob/docs/">用户手册</a></div>
      <div class="nav__item"><a class="nav__link" href="#download">下载</a></div>
    </nav>
    <div class="nav__actions">
      <a class="nav__link" href="https://github.com/ShaneLevs/GoodJob">去 GitHub 上给一个 Star ⭐</a>
      <a class="nav__avatar" href="https://shanelevs.github.io/" aria-label="ShaneLevs 的个人主页" title="ShaneLevs 的个人主页"><img :src="'assets/brand/avatar.jpg'" alt="" width="30" height="30"></a>
      <a class="btn btn--primary" href="https://github.com/ShaneLevs/GoodJob/releases">下载安装包<svg class="m-arrow" viewBox="0 0 12 12" aria-hidden="true"><path class="m-arrow__stem" d="M1 6h8"/><path class="m-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5"/></svg></a>
    </div>
    <button class="nav__toggle" type="button" aria-expanded="false" aria-label="菜单"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 5h14M2 13h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
  </div>
</header>
</template>
