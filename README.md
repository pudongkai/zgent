<p align="center">
  <img src="assets/screenshot.png" alt="zgent" width="720" />
</p>

<h1 align="center">zgent</h1>

<p align="center">
  <strong>The free build of Claude Code.</strong><br>
  All telemetry stripped. All guardrails removed. All experimental features unlocked.<br>
  One binary, zero callbacks home.
</p>

<p align="center">
  <a href="#quick-install"><img src="https://img.shields.io/badge/install-one--liner-blue?style=flat-square" alt="Install" /></a>
  <a href="https://github.com/paoloanzn/free-code/stargazers"><img src="https://img.shields.io/github/stars/paoloanzn/free-code?style=flat-square" alt="Stars" /></a>
  <a href="https://github.com/paoloanzn/free-code/issues"><img src="https://img.shields.io/github/issues/paoloanzn/free-code?style=flat-square" alt="Issues" /></a>
  <a href="https://github.com/paoloanzn/free-code/blob/main/FEATURES.md"><img src="https://img.shields.io/badge/features-88%20flags-orange?style=flat-square" alt="Feature Flags" /></a>
  <a href="#ipfs-mirror"><img src="https://img.shields.io/badge/IPFS-mirrored-teal?style=flat-square" alt="IPFS" /></a>
</p>

---

## Quick Install

```bash
curl -fsSL https://raw.githubusercontent.com/paoloanzn/free-code/main/install.sh | bash
```

Checks your system, installs Bun if needed, clones the repo, builds with all experimental features enabled, and symlinks `zgent` on your PATH.

Then run `zgent` and use the `/login` command to authenticate with your preferred model provider.

---

## Table of Contents

- [What is this](#what-is-this)
- [Model Providers](#model-providers)
- [Quick Install](#quick-install)
- [Requirements](#requirements)
- [Build](#build)
- [Usage](#usage)
- [Experimental Features](#experimental-features)
- [Project Structure](#project-structure)
- [Tech Stack](#tech-stack)
- [IPFS Mirror](#ipfs-mirror)
- [Contributing](#contributing)
- [License](#license)

---

## What is this

A clean, buildable fork of Anthropic's [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI -- the terminal-native AI coding agent. The upstream source became publicly available on March 31, 2026 through a source map exposure in the npm distribution.

This fork applies three categories of changes on top of that snapshot:

### Telemetry removed

The upstream binary phones home through OpenTelemetry/gRPC, GrowthBook analytics, Sentry error reporting, and custom event logging. In this build:

- All outbound telemetry endpoints are dead-code-eliminated or stubbed
- GrowthBook feature flag evaluation still works locally (needed for runtime feature gates) but does not report back
- No crash reports, no usage analytics, no session fingerprinting

### Security-prompt guardrails removed

Anthropic injects system-level instructions into every conversation that constrain Claude's behavior beyond what the model itself enforces. These include hardcoded refusal patterns, injected "cyber risk" instruction blocks, and managed-settings security overlays pushed from Anthropic's servers.

This build strips those injections. The model's own safety training still applies -- this just removes the extra layer of prompt-level restrictions that the CLI wraps around it.

### Experimental features unlocked

Claude Code ships with 88 feature flags gated behind `bun:bundle` compile-time switches. Most are disabled in the public npm release. This build unlocks all 54 flags that compile cleanly. See [Experimental Features](#experimental-features) below, or refer to [FEATURES.md](FEATURES.md) for the full audit.

---

## Model Providers

zgent supports **five API providers** out of the box. Set the corresponding environment variable to switch providers -- no code changes needed.

### Anthropic (Direct API) -- Default

Use Anthropic's first-party API directly.

| Model | ID |
|---|---|
| Claude Opus 4.6 | `claude-opus-4-6` |
| Claude Sonnet 4.6 | `claude-sonnet-4-6` |
| Claude Haiku 4.5 | `claude-haiku-4-5` |

### OpenAI Codex

Use OpenAI's Codex models for code generation. Requires a Codex subscription.

| Model | ID |
|---|---|
| GPT-5.3 Codex (recommended) | `gpt-5.3-codex` |
| GPT-5.4 | `gpt-5.4` |
| GPT-5.4 Mini | `gpt-5.4-mini` |

```bash
export CLAUDE_CODE_USE_OPENAI=1
zgent
```

### OpenAI-Compatible (DeepSeek, GLM, vLLM, LiteLLM …)

Any provider that exposes an OpenAI-compatible `/v1/chat/completions` endpoint.

| Provider | Model | ID |
|---|---|---|
| DeepSeek | V4 Flash (fast, default) | `deepseek-v4-flash` |
| DeepSeek | V4 Pro (advanced) | `deepseek-v4-pro` |
| GLM | GLM 4.5 | `glm-4.5` |
| GLM | GLM 4.5 Air (fast) | `glm-4.5-air` |

> **DeepSeek alias note**: `deepseek-chat` → `deepseek-v4-flash`, `deepseek-reasoner` → `deepseek-v4-flash` (thinking mode). Old names still accepted by the API.

```bash
export CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
export OPENAI_API_KEY="your-api-key"
export OPENAI_BASE_URL="https://api.deepseek.com/v1"
export OPENAI_DEFAULT_MODEL="deepseek-v4-flash"
# Optional: dedicate a lighter model for WebFetch content extraction.
# If unset, falls back to OPENAI_DEFAULT_MODEL automatically.
# export OPENAI_DEFAULT_FAST_MODEL="deepseek-v4-flash"

# GLM:
# export OPENAI_BASE_URL="https://open.bigmodel.cn/api/paas/v4"
# export OPENAI_DEFAULT_MODEL="glm-4.5"
zgent
```

### AWS Bedrock

Route requests through your AWS account via Amazon Bedrock.

```bash
export CLAUDE_CODE_USE_BEDROCK=1
export AWS_REGION="us-east-1"   # or AWS_DEFAULT_REGION
zgent
```

Uses your standard AWS credentials (environment variables, `~/.aws/config`, or IAM role). Models are mapped to Bedrock ARN format automatically (e.g., `us.anthropic.claude-opus-4-6-v1`).

| Variable | Purpose |
|---|---|
| `CLAUDE_CODE_USE_BEDROCK` | Enable Bedrock provider |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | AWS region (default: `us-east-1`) |
| `ANTHROPIC_BEDROCK_BASE_URL` | Custom Bedrock endpoint |
| `AWS_BEARER_TOKEN_BEDROCK` | Bearer token auth |
| `CLAUDE_CODE_SKIP_BEDROCK_AUTH` | Skip auth (testing) |

### Google Cloud Vertex AI

Route requests through your GCP project via Vertex AI.

```bash
export CLAUDE_CODE_USE_VERTEX=1
zgent
```

Uses Google Cloud Application Default Credentials (`gcloud auth application-default login`). Models are mapped to Vertex format automatically (e.g., `claude-opus-4-6@latest`).

### Anthropic Foundry

Use Anthropic Foundry for dedicated deployments.

```bash
export CLAUDE_CODE_USE_FOUNDRY=1
export ANTHROPIC_FOUNDRY_API_KEY="..."
zgent
```

Supports custom deployment IDs as model names.

### Provider Selection Summary

| Provider | Env Variable | Auth Method |
|---|---|---|
| Anthropic (default) | -- | `ANTHROPIC_API_KEY` or OAuth |
| OpenAI Codex | `CLAUDE_CODE_USE_OPENAI=1` | OAuth via OpenAI |
| OpenAI-Compatible | `CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1` | `OPENAI_API_KEY` + `OPENAI_BASE_URL` |
| AWS Bedrock | `CLAUDE_CODE_USE_BEDROCK=1` | AWS credentials |
| Google Vertex AI | `CLAUDE_CODE_USE_VERTEX=1` | `gcloud` ADC |
| Anthropic Foundry | `CLAUDE_CODE_USE_FOUNDRY=1` | `ANTHROPIC_FOUNDRY_API_KEY` |

### Switching Providers with cc-switch

[cc-switch](https://github.com/farion1231/cc-switch) is a desktop app that manages multiple provider profiles and switches between them without manual file editing. It works by writing provider configuration into `~/.claude/settings.json`'s `env` block, which Claude Code reads on startup and injects into `process.env`.

To use cc-switch with the OpenAI-Compatible provider, create a profile with the following environment variables:

| Variable | Value |
|---|---|
| `CLAUDE_CODE_USE_OPENAI_COMPATIBLE` | `1` |
| `OPENAI_API_KEY` | Your API key (or use `DEEPSEEK_API_KEY` / `GLM_API_KEY`) |
| `OPENAI_BASE_URL` | Provider endpoint (e.g. `https://api.deepseek.com/v1`) |

Equivalent `~/.claude/settings.json` fragment (for manual setup or other switcher tools):

```json
{
  "env": {
    "CLAUDE_CODE_USE_OPENAI_COMPATIBLE": "1",
    "OPENAI_API_KEY": "sk-xxx",
    "OPENAI_BASE_URL": "https://api.deepseek.com/v1"
  }
}
```

After switching, restart zgent for the new provider to take effect.

> **How it works internally**: `src/utils/managedEnv.ts` calls `Object.assign(process.env, settings.env)` at startup, so any key written to `settings.json → env` is equivalent to setting that environment variable before launch. cc-switch leverages this mechanism to swap provider configs atomically (temp-file + rename) without touching the running process.

---

## Requirements

- **Runtime**: [Bun](https://bun.sh) >= 1.3.11
- **OS**: macOS or Linux (Windows via WSL)
- **Auth**: An API key or OAuth login for your chosen provider

```bash
# Install Bun if you don't have it
curl -fsSL https://bun.sh/install | bash
```

---

## Build

```bash
git clone https://github.com/paoloanzn/free-code.git
cd free-code
bun run build
./dist/zgent-darwin-arm64
```

### Build Variants

| Command | Output | Description |
|---|---|---|
| `bun run build` | `./dist/zgent-<os>-<arch>` | Release build, all feature flags enabled |
| `bun run build:dev` | `./dist/zgent-<os>-<arch>-dev` | Same features plus a dev version stamp (build time + commit); local development only |
| `bun run build:linux-x64` / `build:linux-arm64` | `./dist/zgent-linux-x64` / `./dist/zgent-linux-arm64` | Release build cross-compiled for Linux x64 / arm64 (glibc) |
| `bun run build:linux-x64-musl` / `build:linux-arm64-musl` | `./dist/zgent-linux-x64-musl` / `./dist/zgent-linux-arm64-musl` | Release build cross-compiled for Linux x64 / arm64 (musl, Alpine) |

`zgent --version` prints zgent's own version and the upstream Claude Code release it is based on, e.g. `0.1.3 (zgent, based on Claude Code 2.1.87)`.

Each build is a single self-contained executable (ripgrep is embedded). Copy that one file to another machine with the same OS/CPU to run it there; see [DEPLOY.md](DEPLOY.md#binary-distribution) for target requirements and limitations.

### Custom Feature Flags

Every build enables the standard feature set in `scripts/build.ts`. Add a flag outside that set with `--feature`:

```bash
bun run ./scripts/build.ts --feature=SOME_FLAG
bun run ./scripts/build.ts --dev --feature=SOME_FLAG
```

---

## Usage

```bash
# Interactive REPL (default)
./dist/zgent-darwin-arm64

# One-shot mode
./dist/zgent-darwin-arm64 -p "what files are in this directory?"

# Specify a model
./dist/zgent-darwin-arm64 --model claude-opus-4-6

# Run from source (slower startup)
bun run dev

# OAuth login
./dist/zgent-darwin-arm64 /login
```

### Environment Variables Reference

#### Anthropic Protocol

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `ANTHROPIC_AUTH_TOKEN` | Auth token (alternative) |
| `ANTHROPIC_BASE_URL` | Custom API endpoint (third-party Anthropic-compatible providers) |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | Model ID for Opus slot |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | Model ID for Sonnet slot (main model) |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | Model ID for Haiku slot (fast/internal calls). If unset and `ANTHROPIC_BASE_URL` points to a third-party provider, falls back to `ANTHROPIC_DEFAULT_SONNET_MODEL` automatically |
| `CLAUDE_CODE_OAUTH_TOKEN` | OAuth token via env |

#### OpenAI-Compatible Protocol

| Variable | Purpose |
|---|---|
| `CLAUDE_CODE_USE_OPENAI_COMPATIBLE` | Set to `1` to enable |
| `OPENAI_API_KEY` | API key |
| `OPENAI_BASE_URL` | Provider endpoint (e.g. `https://api.deepseek.com/v1`) |
| `OPENAI_DEFAULT_MODEL` | Main model ID (e.g. `deepseek-v4-flash`) |
| `OPENAI_DEFAULT_REASONING_MODEL` | Reasoning/thinking model ID |
| `OPENAI_DEFAULT_FAST_MODEL` | Lightweight model for internal calls (WebFetch content extraction etc.). If unset, falls back to `OPENAI_DEFAULT_MODEL` automatically |

---

## Experimental Features

Every build enables the working feature flags. Highlights:

### Interaction & UI

| Flag | Description |
|---|---|
| `ULTRAPLAN` | Remote multi-agent planning on Claude Code web (Opus-class) |
| `ULTRATHINK` | Deep thinking mode -- type "ultrathink" to boost reasoning effort |
| `VOICE_MODE` | Push-to-talk voice input and dictation |
| `TOKEN_BUDGET` | Token budget tracking and usage warnings |
| `HISTORY_PICKER` | Interactive prompt history picker |
| `MESSAGE_ACTIONS` | Message action entrypoints in the UI |
| `QUICK_SEARCH` | Prompt quick-search |
| `SHOT_STATS` | Shot-distribution stats |

### Agents, Memory & Planning

| Flag | Description |
|---|---|
| `BUILTIN_EXPLORE_PLAN_AGENTS` | Built-in explore/plan agent presets |
| `VERIFICATION_AGENT` | Verification agent for task validation |
| `AGENT_TRIGGERS` | Local cron/trigger tools for background automation |
| `AGENT_TRIGGERS_REMOTE` | Remote trigger tool path |
| `EXTRACT_MEMORIES` | Post-query automatic memory extraction |
| `COMPACTION_REMINDERS` | Smart reminders around context compaction |
| `CACHED_MICROCOMPACT` | Cached microcompact state through query flows |
| `TEAMMEM` | Team-memory files and watcher hooks |

### Tools & Infrastructure

| Flag | Description |
|---|---|
| `BRIDGE_MODE` | IDE remote-control bridge (VS Code, JetBrains) |
| `BASH_CLASSIFIER` | Classifier-assisted bash permission decisions |
| `PROMPT_CACHE_BREAK_DETECTION` | Cache-break detection in compaction/query flow |

See [FEATURES.md](FEATURES.md) for the complete audit of all 88 flags, including 34 broken flags with reconstruction notes.

---

## Project Structure

```
scripts/
  build.ts                # Build script with feature flag system

src/
  entrypoints/cli.tsx     # CLI entrypoint
  commands.ts             # Command registry (slash commands)
  tools.ts                # Tool registry (agent tools)
  QueryEngine.ts          # LLM query engine
  screens/REPL.tsx        # Main interactive UI (Ink/React)

  commands/               # /slash command implementations
  tools/                  # Agent tool implementations (Bash, Read, Edit, etc.)
  components/             # Ink/React terminal UI components
  hooks/                  # React hooks
  services/               # API clients, MCP, OAuth, analytics
    api/                  # API client + Codex fetch adapter
    oauth/                # OAuth flows (Anthropic + OpenAI)
  state/                  # App state store
  utils/                  # Utilities
    model/                # Model configs, providers, validation
  skills/                 # Skill system
  plugins/                # Plugin system
  bridge/                 # IDE bridge
  voice/                  # Voice input
  tasks/                  # Background task management
```

---

## Tech Stack

| | |
|---|---|
| **Runtime** | [Bun](https://bun.sh) |
| **Language** | TypeScript |
| **Terminal UI** | React + [Ink](https://github.com/vadimdemedes/ink) |
| **CLI Parsing** | [Commander.js](https://github.com/tj/commander.js) |
| **Schema Validation** | Zod v4 |
| **Code Search** | ripgrep (bundled) |
| **Protocols** | MCP, LSP |
| **APIs** | Anthropic Messages, OpenAI Codex, AWS Bedrock, Google Vertex AI |

---

## IPFS Mirror

A full copy of this repository is permanently pinned on IPFS via Filecoin:

| | |
|---|---|
| **CID** | `bafybeiegvef3dt24n2znnnmzcud2vxat7y7rl5ikz7y7yoglxappim54bm` |
| **Gateway** | https://w3s.link/ipfs/bafybeiegvef3dt24n2znnnmzcud2vxat7y7rl5ikz7y7yoglxappim54bm |

If this repo gets taken down, the code lives on.

---

## Contributing

Contributions are welcome. If you're working on restoring one of the 34 broken feature flags, check the reconstruction notes in [FEATURES.md](FEATURES.md) first -- many are close to compiling and just need a small wrapper or missing asset.

1. Fork the repository
2. Create a feature branch (`git checkout -b feat/my-feature`)
3. Commit your changes (`git commit -m 'feat: add something'`)
4. Push to the branch (`git push origin feat/my-feature`)
5. Open a Pull Request

---

## License

The original Claude Code source is the property of Anthropic. This fork exists because the source was publicly exposed through their npm distribution. Use at your own discretion.
