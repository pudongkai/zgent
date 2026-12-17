const ERROR_TYPE_BY_STATUS: Record<number, string> = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  403: 'permission_error',
  404: 'not_found_error',
  413: 'request_too_large',
  422: 'invalid_request_error',
  429: 'rate_limit_error',
  529: 'overloaded_error',
}

/** Headers the SDK and withRetry read to decide when to retry. */
const FORWARDED_HEADERS = ['retry-after', 'retry-after-ms', 'x-should-retry']

const CONTEXT_OVERFLOW_PATTERN =
  /context length|context window|maximum context|max_model_len|too many tokens|prompt is too long|input is too long|exceeds the (?:model's )?(?:maximum )?context/i

/** Each extractor returns [actualTokens, limitTokens] for a known server wording. */
const TOKEN_COUNT_EXTRACTORS: Array<(m: string) => [string, string] | null> = [
  // OpenAI / vLLM: "maximum context length is 8192 tokens. However, you requested 9000 tokens"
  m => {
    const r = m.match(
      /maximum context length is (\d+) tokens[\s\S]*?(?:requested|has|resulted in|contains(?: at least)?)\s+(\d+)/i,
    )
    return r ? [r[2]!, r[1]!] : null
  },
  // SGLang: "The input (9000 tokens) is longer than the model's context length (8192 tokens)"
  m => {
    const r = m.match(/\((\d+) tokens\)[^(]*context length \((\d+) tokens\)/i)
    return r ? [r[1]!, r[2]!] : null
  },
  m => {
    const r = m.match(/(\d+)\s*tokens?\s*>\s*(\d+)/i)
    return r ? [r[1]!, r[2]!] : null
  },
]

type OutputOverflowCounts = { input: number; output: number; limit: number }

/** Wordings that report the input and the requested completion separately. */
const OUTPUT_OVERFLOW_EXTRACTORS: Array<(m: string) => OutputOverflowCounts | null> = [
  // OpenAI / older vLLM: "maximum context length is 4096 tokens. However, you
  // requested 5000 tokens (4000 in the messages, 1000 in the completion)"
  m => {
    const r = m.match(
      /maximum context length is (\d+) tokens[\s\S]*?\((\d+) in the messages, (\d+) in the completion\)/i,
    )
    return r ? { limit: Number(r[1]), input: Number(r[2]), output: Number(r[3]) } : null
  },
  // Newer vLLM: "'max_tokens' or 'max_completion_tokens' is too large: 32000.
  // This model's maximum context length is 32768 tokens and your request has
  // 8000 input tokens"
  m => {
    const r = m.match(
      /max_tokens'?[^:]*is too large:\s*(\d+)[\s\S]*?maximum context length is (\d+) tokens[\s\S]*?has (\d+) input tokens/i,
    )
    return r ? { output: Number(r[1]), limit: Number(r[2]), input: Number(r[3]) } : null
  },
  // vLLM when max_tokens alone exceeds the window: "max_tokens=32000 cannot be
  // greater than max_model_len=8192". The input size is not reported; 0 lets
  // withRetry retry just under the window, and vLLM trims max_tokens further
  // itself when the input needs the room.
  m => {
    const r = m.match(/max_tokens=(\d+) cannot be greater than max_model_len=(\d+)/i)
    return r ? { output: Number(r[1]), limit: Number(r[2]), input: 0 } : null
  },
]

/**
 * Anthropic wording for "the prompt fits but max_tokens does not", which
 * withRetry answers by retrying with a smaller max_tokens instead of
 * compacting the conversation.
 */
function rewriteOutputOverflow(message: string): string | null {
  for (const extract of OUTPUT_OVERFLOW_EXTRACTORS) {
    const counts = extract(message)
    if (counts && counts.input < counts.limit) {
      return `input length and \`max_tokens\` exceed context limit: ${counts.input} + ${counts.output} > ${counts.limit} (${message})`
    }
  }
  return null
}

export function errorTypeForStatus(status: number | undefined): string {
  if (status === undefined) return 'api_error'
  return ERROR_TYPE_BY_STATUS[status] ?? 'api_error'
}

function extractMessage(rawText: string): string {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>
    const err = parsed.error
    if (err && typeof err === 'object') {
      const msg = (err as Record<string, unknown>).message
      if (typeof msg === 'string' && msg) return msg
    }
    if (typeof err === 'string' && err) return err
    if (typeof parsed.message === 'string' && parsed.message) return parsed.message
    if (typeof parsed.detail === 'string' && parsed.detail) return parsed.detail
  } catch {
    // not JSON; fall through to the raw text
  }
  return rawText || 'unknown error'
}

/**
 * Rewrites context-overflow errors into the Anthropic wording so Zgent
 * Code's overflow handling recognises them: max_tokens overflows retry with
 * a smaller budget, prompt-too-long ones trigger reactive compact.
 */
export function rewriteContextOverflow(message: string): string | null {
  if (!CONTEXT_OVERFLOW_PATTERN.test(message)) return null
  const outputOverflow = rewriteOutputOverflow(message)
  if (outputOverflow) return outputOverflow
  for (const extract of TOKEN_COUNT_EXTRACTORS) {
    const counts = extract(message)
    if (counts) {
      return `prompt is too long: ${counts[0]} tokens > ${counts[1]} maximum (${message})`
    }
  }
  return `prompt is too long (${message})`
}

export function buildAnthropicErrorBody(
  status: number | undefined,
  rawText: string,
): { type: 'error'; error: { type: string; message: string } } {
  const message = extractMessage(rawText)
  const overflow = rewriteContextOverflow(message)
  if (overflow) {
    return {
      type: 'error',
      error: { type: 'invalid_request_error', message: overflow },
    }
  }
  return {
    type: 'error',
    error: {
      type: errorTypeForStatus(status),
      message: `OpenAI-compatible API error${status ? ` (${status})` : ''}: ${message}`,
    },
  }
}

export function buildAnthropicErrorResponse(
  status: number,
  rawText: string,
  upstreamHeaders?: Headers,
): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  for (const name of FORWARDED_HEADERS) {
    const value = upstreamHeaders?.get(name)
    if (value) headers.set(name, value)
  }
  const requestId = upstreamHeaders?.get('x-request-id')
  if (requestId) headers.set('request-id', requestId)
  const body = buildAnthropicErrorBody(status, rawText)
  // A context overflow is a client error even when a gateway wraps it in a
  // 5xx; keeping 5xx would make the SDK retry a request that cannot succeed.
  const finalStatus =
    body.error.type === 'invalid_request_error' && status >= 500 ? 400 : status
  return new Response(JSON.stringify(body), { status: finalStatus, headers })
}
