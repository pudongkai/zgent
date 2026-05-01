import { describe, expect, test } from 'bun:test'
import { anthropicToOpenAIRequest } from './openai-compatible-fetch-adapter.js'

// Helper: call the exported function with a minimal body
function convert(body: Record<string, unknown>) {
  return anthropicToOpenAIRequest(body) as {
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

  test('default temperature is 0.2', () => {
    const r = convert({ model: 'm', messages: [] })
    expect(r.temperature).toBe(0.2)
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
    const r = convert({ model: 'm', messages: [], tools, tool_choice: 'auto' })
    expect(r.tool_choice).toBe('auto')
  })

  test('tool_choice any → required', () => {
    const r = convert({ model: 'm', messages: [], tools, tool_choice: 'any' })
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
