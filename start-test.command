#!/usr/bin/env bash
#
# 启动测试实例：校验 → 构建 → 用开发构建运行。
#
#   ./start-test.command             # 校验 + 构建 + 启动（直接使用正式数据 ~/.goodjob）
#   ./start-test.command --isolated  # 隔离实例：数据在 .tmp/test-home（自动化 / 冒烟用）
#   ./start-test.command --fresh     # 先清空 .tmp/test-home 再启动（配合 --isolated）
#   ./start-test.command --no-build  # 跳过校验与构建，直接启动（改前端后用）
#   ./start-test.command --check     # 只做校验与构建，不启动
#
# 为什么需要这个脚本：默认模式直接读写真实的 ~/.goodjob 正式数据，便于手动走查；
# Electron profile 仍放在仓库内（通过 GOODJOB_HOME），单实例锁与 Chromium 缓存不和正式安装冲突。
# 自动化测试用 --isolated 把 GOODJOB_DATA_DIR 指向 .tmp/test-home/data，完全不碰正式数据。
# 正式数据目录可用 GOODJOB_REAL_DATA_DIR 覆盖。
#
# macOS 上可以直接双击运行（.command 会用「终端」打开）。

set -euo pipefail
cd "$(dirname "$0")"

FRESH=0
BUILD=1
CHECK_ONLY=0
ISOLATED=0

usage() {
  awk 'NR >= 2 { if ($0 ~ /^[[:space:]]*$/) exit; sub(/^# ?/, ""); print }' "$0"
}

for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=1 ;;
    --no-build) BUILD=0 ;;
    --isolated) ISOLATED=1 ;;
    --check) CHECK_ONLY=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：${arg}（用 --help 查看用法）" >&2
      exit 1
      ;;
  esac
done

if [ "$FRESH" = 1 ] && [ "$ISOLATED" != 1 ]; then
  echo "--fresh 只用于 --isolated 隔离实例；默认模式直接使用正式数据，不会清空它。" >&2
  exit 1
fi

TEST_HOME="$PWD/.tmp/test-home"
if [ "$ISOLATED" = 1 ]; then
  DATA_DIR="$TEST_HOME/data"
else
  DATA_DIR="${GOODJOB_REAL_DATA_DIR:-$HOME/.goodjob}"
fi
PID_FILE="$TEST_HOME/app.pid"
LOG_DIR="$PWD/logs"

step() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }

# 结束进程：先 TERM，最多等 2 秒，再 KILL。
kill_tree() {
  local pid="${1:-}"
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  kill "$pid" 2>/dev/null || true
  local i
  for i in 1 2 3 4 5; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.4
  done
  kill -9 "$pid" 2>/dev/null || true
}

# 上一次没退干净会留下 app 进程，先按 pidfile 收掉。
# 兜底：Chromium 会把自己的 profile 路径写进 helper 的启动参数，
# 所以强杀过的实例也能按 user-data-dir 认出来。
stop_stale() {
  if [ -f "$PID_FILE" ]; then
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "${pid}" ]; then
      echo "  发现上次残留的测试实例（pid ${pid}），先结束它"
      kill_tree "$pid"
    fi
    rm -f "$PID_FILE"
  fi
  pkill -f "$TEST_HOME/electron-profile" 2>/dev/null || true
}

stop_stale

if [ "$FRESH" = 1 ]; then
  step "清空测试环境"
  rm -rf "$TEST_HOME"
  echo "  已删除 $TEST_HOME"
fi

# 检查 Electron 二进制是否真的在本地（pnpm 升级版本后有时只剩包、没有 dist）。
# 缺了就显式下载一次：默认走 npmmirror 镜像（dist-mac.sh 同款），不然 GitHub 直连
# 可能很慢，而 start-test 把子进程输出重定向进日志，终端看起来就像“什么都没发生”。
electron_ready() {
  node -e 'const path=require("node:path"), fs=require("node:fs"); const dir=path.dirname(require.resolve("electron/package.json")); const pathFile=path.join(dir,"path.txt"); if (!fs.existsSync(pathFile)) process.exit(1); const rel=fs.readFileSync(pathFile,"utf8"); if (!fs.existsSync(path.join(dir,"dist",rel))) process.exit(1);' 2>/dev/null
}

ensure_electron() {
  if electron_ready; then return 0; fi
  step "准备 Electron 运行时"
  local mirror="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  echo "  本地缺少 Electron 二进制，正在下载（镜像：${mirror}）"
  echo "  首次下载完成后才会打开测试窗口"
  local installer
  installer="$(node -p 'require("node:path").join(require("node:path").dirname(require.resolve("electron/package.json")),"install.js")')"
  ELECTRON_MIRROR="$mirror" node "$installer"
  electron_ready
}

if [ ! -d node_modules ]; then
  step "安装依赖"
  pnpm install
fi

ensure_electron

if [ "$BUILD" = 1 ]; then
  step "类型检查"
  pnpm typecheck

  step "构建"
  pnpm build
else
  step "跳过校验与构建（--no-build）"
fi

if [ "$CHECK_ONLY" = 1 ]; then
  printf '\n\033[32m✓ 校验与构建通过，未启动应用（--check）\033[0m\n'
  exit 0
fi

mkdir -p "$TEST_HOME" "$LOG_DIR"
if [ "$ISOLATED" = 1 ]; then
  mkdir -p "$DATA_DIR"
else
  if [ ! -d "$DATA_DIR" ]; then
    echo "  提示：正式数据目录 $DATA_DIR 还不存在，应用启动时会自动创建。" >&2
  fi
fi
LOG_FILE="$LOG_DIR/test-$(date +%Y%m%d-%H%M%S).log"

# 隔离实例默认不弹新手引导：引导弹窗会盖住冒烟脚本的截图与点击。
# 想在这个实例里手动走一遍引导，启动前设 GOODJOB_TEST_ONBOARDING=1。
# 正式数据模式不改写正式 preferences.json。
if [ "$ISOLATED" = 1 ] && [ "${GOODJOB_TEST_ONBOARDING:-0}" != "1" ]; then
  node - "$DATA_DIR/preferences.json" <<'SEED'
const fs = require("node:fs");
const file = process.argv[2];
let doc = {};
try {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof parsed === "object" && parsed !== null) doc = parsed;
} catch {}
const previous =
  typeof doc.onboarding === "object" && doc.onboarding !== null ? doc.onboarding : {};
doc.version = typeof doc.version === "number" ? doc.version : 1;
doc.onboarding = {
  version: 1,
  completed: true,
  completedAt:
    typeof previous.completedAt === "string" ? previous.completedAt : new Date().toISOString(),
};
fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
SEED
  echo "  新手引导        : 已标记为看过（冒烟脚本不受遮挡）"
fi

if [ "$ISOLATED" = 1 ]; then
  step "启动隔离测试实例"
else
  step "启动手动测试实例（直接使用正式数据）"
  echo "  ⚠ 将直接读写 ${DATA_DIR}；请先关闭正在运行的正式版应用，避免同时写同一批文件。"
fi
echo "  Electron profile : $TEST_HOME/electron-profile（独立，不影响正式安装）"
echo "  数据目录         : $DATA_DIR"
echo "  日志             : $LOG_FILE"
echo "  退出应用（Cmd+Q）后回到这里"

# 独立 GOODJOB_HOME 只隔离 Electron profile（单实例锁 / Chromium 缓存）；数据目录按模式选择。
GOODJOB_HOME="$TEST_HOME" \
  GOODJOB_DATA_DIR="$DATA_DIR" \
  ./node_modules/.bin/electron . >"$LOG_FILE" 2>&1 &
APP_PID=$!
echo "$APP_PID" >"$PID_FILE"

cleanup() {
  kill "$APP_PID" 2>/dev/null || true
  rm -f "$PID_FILE"
}
trap cleanup EXIT INT TERM

STATUS=0
wait "$APP_PID" || STATUS=$?

# Ctrl+C / kill 掉脚本不算异常，顺手把 app 一起收掉即可。
case "$STATUS" in
  130 | 143)
    printf '\n\033[32m✓ 已手动结束测试实例\033[0m\n'
    exit 0
    ;;
esac

if [ "$STATUS" -ne 0 ]; then
  step "应用异常退出（code ${STATUS}）"
  grep -v "sandbox_extension_issue_file" "$LOG_FILE" | tail -20 || true
  printf '\n完整日志：%s\n' "$LOG_FILE"
else
  printf '\n\033[32m✓ 应用已正常退出\033[0m\n'
  printf '日志：%s\n' "$LOG_FILE"
fi

# 双击运行时留住窗口，方便看输出。
if [ -t 0 ]; then
  printf '\n按回车关闭此窗口…'
  read -r _
fi

exit "$STATUS"
