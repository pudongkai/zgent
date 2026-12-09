import { buildAnthropicErrorResponse } from './openai-compatible/errors.js'
import {
  convertNonStreamingResponse,
  openAICompletionToAnthropicMessage,
} from './openai-compatible/nonStream.js'
import { anthropicToOpenAIRequest } from './openai-compatible/request.js'
import { createAnthropicStreamFromOpenAI } from './openai-compatible/stream.js'

export {
  anthropicToOpenAIRequest,
  createAnthropicStreamFromOpenAI,
  openAICompletionToAnthropicMessage,
}

const CHARS_PER_TOKEN = 4
/** Rough per-attachment cost; base64 length says little about image tokens. */
const ATTACHMENT_TOKENS = 1600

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

export function createOpenAICompatibleFetch(params: {
  apiKey: string
  baseUrl: string
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const endpoint = `${params.baseUrl.replace(/\/$/, '')}/chat/completions`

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
