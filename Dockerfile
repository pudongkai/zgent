# ── free-code Docker image ─────────────────────────────────────────────────────
#
# Pre-build the Linux binary on the host before running docker build:
#   bun run build:dev:full:linux       # cross-compiles to bun-linux-x64-baseline
#   docker build -t free-code:latest .
#
# Or use the helper script:
#   ./build-image.sh
#
# Why no builder stage: bun --compile requires AVX which QEMU (Apple Silicon)
# does not support. Cross-compilation on the host avoids the issue entirely.

FROM zbyte.tencentcloudcr.com/cloudservice/node:18-bookworm-slim-chromium

# git: required by Claude Code file tools and version detection
# python3 + python3-requests: skill scripts (inject.py etc.)
# postgresql-client: psql used by demo data load scripts
# curl + zip + unzip: cowbot_skill.sh iterating tool
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    python3 \
    python3-requests \
    postgresql-client \
    curl \
    zip \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# cli-linux: pre-built Linux x86_64 baseline binary (cross-compiled on host)
# Build with: bun run build:dev:full:linux
COPY cli-linux /usr/local/bin/free-code
RUN chmod +x /usr/local/bin/free-code

# Isolate config from host ~/.claude to avoid conflicts with official Claude Code
ENV CLAUDE_CONFIG_DIR=/config
ENV TERM=xterm-256color
# Mark as sandbox so --dangerously-skip-permissions works when running as root
ENV IS_SANDBOX=1

WORKDIR /workspace

ENTRYPOINT ["free-code"]
CMD ["--dangerously-skip-permissions"]
