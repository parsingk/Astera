// The words about a model profile that more than one screen says: where its Ollama is, why a check of it failed, and how a
// provider and a model are named. Settings and the session forms share them. Node-free.
import type { Message, MessageKey, MessageParams } from '../../../core/i18n'

type T = (key: MessageKey, params?: MessageParams) => string

/** Where the Ollama is: this computer for a loopback address, else the host name. */
export function whereOf(baseUrl: string, t: T): string {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '')
    if (host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return t('settings.modelProfiles.thisComputer')
    return host
  } catch {
    return baseUrl
  }
}

/** The words for why a load or a try failed: six sentences, every refusal of the address policy being one of them. */
export function checkKey(reason: string): MessageKey {
  switch (reason) {
    case 'model-missing':
      return 'settings.modelProfiles.check.modelMissing'
    case 'no-tools':
      return 'settings.modelProfiles.check.noTools'
    case 'unreachable':
      return 'settings.modelProfiles.check.unreachable'
    case 'redirect':
    case 'bad-answer':
      return 'settings.modelProfiles.check.badAnswer'
    default:
      return 'settings.modelProfiles.check.refused'
  }
}

/** A model provider as the screens name it: Ollama's id is lower case, its name is not; any other id reads as it is. */
export function providerName(id: string): string {
  return id === 'ollama' ? 'Ollama' : id
}

/** The status bar's item for a session on a model profile: 'Ollama · gpt-oss:20b'. */
export function modelLineOf(m: { modelProviderId: string; modelId: string }): string {
  return `${providerName(m.modelProviderId)} · ${m.modelId}`
}

/** The model a Host row names, narrowed to the two words the status bar says; null for none or anything else. */
export function modelOf(v: unknown): { modelProviderId: string; modelId: string } | null {
  if (typeof v !== 'object' || v === null) return null
  const m = v as { modelProviderId?: unknown; modelId?: unknown }
  return typeof m.modelProviderId === 'string' && typeof m.modelId === 'string' && m.modelId !== '' ? { modelProviderId: m.modelProviderId, modelId: m.modelId } : null
}

export const sameModel = (a: { modelProviderId: string; modelId: string } | undefined, b: { modelProviderId: string; modelId: string } | undefined): boolean =>
  a?.modelProviderId === b?.modelProviderId && a?.modelId === b?.modelId

/** What the Host's refusal of a start on a model profile says, in the app's words, from its code (`MODEL_PROFILE_*`); null
 *  for any other answer. A failed check says why in the words Settings uses; `model` fills the one that names the model. */
export function modelProfileRefusalMessage(r: { status: number; body: unknown }, model: string): Message | null {
  const b = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as { code?: unknown; reason?: unknown }
  switch (b.code) {
    case 'MODEL_PROFILE_UNKNOWN':
      return { key: 'modelProfiles.refused.unknown' }
    case 'MODEL_PROFILE_ARCHIVED':
      return { key: 'modelProfiles.refused.archived' }
    case 'MODEL_PROFILE_UNSUPPORTED':
      return { key: b.reason === 'runtime' ? 'modelProfiles.refused.unsupportedRuntime' : 'modelProfiles.refused.unsupportedAgent' }
    case 'MODEL_PROFILE_CHECK_FAILED':
      return { key: 'modelProfiles.refused.checkFailed', params: { reason: { key: checkKey(typeof b.reason === 'string' ? b.reason : ''), params: { model } } } }
    case 'MODEL_PROFILE_NOT_ALLOWED':
      return { key: 'modelProfiles.refused.notAllowed' }
    // A reopening whose profile changed, where no one was asked (modelProfileChange.ts asks where a person reopens it)
    case 'MODEL_PROFILE_CHANGED':
      return { key: 'modelProfiles.changed.title' }
    default:
      return null
  }
}
