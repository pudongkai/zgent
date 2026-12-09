import { buildAnthropicErrorBody } from './errors.js'
import {
  type AnthropicUsage,
  formatSSE,
  generateMessageId,
  generateToolUseId,
  mapFinishReason,
  mapUsage,
} from './shared.js'

type ToolCallState = {
  id: string
  name: string
  args: string
  blockIndex: number | null
  closed: boolean
}

type Controller = ReadableStreamDefaultController<Uint8Array>

/** Raised when a stream ends without a finish_reason or [DONE]. */
export class OpenAIStreamTruncatedError extends Error {
  constructor() {
    super('OpenAI-compatible stream ended before the response was complete')
    this.name = 'OpenAIStreamTruncatedError'
  }
}

/** Raised when the server sends an error object inside the event stream. */
class InStreamError extends Error {
  constructor(readonly payload: Record<string, unknown>) {
    super('OpenAI-compatible stream reported an error')
  }
}

/**
 * Turns OpenAI chat.completion.chunk payloads into Anthropic stream events.
 * Every content block gets its own index from a single counter, and at most
 * one text or thinking block is open at a time; tool blocks are opened only
 * once their function name is known.
 */
class AnthropicEventWriter {
  private readonly encoder = new TextEncoder()
  private started = false
  private nextIndex = 0
  private textIndex: number | null = null
  private thinkingIndex: number | null = null
  private readonly tools = new Map<number, ToolCallState>()
  private finishReason: string | null = null
  private sawDone = false
  private usage: AnthropicUsage | null = null

  constructor(
    private readonly controller: Controller,
    private readonly model: string,
  ) {}

  private emit(event: string, data: Record<string, unknown>): void {
    this.controller.enqueue(this.encoder.encode(formatSSE(event, { type: event, ...data })))
  }

  private ensureStarted(chunkId?: unknown): void {
    if (this.started) return
    this.started = true
    this.emit('message_start', {
      message: {
        id: typeof chunkId === 'string' && chunkId ? chunkId : generateMessageId(),
        type: 'message',
        role: 'assistant',
        content: [],
        model: this.model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })
  }

  private openBlock(contentBlock: Record<string, unknown>): number {
    const index = this.nextIndex++
    this.emit('content_block_start', { index, content_block: contentBlock })
    return index
  }

  private closeBlock(index: number | null): null {
    if (index !== null) this.emit('content_block_stop', { index })
    return null
  }

  private closeTools(): void {
    for (const tc of this.tools.values()) {
      if (tc.closed) continue
      this.openToolBlock(tc)
      this.closeBlock(tc.blockIndex)
      tc.closed = true
    }
  }

  private closeAll(): void {
    this.thinkingIndex = this.closeBlock(this.thinkingIndex)
    this.textIndex = this.closeBlock(this.textIndex)
    this.closeTools()
  }

  handleChunk(chunk: Record<string, unknown>): void {
    if (chunk.error) throw new InStreamError(chunk)
    this.ensureStarted(chunk.id)
    // With stream_options.include_usage, usage arrives in a final chunk
    // whose choices array is empty, so read it before the choice check.
    const usage = mapUsage(chunk.usage)
    if (usage) this.usage = usage
    const choice = (chunk.choices as Array<Record<string, unknown>> | undefined)?.[0]
    if (!choice) return
    const delta = (choice.delta ?? {}) as Record<string, unknown>
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      this.thinkingDelta(delta.reasoning_content)
    }
    if (typeof delta.content === 'string' && delta.content) {
      this.textDelta(delta.content)
    }
    const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined
    if (toolCalls?.length) this.toolCallDeltas(toolCalls)
    if (typeof choice.finish_reason === 'string') {
      this.finishReason = choice.finish_reason
    }
  }

  markDone(): void {
    this.sawDone = true
  }

  private thinkingDelta(thinking: string): void {
    this.textIndex = this.closeBlock(this.textIndex)
    this.closeTools()
    if (this.thinkingIndex === null) {
      this.thinkingIndex = this.openBlock({ type: 'thinking', thinking: '' })
    }
    this.emit('content_block_delta', {
      index: this.thinkingIndex,
      delta: { type: 'thinking_delta', thinking },
    })
  }

  private textDelta(text: string): void {
    this.thinkingIndex = this.closeBlock(this.thinkingIndex)
    this.closeTools()
    if (this.textIndex === null) {
      this.textIndex = this.openBlock({ type: 'text', text: '' })
    }
    this.emit('content_block_delta', {
      index: this.textIndex,
      delta: { type: 'text_delta', text },
    })
  }

  private toolCallDeltas(toolCalls: Array<Record<string, unknown>>): void {
    this.thinkingIndex = this.closeBlock(this.thinkingIndex)
    this.textIndex = this.closeBlock(this.textIndex)
    for (const tc of toolCalls) {
      const key = typeof tc.index === 'number' ? tc.index : 0
      const fn = (tc.function ?? {}) as Record<string, unknown>
      let state = this.tools.get(key)
      if (!state) {
        state = { id: '', name: '', args: '', blockIndex: null, closed: false }
        this.tools.set(key, state)
      }
      if (state.closed) continue
      if (typeof tc.id === 'string' && tc.id && state.blockIndex === null) state.id = tc.id
      if (typeof fn.name === 'string' && fn.name) state.name = fn.name
      const args = typeof fn.arguments === 'string' ? fn.arguments : ''
      if (state.blockIndex === null) {
        state.args += args
        if (state.name) this.openToolBlock(state)
      } else if (args) {
        state.args += args
        this.emitToolArgs(state.blockIndex, args)
      }
    }
  }

  /** Opens a buffered tool call and flushes the arguments received so far. */
  private openToolBlock(state: ToolCallState): void {
    if (state.blockIndex !== null) return
    state.id ||= generateToolUseId()
    state.blockIndex = this.openBlock({
      type: 'tool_use',
      id: state.id,
      name: state.name,
      input: {},
    })
    if (state.args) this.emitToolArgs(state.blockIndex, state.args)
  }

  private emitToolArgs(index: number, partialJson: string): void {
    this.emit('content_block_delta', {
      index,
      delta: { type: 'input_json_delta', partial_json: partialJson },
    })
  }

  /** Emits the closing events; throws if the upstream stream was cut short. */
  finish(): void {
    if (this.finishReason === null && !this.sawDone) {
      throw new OpenAIStreamTruncatedError()
    }
    this.ensureStarted()
    const hasToolCalls = this.tools.size > 0
    this.closeAll()
    const usage = this.usage ?? {
      input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: 0,
    }
    this.emit('message_delta', {
      delta: {
        stop_reason: mapFinishReason(this.finishReason, hasToolCalls),
        stop_sequence: null,
      },
      usage,
    })
    this.emit('message_stop', {})
  }

  /** Reports an in-stream error the way the Anthropic API does. */
  emitError(payload: Record<string, unknown>): void {
    const body = buildAnthropicErrorBody(undefined, JSON.stringify(payload))
    this.controller.enqueue(this.encoder.encode(formatSSE('error', body)))
  }
}

function parseDataLine(line: string): Record<string, unknown> | 'done' | null {
  const trimmed = line.trim()
  // The space after "data:" is optional in the SSE format.
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (payload === '[DONE]') return 'done'
  try {
    const parsed = JSON.parse(payload)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function processLines(writer: AnthropicEventWriter, lines: string[]): void {
  for (const line of lines) {
    const parsed = parseDataLine(line)
    if (parsed === 'done') writer.markDone()
    else if (parsed) writer.handleChunk(parsed)
  }
}

async function pump(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  writer: AnthropicEventWriter,
): Promise<void> {
  // stream mode keeps multi-byte UTF-8 characters split across chunks intact
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    processLines(writer, lines)
  }
  buffer += decoder.decode()
  processLines(writer, [buffer])
  writer.finish()
}

export function createAnthropicStreamFromOpenAI(
  stream: ReadableStream<Uint8Array>,
  model: string,
  signal?: AbortSignal | null,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const writer = new AnthropicEventWriter(controller, model)
      try {
        await pump(reader, writer)
        controller.close()
      } catch (err) {
        reader.cancel().catch(() => {})
        failStream(controller, writer, err, signal)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

function failStream(
  controller: Controller,
  writer: AnthropicEventWriter,
  err: unknown,
  signal?: AbortSignal | null,
): void {
  try {
    if (signal?.aborted) {
      // Surface an AbortError like a native fetch stream so the SDK ends
      // quietly instead of reporting an API error. The abort reason may
      // be a plain string, so the error is rebuilt here.
      controller.error(new DOMException('The operation was aborted.', 'AbortError'))
    } else if (err instanceof InStreamError) {
      writer.emitError(err.payload)
      controller.close()
    } else {
      // No closing events: a cut-off response must not look complete.
      controller.error(err)
    }
  } catch {
    // The consumer already cancelled the stream; nothing left to report.
  }
}
