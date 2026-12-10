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
#   bun run build                     # 构建 macOS 原生二进制 ./dist/zgent-<os>-<arch>
#   ./dist/zgent-darwin-arm64                      # 直接运行，最快
set -euo pipefail

VERSION=$(node -e "process.stdout.write(require('./package.json').version)")
GIT_SHA=$(git rev-parse --short HEAD)

BUILD_PROD=false
BUILD_ARM=false
EXTRA_TAG=""

for arg in "$@"; do
  case "${arg}" in
    -h|--help)  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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
  echo "==> [PROD] 交叉编译 Linux x86_64 (bun-linux-x64-musl-baseline)..."
  bun run build:linux-x64-musl
  echo "  ✓ dist/zgent-linux-x64-musl ($(du -sh dist/zgent-linux-x64-musl | cut -f1))"

  echo ""
  echo "==> [PROD] 构建 Docker 镜像 (linux/amd64)..."
  TAGS=("-t" "zgent:latest" "-t" "zgent:v${VERSION}" "-t" "zgent:${GIT_SHA}")
  [[ -n "${EXTRA_TAG}" ]] && TAGS+=("-t" "zgent:${EXTRA_TAG}")

  docker build --platform linux/amd64 "${TAGS[@]}" .
  echo "  ✓ zgent:latest / v${VERSION} / ${GIT_SHA}"
fi

# ── 开发测试镜像 (linux/arm64，Mac ARM 用) ────────────────────────────────────
if [[ "${BUILD_ARM}" == "true" ]]; then
  echo ""
  echo "==> [DEV-ARM] 编译 Linux ARM64 (bun-linux-arm64-musl)..."
  bun run build:linux-arm64-musl
  echo "  ✓ dist/zgent-linux-arm64-musl ($(du -sh dist/zgent-linux-arm64-musl | cut -f1))"

  echo ""
  echo "==> [DEV-ARM] 构建测试镜像 (linux/arm64)..."
  docker build \
    --platform linux/arm64 \
    -t "zgent:dev-arm" \
    -f Dockerfile.dev-arm \
    .
  echo "  ✓ zgent:dev-arm"
fi

echo ""
echo "✓ 完成:"
docker images zgent --format "  {{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}" | head -10
echo ""
echo "提示："
echo "  生产镜像导出:  docker save zgent:v${VERSION} | gzip > zgent-v${VERSION}.tar.gz"
echo "  本地直接测试:  bun run build && ./dist/zgent-darwin-arm64  (无需 Docker)"
