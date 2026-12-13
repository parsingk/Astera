import { checkEndpoint } from './endpoint'
import type { OllamaFailure } from './types'

export type { OllamaFailure } from './types'

export interface OllamaDeps {
  fetch: typeof fetch
  lookup: (host: string) => Promise<string[]>
  timeoutMs?: number
}

type Fail = { ok: false; reason: OllamaFailure }

/** What each failure says to a person: the endpoint and the model are not named. */
const FAILURE_SENTENCE: Partial<Record<OllamaFailure, string>> = {
  unreachable: 'the Ollama did not answer',
  redirect: 'the Ollama answered with a redirect, which is not followed',
  'bad-answer': 'the Ollama gave an answer that was not understood',
  'too-large': "the Ollama's answer was larger than Astera reads",
  'model-missing': 'the Ollama does not have that model',
  'no-tools': 'the model does not support tools',
  'not-allowed': 'that endpoint is not allowed',
  unresolved: 'the endpoint address could not be resolved',
  private: 'that endpoint is on a private network and is not allowed',
  metadata: 'that endpoint is not allowed',
  'link-local': 'that endpoint is not allowed',
  unspecified: 'that endpoint is not allowed',
  multicast: 'that endpoint is not allowed',
  broadcast: 'that endpoint is not allowed',
  scheme: 'the endpoint address is not valid',
  userinfo: 'the endpoint address is not valid',
  'bad-url': 'the endpoint address is not valid'
}

export const ollamaFailureSentence = (reason: OllamaFailure): string => FAILURE_SENTENCE[reason] ?? `the endpoint was refused (${reason})`

/** The most of an answer the Host reads (final review M4): a listed endpoint's body is never buffered whole past it. An
 *  Ollama's model list and model card are far smaller. */
const MAX_BODY_BYTES = 2 * 1024 * 1024

/** The body read up to MAX_BODY_BYTES; null for one larger, whose read is cancelled there. A length that says more is
 *  not read at all. A read the timeout cuts short rejects as the fetch does. */
async function boundedText(res: Response): Promise<string | null> {
  const length = Number(res.headers.get('content-length'))
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    return null
  }
  if (res.body === null) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** One policy-checked request. A 3xx is never followed; a body over MAX_BODY_BYTES is `too-large`. */
async function request(
  baseUrl: string,
  apiPath: string,
  init: { method: string; body?: string },
  allowed: readonly string[],
  d: OllamaDeps
): Promise<{ ok: true; json: unknown } | Fail> {
  const verdict = await checkEndpoint(baseUrl, { allowed, provider: 'ollama', lookup: d.lookup })
  if (!verdict.ok) return verdict
  try {
    const res = await d.fetch(new URL(apiPath, baseUrl).toString(), {
      method: init.method,
      body: init.body,
      headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(d.timeoutMs ?? 5000)
    })
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { ok: false, reason: 'redirect' }
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: 'bad-answer' }
    try {
      const text = await boundedText(res)
      if (text === null) return { ok: false, reason: 'too-large' }
      return { ok: true, json: JSON.parse(text) as unknown }
    } catch (err) {
      // A body read cut short by the timeout is unreachable; a body that is not JSON is a bad answer.
      return { ok: false, reason: (err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError' ? 'unreachable' : 'bad-answer' }
    }
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export async function listOllamaModels(
  baseUrl: string,
  allowed: readonly string[],
  d: OllamaDeps
): Promise<{ ok: true; models: string[] } | { ok: false; reason: OllamaFailure }> {
  const r = await request(baseUrl, '/api/tags', { method: 'GET' }, allowed, d)
  if (!r.ok) return r
  if (!isRecord(r.json) || !Array.isArray(r.json.models)) return { ok: false, reason: 'bad-answer' }
  const models: string[] = []
  for (const m of r.json.models) {
    if (!isRecord(m) || typeof m.name !== 'string') return { ok: false, reason: 'bad-answer' }
    models.push(m.name)
  }
  return { ok: true, models }
}

export async function checkOllamaProfile(
  p: { modelId: string; endpoint: { baseUrl: string }; modelProviderId: string },
  allowed: readonly string[],
  d: OllamaDeps
): Promise<{ ok: true } | { ok: false; reason: OllamaFailure }> {
  const listed = await listOllamaModels(p.endpoint.baseUrl, allowed, d)
  if (!listed.ok) return listed
  const hasTag = p.modelId.includes(':')
  const name = listed.models.find((m) => m === p.modelId) ?? (hasTag ? undefined : listed.models.find((m) => m === `${p.modelId}:latest`))
  if (name === undefined) return { ok: false, reason: 'model-missing' }
  const shown = await request(p.endpoint.baseUrl, '/api/show', { method: 'POST', body: JSON.stringify({ model: name }) }, allowed, d)
  if (!shown.ok) return shown
  if (!isRecord(shown.json) || !Array.isArray(shown.json.capabilities)) return { ok: false, reason: 'bad-answer' }
  return shown.json.capabilities.includes('tools') ? { ok: true } : { ok: false, reason: 'no-tools' }
}
