export type AnthropicStopReason =
  | 'end_turn'
  | 'tool_use'
  | 'max_tokens'
  | 'refusal'

export type AnthropicUsage = {
  input_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  output_tokens: number
}

export function formatSSE(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/**
 * Maps an OpenAI finish_reason to an Anthropic stop_reason. A response that
 * produced tool calls is reported as tool_use even when the server says
 * "stop", because zgent only runs tools on tool_use; a truncated
 * response stays max_tokens so the partial tool input is not executed.
 */
export function mapFinishReason(
  finishReason: string | null | undefined,
  hasToolCalls: boolean,
): AnthropicStopReason {
  if (finishReason === 'length') return 'max_tokens'
  if (finishReason === 'content_filter') return 'refusal'
  if (
    hasToolCalls ||
    finishReason === 'tool_calls' ||
    finishReason === 'function_call'
  ) {
    return 'tool_use'
  }
  return 'end_turn'
}

/**
 * Anthropic reports cache reads separately from input_tokens, so the
 * server-side prefix-cache hits are split out of prompt_tokens.
 */
export function mapUsage(usage: unknown): AnthropicUsage | null {
  if (!usage || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>
  const promptTokens = Number(u.prompt_tokens ?? 0)
  const details = u.prompt_tokens_details as Record<string, unknown> | undefined
  const cachedTokens = Number(details?.cached_tokens ?? 0)
  return {
    input_tokens: Math.max(0, promptTokens - cachedTokens),
    cache_read_input_tokens: cachedTokens,
    cache_creation_input_tokens: 0,
    output_tokens: Number(u.completion_tokens ?? 0),
  }
}

export function generateMessageId(): string {
  return `msg_openai_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

export function generateToolUseId(): string {
  return `toolu_openai_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Reasoning text from a message or stream delta. DeepSeek and older vLLM use
 * reasoning_content; newer vLLM and some gateways use reasoning.
 */
export function readReasoning(source: Record<string, unknown>): string {
  for (const key of ['reasoning_content', 'reasoning']) {
    const value = source[key]
    if (typeof value === 'string' && value) return value
  }
  return ''
}
