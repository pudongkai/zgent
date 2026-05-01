# Deployment Guide

## Build Image

```bash
# Build locally
docker build -t free-code:latest .

# Build and push to registry
docker build -t your-registry/free-code:latest .
docker push your-registry/free-code:latest
```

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
docker compose run --rm free-code

# Mount a specific project directory
WORKSPACE=/path/to/project docker compose run --rm free-code

# One-shot mode (no TTY needed)
docker compose run --rm -T free-code -p "explain this codebase"
```

### Private Deployment — GLM / DeepSeek / Anthropic-Compatible

For production private deployments, keep credentials in a separate file that is
**not committed to git**:

```bash
# 1. Create a credentials file (never commit this)
cp .env.example .env.secret

# 2. Edit .env.secret — examples below
# 3. Run with that file
ENV_FILE=.env.secret docker compose run --rm free-code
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
helm install free-code ./helm/free-code \
  --set provider.anthropic.enabled=true \
  --set provider.anthropic.apiKey=sk-ant-xxx

# OpenAI-Compatible — DeepSeek
helm install free-code ./helm/free-code \
  --set provider.openaiCompatible.apiKey=sk-xxx \
  --set provider.openaiCompatible.baseUrl=https://api.deepseek.com/v1

# OpenAI-Compatible — GLM
helm install free-code ./helm/free-code \
  --set provider.openaiCompatible.apiKey=your-glm-key \
  --set provider.openaiCompatible.baseUrl=https://open.bigmodel.cn/api/paas/v4
```

### Private Deployment — k8s Secret (recommended)

Store credentials in a Kubernetes Secret instead of Helm values so that keys
are never stored in Helm release history.

**Step 1 — Create the Secret** (once, outside Helm):

```bash
# GLM private deployment
kubectl create secret generic free-code-llm \
  --from-literal=CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1 \
  --from-literal=OPENAI_API_KEY=your-glm-key \
  --from-literal=OPENAI_BASE_URL=http://glm.internal/v1 \
  --from-literal=OPENAI_DEFAULT_MODEL=glm-4.5 \
  --from-literal=OPENAI_DEFAULT_REASONING_MODEL=glm-4.5 \
  --from-literal=OPENAI_DEFAULT_FAST_MODEL=glm-4.5-air
```

```bash
# DeepSeek private deployment
kubectl create secret generic free-code-llm \
  --from-literal=CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1 \
  --from-literal=OPENAI_API_KEY=your-deepseek-key \
  --from-literal=OPENAI_BASE_URL=http://deepseek.internal/v1 \
  --from-literal=OPENAI_DEFAULT_MODEL=deepseek-v4-flash \
  --from-literal=OPENAI_DEFAULT_REASONING_MODEL=deepseek-v4-pro
  # OPENAI_DEFAULT_FAST_MODEL omitted — auto-falls-back to OPENAI_DEFAULT_MODEL
```

```bash
# Anthropic-compatible third-party (e.g. DashScope)
kubectl create secret generic free-code-llm \
  --from-literal=ANTHROPIC_API_KEY=your-key \
  --from-literal=ANTHROPIC_BASE_URL=https://dashscope.aliyuncs.com/apps/anthropic \
  --from-literal=ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.1 \
  --from-literal=ANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.1
  # ANTHROPIC_DEFAULT_HAIKU_MODEL omitted — auto-falls-back to ANTHROPIC_DEFAULT_SONNET_MODEL
```

Or apply the example manifests in `helm/free-code/examples/`:

```bash
# Edit the file first, then:
kubectl apply -f helm/free-code/examples/secret-glm.yaml
```

**Step 2 — Install Helm chart referencing the Secret**:

```bash
helm install free-code ./helm/free-code \
  --set provider.openaiCompatible.existingSecret=free-code-llm
```

The chart will skip creating its own Secret and use `free-code-llm` directly.
No credentials touch Helm values or release history.

**Rotate credentials** — update the Secret without redeploying:

```bash
kubectl create secret generic free-code-llm \
  --from-literal=OPENAI_API_KEY=new-key \
  --from-literal=... \
  --dry-run=client -o yaml | kubectl apply -f -

# Restart the pod to pick up the new env values
kubectl rollout restart deployment/free-code
```

### Interactive terminal via kubectl

```bash
kubectl get pod -l app.kubernetes.io/name=free-code
kubectl exec -it <pod-name> -- free-code

# Drop into a shell first
kubectl exec -it <pod-name> -- bash
```

### One-shot task (Helm override)

```bash
helm install free-code-task ./helm/free-code \
  --set provider.openaiCompatible.existingSecret=free-code-llm \
  --set 'command=[]' \
  --set 'args=["free-code","-p","fix all TypeScript errors in this repo"]'
```

### Upgrade / Uninstall

```bash
helm upgrade free-code ./helm/free-code --reuse-values \
  --set image.tag=v2.0.0

helm uninstall free-code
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

Write provider config into `~/.claude/settings.json` (or the volume at `/config/settings.json`):

```json
{
  "env": {
    "CLAUDE_CODE_USE_OPENAI_COMPATIBLE": "1",
    "OPENAI_API_KEY": "sk-xxx",
    "OPENAI_BASE_URL": "https://api.deepseek.com/v1"
  }
}
```
