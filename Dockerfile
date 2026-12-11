# ── zgent Docker image (Alpine, musl) ─────────────────────────────────────────
#
# Pre-build the Linux binary on the host before running docker build:
#   bun run build:linux-x64-musl  # cross-compiles to bun-linux-x64-musl-baseline
#   docker build -t zgent:latest .
#
# Or use the helper script:
#   ./build-image.sh
#
# Why no builder stage: bun --compile requires AVX which QEMU (Apple Silicon)
# does not support. Cross-compilation on the host avoids the issue entirely.

FROM alpine:3.20

# libstdc++ + libgcc: runtime libraries the Bun executable links against on musl
# bash: required by the Bash tool (Alpine only ships busybox sh)
# git: file tools and version detection
# python3 + py3-requests: skill scripts (inject.py etc.)
# postgresql-client: psql used by demo data load scripts
# curl + zip + unzip: cowbot_skill.sh iterating tool
# nodejs + npm + chromium + fonts: Node-based skills and headless browser use
RUN apk add --no-cache \
    libstdc++ \
    libgcc \
    bash \
    git \
    python3 \
    py3-requests \
    postgresql-client \
    curl \
    zip \
    unzip \
    nodejs \
    npm \
    chromium \
    nss \
    freetype \
    harfbuzz \
    ttf-freefont \
    font-noto-cjk

# dist/zgent-linux-x64-musl: pre-built Linux x86_64 musl baseline binary (cross-compiled on host)
# Build with: bun run build:linux-x64-musl
COPY dist/zgent-linux-x64-musl /usr/local/bin/zgent
RUN chmod +x /usr/local/bin/zgent

# Entrypoint seeds first-run config (theme, onboarding, /workspace trust,
# bypass-mode warning skipped) into the config volume when missing
COPY docker/config-seed/ /etc/zgent/config-seed/
COPY docker/entrypoint.sh /usr/local/bin/zgent-entrypoint
RUN chmod +x /usr/local/bin/zgent-entrypoint

# Config lives in a mounted volume instead of the default ~/.zgent
ENV CLAUDE_CONFIG_DIR=/config
ENV TERM=xterm-256color
# Mark as sandbox so --dangerously-skip-permissions works when running as root
ENV IS_SANDBOX=1
ENV SHELL=/bin/bash
ENV CHROME_BIN=/usr/bin/chromium-browser
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PUPPETEER_SKIP_DOWNLOAD=1

WORKDIR /workspace

ENTRYPOINT ["zgent-entrypoint"]
CMD ["--dangerously-skip-permissions"]
