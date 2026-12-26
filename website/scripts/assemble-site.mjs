/**
 * 合并成一份可直接部署到 GitHub Pages 的目录：website/dist。
 *
 *   website/dist/index.html          产品首页（home/，Vue 单页 + vue-bits 组件，预渲染）
 *   website/dist/assets/…            首页的 kit 与真机截图
 *   website/dist/docs/…              用户手册（VitePress，base = /GoodJob/docs/）
 *   website/dist/docs/dev/…          开发文档
 *
 * 部署在 https://shanelevs.github.io/GoodJob/。首页里的 /GoodJob/docs/ 链接与
 * VitePress 的 base 是同一份前缀，换域名时两处一起改（BASE 在
 * .vitepress/config.mjs，这里是 HOME）。
 */
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const WEBSITE = path.resolve(HERE, "..");
const SITE = path.join(WEBSITE, "home", "dist");
const DOCS = path.join(WEBSITE, ".vitepress", "docs-dist");
const OUT = path.join(WEBSITE, "dist");

for (const required of [SITE, DOCS]) {
  if (!fs.existsSync(required)) {
    console.error(`assemble-site: missing ${path.relative(WEBSITE, required)} (build it first)`);
    process.exit(1);
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

fs.cpSync(SITE, OUT, {
  recursive: true,
  // 检查器在页面目录旁边写截图与报告，不属于站点产物
  filter: (src) => !src.includes(".taste-skill"),
});
fs.cpSync(DOCS, path.join(OUT, "docs"), { recursive: true });

// GitHub Pages 走 Jekyll 会吞掉下划线开头的路径，加一个空文件关掉它。
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

// 站点根没有服务端路由：404 页沿用 VitePress 的。
const notFound = path.join(DOCS, "404.html");
if (fs.existsSync(notFound)) fs.copyFileSync(notFound, path.join(OUT, "404.html"));

console.log(`assemble-site: ${path.relative(process.cwd(), OUT)} (index + docs)`);
