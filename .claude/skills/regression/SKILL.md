# Regression Test Skill

对 `free-code:dev-arm` 镜像同时回归测试 OpenAI 协议（DeepSeek）和 Anthropic 协议（GLM），
验证工具调用链路（Bash + WebFetch）端到端正常。

## 前提

`.env` 文件中需包含以下配置（不要把 key 写入本 skill）：

```
# OpenAI 协议（DeepSeek）
CLAUDE_CODE_USE_OPENAI_COMPATIBLE=1
OPENAI_API_KEY=...
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_DEFAULT_MODEL=deepseek-v4-flash

# Anthropic 协议（GLM）—— 以下变量从 .env 中读取，回归时临时覆盖
# ANTHROPIC_API_KEY=...
# ANTHROPIC_BASE_URL=https://dashscope.aliyuncs.com/apps/anthropic
# ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.1
# ANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.1
```

## 步骤

1. 确认 `.env` 中 OpenAI 协议配置已填好，并确认 Anthropic 协议的 key 可用（从 `.env` 或 `.env.secret` 读取）
2. 并行执行以下两条命令，将输出分别写入日志文件
3. 等待两个进程结束，检查退出码和日志内容

## 测试命令

```bash
# ── OpenAI 协议：DeepSeek ──────────────────────────────────────────────────────
docker compose run --rm --entrypoint sh free-code \
  -c "free-code --dangerously-skip-permissions --model deepseek-v4-flash \
      -p '用bash列出当前目录的文件，并获取一下杭州今天的天气' 2>/dev/null" \
  > /tmp/test-deepseek.log 2>&1 &
DEEPSEEK_PID=$!

# ── Anthropic 协议：GLM-5.1（覆盖 .env 中的 OpenAI 配置）─────────────────────
docker compose run --rm \
  -e CLAUDE_CODE_USE_OPENAI_COMPATIBLE= \
  -e OPENAI_API_KEY= \
  -e OPENAI_BASE_URL= \
  -e OPENAI_DEFAULT_MODEL= \
  -e ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY}" \
  -e ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL}" \
  -e ANTHROPIC_DEFAULT_SONNET_MODEL="${ANTHROPIC_DEFAULT_SONNET_MODEL:-glm-5.1}" \
  -e ANTHROPIC_DEFAULT_OPUS_MODEL="${ANTHROPIC_DEFAULT_OPUS_MODEL:-glm-5.1}" \
  --entrypoint sh free-code \
  -c "free-code --dangerously-skip-permissions --model glm-5.1 \
      -p '用bash列出当前目录的文件，并获取一下杭州今天的天气' 2>/dev/null" \
  > /tmp/test-glm.log 2>&1 &
GLM_PID=$!

wait $DEEPSEEK_PID; DS_EXIT=$?
wait $GLM_PID;      GLM_EXIT=$?

echo "DeepSeek exit=$DS_EXIT  GLM exit=$GLM_EXIT"
echo "--- DeepSeek ---" && cat /tmp/test-deepseek.log
echo "--- GLM ---"      && cat /tmp/test-glm.log
```

## 验收标准

| 检查项 | 预期 |
|--------|------|
| 两个进程退出码 | 均为 `0` |
| Bash 工具调用 | 输出包含当前目录的文件列表 |
| WebFetch 工具调用 | 输出包含杭州天气信息 |
| 无 `Invalid tool parameters` | 日志中不出现该字样 |
| 无 400 `insufficient tool messages` | 日志中不出现该字样 |

## 已知行为

- DeepSeek V4-flash 在 thinking 模式下会返回 `reasoning_content`，adapter 会将其转为 `thinking` 块，属正常行为
- WebFetch 内部调用"快速模型"时使用 `OPENAI_DEFAULT_FAST_MODEL`，未设则自动回退到 `OPENAI_DEFAULT_MODEL`；Anthropic 协议第三方 Base URL 时回退到 `ANTHROPIC_DEFAULT_SONNET_MODEL`
