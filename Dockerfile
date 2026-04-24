# ── Stage 1: Builder ──────────────────────────────────────────────────────────
FROM zbyte.tencentcloudcr.com/cloudservice/node:18-bookworm-slim-chromium AS builder

# Install bun and git (git is needed for build version stamping)
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    unzip \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://bun.sh/install | bash
ENV PATH="/root/.bun/bin:$PATH"

WORKDIR /build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile 2>/dev/null || bun install

COPY . .
RUN bun run build:dev:full

# ── Stage 2: Runner ───────────────────────────────────────────────────────────
FROM zbyte.tencentcloudcr.com/cloudservice/node:18-bookworm-slim-chromium

# git: required by Claude Code file tools and version detection
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /build/cli-dev /usr/local/bin/free-code
RUN chmod +x /usr/local/bin/free-code

# Isolate config from host ~/.claude to avoid conflicts with official Claude Code
ENV CLAUDE_CONFIG_DIR=/config
ENV TERM=xterm-256color

WORKDIR /workspace

ENTRYPOINT ["free-code"]
CMD []
