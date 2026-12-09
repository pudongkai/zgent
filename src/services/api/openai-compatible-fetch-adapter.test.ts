import { afterEach, describe, expect, test } from 'bun:test'
import { parsePromptTooLongTokenCounts } from './errors.js'
import {
  anthropicToOpenAIRequest,
  createAnthropicStreamFromOpenAI,
  createOpenAICompatibleFetch,
  openAICompletionToAnthropicMessage,
} from './openai-compatible-fetch-adapter.js'
import { rewriteContextOverflow } from './openai-compatible/errors.js'

// Helper: call the exported function with a minimal body. Most cases build
// partial conversations, so the placeholder user turn that the converter puts
// in front of a non-user opening message is removed here; it has its own test.
function convert(body: Record<string, unknown>) {
  const r = anthropicToOpenAIRequest(body) as { messages: Array<Record<string, unknown>> }
  const first = r.messages.find(m => m.role !== 'system')
  if (first?.content === '(conversation start)') {
    r.messages = r.messages.filter(m => m !== first)
  }
  return r as {
    model: string
    messages: Array<Record<string, unknown>>
    tools?: unknown[]
    tool_choice?: unknown
    temperature?: number
    max_tokens?: unknown
  }
}

// ─── Request conversion ────────────────────────────────────────────────────

describe('anthropicToOpenAIRequest – basic', () => {
  test('simple text message', () => {
    const r = convert({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
    })
    expect(r.model).toBe('test-model')
    expect(r.messages).toEqual([{ role: 'user', content: 'hello' }])
  })

  test('system string → system message prepended', () => {
    const r = convert({
      model: 'm',
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'hi' }],
    })
    expect(r.messages[0]).toEqual({ role: 'system', content: 'You are helpful.' })
    expect(r.messages[1].role).toBe('user')
  })

  test('system array (with cache_control) → flattened string', () => {
    const r = convert({
      model: 'm',
      system: [
        { type: 'text', text: 'Part A', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'Part B' },
      ],
      messages: [],
    })
    expect(r.messages[0]).toEqual({ role: 'system', content: 'Part A\nPart B' })
  })

  test('temperature and max_tokens passed through', () => {
    const r = convert({ model: 'm', messages: [], temperature: 0.7, max_tokens: 1000 })
    expect(r.temperature).toBe(0.7)
    expect(r.max_tokens).toBe(1000)
  })

  test('temperature is left to the server when absent', () => {
    const r = convert({ model: 'm', messages: [] })
    expect('temperature' in r).toBe(false)
  })
})

// ─── Tool conversion ───────────────────────────────────────────────────────

describe('anthropicToOpenAIRequest – tools', () => {
  const tools = [
    { name: 'get_weather', description: 'Get weather', input_schema: { type: 'object', properties: { city: { type: 'string' } } } },
  ]

  test('tools converted to OpenAI function format', () => {
    const r = convert({ model: 'm', messages: [], tools })
    expect(r.tools).toHaveLength(1)
    expect((r.tools![0] as Record<string, unknown>).type).toBe('function')
    expect(((r.tools![0] as Record<string, unknown>).function as Record<string, unknown>).name).toBe('get_weather')
  })

  test('no tools → tools field absent', () => {
    const r = convert({ model: 'm', messages: [] })
    expect(r.tools).toBeUndefined()
    expect(r.tool_choice).toBeUndefined()
  })

  test('tool_choice auto', () => {
    const r = convert({ model: 'm', messages: [], tools, tool_choice: { type: 'auto' } })
    expect(r.tool_choice).toBe('auto')
  })

  test('tool_choice any → required', () => {
    const r = convert({ model: 'm', messages: [], tools, tool_choice: { type: 'any' } })
    expect(r.tool_choice).toBe('required')
  })

  test('tool_choice specific tool → function format', () => {
    const r = convert({ model: 'm', messages: [], tools, tool_choice: { type: 'tool', name: 'get_weather' } })
    expect(r.tool_choice).toEqual({ type: 'function', function: { name: 'get_weather' } })
  })

  test('default tool_choice is auto when tools present', () => {
    const r = convert({ model: 'm', messages: [], tools })
    expect(r.tool_choice).toBe('auto')
  })
})

// ─── Assistant message with tool_use ──────────────────────────────────────

describe('anthropicToOpenAIRequest – assistant tool_use blocks', () => {
  test('tool_use block → tool_calls', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: '杭州' } },
          ],
        },
      ],
    })
    const msg = r.messages[0]
    expect(msg.role).toBe('assistant')
    expect(msg.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ city: '杭州' }) } },
    ])
  })

  test('multiple tool_use blocks → multiple tool_calls', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_1', name: 'tool_a', input: { a: 1 } },
            { type: 'tool_use', id: 'call_2', name: 'tool_b', input: { b: 2 } },
          ],
        },
      ],
    })
    expect(r.messages[0].tool_calls).toHaveLength(2)
  })

  test('null input → empty object arguments', () => {
    const r = convert({
      model: 'm',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'fn', input: null }] },
      ],
    })
    const call = (r.messages[0].tool_calls as Record<string, unknown>[])[0]
    expect((call.function as Record<string, unknown>).arguments).toBe('{}')
  })

  test('tool_use with text → content + tool_calls', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Let me check.' },
            { type: 'tool_use', id: 'c1', name: 'fn', input: {} },
          ],
        },
      ],
    })
    const msg = r.messages[0]
    expect(msg.content).toBe('Let me check.')
    expect(msg.tool_calls).toHaveLength(1)
  })
})

// ─── Tool result ───────────────────────────────────────────────────────────

describe('anthropicToOpenAIRequest – tool_result blocks', () => {
  test('tool_result → role:tool with matching tool_call_id', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'call_1', content: '晴，25°C' },
          ],
        },
      ],
    })
    expect(r.messages[0]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '晴，25°C' })
  })

  test('tool_result array content → joined text', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: 'line1' }, { type: 'text', text: 'line2' }] },
          ],
        },
      ],
    })
    expect((r.messages[0] as Record<string, unknown>).content).toBe('line1\nline2')
  })

  test('user text + tool_result → tool message then user message', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Here is the result:' },
            { type: 'tool_result', tool_use_id: 'c1', content: 'ok' },
          ],
        },
      ],
    })
    expect(r.messages).toHaveLength(2)
    expect(r.messages[0].role).toBe('tool')
    expect(r.messages[1].role).toBe('user')
  })

  test('tool_result only → only tool message, no empty user message', () => {
    const r = convert({
      model: 'm',
      messages: [
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }] },
      ],
    })
    expect(r.messages).toHaveLength(1)
    expect(r.messages[0].role).toBe('tool')
  })
})

// ─── Thinking blocks ───────────────────────────────────────────────────────

describe('anthropicToOpenAIRequest – thinking blocks', () => {
  test('thinking block → reasoning_content', () => {
    const r = convert({
      model: 'm',
      messages: [
        { role: 'assistant', content: [{ type: 'thinking', thinking: '分析天气...', signature: 'sig' }] },
      ],
    })
    expect(r.messages[0].reasoning_content).toBe('分析天气...')
    expect(r.messages[0].tool_calls).toBeUndefined()
  })

  test('thinking + tool_use in same message → reasoning_content + tool_calls', () => {
    const r = convert({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '需要查天气', signature: 'sig' },
            { type: 'tool_use', id: 'c1', name: 'get_weather', input: { city: '杭州' } },
          ],
        },
      ],
    })
    const msg = r.messages[0]
    expect(msg.reasoning_content).toBe('需要查天气')
    expect(msg.tool_calls).toHaveLength(1)
  })

  test('consecutive assistant messages (thinking then tool_use) are merged', () => {
    // This replicates per-block-stop yielding: Claude Code yields one
    // AssistantMessage per content_block_stop, so thinking and tool_use
    // become two consecutive assistant entries in the history.
    const r = convert({
      model: 'm',
      messages: [
        { role: 'assistant', content: [{ type: 'thinking', thinking: '思考中', signature: 's' }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'fn', input: {} }] },
      ],
    })
    // Must be merged into one assistant message
    expect(r.messages).toHaveLength(1)
    expect(r.messages[0].reasoning_content).toBe('思考中')
    expect(r.messages[0].tool_calls).toHaveLength(1)
  })

  test('consecutive assistant messages merge tool_calls arrays', () => {
    const r = convert({
      model: 'm',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'fn1', input: {} }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c2', name: 'fn2', input: {} }] },
      ],
    })
    expect(r.messages).toHaveLength(1)
    expect(r.messages[0].tool_calls).toHaveLength(2)
  })

  test('thinking + tool_use + tool_result full round-trip shape', () => {
    const r = convert({
      model: 'm',
      messages: [
        // Turn 1: thinking block (separate message due to per-block-stop)
        { role: 'assistant', content: [{ type: 'thinking', thinking: '思考', signature: 's' }] },
        // Turn 1: tool_use block (separate message)
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'get_weather', input: { city: '杭州' } }] },
        // Turn 2: tool result
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '晴，25°C' }] },
      ],
    })
    expect(r.messages).toHaveLength(2)
    expect(r.messages[0].role).toBe('assistant')
    expect(r.messages[0].reasoning_content).toBe('思考')
    expect(r.messages[0].tool_calls).toHaveLength(1)
    expect(r.messages[1].role).toBe('tool')
    expect(r.messages[1].tool_call_id).toBe('c1')
  })
})

// ─── Fixes from the protocol review ────────────────────────────────────────

const PNG = { type: 'base64', media_type: 'image/png', data: 'AAAA' }

function sseStream(text: string, error?: Error): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(text))
      if (error) setTimeout(() => c.error(error), 0)
      else c.close()
    },
  })
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null, id = 'chatcmpl-1') =>
  `data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

type Ev = Record<string, unknown> & { type: string }

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<{ events: Ev[]; error?: unknown }> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let error: unknown
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
  } catch (e) {
    error = e
  }
  const events = text
    .split('\n')
    .filter(l => l.startsWith('data: '))
    .map(l => JSON.parse(l.slice(6)) as Ev)
  return { events, error }
}

function expectPairedBlocks(events: Ev[]) {
  const started = events.filter(e => e.type === 'content_block_start').map(e => e.index)
  const stopped = events.filter(e => e.type === 'content_block_stop').map(e => e.index)
  expect(new Set(started).size).toBe(started.length)
  expect([...stopped].sort()).toEqual([...started].sort())
  expect(started).toEqual(started.map((_, i) => i))
  for (const e of events.filter(e => e.type === 'content_block_delta')) {
    expect(started).toContain(e.index)
  }
}

describe('review fix 1 – truncated or failed streams are not completed', () => {
  test('network error mid-stream errors the stream without message_stop', async () => {
    const { events, error } = await readEvents(
      createAnthropicStreamFromOpenAI(sseStream(chunk({ content: 'half' }), new Error('ECONNRESET')), 'm'),
    )
    expect(String(error)).toContain('ECONNRESET')
    expect(events.some(e => e.type === 'message_stop')).toBe(false)
  })

  test('stream ending without finish_reason or [DONE] is an error', async () => {
    const { events, error } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(chunk({ content: 'half' })), 'm'))
    expect(error).toBeDefined()
    expect(events.some(e => e.type === 'message_stop')).toBe(false)
  })

  test('[DONE] without finish_reason still completes', async () => {
    const { events, error } = await readEvents(
      createAnthropicStreamFromOpenAI(sseStream(chunk({ content: 'a' }) + 'data: [DONE]\n\n'), 'm'),
    )
    expect(error).toBeUndefined()
    expect(events.at(-1)?.type).toBe('message_stop')
  })

  test('abort surfaces AbortError and no closing events', async () => {
    const ac = new AbortController()
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(chunk({ content: 'a' })))
        setTimeout(() => {
          ac.abort('user')
          c.error(new Error('socket closed'))
        }, 0)
      },
    })
    const { events, error } = await readEvents(createAnthropicStreamFromOpenAI(upstream, 'm', ac.signal))
    expect((error as Error).name).toBe('AbortError')
    expect(events.some(e => e.type === 'message_stop')).toBe(false)
  })

  test('in-stream error object becomes an Anthropic error event', async () => {
    const text = chunk({ content: 'a' }) + `data: ${JSON.stringify({ error: { message: 'overloaded', code: 503 } })}\n\n`
    const raw = await new Response(createAnthropicStreamFromOpenAI(sseStream(text), 'm')).text()
    expect(raw).toContain('event: error')
    expect(raw).toContain('overloaded')
    expect(raw).not.toContain('message_stop')
  })
})

describe('review fix 2 – non-streaming requests', () => {
  test('stream flag follows the Anthropic body', () => {
    const r = anthropicToOpenAIRequest({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })
    expect(r.stream).toBe(false)
    expect(r.stream_options).toBeUndefined()
    const s = anthropicToOpenAIRequest({ model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }] })
    expect(s.stream).toBe(true)
    expect(s.stream_options).toEqual({ include_usage: true })
  })

  test('chat.completion → Anthropic Message with thinking, text, tool_use, usage', () => {
    const msg = openAICompletionToAnthropicMessage(
      {
        id: 'cmpl-9',
        choices: [{
          finish_reason: 'stop',
          message: {
            content: 'calling',
            reasoning_content: 'think',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"a":1}' } }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } },
      },
      'm',
    )
    expect(msg.id).toBe('cmpl-9')
    expect((msg.content as Ev[]).map(b => b.type)).toEqual(['thinking', 'text', 'tool_use'])
    expect((msg.content as Ev[])[2]).toMatchObject({ id: 'call_1', name: 'Read', input: { a: 1 } })
    expect(msg.stop_reason).toBe('tool_use')
    expect(msg.usage).toMatchObject({ input_tokens: 6, cache_read_input_tokens: 4, output_tokens: 3 })
  })
})

describe('review fixes 2/3/7 – fetch wrapper', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })
  const adapter = () => createOpenAICompatibleFetch({ apiKey: 'k', baseUrl: 'https://x.test/v1' })
  const post = (url: string, body: unknown) =>
    adapter()(url, { method: 'POST', body: JSON.stringify(body) })

  test('non-streaming call returns Anthropic Message JSON', async () => {
    let sent: Record<string, unknown> = {}
    globalThis.fetch = (async (_u: unknown, init: RequestInit) => {
      sent = JSON.parse(String(init.body))
      return Response.json({ id: 'c', choices: [{ finish_reason: 'stop', message: { content: 'hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } })
    }) as typeof fetch
    const res = await post('https://api.anthropic.com/v1/messages', { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] })
    expect(sent.stream).toBe(false)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = (await res.json()) as Record<string, unknown>
    expect(body.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(body.usage).toMatchObject({ input_tokens: 3, output_tokens: 1 })
  })

  test('count_tokens is answered locally without calling the server', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('')
    }) as unknown as typeof fetch
    const res = await post('https://api.anthropic.com/v1/messages/count_tokens?beta=true', {
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(400) }, { type: 'image', source: PNG }] }],
    })
    expect(called).toBe(false)
    const body = (await res.json()) as { input_tokens: number }
    expect(body.input_tokens).toBeGreaterThan(100)
    expect(body.input_tokens).toBeLessThan(2000)
  })

  test('429 maps to rate_limit_error and keeps retry-after', async () => {
    globalThis.fetch = (async () =>
      new Response('{"error":{"message":"slow down"}}', { status: 429, headers: { 'retry-after': '7' } })) as unknown as typeof fetch
    const res = await post('https://api.anthropic.com/v1/messages', { model: 'm', stream: true, messages: [] })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('7')
    expect(((await res.json()) as { error: { type: string } }).error.type).toBe('rate_limit_error')
  })

  test('context overflow wrapped in 5xx is reported as a 400 prompt-too-long', async () => {
    globalThis.fetch = (async () =>
      new Response('{"error":{"message":"The input (9000 tokens) is longer than the model\'s context length (8192 tokens)."}}', { status: 500 })) as unknown as typeof fetch
    const res = await post('https://api.anthropic.com/v1/messages', { model: 'm', stream: true, messages: [] })
    expect(res.status).toBe(400)
    const msg = ((await res.json()) as { error: { message: string } }).error.message
    expect(parsePromptTooLongTokenCounts(msg)).toEqual({ actualTokens: 9000, limitTokens: 8192 })
  })
})

describe('review fix 7 – context overflow wording', () => {
  test.each([
    ["This model's maximum context length is 8192 tokens. However, you requested 9000 tokens", 9000, 8192],
    ["This model's maximum context length is 131072 tokens. However, your request has 140000 input tokens.", 140000, 131072],
  ])('%s', (input, actual, limit) => {
    const rewritten = rewriteContextOverflow(input)!
    expect(rewritten.toLowerCase()).toContain('prompt is too long')
    expect(parsePromptTooLongTokenCounts(rewritten)).toEqual({ actualTokens: actual, limitTokens: limit })
  })

  test('unrelated errors are not rewritten', () => {
    expect(rewriteContextOverflow('invalid api key')).toBeNull()
  })
})

describe('review fixes 4/5 – images, documents, tool errors', () => {
  test('base64 and url images become image_url parts', () => {
    const r = convert({
      model: 'm',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'see' },
          { type: 'image', source: PNG },
          { type: 'image', source: { type: 'url', url: 'https://x/a.png' } },
        ],
      }],
    })
    expect(r.messages[0].content).toEqual([
      { type: 'text', text: 'see' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'image_url', image_url: { url: 'https://x/a.png' } },
    ])
  })

  test('image-only user message is kept', () => {
    const r = anthropicToOpenAIRequest({ model: 'm', messages: [{ role: 'user', content: [{ type: 'image', source: PNG }] }] })
    const messages = r.messages as Ev[]
    expect(messages).toHaveLength(1)
    expect(messages[0].role).toBe('user')
  })

  test('tool_result images go to a user message right after the tool message', () => {
    const r = convert({
      model: 'm',
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'img' }, { type: 'image', source: PNG }] },
          { type: 'text', text: 'what is it?' },
        ] },
      ],
    })
    expect(r.messages.map(m => m.role)).toEqual(['assistant', 'tool', 'user'])
    const parts = r.messages[2].content as Ev[]
    expect(parts.map(p => p.type)).toEqual(['text', 'image_url', 'text'])
  })

  test('pdf document becomes a text note instead of vanishing', () => {
    const r = convert({
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'document', title: 'spec.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBE' } }] }],
    })
    expect(r.messages).toHaveLength(1)
    expect(JSON.stringify(r.messages[0].content)).toContain('spec.pdf')
  })

  test('conversation never opens with an assistant turn', () => {
    const r = anthropicToOpenAIRequest({
      model: 'm',
      system: 'sys',
      messages: [{ role: 'assistant', content: 'hello' }],
    })
    expect((r.messages as Ev[]).map(m => m.role)).toEqual(['system', 'user', 'assistant'])
  })

  test('is_error tool results are marked as failures', () => {
    const r = convert({
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content: 'boom' }] }],
    })
    expect(String(r.messages[0].content)).toMatch(/failed[\s\S]*boom/)
  })
})

describe('review fixes 6/12 – request parameters', () => {
  const tools = [{ name: 't', input_schema: { type: 'object' } }]
  test('tool_choice none and disable_parallel_tool_use', () => {
    const r = anthropicToOpenAIRequest({ model: 'm', messages: [], tools, tool_choice: { type: 'none' } })
    expect(r.tool_choice).toBe('none')
    const p = anthropicToOpenAIRequest({ model: 'm', messages: [], tools, tool_choice: { type: 'auto', disable_parallel_tool_use: true } })
    expect(p.parallel_tool_calls).toBe(false)
  })

  test('stop_sequences, top_p forwarded; Anthropic-only fields dropped', () => {
    const r = anthropicToOpenAIRequest({
      model: 'm', messages: [], stop_sequences: ['X'], top_p: 0.5,
      metadata: { user_id: 'u' }, thinking: { type: 'enabled', budget_tokens: 5 }, output_config: {},
    })
    expect(r.stop).toEqual(['X'])
    expect(r.top_p).toBe(0.5)
    for (const k of ['metadata', 'thinking', 'output_config', 'temperature', 'stop_sequences']) {
      expect(k in r).toBe(false)
    }
  })
})

describe('review fixes 8–11/13 – stream conversion edge cases', () => {
  test('reasoning after text opens a new block with its own index', async () => {
    const text = chunk({ content: 'hi' }) + chunk({ reasoning_content: 'r' }) + chunk({ content: 'x' }, 'stop')
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(text), 'm'))
    expectPairedBlocks(events)
    expect(events.filter(e => e.type === 'content_block_start')).toHaveLength(3)
  })

  test('tool call without name in first chunk waits for the name and id', async () => {
    const text =
      chunk({ tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] }) +
      chunk({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Read', arguments: ':1}' } }] }, 'tool_calls')
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(text), 'm'))
    expectPairedBlocks(events)
    const start = events.find(e => e.type === 'content_block_start')!
    expect(start.content_block).toMatchObject({ type: 'tool_use', id: 'call_1', name: 'Read' })
    const json = events
      .filter(e => e.type === 'content_block_delta')
      .map(e => (e.delta as { partial_json: string }).partial_json)
      .join('')
    expect(JSON.parse(json)).toEqual({ a: 1 })
  })

  test('interleaved parallel tool calls keep separate blocks', async () => {
    const text =
      chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'A', arguments: '{' } }] }) +
      chunk({ tool_calls: [{ index: 1, id: 'b', function: { name: 'B', arguments: '{' } }] }) +
      chunk({ tool_calls: [{ index: 0, function: { arguments: '}' } }, { index: 1, function: { arguments: '}' } }] }, 'stop')
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(text), 'm'))
    expectPairedBlocks(events)
    expect(events.find(e => e.type === 'message_delta')!.delta).toMatchObject({ stop_reason: 'tool_use' })
  })

  test('"data:" without a space and a final line without newline are parsed', async () => {
    const text = `data:${JSON.stringify({ choices: [{ delta: { content: 'a' } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'b' }, finish_reason: 'length' }] })}`
    const { events, error } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(text), 'm'))
    expect(error).toBeUndefined()
    const deltas = events.filter(e => e.type === 'content_block_delta').map(e => (e.delta as { text: string }).text)
    expect(deltas).toEqual(['a', 'b'])
    expect(events.find(e => e.type === 'message_delta')!.delta).toMatchObject({ stop_reason: 'max_tokens' })
  })

  test('UTF-8 character split across network chunks is decoded intact', async () => {
    const bytes = new TextEncoder().encode(chunk({ content: '中' }, 'stop'))
    const cut = bytes.indexOf(0xe4) + 1
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, cut))
        c.enqueue(bytes.slice(cut))
        c.close()
      },
    })
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(upstream, 'm'))
    expect(events.find(e => e.type === 'content_block_delta')!.delta).toMatchObject({ text: '中' })
  })

  test('content_filter maps to refusal', async () => {
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(chunk({ content: 'a' }, 'content_filter')), 'm'))
    expect(events.find(e => e.type === 'message_delta')!.delta).toMatchObject({ stop_reason: 'refusal' })
  })

  test('message id comes from the upstream chunk id', async () => {
    const { events } = await readEvents(createAnthropicStreamFromOpenAI(sseStream(chunk({ content: 'a' }, 'stop', 'cmpl-xyz')), 'm'))
    expect((events[0].message as { id: string }).id).toBe('cmpl-xyz')
  })
})
