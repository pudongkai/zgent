type AnthropicTextBlock = {
  type: 'text'
  text: string
}

type AnthropicToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

type AnthropicToolResultBlock = {
  type: 'tool_result'
  tool_use_id: string
  content: string | AnthropicTextBlock[]
}

type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock

type AnthropicMessage = {
  role: 'user' | 'assistant'
  content: string | AnthropicContentBlock[]
}

type AnthropicTool = {
  name: string
  description?: string
  input_schema?: Record<string, unknown>
}

function formatSSE(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function readAnthropicBody(init?: RequestInit): Promise<Record<string, unknown>> {
  if (!init?.body) {
    return Promise.resolve({})
  }
  if (typeof init.body === 'string') {
    try {
      return Promise.resolve(JSON.parse(init.body) as Record<string, unknown>)
    } catch {
      return Promise.resolve({})
    }
  }
  return Promise.resolve({})
}

function anthropicContentToOpenAIInput(
  content: string | AnthropicContentBlock[],
): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }]
  }

  const out: Array<Record<string, unknown>> = []
  for (const block of content) {
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text })
    }
  }
  return out.length > 0 ? out : [{ type: 'text', text: '' }]
}

function anthropicToOpenAIRequest(body: Record<string, unknown>): Record<string, unknown> {
  const messages = (body.messages ?? []) as AnthropicMessage[]
  const tools = (body.tools ?? []) as AnthropicTool[]
  const system = body.system
  const model = String(body.model ?? '')

  const outMessages: Array<Record<string, unknown>> = []

  if (typeof system === 'string' && system.trim()) {
    outMessages.push({ role: 'system', content: system })
  } else if (Array.isArray(system) && system.length > 0) {
    const text = system
      .map(part =>
        typeof part === 'object' && part !== null && 'text' in part
          ? String((part as { text?: string }).text ?? '')
          : '',
      )
      .filter(Boolean)
      .join('\n')
    if (text) {
      outMessages.push({ role: 'system', content: text })
    }
  }

  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      outMessages.push({ role: msg.role, content: msg.content })
      continue
    }

    // Anthropic tool_result blocks → OpenAI tool messages (role: 'tool').
    // A user turn that contains ONLY tool_results should not emit an extra
    // user message — just emit one tool message per result.
    if (msg.role === 'user') {
      const toolResults = msg.content.filter(b => b.type === 'tool_result')
      const textBlocks = anthropicContentToOpenAIInput(msg.content)
      // Only push a user message when there is actual text content
      if (textBlocks.length > 0 && textBlocks.some(b => (b.text as string)?.length > 0)) {
        outMessages.push({ role: msg.role, content: textBlocks })
      }
      for (const block of toolResults) {
        const text =
          typeof block.content === 'string'
            ? block.content
            : (block.content as AnthropicTextBlock[])
                .filter(x => x.type === 'text')
                .map(x => x.text)
                .join('\n')
        outMessages.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: text,
        })
      }
      continue
    }

    const textBlocks = anthropicContentToOpenAIInput(msg.content)
    outMessages.push({ role: msg.role, content: textBlocks })
  }

  const openAITools =
    tools.length > 0
      ? tools.map(t => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description ?? '',
            parameters: t.input_schema ?? { type: 'object', properties: {} },
          },
        }))
      : undefined

  return {
    model,
    messages: outMessages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: body.temperature ?? 0.2,
    max_tokens: body.max_tokens,
    ...(openAITools ? { tools: openAITools, tool_choice: 'auto' } : {}),
  }
}

function createAnthropicStreamFromOpenAI(stream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const reader = stream.getReader()
      let buffer = ''
      let textBlockStarted = false
      let index = 0
      let outputTokens = 0
      let stopReason: 'end_turn' | 'tool_use' = 'end_turn'
      // Track each tool_call by its OpenAI index so parallel calls don't clobber each other
      const toolCallMap = new Map<number, { id: string; name: string; args: string; blockIndex: number }>()

      controller.enqueue(
        encoder.encode(
          formatSSE('message_start', {
            type: 'message_start',
            message: {
              id: `msg_openai_${Date.now()}`,
              type: 'message',
              role: 'assistant',
              content: [],
              model,
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 0, output_tokens: 0 },
            },
          }),
        ),
      )

      const closeTextIfOpen = () => {
        if (!textBlockStarted) return
        controller.enqueue(
          encoder.encode(
            formatSSE('content_block_stop', {
              type: 'content_block_stop',
              index,
            }),
          ),
        )
        index++
        textBlockStarted = false
      }

      const closeAllToolsIfOpen = () => {
        for (const [, tc] of toolCallMap) {
          controller.enqueue(
            encoder.encode(
              formatSSE('content_block_stop', {
                type: 'content_block_stop',
                index: tc.blockIndex,
              }),
            ),
          )
        }
        if (toolCallMap.size > 0) index += toolCallMap.size
        toolCallMap.clear()
      }

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break

          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''

          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data: ')) continue
            const payload = trimmed.slice(6).trim()
            if (payload === '[DONE]') continue

            let parsed: Record<string, unknown>
            try {
              parsed = JSON.parse(payload) as Record<string, unknown>
            } catch {
              continue
            }

            const choices = parsed.choices as Array<Record<string, unknown>> | undefined
            const choice = choices?.[0]
            if (!choice) continue

            const delta = (choice.delta ?? {}) as Record<string, unknown>
            const finishReason = choice.finish_reason as string | null | undefined
            if (finishReason === 'tool_calls') {
              stopReason = 'tool_use'
            }

            const textDelta = delta.content
            if (typeof textDelta === 'string' && textDelta.length > 0) {
              closeAllToolsIfOpen()
              if (!textBlockStarted) {
                controller.enqueue(
                  encoder.encode(
                    formatSSE('content_block_start', {
                      type: 'content_block_start',
                      index,
                      content_block: { type: 'text', text: '' },
                    }),
                  ),
                )
                textBlockStarted = true
              }
              controller.enqueue(
                encoder.encode(
                  formatSSE('content_block_delta', {
                    type: 'content_block_delta',
                    index,
                    delta: { type: 'text_delta', text: textDelta },
                  }),
                ),
              )
            }

            // Collect accurate token count from OpenAI usage field (last chunk)
            const usage = parsed.usage as Record<string, unknown> | undefined
            if (usage?.completion_tokens) {
              outputTokens = usage.completion_tokens as number
            }

            const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined
            if (toolCalls?.length) {
              closeTextIfOpen()
              for (const tc of toolCalls) {
                const tcIndex = (tc.index as number | undefined) ?? 0
                const fn = (tc.function ?? {}) as Record<string, unknown>
                const name = String(fn.name ?? '')
                const args = String(fn.arguments ?? '')

                if (!toolCallMap.has(tcIndex)) {
                  // First chunk for this tool_call: open a new block
                  const blockIndex = index++
                  const id = String(tc.id ?? `tool_${Date.now()}_${tcIndex}`)
                  toolCallMap.set(tcIndex, { id, name, args, blockIndex })
                  controller.enqueue(
                    encoder.encode(
                      formatSSE('content_block_start', {
                        type: 'content_block_start',
                        index: blockIndex,
                        content_block: {
                          type: 'tool_use',
                          id,
                          name,
                          input: {},
                        },
                      }),
                    ),
                  )
                } else {
                  toolCallMap.get(tcIndex)!.args += args
                }

                if (args) {
                  controller.enqueue(
                    encoder.encode(
                      formatSSE('content_block_delta', {
                        type: 'content_block_delta',
                        index: toolCallMap.get(tcIndex)!.blockIndex,
                        delta: {
                          type: 'input_json_delta',
                          partial_json: args,
                        },
                      }),
                    ),
                  )
                }
              }
              stopReason = 'tool_use'
            }
          }
        }
      } finally {
        closeTextIfOpen()
        closeAllToolsIfOpen()
        controller.enqueue(
          encoder.encode(
            formatSSE('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: stopReason, stop_sequence: null },
              usage: { output_tokens: outputTokens },
            }),
          ),
        )
        controller.enqueue(
          encoder.encode(
            formatSSE('message_stop', {
              type: 'message_stop',
            }),
          ),
        )
        controller.close()
      }
    },
  })
}

export function createOpenAICompatibleFetch(params: {
  apiKey: string
  baseUrl: string
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const base = params.baseUrl.replace(/\/$/, '')
  const endpoint = `${base}/chat/completions`

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/v1/messages')) {
      return globalThis.fetch(input, init)
    }

    const anthropicBody = await readAnthropicBody(init)
    const openAIBody = anthropicToOpenAIRequest(anthropicBody)
    const model = String(openAIBody.model ?? anthropicBody.model ?? 'unknown')

    const response = await globalThis.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(openAIBody),
    })

    if (!response.ok) {
      const errorText = await response.text()
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message: `OpenAI-compatible API error (${response.status}): ${errorText}`,
          },
        }),
        {
          status: response.status,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    }

    if (!response.body) {
      return new Response(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message: 'OpenAI-compatible API returned an empty response body',
          },
        }),
        {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    }

    return new Response(createAnthropicStreamFromOpenAI(response.body, model), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }
}
