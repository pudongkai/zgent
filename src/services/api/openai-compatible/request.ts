type Block = Record<string, unknown> & { type: string }

type AnthropicMessage = {
  role: 'user' | 'assistant'
  content: string | Block[]
}

type AnthropicTool = {
  name: string
  description?: string
  input_schema?: Record<string, unknown>
}

type OpenAIMessage = Record<string, unknown>
type OpenAIPart = Record<string, unknown>

const BILLING_HEADER_PREFIX = 'x-anthropic-billing-header:'
const TOOL_ERROR_PREFIX = '[Tool execution failed]\n'
const EMPTY_FIRST_USER_TEXT = '(conversation start)'

function imageToPart(block: Block): OpenAIPart | null {
  const source = block.source as Record<string, unknown> | undefined
  if (source?.type === 'base64' && typeof source.data === 'string') {
    const mediaType = String(source.media_type ?? 'image/png')
    return {
      type: 'image_url',
      image_url: { url: `data:${mediaType};base64,${source.data}` },
    }
  }
  if (source?.type === 'url' && typeof source.url === 'string') {
    return { type: 'image_url', image_url: { url: source.url } }
  }
  return null
}

/**
 * Chat Completions has no document part. Plain-text documents are inlined;
 * binary ones (PDF) become a note so the model knows something was attached
 * instead of the turn silently disappearing.
 */
function documentToPart(block: Block): OpenAIPart {
  const source = block.source as Record<string, unknown> | undefined
  const title = typeof block.title === 'string' ? block.title : undefined
  if (source?.type === 'text' && typeof source.data === 'string') {
    const header = title ? `[Document: ${title}]\n` : ''
    return { type: 'text', text: `${header}${source.data}` }
  }
  const label = title ?? String(source?.media_type ?? 'document')
  return {
    type: 'text',
    text: `[Attached document "${label}" omitted: this model endpoint cannot read documents of this type]`,
  }
}

function blockToPart(block: Block): OpenAIPart | null {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: String(block.text ?? '') }
    case 'image':
      return (
        imageToPart(block) ?? {
          type: 'text',
          text: '[Attached image omitted: unsupported image source]',
        }
      )
    case 'document':
      return documentToPart(block)
    default:
      return null
  }
}

function hasContent(parts: OpenAIPart[]): boolean {
  return parts.some(p => p.type !== 'text' || String(p.text ?? '').length > 0)
}

function joinSystemPrompt(system: unknown): string {
  if (typeof system === 'string') return system.trim() ? system : ''
  if (!Array.isArray(system)) return ''
  return (
    system
      .map(part =>
        typeof part === 'object' && part !== null && 'text' in part
          ? String((part as { text?: string }).text ?? '')
          : '',
      )
      // The Anthropic billing header carries a per-conversation fingerprint and
      // build version. It means nothing to other providers, and since it sits at
      // the very start of the prompt it would break server-side prefix caching
      // across sessions, subagents and rebuilds.
      .filter(text => text && !text.startsWith(BILLING_HEADER_PREFIX))
      .join('\n')
  )
}

/**
 * Splits a tool_result into the text sent as the tool message and the images,
 * which tool messages cannot carry and are forwarded in a following user turn.
 */
function convertToolResult(block: Block): {
  message: OpenAIMessage
  images: OpenAIPart[]
} {
  const raw = block.content
  const blocks: Block[] =
    typeof raw === 'string'
      ? [{ type: 'text', text: raw }]
      : Array.isArray(raw)
        ? (raw as Block[])
        : []
  const texts: string[] = []
  const images: OpenAIPart[] = []
  for (const inner of blocks) {
    const part = blockToPart(inner)
    if (!part) continue
    if (part.type === 'image_url') images.push(part)
    else texts.push(String(part.text ?? ''))
  }
  if (images.length > 0) {
    texts.push(`[${images.length} image(s) attached in the next user message]`)
  }
  const text = texts.join('\n')
  return {
    message: {
      role: 'tool',
      tool_call_id: block.tool_use_id,
      content: block.is_error === true ? `${TOOL_ERROR_PREFIX}${text}` : text,
    },
    images,
  }
}

/**
 * Tool messages must directly follow the assistant tool_calls, so they are
 * emitted first; tool images and the user's own content share one user turn.
 */
function convertUserMessage(content: Block[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = []
  const userParts: OpenAIPart[] = []
  for (const block of content) {
    if (block.type !== 'tool_result') continue
    const { message, images } = convertToolResult(block)
    out.push(message)
    if (images.length > 0) {
      userParts.push({
        type: 'text',
        text: `Images returned by tool call ${String(block.tool_use_id)}:`,
      })
      userParts.push(...images)
    }
  }
  for (const block of content) {
    if (block.type === 'tool_result') continue
    const part = blockToPart(block)
    if (part) userParts.push(part)
  }
  if (hasContent(userParts)) out.push({ role: 'user', content: userParts })
  return out
}

/**
 * tool_use → tool_calls (dropping them causes "role 'tool' must follow
 * tool_calls"); thinking → reasoning_content, which reasoning models accept
 * back so multi-step tool use keeps its chain of thought.
 */
function convertAssistantMessage(content: Block[]): OpenAIMessage {
  const text = content
    .filter(b => b.type === 'text')
    .map(b => String(b.text ?? ''))
    .join('')
  const reasoning = content
    .filter(b => b.type === 'thinking')
    .map(b => String(b.thinking ?? ''))
    .join('\n')
  const toolCalls = content
    .filter(b => b.type === 'tool_use')
    .map(b => ({
      id: b.id,
      type: 'function',
      function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
    }))
  const msg: OpenAIMessage = { role: 'assistant', content: text || null }
  if (reasoning) msg.reasoning_content = reasoning
  if (toolCalls.length > 0) msg.tool_calls = toolCalls
  return msg
}

/**
 * Claude Code yields one assistant message per streamed content block, so
 * thinking and tool_use can arrive as adjacent assistant entries. OpenAI
 * rejects consecutive assistant messages, so they are folded into one.
 */
function mergeAdjacentAssistants(messages: OpenAIMessage[]): OpenAIMessage[] {
  const merged: OpenAIMessage[] = []
  for (const msg of messages) {
    const prev = merged.at(-1)
    if (msg.role !== 'assistant' || prev?.role !== 'assistant') {
      merged.push(msg)
      continue
    }
    if (msg.reasoning_content) {
      prev.reasoning_content = prev.reasoning_content
        ? `${prev.reasoning_content}\n${msg.reasoning_content}`
        : msg.reasoning_content
    }
    if (msg.tool_calls) {
      prev.tool_calls = [
        ...((prev.tool_calls as unknown[]) ?? []),
        ...(msg.tool_calls as unknown[]),
      ]
    }
    if (msg.content) {
      prev.content = prev.content ? `${prev.content}\n${msg.content}` : msg.content
    }
  }
  for (const msg of merged) {
    if (msg.role === 'assistant' && msg.content === null && !msg.tool_calls) {
      msg.content = ''
    }
  }
  return merged
}

function convertMessages(messages: AnthropicMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = []
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      out.push({ role: msg.role, content: msg.content })
    } else if (msg.role === 'user') {
      out.push(...convertUserMessage(msg.content))
    } else {
      out.push(convertAssistantMessage(msg.content))
    }
  }
  const merged = mergeAdjacentAssistants(out)
  // Chat templates require the conversation to open with a user turn.
  if (merged[0]?.role !== 'user') {
    merged.unshift({ role: 'user', content: EMPTY_FIRST_USER_TEXT })
  }
  return merged
}

function convertTools(tools: AnthropicTool[]): OpenAIMessage[] {
  return tools.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description ?? '',
      parameters: t.input_schema ?? { type: 'object', properties: {} },
    },
  }))
}

function convertToolChoice(choice: unknown): unknown {
  if (!choice || typeof choice !== 'object') return 'auto'
  const c = choice as Record<string, unknown>
  switch (c.type) {
    case 'any':
      return 'required'
    case 'none':
      return 'none'
    case 'tool':
      return { type: 'function', function: { name: String(c.name ?? '') } }
    default:
      return 'auto'
  }
}

function buildToolParams(body: Record<string, unknown>): Record<string, unknown> {
  const tools = (body.tools ?? []) as AnthropicTool[]
  if (tools.length === 0) return {}
  const choice = body.tool_choice as Record<string, unknown> | undefined
  return {
    tools: convertTools(tools),
    tool_choice: convertToolChoice(choice),
    ...(choice?.disable_parallel_tool_use === true && {
      parallel_tool_calls: false,
    }),
  }
}

/**
 * Only parameters with a Chat Completions equivalent are forwarded. Anthropic
 * specific fields (metadata, betas, thinking, output_config, cache_control)
 * are dropped so strict servers do not reject the request. Sampling params
 * are left unset when absent so the server default applies.
 */
function buildSamplingParams(body: Record<string, unknown>): Record<string, unknown> {
  const stop = body.stop_sequences
  return {
    ...(body.max_tokens !== undefined && { max_tokens: body.max_tokens }),
    ...(body.temperature !== undefined && { temperature: body.temperature }),
    ...(body.top_p !== undefined && { top_p: body.top_p }),
    ...(Array.isArray(stop) && stop.length > 0 && { stop }),
  }
}

function debugLog(label: string, messages: unknown[]): void {
  if (!process.env.DEBUG_OPENAI_ADAPTER) return
  const summary = (messages as OpenAIMessage[]).map(m => ({
    role: m.role,
    content: Array.isArray(m.content)
      ? (m.content as Block[]).map(b => b.type).join(',')
      : m.content === null
        ? 'null'
        : typeof m.content,
    reasoning_len:
      typeof m.reasoning_content === 'string' ? m.reasoning_content.length : 0,
    tool_call_ids: Array.isArray(m.tool_calls)
      ? (m.tool_calls as Array<{ id?: string }>).map(tc => tc.id)
      : undefined,
    tool_call_id: m.tool_call_id,
  }))
  process.stderr.write(`[${label}] ${JSON.stringify(summary)}\n`)
}

export function anthropicToOpenAIRequest(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const stream = body.stream === true
  const messages = (body.messages ?? []) as AnthropicMessage[]
  const system = joinSystemPrompt(body.system)
  const converted = convertMessages(messages)
  const outMessages = system
    ? [{ role: 'system', content: system }, ...converted]
    : converted
  debugLog('ADAPTER_OUT', outMessages)
  return {
    model: String(body.model ?? ''),
    messages: outMessages,
    stream,
    ...(stream && { stream_options: { include_usage: true } }),
    ...buildSamplingParams(body),
    ...buildToolParams(body),
  }
}
