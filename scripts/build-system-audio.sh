#!/usr/bin/env bash
# 编译系统音频采集 helper（macOS 14.2+ Core Audio Process Tap）。
#
#   ./scripts/build-system-audio.sh
#
# 一次编出 arm64 + x86_64 双架构（lipo 合并），产物固定写到
# resources/bin/system-audio-tap，供 dev 与打包（electron-builder extraResources）共用。
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v swiftc >/dev/null 2>&1; then
  echo "找不到 swiftc：需要安装 Xcode Command Line Tools（xcode-select --install）。" >&2
  exit 1
fi

OUT_DIR="resources/bin"
OUT="$OUT_DIR/system-audio-tap"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT_DIR"

build_arch() {
  local arch="$1"
  local target="${arch}-apple-macos14.2"
  swiftc \
    -swift-version 5 \
    -O \
    -target "$target" \
    -framework CoreAudio \
    -framework AudioToolbox \
    -framework Foundation \
    -o "$TMP/helper-$arch" \
    native/system-audio/main.swift
}

build_arch arm64
build_arch x86_64

lipo -create "$TMP/helper-arm64" "$TMP/helper-x86_64" -output "$OUT"
chmod 755 "$OUT"
echo "已编译：${OUT}（arm64 + x86_64）"
