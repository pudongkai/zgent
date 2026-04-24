#!/usr/bin/env bash
# build-image.sh — 编译并构建 Docker 镜像
#
# 用法:
#   ./build-image.sh                  # 生产镜像：linux/amd64（交付给客户）
#   ./build-image.sh --dev-arm        # 测试镜像：linux/arm64（Mac ARM 本地测试）
#   ./build-image.sh --all            # 两者都构建
#   ./build-image.sh --tag v1.2.0     # 追加自定义 tag（仅生产模式）
#
# Mac ARM 本地测试（无需 Docker）:
#   bun run build:dev:full            # 构建 macOS 原生二进制 ./cli-dev
#   ./cli-dev                         # 直接运行，最快
set -euo pipefail

VERSION=$(node -e "process.stdout.write(require('./package.json').version)")
GIT_SHA=$(git rev-parse --short HEAD)

BUILD_PROD=false
BUILD_ARM=false
EXTRA_TAG=""

for arg in "$@"; do
  case "${arg}" in
    --dev-arm)  BUILD_ARM=true ;;
    --all)      BUILD_PROD=true; BUILD_ARM=true ;;
    --tag=*)    EXTRA_TAG="${arg#--tag=}" ;;
    --tag)      shift; EXTRA_TAG="${1:-}" ;;
  esac
done

# 默认：无参数 = 生产模式
[[ "${BUILD_PROD}" == "false" && "${BUILD_ARM}" == "false" ]] && BUILD_PROD=true

# ── 生产镜像 (linux/amd64) ────────────────────────────────────────────────────
if [[ "${BUILD_PROD}" == "true" ]]; then
  echo "==> [PROD] 交叉编译 Linux x86_64 (bun-linux-x64-baseline)..."
  bun run build:dev:full:linux
  echo "  ✓ cli-linux ($(du -sh cli-linux | cut -f1))"

  echo ""
  echo "==> [PROD] 构建 Docker 镜像 (linux/amd64)..."
  TAGS=("-t" "free-code:latest" "-t" "free-code:v${VERSION}" "-t" "free-code:${GIT_SHA}")
  [[ -n "${EXTRA_TAG}" ]] && TAGS+=("-t" "free-code:${EXTRA_TAG}")

  docker build --platform linux/amd64 "${TAGS[@]}" .
  echo "  ✓ free-code:latest / v${VERSION} / ${GIT_SHA}"
fi

# ── 开发测试镜像 (linux/arm64，Mac ARM 用) ────────────────────────────────────
if [[ "${BUILD_ARM}" == "true" ]]; then
  echo ""
  echo "==> [DEV-ARM] 编译 Linux ARM64 (bun-linux-arm64-baseline)..."
  bun run build:dev:full:arm
  echo "  ✓ cli-arm ($(du -sh cli-arm | cut -f1))"

  echo ""
  echo "==> [DEV-ARM] 构建测试镜像 (linux/arm64)..."
  docker build \
    --platform linux/arm64 \
    -t "free-code:dev-arm" \
    -f Dockerfile.dev-arm \
    .
  echo "  ✓ free-code:dev-arm"
fi

echo ""
echo "✓ 完成:"
docker images free-code --format "  {{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}" | head -10
echo ""
echo "提示："
echo "  生产镜像导出:  docker save free-code:v${VERSION} | gzip > free-code-v${VERSION}.tar.gz"
echo "  本地直接测试:  bun run build:dev:full && ./cli-dev  (无需 Docker)"
