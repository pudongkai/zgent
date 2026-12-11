# Deployment Guide

## Build Image

```bash
# Build locally (compiles dist/zgent-linux-x64-musl, then builds the image)
./build-image.sh

# Or by hand: the Dockerfile copies the pre-built dist/zgent-linux-x64-musl
bun run build:linux-x64-musl
docker build --platform linux/amd64 -t zgent:latest .

# Build and push to registry
docker build -t your-registry/zgent:latest .
docker push your-registry/zgent:latest
```

---

## Binary Distribution

Every build produces **one self-contained executable**. Copy that single file to
another machine of the same OS/CPU and run it; the target needs no Bun, Node.js,
ripgrep, repository checkout or `node_modules`. All of these release builds enable
the full feature set; `bun run build:dev` (`./dist/zgent-<os>-<arch>-dev`) adds a dev version
stamp and is meant for local development only.

| Build command | Output | Target |
|---|---|---|
| `bun run build` | `./dist/zgent-<os>-<arch>` | Same OS/CPU as the build host |
| `bun run build:darwin-arm64` | `./dist/zgent-darwin-arm64` | macOS, Apple Silicon |
| `bun run build:darwin-x64` | `./dist/zgent-darwin-x64` | macOS, Intel |
| `bun run build:linux-x64` | `./dist/zgent-linux-x64` | Linux x86_64, glibc (Debian, Ubuntu, RHEL…), baseline CPU (no AVX2 needed) |
| `bun run build:linux-arm64` | `./dist/zgent-linux-arm64` | Linux arm64, glibc |
| `bun run build:linux-x64-musl` | `./dist/zgent-linux-x64-musl` | Linux x86_64, musl (Alpine), baseline CPU |
| `bun run build:linux-arm64-musl` | `./dist/zgent-linux-arm64-musl` | Linux arm64, musl (Alpine) |

```bash
scp dist/zgent-<os>-<arch> user@host:~/.local/bin/zgent   # any name works
zgent                                       # interactive
zgent -p "summarise this repo"              # one-shot
```

**Target machine requirements**

- macOS: same architecture as the build host (arm64 or x86_64). The binary is
  ad-hoc signed, which is enough when it is copied with `scp`, `rsync`, a USB
  drive or `curl`. Files fetched through a browser, AirDrop or chat apps carry
  the `com.apple.quarantine` attribute and Gatekeeper blocks them (the launch
  hangs or shows an "unidentified developer" dialog). Remove it once before the
  first run: `xattr -d com.apple.quarantine zgent`. If a launch was already
  blocked, allow it under System Settings → Privacy & Security or copy the file
  again.
- Linux glibc builds: glibc-based distributions (Debian, Ubuntu, RHEL…). They
  do not start on Alpine; use the musl builds there.
- Linux musl builds (Alpine): `apk add libstdc++ libgcc bash`. The Bun runtime
  links against libstdc++, and the Bash tool needs `bash` or `zsh`.
- Bash tool: `bash` or `zsh` must exist (preinstalled on macOS and most glibc
  distributions).
- Recommended, not required: `git` (git status, diffs, repository detection).
  On a Mac without the Xcode Command Line Tools, the first git call opens the
  CLT install prompt.

**What the first run creates**

- `~/.zgent/` — config directory (settings, sessions, history, plugins). Put
  `settings.json` (model, endpoint, API key in `env`) here. Override the
  location with `CLAUDE_CONFIG_DIR`.
- `~/.zgent/vendor/ripgrep/rg-<hash>/rg` — ripgrep embedded in the executable,
  extracted on first use because the OS cannot execute files inside the
  binary. The directory name changes when the bundled ripgrep changes, so
  upgrades never reuse a stale copy. If `~/.zgent` is not writable it falls back
  to `$TMPDIR/zgent-ripgrep-<uid>/`. A system `rg` on `PATH` takes precedence;
  set `USE_BUILTIN_RIPGREP=1` to always use the embedded one.
- macOS: OAuth credentials (only for `/login`) go to the Keychain under a
  service name derived from the config directory, separate from the official
  Claude Code entry.

**Features not available in the standalone binary**

These depend on native modules or internal packages that are not part of this
source tree, so they degrade instead of failing:

| Feature | Behaviour in the binary |
|---|---|
| Image resizing (Read tool, pasted images) | Images within 2000×2000 px and the size limit are sent unchanged. Larger ones return "Unable to resize image … Please resize the image" instead of being downscaled (sharp's native addon cannot load from a single-file binary). |
| Clipboard image paste (macOS) | Falls back to `osascript`. |
| Voice mode | Not included in zgent builds. |
| Modifier-key detection, deep links, Chrome / computer-use integrations | Disabled. |
| Bash sandbox on Linux | Unavailable (needs seccomp helpers that are not shipped). |

---

## Docker Compose

### Setup

```bash
cp .env.example .env
# Edit .env: set provider credentials
```

> **Never commit `.env`** — it is already listed in `.gitignore`.

### Interactive REPL

```bash
# Start interactive session (mounts current directory as /workspace)
docker compose run --rm zgent

# Mount a specific project directory
WORKSPACE=/path/to/project docker compose run --rm zgent

# One-shot mode (no TTY needed). Arguments replace the image's default
# --dangerously-skip-permissions, so pass it again or tool calls are denied.
docker compose run --rm -T zgent --dangerously-skip-permissions -p "explain this codebase"

# Mac ARM local test image (built by ./build-image.sh --dev-arm)
ZGENT_IMAGE=zgent:dev-arm docker compose run --rm zgent
```

Without compose:

```bash
docker run --rm -it --env-file .env \
  -v "$PWD":/workspace -v zgent-config:/config zgent:latest
```

**First start.** The image entrypoint (`zgent-entrypoint`) copies
`settings.json` and `.claude.json` from `/etc/zgent/config-seed/` into
`/config` when they are missing, so the first interactive session goes straight
to the prompt: dark theme, onboarding done, `/workspace` trusted, and the
bypass-permissions warning skipped (`skipDangerousModePermissionPrompt`). Files
already in `/config` are never overwritten. To get the prompts back, delete
those keys from `/config/settings.json` or `/config/.claude.json`. Ripgrep is
extracted to `/config/vendor/ripgrep/` on first use.

### Private Deployment — GLM / DeepSeek / Anthropic-Compatible

For production private deployments, keep credentials in a separate file that is
**not committed to git**:

```bash
# 1. Create a credentials file (never commit this)
cp .env.example .env.secret

# 2. Edit .env.secret — examples below
# 3. Run with that file
docker compose --env-file .env.secret run --rm zgent
```

**DeepSeek** (official API, `api.deepseek.com`):

```bash
CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
OPENAI_API_KEY=sk-xxx
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_DEFAULT_MODEL=deepseek-v4-flash        # fast model; also used by WebFetch
OPENAI_DEFAULT_REASONING_MODEL=deepseek-v4-pro
# OPENAI_DEFAULT_FAST_MODEL is optional — falls back to OPENAI_DEFAULT_MODEL if unset
```

> **Model name note**: `deepseek-chat` and `deepseek-reasoner` still work as aliases
> (`deepseek-chat` → `deepseek-v4-flash`, `deepseek-reasoner` → `deepseek-v4-flash` thinking mode).
> Use the canonical names above for new deployments.

**GLM** (BigModel / private deployment):

```bash
CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
OPENAI_API_KEY=your-glm-key
OPENAI_BASE_URL=https://open.bigmodel.cn/api/paas/v4  # or private endpoint
OPENAI_DEFAULT_MODEL=glm-4.5
OPENAI_DEFAULT_REASONING_MODEL=glm-4.5
OPENAI_DEFAULT_FAST_MODEL=glm-4.5-air   # set explicitly for GLM — no universal fallback
```

**Anthropic-compatible third-party** (e.g. DashScope / ALiCloud):

```bash
ANTHROPIC_API_KEY=your-key
ANTHROPIC_BASE_URL=https://dashscope.aliyuncs.com/apps/anthropic
ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.1
ANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.1
# ANTHROPIC_DEFAULT_HAIKU_MODEL is optional when ANTHROPIC_BASE_URL is set —
# falls back to ANTHROPIC_DEFAULT_SONNET_MODEL automatically for third-party providers.
# Set it explicitly only if you want a different lightweight model for WebFetch.
# ANTHROPIC_DEFAULT_HAIKU_MODEL=glm-4.5-air
```

---

## Kubernetes (Helm)

### Quick Install

```bash
# Anthropic
helm install zgent ./helm/zgent \
  --set provider.anthropic.enabled=true \
  --set provider.anthropic.apiKey=sk-ant-xxx

# OpenAI-Compatible — DeepSeek
helm install zgent ./helm/zgent \
  --set provider.openaiCompatible.apiKey=sk-xxx \
  --set provider.openaiCompatible.baseUrl=https://api.deepseek.com/v1

# OpenAI-Compatible — GLM
helm install zgent ./helm/zgent \
  --set provider.openaiCompatible.apiKey=your-glm-key \
  --set provider.openaiCompatible.baseUrl=https://open.bigmodel.cn/api/paas/v4
```

### Private Deployment — k8s Secret (recommended)

Store credentials in a Kubernetes Secret instead of Helm values so that keys
are never stored in Helm release history.

**Step 1 — Create the Secret** (once, outside Helm):

```bash
# GLM private deployment
kubectl create secret generic zgent-llm \
  --from-literal=CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1 \
  --from-literal=OPENAI_API_KEY=your-glm-key \
  --from-literal=OPENAI_BASE_URL=http://glm.internal/v1 \
  --from-literal=OPENAI_DEFAULT_MODEL=glm-4.5 \
  --from-literal=OPENAI_DEFAULT_REASONING_MODEL=glm-4.5 \
  --from-literal=OPENAI_DEFAULT_FAST_MODEL=glm-4.5-air
```

```bash
# DeepSeek private deployment
kubectl create secret generic zgent-llm \
  --from-literal=CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1 \
  --from-literal=OPENAI_API_KEY=your-deepseek-key \
  --from-literal=OPENAI_BASE_URL=http://deepseek.internal/v1 \
  --from-literal=OPENAI_DEFAULT_MODEL=deepseek-v4-flash \
  --from-literal=OPENAI_DEFAULT_REASONING_MODEL=deepseek-v4-pro
  # OPENAI_DEFAULT_FAST_MODEL omitted — auto-falls-back to OPENAI_DEFAULT_MODEL
```

```bash
# Anthropic-compatible third-party (e.g. DashScope)
kubectl create secret generic zgent-llm \
  --from-literal=ANTHROPIC_API_KEY=your-key \
  --from-literal=ANTHROPIC_BASE_URL=https://dashscope.aliyuncs.com/apps/anthropic \
  --from-literal=ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.1 \
  --from-literal=ANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.1
  # ANTHROPIC_DEFAULT_HAIKU_MODEL omitted — auto-falls-back to ANTHROPIC_DEFAULT_SONNET_MODEL
```

Or apply the example manifests in `helm/zgent/examples/`:

```bash
# Edit the file first, then:
kubectl apply -f helm/zgent/examples/secret-glm.yaml
```

**Step 2 — Install Helm chart referencing the Secret**:

```bash
helm install zgent ./helm/zgent \
  --set provider.openaiCompatible.existingSecret=zgent-llm
```

The chart will skip creating its own Secret and use `zgent-llm` directly.
No credentials touch Helm values or release history.

**Rotate credentials** — update the Secret without redeploying:

```bash
kubectl create secret generic zgent-llm \
  --from-literal=OPENAI_API_KEY=new-key \
  --from-literal=... \
  --dry-run=client -o yaml | kubectl apply -f -

# Restart the pod to pick up the new env values
kubectl rollout restart deployment/zgent
```

### Interactive terminal via kubectl

```bash
kubectl get pod -l app.kubernetes.io/name=zgent
kubectl exec -it <pod-name> -- zgent

# Drop into a shell first
kubectl exec -it <pod-name> -- bash
```

### One-shot task (Helm override)

```bash
helm install zgent-task ./helm/zgent \
  --set provider.openaiCompatible.existingSecret=zgent-llm \
  --set 'command=["zgent-entrypoint"]' \
  --set 'args=["--dangerously-skip-permissions","-p","fix all TypeScript errors in this repo"]'
```

### Upgrade / Uninstall

```bash
helm upgrade zgent ./helm/zgent --reuse-values \
  --set image.tag=v0.1.4

helm uninstall zgent
```

---

## Provider Reference

| Provider | Required env vars | Optional env vars |
|---|---|---|
| Anthropic (official) | `ANTHROPIC_API_KEY` | `ANTHROPIC_DEFAULT_SONNET_MODEL` / `_OPUS_MODEL` / `_HAIKU_MODEL` |
| Anthropic-compatible (third-party, e.g. DashScope) | `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL` + `ANTHROPIC_DEFAULT_SONNET_MODEL` | `ANTHROPIC_DEFAULT_HAIKU_MODEL` (falls back to Sonnet slot if unset) |
| OpenAI-Compatible (DeepSeek / GLM …) | `CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1` + `OPENAI_API_KEY` + `OPENAI_BASE_URL` + `OPENAI_DEFAULT_MODEL` | `OPENAI_DEFAULT_FAST_MODEL` (falls back to `OPENAI_DEFAULT_MODEL` if unset) |
| AWS Bedrock | `CLAUDE_CODE_USE_BEDROCK=1` + AWS credentials | — |
| Google Vertex AI | `CLAUDE_CODE_USE_VERTEX=1` + GCP ADC | — |

### Model Slot Fallback Rules

When WebFetch extracts web content, it calls a lightweight "fast model" internally.
The model is resolved in this priority order:

**OpenAI-Compatible**:
`OPENAI_DEFAULT_FAST_MODEL` → `OPENAI_DEFAULT_MODEL` → `deepseek-v4-flash`

**Anthropic (third-party `ANTHROPIC_BASE_URL`)**:
`ANTHROPIC_DEFAULT_HAIKU_MODEL` → `ANTHROPIC_DEFAULT_SONNET_MODEL` → `claude-haiku-4-5`

**Anthropic (official)**:
`ANTHROPIC_DEFAULT_HAIKU_MODEL` → `claude-haiku-4-5`

## cc-switch Integration

Write provider config into `~/.zgent/settings.json` (or the volume at `/config/settings.json`):

```json
{
  "env": {
    "CLAUDE_CODE_USE_OPENAI_COMPATIBLE": "1",
    "OPENAI_API_KEY": "sk-xxx",
    "OPENAI_BASE_URL": "https://api.deepseek.com/v1"
  }
}
```
