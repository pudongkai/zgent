import { buildAnthropicErrorResponse } from './openai-compatible/errors.js'
import {
  convertNonStreamingResponse,
  openAICompletionToAnthropicMessage,
} from './openai-compatible/nonStream.js'
import { anthropicToOpenAIRequest } from './openai-compatible/request.js'
import {
  probeServerModels,
  type ServerModels,
} from './openai-compatible/serverModels.js'
import { createAnthropicStreamFromOpenAI } from './openai-compatible/stream.js'

export {
  anthropicToOpenAIRequest,
  createAnthropicStreamFromOpenAI,
  openAICompletionToAnthropicMessage,
}

const CHARS_PER_TOKEN = 4
/** Rough per-attachment cost; base64 length says little about image tokens. */
const ATTACHMENT_TOKENS = 1600
/** Headroom for the error of the local input estimate when capping max_tokens. */
const CONTEXT_SAFETY_MARGIN = 1024
/**
 * Floor for the cap. When even this does not fit, the input itself is too
 * long and the server's prompt-too-long error should surface, not a
 * max_tokens one.
 */
const MIN_CAPPED_MAX_TOKENS = 1024

function readAnthropicBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {}
  try {
    return JSON.parse(init.body) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * Local estimate for /v1/messages/count_tokens. Chat Completions servers have
 * no counting endpoint, and forwarding the request would run a full
 * completion just to throw the answer away.
 */
export function estimateInputTokens(body: Record<string, unknown>): number {
  let attachments = 0
  const text = JSON.stringify(
    { system: body.system, messages: body.messages, tools: body.tools },
    (_key, value) => {
      if (
        value &&
        typeof value === 'object' &&
        (value.type === 'image' || value.type === 'document') &&
        value.source
      ) {
        attachments++
        return undefined
      }
      return value
    },
  )
  return Math.ceil((text?.length ?? 0) / CHARS_PER_TOKEN) + attachments * ATTACHMENT_TOKENS
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url.split('?')[0] ?? url
  }
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function streamResponse(
  response: Response,
  model: string,
  signal?: AbortSignal | null,
): Response {
  if (!response.body) {
    return buildAnthropicErrorResponse(502, 'empty response body')
  }
  return new Response(createAnthropicStreamFromOpenAI(response.body, model, signal), {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  })
}

function modelNotServedResponse(model: string, served: ServerModels): Response {
  const available = [...served.contextLengths.keys()].join(', ')
  const message = `model "${model}" is not served by this endpoint (available: ${available}). Set OPENAI_DEFAULT_MODEL / OPENAI_DEFAULT_REASONING_MODEL / OPENAI_DEFAULT_FAST_MODEL to a served model name.`
  return buildAnthropicErrorResponse(404, JSON.stringify({ error: { message } }))
}

/**
 * Keeps input + max_tokens within the server's context length so a 32K
 * deployment does not reject the default output budget outright.
 */
export function capMaxTokens(
  openAIBody: Record<string, unknown>,
  anthropicBody: Record<string, unknown>,
  contextLength: number,
): void {
  const maxTokens = openAIBody.max_tokens
  if (typeof maxTokens !== 'number') return
  const available =
    contextLength - estimateInputTokens(anthropicBody) - CONTEXT_SAFETY_MARGIN
  const cap = Math.max(available, MIN_CAPPED_MAX_TOKENS)
  if (maxTokens > cap) openAIBody.max_tokens = cap
}

export function createOpenAICompatibleFetch(params: {
  apiKey: string
  baseUrl: string
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const endpoint = `${params.baseUrl.replace(/\/$/, '')}/chat/completions`
  // Started here so it overlaps with startup instead of delaying the first request.
  const served = probeServerModels(params.baseUrl, params.apiKey)

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = pathnameOf(input instanceof Request ? input.url : String(input))
    if (path.endsWith('/v1/messages/count_tokens')) {
      return jsonResponse({ input_tokens: estimateInputTokens(readAnthropicBody(init)) })
    }
    if (!path.endsWith('/v1/messages')) {
      return globalThis.fetch(input, init)
    }

    const anthropicBody = readAnthropicBody(init)
    const openAIBody = anthropicToOpenAIRequest(anthropicBody)
    const model = String(openAIBody.model || 'unknown')
    const stream = openAIBody.stream === true

    const servedModels = await served
    if (servedModels) {
      const contextLength = servedModels.contextLengths.get(model)
      if (contextLength === undefined) return modelNotServedResponse(model, servedModels)
      capMaxTokens(openAIBody, anthropicBody, contextLength)
    }

    const response = await globalThis.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(openAIBody),
      signal: init?.signal,
    })

    if (!response.ok) {
      return buildAnthropicErrorResponse(response.status, await response.text(), response.headers)
    }
    return stream
      ? streamResponse(response, model, init?.signal)
      : convertNonStreamingResponse(response, model)
  }
}
