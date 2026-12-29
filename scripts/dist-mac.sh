#!/usr/bin/env bash
#
# 一键打包 macOS dmg：装依赖（如缺）→ 类型检查 → 编译 →
# electron-builder 打 dmg/zip → 在 Finder 里定位产物。
#
#   ./scripts/dist-mac.sh             # 全流程
#   ./scripts/dist-mac.sh --no-check  # 跳过类型检查，其余不变
#
# Electron 运行时与 electron-builder 二进制固定走 npmmirror 镜像下载
# （直连 GitHub 容易超时）。产物在 release/。
#
# 签名：设了 CSC_LINK / CSC_KEY_PASSWORD 就用那张证书；都没设时 electron-builder
# 自动跳过签名。自动更新要求更新包满足旧包的 designated requirement，所以对外
# 发版必须用「同一张」证书签名（CI 里是自签，见 .github/workflows/release.yml）。
# 自签证书不解决首次下载的 Gatekeeper 拦截：那是另一件事，需要 Developer ID + 公证。

set -euo pipefail
cd "$(dirname "$0")/.."

TYPECHECK=1

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --no-check) TYPECHECK=0 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$arg（用 --help 查看用法）" >&2
      exit 1
      ;;
  esac
done

step() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }

if [ ! -d node_modules ]; then
  step "安装依赖"
  pnpm install
fi

if [ "$TYPECHECK" = 1 ]; then
  step "类型检查"
  pnpm typecheck
else
  step "跳过类型检查（--no-check）"
fi

step "编译系统音频 helper（Swift）"
./scripts/build-system-audio.sh

step "编译（electron-vite build）"
pnpm build

step "打包 dmg（electron-builder）"
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
  pnpm exec electron-builder --mac

step "打包完成"
DMG="$(ls -t release/*.dmg 2>/dev/null | head -1)"
if [ -z "$DMG" ]; then
  echo "  没找到 dmg 产物，请检查上方 electron-builder 日志" >&2
  exit 1
fi
ls -lh release/*.dmg release/*.zip 2>/dev/null || true
echo "  Finder 定位：open -R \"$DMG\""
open -R "$DMG"
