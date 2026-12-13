// What an OpenCode session is started with to run on a model profile: inline config, in OPENCODE_CONFIG_CONTENT, which
// OpenCode 1.x and 2.x both read at a terminal's and an ACP session's start (measured 2026-12-13,
// r12-model-profile-measured.md). The person's own inline config is merged, never dropped, and their global config is never
// written. Pure: no file, no network.
import type { ModelBinding } from './types'

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The provider the inline config names a binding's Ollama under (it replaces the one OpenCode would detect). */
const PROVIDER = 'ollama'

/** The model the inline config starts OpenCode on for a binding, which is also the value OpenCode's `model` config option
 *  takes for it: `<provider>/<model>` (ruling 29: a reopened chat is set to it). */
export const opencodeModelOf = (b: Pick<ModelBinding, 'modelId'>): string => `${PROVIDER}/${b.modelId}`

/** The inline config that starts OpenCode on a binding's Ollama model: a provider named `ollama` at the binding's address
 *  (it replaces the Ollama OpenCode would detect by itself, measured), the binding's model to start on, and OpenCode's own
 *  hosted provider turned off. `extraModels` are listed after the binding's own model, for OpenCode's model menu; the
 *  start model stays the binding's. Each model is its own key, whatever its id. */
export function opencodeProfileConfig(b: ModelBinding, extraModels: readonly string[] = []): Record<string, unknown> {
  const ids = [...new Set([b.modelId, ...extraModels])]
  return {
    provider: {
      [PROVIDER]: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Ollama',
        options: { baseURL: `${b.baseUrl}/v1` },
        // fromEntries makes each id an own key, `__proto__` too
        models: Object.fromEntries(ids.map((id) => [id, { name: id }]))
      }
    },
    model: opencodeModelOf(b),
    disabled_providers: ['opencode']
  }
}

/** The OPENCODE_CONFIG_CONTENT a child gets: the person's own value (`own`) when it is a JSON object, else `{}` (a value
 *  that is not JSON, or not an object, is replaced), with
 *  - `permission` set when given (the ask launch's map: in place, where the person's own stood),
 *  - and with a `profile` (opencodeProfileConfig): its `ollama` provider beside the person's other providers, its model,
 *    and `disabled_providers` the person's then the profile's, each once. The person's other providers stay in the model
 *    menu (design 9, the builder's ruling): the start model is the profile's either way. The person picked an Ollama
 *    profile for this session, so it wins over their own lists (design 3.3): `ollama` leaves their `disabled_providers`,
 *    and joins their `enabled_providers` when they keep one (none is added when they keep none).
 *  With only `permission` it is, byte for byte, what the ask launch wrote before profiles. Never throws. */
export function mergeOpencodeContent(own: string | undefined, o: { permission?: unknown; profile?: Record<string, unknown> }): string {
  let base: Record<string, unknown> = {}
  try {
    const v: unknown = own === undefined || own === '' ? null : JSON.parse(own)
    if (isObject(v)) base = v
  } catch {
    // unreadable: replaced
  }
  const out: Record<string, unknown> = { ...base }
  if (o.permission !== undefined) out.permission = o.permission
  const p = o.profile
  if (p !== undefined) {
    out.provider = { ...(isObject(base.provider) ? base.provider : {}), ...(isObject(p.provider) ? p.provider : {}) }
    if (p.model !== undefined) out.model = p.model
    const theirs: unknown[] = Array.isArray(base.disabled_providers) ? base.disabled_providers.filter((x) => x !== 'ollama') : []
    const profiles: unknown[] = Array.isArray(p.disabled_providers) ? p.disabled_providers : []
    out.disabled_providers = [...new Set([...theirs, ...profiles])]
    if (Array.isArray(base.enabled_providers)) out.enabled_providers = [...new Set([...base.enabled_providers, 'ollama'])]
  }
  return JSON.stringify(out)
}
