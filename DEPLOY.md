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

### Private Deployment — GLM 5.1 / DeepSeek

For production private deployments, keep credentials in a separate file that is
**not committed to git**:

```bash
# 1. Create a credentials file (never commit this)
cp .env.example .env.secret

# 2. Edit .env.secret with real values, e.g. for GLM 5.1:
#    CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
#    OPENAI_API_KEY=your-glm-key
#    OPENAI_BASE_URL=http://glm.internal/v1
#    OPENAI_DEFAULT_MODEL=glm-4.5
#    OPENAI_DEFAULT_REASONING_MODEL=glm-4.5
#    OPENAI_DEFAULT_FAST_MODEL=glm-4.5-air

# 3. Run with that file
ENV_FILE=.env.secret docker compose run --rm free-code
```

For DeepSeek:

```bash
# In .env (or .env.secret):
CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
OPENAI_API_KEY=sk-xxx
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_DEFAULT_MODEL=deepseek-chat
OPENAI_DEFAULT_REASONING_MODEL=deepseek-reasoner
OPENAI_DEFAULT_FAST_MODEL=deepseek-chat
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
# GLM 5.1 private deployment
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
  --from-literal=OPENAI_DEFAULT_MODEL=deepseek-chat \
  --from-literal=OPENAI_DEFAULT_REASONING_MODEL=deepseek-reasoner \
  --from-literal=OPENAI_DEFAULT_FAST_MODEL=deepseek-chat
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

| Provider | Required env vars |
|---|---|
| Anthropic (default) | `ANTHROPIC_API_KEY` |
| OpenAI-Compatible | `CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1` + `OPENAI_API_KEY` + `OPENAI_BASE_URL` |
| AWS Bedrock | `CLAUDE_CODE_USE_BEDROCK=1` + AWS credentials |
| Google Vertex AI | `CLAUDE_CODE_USE_VERTEX=1` + GCP ADC |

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
