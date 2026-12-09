import { buildAnthropicErrorResponse } from './errors.js'
import {
  generateMessageId,
  generateToolUseId,
  mapFinishReason,
  mapUsage,
} from './shared.js'

type ContentBlock = Record<string, unknown>

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function messageToContent(message: Record<string, unknown>): ContentBlock[] {
  const content: ContentBlock[] = []
  const reasoning = message.reasoning_content
  if (typeof reasoning === 'string' && reasoning) {
    content.push({ type: 'thinking', thinking: reasoning, signature: '' })
  }
  if (typeof message.content === 'string' && message.content) {
    content.push({ type: 'text', text: message.content })
  }
  const toolCalls = (message.tool_calls ?? []) as Array<Record<string, unknown>>
  for (const tc of toolCalls) {
    const fn = (tc.function ?? {}) as Record<string, unknown>
    content.push({
      type: 'tool_use',
      id: typeof tc.id === 'string' && tc.id ? tc.id : generateToolUseId(),
      name: String(fn.name ?? ''),
      input: parseToolArguments(fn.arguments),
    })
  }
  return content
}

/** Converts a non-streaming chat.completion body into an Anthropic Message. */
export function openAICompletionToAnthropicMessage(
  completion: Record<string, unknown>,
  model: string,
): Record<string, unknown> {
  const choice = (completion.choices as Array<Record<string, unknown>> | undefined)?.[0]
  const message = (choice?.message ?? {}) as Record<string, unknown>
  const content = messageToContent(message)
  const hasToolCalls = content.some(b => b.type === 'tool_use')
  return {
    id: typeof completion.id === 'string' && completion.id ? completion.id : generateMessageId(),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: mapFinishReason(choice?.finish_reason as string | null, hasToolCalls),
    stop_sequence: null,
    usage: mapUsage(completion.usage) ?? {
      input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: 0,
    },
  }
}

export async function convertNonStreamingResponse(
  response: Response,
  model: string,
): Promise<Response> {
  const raw = await response.text()
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return buildAnthropicErrorResponse(502, `invalid JSON response: ${raw.slice(0, 500)}`)
  }
  if (parsed.error || !Array.isArray(parsed.choices)) {
    return buildAnthropicErrorResponse(502, raw, response.headers)
  }
  return new Response(JSON.stringify(openAICompletionToAnthropicMessage(parsed, model)), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}
