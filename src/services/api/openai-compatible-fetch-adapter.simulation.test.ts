/**
 * Simulation tests for the OpenAI-compatible fetch adapter.
 *
 * These tests feed realistic DeepSeek streaming SSE chunks through
 * createAnthropicStreamFromOpenAI and verify the resulting Anthropic SSE events,
 * then test the full round-trip via createOpenAICompatibleFetch with a mocked fetch.
 */
import { describe, expect, test, mock, beforeEach, afterEach } from 'bun:test'
import {
  anthropicToOpenAIRequest,
  createAnthropicStreamFromOpenAI,
  createOpenAICompatibleFetch,
} from './openai-compatible-fetch-adapter.js'

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Build a ReadableStream from an array of SSE line-groups (each group = one data: chunk). */
function makeDeepSeekStream(chunks: Array<Record<string, unknown> | '[DONE]'>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const lines = chunks.map(c =>
    c === '[DONE]' ? 'data: [DONE]\n\n' : `data: ${JSON.stringify(c)}\n\n`,
  )
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line))
      }
      controller.close()
    },
  })
}

/** Collect and parse all Anthropic SSE events from a ReadableStream. */
async function collectAnthropicEvents(stream: ReadableStream<Uint8Array>): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  let buf = ''
  const events: Array<{ event: string; data: Record<string, unknown> }> = []

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
  }

  // Parse "event: X\ndata: {...}\n\n" blocks
  for (const block of buf.split('\n\n')) {
    const eventLine = block.match(/^event: (.+)$/m)
    const dataLine  = block.match(/^data: (.+)$/m)
    if (eventLine && dataLine) {
      events.push({ event: eventLine[1].trim(), data: JSON.parse(dataLine[1].trim()) })
    }
  }
  return events
}

// ─── DeepSeek SSE chunk builders ────────────────────────────────────────────

const chunkDelta = (delta: Record<string, unknown>, finishReason: string | null = null): Record<string, unknown> => ({
  id: 'chatcmpl-sim',
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta, finish_reason: finishReason }],
})

const chunkUsage = (promptTokens: number, completionTokens: number): Record<string, unknown> => ({
  id: 'chatcmpl-sim',
  choices: [{ index: 0, delta: {}, finish_reason: null }],
  usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
})

// ─── Response stream tests ───────────────────────────────────────────────────

describe('createAnthropicStreamFromOpenAI – plain text', () => {
  test('streams text content as text block', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ role: 'assistant', content: '' }),
      chunkDelta({ content: '杭州明天' }),
      chunkDelta({ content: '晴，25°C' }),
      chunkDelta({}, 'stop'),
      chunkUsage(20, 8),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'deepseek-v4-flash'))

    expect(events[0].event).toBe('message_start')
    const textStart = events.find(e => e.event === 'content_block_start')!
    expect((textStart.data as Record<string, unknown>).content_block).toMatchObject({ type: 'text' })

    const deltas = events.filter(e => e.event === 'content_block_delta')
    const text = deltas.map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).text).join('')
    expect(text).toBe('杭州明天晴，25°C')

    const msgDelta = events.find(e => e.event === 'message_delta')!
    expect((msgDelta.data as Record<string, unknown>).delta).toMatchObject({ stop_reason: 'end_turn' })
    const usage = (msgDelta.data as Record<string, unknown>).usage as Record<string, unknown>
    expect(usage.input_tokens).toBe(20)
    expect(usage.output_tokens).toBe(8)
  })
})

describe('createAnthropicStreamFromOpenAI – tool call (no thinking)', () => {
  test('tool call produces tool_use block with correct id/name/input', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ role: 'assistant', content: null }),
      chunkDelta({ tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'get_weather', arguments: '' } }] }),
      chunkDelta({ tool_calls: [{ index: 0, function: { arguments: '{"city"' } }] }),
      chunkDelta({ tool_calls: [{ index: 0, function: { arguments: ':"杭州"}' } }] }),
      chunkDelta({}, 'tool_calls'),
      chunkUsage(50, 20),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'deepseek-v4-flash'))

    const blockStart = events.find(e => e.event === 'content_block_start')!
    const block = (blockStart.data as Record<string, unknown>).content_block as Record<string, unknown>
    expect(block.type).toBe('tool_use')
    expect(block.id).toBe('call_abc')
    expect(block.name).toBe('get_weather')

    const argDeltas = events
      .filter(e => e.event === 'content_block_delta')
      .map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).partial_json)
      .join('')
    expect(JSON.parse(argDeltas)).toEqual({ city: '杭州' })

    const msgDelta = events.find(e => e.event === 'message_delta')!
    expect(((msgDelta.data as Record<string, unknown>).delta as Record<string, unknown>).stop_reason).toBe('tool_use')
  })
})

describe('createAnthropicStreamFromOpenAI – thinking + tool call', () => {
  test('reasoning_content → thinking block, then tool_use block', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ role: 'assistant', reasoning_content: '', content: null }),
      chunkDelta({ reasoning_content: '需要查询天气' }),
      chunkDelta({ reasoning_content: '，使用工具。' }),
      // thinking ends, tool call begins
      chunkDelta({ content: null, tool_calls: [{ index: 0, id: 'call_xyz', type: 'function', function: { name: 'get_weather', arguments: '' } }] }),
      chunkDelta({ tool_calls: [{ index: 0, function: { arguments: '{"city":"杭州"}' } }] }),
      chunkDelta({}, 'tool_calls'),
      chunkUsage(80, 30),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'deepseek-v4-flash'))

    const blockStarts = events.filter(e => e.event === 'content_block_start')
    const blockStops  = events.filter(e => e.event === 'content_block_stop')

    // First block: thinking
    const thinkingBlock = (blockStarts[0].data as Record<string, unknown>).content_block as Record<string, unknown>
    expect(thinkingBlock.type).toBe('thinking')

    // Second block: tool_use
    const toolBlock = (blockStarts[1].data as Record<string, unknown>).content_block as Record<string, unknown>
    expect(toolBlock.type).toBe('tool_use')
    expect(toolBlock.id).toBe('call_xyz')

    // Proper block ordering: thinking stop before tool_use start
    const thinkingStopIdx  = events.indexOf(blockStops[0])
    const toolStartIdx = events.indexOf(blockStarts[1])
    expect(thinkingStopIdx).toBeLessThan(toolStartIdx)

    // Thinking content accumulated
    const thinkingDeltas = events
      .filter(e => e.event === 'content_block_delta' &&
        ((e.data as Record<string, unknown>).delta as Record<string, unknown>).type === 'thinking_delta')
      .map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).thinking)
      .join('')
    expect(thinkingDeltas).toBe('需要查询天气，使用工具。')

    // Block indices must be sequential (0, 1) - no overlap
    expect((blockStarts[0].data as Record<string, unknown>).index).toBe(0)
    expect((blockStarts[1].data as Record<string, unknown>).index).toBe(1)
    expect((blockStops[0].data as Record<string, unknown>).index).toBe(0)
    expect((blockStops[1].data as Record<string, unknown>).index).toBe(1)
  })
})

describe('createAnthropicStreamFromOpenAI – thinking + text', () => {
  test('reasoning_content then text content → thinking block then text block', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ reasoning_content: '思考一下...' }),
      chunkDelta({ content: '明天杭州晴天' }),
      chunkDelta({}, 'stop'),
      chunkUsage(30, 10),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'deepseek-v4-flash'))

    const blockStarts = events.filter(e => e.event === 'content_block_start')
    expect((blockStarts[0].data as Record<string, unknown>).content_block).toMatchObject({ type: 'thinking' })
    expect((blockStarts[1].data as Record<string, unknown>).content_block).toMatchObject({ type: 'text' })

    // thinking stop before text start
    const blockStops = events.filter(e => e.event === 'content_block_stop')
    expect(events.indexOf(blockStops[0])).toBeLessThan(events.indexOf(blockStarts[1]))
  })
})

describe('createAnthropicStreamFromOpenAI – parallel tool calls', () => {
  test('two parallel tool calls get distinct blockIndex', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ tool_calls: [
        { index: 0, id: 'call_0', type: 'function', function: { name: 'fn_a', arguments: '' } },
        { index: 1, id: 'call_1', type: 'function', function: { name: 'fn_b', arguments: '' } },
      ]}),
      chunkDelta({ tool_calls: [{ index: 0, function: { arguments: '{}' } }] }),
      chunkDelta({ tool_calls: [{ index: 1, function: { arguments: '{}' } }] }),
      chunkDelta({}, 'tool_calls'),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'deepseek-v4-flash'))

    const blockStarts = events.filter(e => e.event === 'content_block_start')
    expect(blockStarts).toHaveLength(2)
    expect((blockStarts[0].data as Record<string, unknown>).index).toBe(0)
    expect((blockStarts[1].data as Record<string, unknown>).index).toBe(1)
    expect(((blockStarts[0].data as Record<string, unknown>).content_block as Record<string, unknown>).name).toBe('fn_a')
    expect(((blockStarts[1].data as Record<string, unknown>).content_block as Record<string, unknown>).name).toBe('fn_b')
  })
})

describe('createAnthropicStreamFromOpenAI – finish_reason mapping', () => {
  test('stop → end_turn', async () => {
    const stream = makeDeepSeekStream([chunkDelta({ content: 'hi' }, 'stop'), '[DONE]'])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'm'))
    const delta = events.find(e => e.event === 'message_delta')!
    expect(((delta.data as Record<string, unknown>).delta as Record<string, unknown>).stop_reason).toBe('end_turn')
  })

  test('tool_calls → tool_use', async () => {
    const stream = makeDeepSeekStream([
      chunkDelta({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'fn', arguments: '{}' } }] }, 'tool_calls'),
      '[DONE]',
    ])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'm'))
    const delta = events.find(e => e.event === 'message_delta')!
    expect(((delta.data as Record<string, unknown>).delta as Record<string, unknown>).stop_reason).toBe('tool_use')
  })

  test('length → max_tokens', async () => {
    const stream = makeDeepSeekStream([chunkDelta({ content: 'truncated' }, 'length'), '[DONE]'])
    const events = await collectAnthropicEvents(createAnthropicStreamFromOpenAI(stream, 'm'))
    const delta = events.find(e => e.event === 'message_delta')!
    expect(((delta.data as Record<string, unknown>).delta as Record<string, unknown>).stop_reason).toBe('max_tokens')
  })
})

// ─── Full round-trip tests ───────────────────────────────────────────────────

describe('createOpenAICompatibleFetch – full round-trip', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  // The adapter also probes GET /models, so pick the completion call by URL.
  function sentCompletionBody(): Record<string, unknown> {
    const calls = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls
    const call = calls.find(c => String(c[0]).endsWith('/chat/completions'))!
    return JSON.parse(call[1].body)
  }

  function mockFetch(deepSeekChunks: Array<Record<string, unknown> | '[DONE]'>) {
    globalThis.fetch = mock(async () =>
      new Response(makeDeepSeekStream(deepSeekChunks), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    ) as unknown as typeof globalThis.fetch
  }

  test('simple text: Anthropic request → OpenAI format sent → Anthropic SSE received', async () => {
    mockFetch([
      chunkDelta({ content: '你好' }),
      chunkDelta({}, 'stop'),
      chunkUsage(5, 2),
      '[DONE]',
    ])

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })
    const res = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        messages: [{ role: 'user', content: '你好' }],
        stream: true,
        max_tokens: 100,
      }),
    })

    expect(res.status).toBe(200)
    const events = await collectAnthropicEvents(res.body!)
    const text = events
      .filter(e => e.event === 'content_block_delta')
      .map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).text)
      .join('')
    expect(text).toBe('你好')

    // Verify what was sent to DeepSeek
    const sentBody = sentCompletionBody()
    expect(sentBody.model).toBe('deepseek-v4-flash')
    expect(sentBody.messages[0]).toEqual({ role: 'user', content: '你好' })
    expect(sentBody.stream).toBe(true)
  })

  test('tool call round-trip: request has tools, response has tool_use block', async () => {
    mockFetch([
      chunkDelta({ tool_calls: [{ index: 0, id: 'call_w', type: 'function', function: { name: 'get_weather', arguments: '{"city":"杭州"}' } }] }),
      chunkDelta({}, 'tool_calls'),
      chunkUsage(60, 25),
      '[DONE]',
    ])

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })
    const res = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        messages: [{ role: 'user', content: '杭州明天天气如何' }],
        tools: [{ name: 'get_weather', description: '查天气', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }],
        stream: true,
        max_tokens: 500,
      }),
    })

    const events = await collectAnthropicEvents(res.body!)
    const toolBlock = events.find(e => e.event === 'content_block_start' &&
      ((e.data as Record<string, unknown>).content_block as Record<string, unknown>).type === 'tool_use')!
    expect(toolBlock).toBeDefined()
    expect(((toolBlock.data as Record<string, unknown>).content_block as Record<string, unknown>).name).toBe('get_weather')

    // Verify sent body has tools in OpenAI format
    const sentBody = sentCompletionBody()
    expect(sentBody.tools[0].type).toBe('function')
    expect(sentBody.tools[0].function.name).toBe('get_weather')
    expect(sentBody.tool_choice).toBe('auto')
  })

  test('thinking + tool call round-trip: multi-turn with reasoning_content passed back', async () => {
    // Sequence mock: returns different responses for each call
    const responses = [
      // Turn 1: model thinks then calls tool
      [
        chunkDelta({ reasoning_content: '我需要查天气。' }),
        chunkDelta({ tool_calls: [{ index: 0, id: 'call_w', type: 'function', function: { name: 'get_weather', arguments: '{"city":"杭州"}' } }] }),
        chunkDelta({}, 'tool_calls'),
        chunkUsage(80, 30),
        '[DONE]' as const,
      ],
      // Turn 2: model answers with text
      [
        chunkDelta({ content: '明天杭州晴，25°C。' }),
        chunkDelta({}, 'stop'),
        chunkUsage(120, 15),
        '[DONE]' as const,
      ],
    ]
    const sentBodies: unknown[] = []
    let callIdx = 0
    globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(JSON.parse((init as RequestInit).body as string))
      return new Response(makeDeepSeekStream(responses[callIdx++]), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as unknown as typeof globalThis.fetch

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })

    // Turn 1
    const res1 = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        messages: [{ role: 'user', content: '杭州明天天气如何' }],
        tools: [{ name: 'get_weather', description: '查天气', input_schema: { type: 'object', properties: {} } }],
        stream: true,
        max_tokens: 500,
      }),
    })
    const events1 = await collectAnthropicEvents(res1.body!)

    // Verify thinking block emitted in turn 1
    const thinkingStart = events1.find(e => e.event === 'content_block_start' &&
      ((e.data as Record<string, unknown>).content_block as Record<string, unknown>).type === 'thinking')
    expect(thinkingStart).toBeDefined()

    const sentBody1 = sentBodies[0] as Record<string, unknown>
    expect((sentBody1.messages as unknown[])[0]).toMatchObject({ role: 'user' })

    // Turn 2: history contains per-block-stop split assistant messages + tool result
    const res2 = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        messages: [
          { role: 'user', content: '杭州明天天气如何' },
          // Two consecutive assistant messages from per-block-stop yielding:
          { role: 'assistant', content: [{ type: 'thinking', thinking: '我需要查天气。', signature: 'sig' }] },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'call_w', name: 'get_weather', input: { city: '杭州' } }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_w', content: '晴，25°C' }] },
        ],
        stream: true,
        max_tokens: 500,
      }),
    })

    const events2 = await collectAnthropicEvents(res2.body!)
    const text = events2
      .filter(e => e.event === 'content_block_delta')
      .map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).text)
      .join('')
    expect(text).toBe('明天杭州晴，25°C。')

    // Consecutive assistant messages must be merged before sending to DeepSeek
    const sentBody2 = sentBodies[1] as Record<string, unknown>
    const msgs = sentBody2.messages as Array<Record<string, unknown>>
    const assistantMsgs = msgs.filter(m => m.role === 'assistant')
    expect(assistantMsgs).toHaveLength(1)
    expect(assistantMsgs[0].reasoning_content).toBe('我需要查天气。')
    expect(assistantMsgs[0].tool_calls).toHaveLength(1)
    expect((assistantMsgs[0].tool_calls as Array<Record<string, unknown>>)[0].id).toBe('call_w')

    const toolMsg = msgs.find(m => m.role === 'tool')
    expect(toolMsg).toBeDefined()
    expect(toolMsg!.tool_call_id).toBe('call_w')
    expect(toolMsg!.content).toBe('晴，25°C')
  })

  test('tool validation error round-trip: merged assistant(thinking+tool_use) → tool(error) → correct retry', async () => {
    // Simulates what normalizeMessagesForAPI produces after a tool InputValidationError:
    // The per-block-stop thinking and tool_use AssistantMessages are already merged into
    // ONE assistant message with both thinking and tool_use content.
    // The second request must have: assistant(reasoning_content, tool_calls) → tool(error).
    const responses = [
      // Turn 1: thinking + tool call
      [
        chunkDelta({ reasoning_content: '需要调用工具查询天气。' }),
        chunkDelta({ tool_calls: [{ index: 0, id: 'call_bash', type: 'function', function: { name: 'Bash', arguments: '{"command":"curl wttr.in/hangzhou"}' } }] }),
        chunkDelta({}, 'tool_calls'),
        chunkUsage(100, 40),
        '[DONE]' as const,
      ],
      // Turn 2: text answer after tool error
      [
        chunkDelta({ content: '由于工具执行失败，我无法查询天气。' }),
        chunkDelta({}, 'stop'),
        chunkUsage(150, 20),
        '[DONE]' as const,
      ],
    ]
    const sentBodies: unknown[] = []
    let callIdx = 0
    globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(JSON.parse((init as RequestInit).body as string))
      return new Response(makeDeepSeekStream(responses[callIdx++]), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as unknown as typeof globalThis.fetch

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })

    // Turn 1
    const res1 = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-reasoner',
        messages: [{ role: 'user', content: '杭州明天天气如何' }],
        tools: [{ name: 'Bash', description: 'run bash', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
        stream: true,
        max_tokens: 500,
      }),
    })
    // consume turn 1 stream
    await collectAnthropicEvents(res1.body!)

    // Turn 2: simulate what normalizeMessagesForAPI produces after tool validation failure.
    // The two per-block-stop assistant messages are ALREADY MERGED into one by normalizeMessagesForAPI.
    // The tool_result has is_error:true (InputValidationError).
    const res2 = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-reasoner',
        messages: [
          { role: 'user', content: '杭州明天天气如何' },
          // Already merged by normalizeMessagesForAPI (thinking + tool_use in ONE message)
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: '需要调用工具查询天气。', signature: '' },
              { type: 'tool_use', id: 'call_bash', name: 'Bash', input: { command: 'curl wttr.in/hangzhou' } },
            ],
          },
          {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'call_bash', content: '<tool_use_error>InputValidationError: command not allowed</tool_use_error>', is_error: true },
            ],
          },
        ],
        stream: true,
        max_tokens: 500,
      }),
    })
    const events2 = await collectAnthropicEvents(res2.body!)
    const text2 = events2
      .filter(e => e.event === 'content_block_delta')
      .map(e => ((e.data as Record<string, unknown>).delta as Record<string, unknown>).text)
      .join('')
    expect(text2).toBe('由于工具执行失败，我无法查询天气。')

    // Verify the second request sent to DeepSeek has correct structure:
    // assistant must have tool_calls, AND a matching role:tool message must follow
    const sentBody2 = sentBodies[1] as Record<string, unknown>
    const msgs2 = sentBody2.messages as Array<Record<string, unknown>>

    // Exactly one assistant message
    const assistantMsgs = msgs2.filter(m => m.role === 'assistant')
    expect(assistantMsgs).toHaveLength(1)

    // Assistant has reasoning_content and tool_calls
    expect(assistantMsgs[0].reasoning_content).toBeTruthy()
    expect(Array.isArray(assistantMsgs[0].tool_calls)).toBe(true)
    const toolCalls = assistantMsgs[0].tool_calls as Array<Record<string, unknown>>
    expect(toolCalls).toHaveLength(1)
    expect(toolCalls[0].id).toBe('call_bash')

    // Exactly one tool message with matching id
    const toolMsgs = msgs2.filter(m => m.role === 'tool')
    expect(toolMsgs).toHaveLength(1)
    expect(toolMsgs[0].tool_call_id).toBe('call_bash')

    // assistant immediately followed by tool (no extra messages in between)
    const assistantIdx = msgs2.findIndex(m => m.role === 'assistant')
    expect(msgs2[assistantIdx + 1]?.role).toBe('tool')
  })

  test('non-messages URL passes through to original fetch', async () => {
    let passedThrough = false
    globalThis.fetch = mock(async (url: RequestInfo | URL) => {
      passedThrough = true
      expect(String(url)).toBe('https://other.api.com/v1/something')
      return new Response('ok')
    }) as unknown as typeof globalThis.fetch

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })
    await fetchFn('https://other.api.com/v1/something')
    expect(passedThrough).toBe(true)
  })

  test('DeepSeek API error (400) → invalid_request_error response', async () => {
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ error: { message: 'bad request', type: 'invalid_request_error' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof globalThis.fetch

    const fetchFn = createOpenAICompatibleFetch({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' })
    const res = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', messages: [], stream: true, max_tokens: 10 }),
    })

    expect(res.status).toBe(400)
    const body = await res.json() as Record<string, unknown>
    expect((body.error as Record<string, unknown>).type).toBe('invalid_request_error')
    expect(String((body.error as Record<string, unknown>).message)).toContain('400')
  })
})
