/**
 * Model metadata read from the server's GET /models. Only servers that report
 * max_model_len per model (vLLM) are used; for any other response the probe
 * resolves to null and the adapter behaves as a plain Chat Completions client.
 */

import { getAPIProvider } from '../../../utils/model/providers.js'

export type ServerModels = {
  /** Served model id → its max_model_len. */
  contextLengths: Map<string, number>
}

const PROBE_TIMEOUT_MS = 2_000

const probes = new Map<string, Promise<ServerModels | null>>()
const knownContextLengths = new Map<string, number>()

export function parseServerModels(body: unknown): ServerModels | null {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return null
  const contextLengths = new Map<string, number>()
  for (const entry of data) {
    const { id, max_model_len } = (entry ?? {}) as Record<string, unknown>
    if (typeof id !== 'string' || !id) continue
    if (typeof max_model_len === 'number' && max_model_len > 0) {
      contextLengths.set(id, max_model_len)
    }
  }
  return contextLengths.size > 0 ? { contextLengths } : null
}

async function fetchServerModels(
  baseUrl: string,
  apiKey: string,
): Promise<ServerModels | null> {
  try {
    const response = await globalThis.fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const models = parseServerModels(await response.json())
    for (const [id, length] of models?.contextLengths ?? []) {
      knownContextLengths.set(id, length)
    }
    return models
  } catch {
    return null
  }
}

/** Endpoint settings for ZGENT_USE_OPENAI_COMPATIBLE, with legacy fallbacks. */
export function getOpenAICompatibleEndpoint(): { apiKey?: string; baseUrl?: string } {
  return {
    apiKey:
      process.env.OPENAI_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.GLM_API_KEY,
    baseUrl: process.env.OPENAI_BASE_URL || process.env.ANTHROPIC_BASE_URL,
  }
}

/** Probes each base URL once per process; failures resolve to null. */
export function probeServerModels(
  baseUrl: string,
  apiKey: string,
): Promise<ServerModels | null> {
  let probe = probes.get(baseUrl)
  if (!probe) {
    probe = fetchServerModels(baseUrl, apiKey)
    probes.set(baseUrl, probe)
  }
  return probe
}

/**
 * Resolves once the configured OpenAI-compatible server has been probed, so
 * callers can tell "window unknown" from "probe not finished yet".
 */
export async function waitForServerContextLength(): Promise<void> {
  if (getAPIProvider() !== 'openaiCompatible') return
  const { apiKey, baseUrl } = getOpenAICompatibleEndpoint()
  if (apiKey && baseUrl) await probeServerModels(baseUrl, apiKey)
}

/** Context length the server reported for the model, if the probe finished. */
export function getServerContextLength(model: string): number | undefined {
  return knownContextLengths.get(model)
}

export function resetServerModelsForTesting(): void {
  probes.clear()
  knownContextLengths.clear()
}
