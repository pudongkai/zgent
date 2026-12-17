import { afterEach, describe, expect, test } from 'bun:test'
import { getContextWindowForModel } from '../../utils/context.js'
import {
  capMaxTokens,
  createAnthropicStreamFromOpenAI,
  createOpenAICompatibleFetch,
  openAICompletionToAnthropicMessage,
} from './openai-compatible-fetch-adapter.js'
import { rewriteContextOverflow } from './openai-compatible/errors.js'
import {
  getServerContextLength,
  parseServerModels,
  resetServerModelsForTesting,
} from './openai-compatible/serverModels.js'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  resetServerModelsForTesting()
})

type Captured = { url: string; body?: Record<string, unknown> }

/** Mocks a server whose /models returns modelsBody and whose completions succeed. */
function mockServer(modelsBody: unknown, modelsStatus = 200): Captured[] {
  const calls: Captured[] = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/models')) {
      calls.push({ url })
      return new Response(JSON.stringify(modelsBody), { status: modelsStatus })
    }
    calls.push({ url, body: JSON.parse(String(init?.body)) })
    return new Response(
      JSON.stringify({
        id: 'c1',
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { status: 200 },
    )
  }) as typeof fetch
  return calls
}

function send(baseUrl: string, body: Record<string, unknown>): Promise<Response> {
  const adapter = createOpenAICompatibleFetch({ apiKey: 'k', baseUrl })
  return adapter('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...body }),
  })
}

const VLLM_MODELS = {
  object: 'list',
  data: [{ id: 'qwen3', object: 'model', owned_by: 'vllm', max_model_len: 32768 }],
}

describe('reasoning field', () => {
  test('non-streaming reads reasoning when reasoning_content is absent', () => {
    const msg = openAICompletionToAnthropicMessage(
      { choices: [{ message: { reasoning: 'think', content: 'a' }, finish_reason: 'stop' }] },
      'm',
    ) as { content: Array<Record<string, unknown>> }
    expect(msg.content[0]).toMatchObject({ type: 'thinking', thinking: 'think' })
  })

  test('streaming reads reasoning deltas', async () => {
    const sse = [
      { id: 'c', choices: [{ delta: { reasoning: 'th' } }] },
      { id: 'c', choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] },
    ]
      .map(c => `data: ${JSON.stringify(c)}\n\n`)
      .join('')
    const body = new Response(`${sse}data: [DONE]\n\n`).body!
    const text = await new Response(createAnthropicStreamFromOpenAI(body, 'm')).text()
    expect(text).toContain('"thinking_delta","thinking":"th"')
  })
})

describe('parseServerModels', () => {
  test('keeps models that report max_model_len', () => {
    expect(parseServerModels(VLLM_MODELS)?.contextLengths.get('qwen3')).toBe(32768)
  })

  test('returns null for servers without max_model_len', () => {
    expect(parseServerModels({ data: [{ id: 'deepseek-chat', owned_by: 'deepseek' }] })).toBeNull()
    expect(parseServerModels({ error: 'not found' })).toBeNull()
  })
})

describe('vLLM server probing', () => {
  test('context window comes from max_model_len', async () => {
    mockServer(VLLM_MODELS)
    await send('https://vllm-a.test/v1', { model: 'qwen3', max_tokens: 100 })
    expect(getServerContextLength('qwen3')).toBe(32768)
    expect(getContextWindowForModel('qwen3')).toBe(32768)
  })

  test('ZGENT_MAX_CONTEXT_TOKENS still wins over the server value', async () => {
    mockServer(VLLM_MODELS)
    await send('https://vllm-b.test/v1', { model: 'qwen3', max_tokens: 100 })
    process.env.ZGENT_MAX_CONTEXT_TOKENS = '16000'
    try {
      expect(getContextWindowForModel('qwen3')).toBe(16000)
    } finally {
      delete process.env.ZGENT_MAX_CONTEXT_TOKENS
    }
  })

  test('max_tokens is capped to fit the context length', async () => {
    const calls = mockServer(VLLM_MODELS)
    await send('https://vllm-c.test/v1', { model: 'qwen3', max_tokens: 32000 })
    const sent = calls.find(c => c.body)!.body!.max_tokens as number
    expect(sent).toBeLessThan(32768 - 1024)
    expect(sent).toBeGreaterThan(30000)
  })

  test('unserved model fails fast with the available names', async () => {
    const calls = mockServer(VLLM_MODELS)
    const res = await send('https://vllm-d.test/v1', { model: 'qwen-typo', max_tokens: 10 })
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: { message: string } }
    expect(body.error.message).toContain('available: qwen3')
    expect(calls.some(c => c.body)).toBe(false)
  })

  test('servers without max_model_len are left untouched', async () => {
    const calls = mockServer({ data: [{ id: 'deepseek-chat' }] })
    const res = await send('https://deepseek.test/v1', { model: 'other', max_tokens: 64000 })
    expect(res.status).toBe(200)
    expect(calls.find(c => c.body)!.body!.max_tokens).toBe(64000)
  })

  test('a failing /models probe does not block requests', async () => {
    const calls = mockServer({ error: 'nope' }, 404)
    const res = await send('https://glm.test/v1', { model: 'glm-4.5', max_tokens: 64000 })
    expect(res.status).toBe(200)
    expect(calls.find(c => c.body)!.body!.max_tokens).toBe(64000)
  })
})

describe('capMaxTokens', () => {
  test('caps to the floor when the input leaves too little room', () => {
    const body = { max_tokens: 8000 }
    capMaxTokens(body, { messages: [{ role: 'user', content: 'x'.repeat(4 * 31000) }] }, 32768)
    expect(body.max_tokens).toBe(1024)
  })

  test('leaves a small max_tokens untouched', () => {
    const body = { max_tokens: 500 }
    capMaxTokens(body, { messages: [{ role: 'user', content: 'x'.repeat(4 * 31000) }] }, 32768)
    expect(body.max_tokens).toBe(500)
  })
})

describe('max_tokens overflow errors', () => {
  test('newer vLLM wording → retryable max_tokens overflow', () => {
    const msg =
      "'max_tokens' or 'max_completion_tokens' is too large: 32000. This model's maximum context length is 32768 tokens and your request has 8000 input tokens (32000 > 32768 - 8000)."
    expect(rewriteContextOverflow(msg)).toStartWith(
      'input length and `max_tokens` exceed context limit: 8000 + 32000 > 32768',
    )
  })

  test('messages/completion split wording → retryable max_tokens overflow', () => {
    const msg =
      "This model's maximum context length is 4096 tokens. However, you requested 5000 tokens (4000 in the messages, 1000 in the completion)."
    expect(rewriteContextOverflow(msg)).toStartWith(
      'input length and `max_tokens` exceed context limit: 4000 + 1000 > 4096',
    )
  })

  test('vLLM max_tokens over max_model_len → retryable max_tokens overflow', () => {
    const msg =
      'max_tokens=32000 cannot be greater than max_model_len=8192. Please request fewer output tokens.'
    expect(rewriteContextOverflow(msg)).toStartWith(
      'input length and `max_tokens` exceed context limit: 0 + 32000 > 8192',
    )
  })

  test('vLLM "contains at least" wording → prompt-too-long with counts', () => {
    const msg =
      "This model's maximum context length is 8192 tokens. However, your prompt contains at least 8193 input tokens, which exceeds this limit even without any output tokens."
    expect(rewriteContextOverflow(msg)).toStartWith('prompt is too long: 8193 tokens > 8192 maximum')
  })

  test('input alone over the limit stays prompt-too-long', () => {
    const msg =
      "This model's maximum context length is 4096 tokens. However, you requested 6000 tokens (5000 in the messages, 1000 in the completion)."
    expect(rewriteContextOverflow(msg)).toStartWith('prompt is too long')
  })
})
