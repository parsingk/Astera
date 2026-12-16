// The words about a model profile that more than one screen says: where its Ollama is, why a check of it failed, and how a
// provider and a model are named. Settings and the session forms share them. Node-free.
import type { Message, MessageKey, MessageParams } from '../../../core/i18n'
import { isModelBillingKind, type ModelBillingKind } from '../../../core/modelProfiles/types'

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

/** The words for why a load or a try failed: seven sentences, every refusal of the address policy being one of them. */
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
    case 'too-large':
      return 'settings.modelProfiles.check.tooLarge'
    default:
      return 'settings.modelProfiles.check.refused'
  }
}

// A provider's name and a model's line are core's (a Run's timeline says them too), and read here as before
export { modelLineOf, providerName } from '../../../core/modelProfiles/types'

/** The model profile a tab runs on, as the status bar needs it: the two words it says, and the profile's billing, which
 *  decides whether it shows a count of tokens (agentStatusBar.ts agentBarOf). The billing is absent when the Host's row
 *  did not say one the app knows. */
export type TabModel = { modelProviderId: string; modelId: string; billingKind?: ModelBillingKind }

/** The model a Host row names, narrowed to what a tab keeps (TabModel); null for none or anything else. */
export function modelOf(v: unknown): TabModel | null {
  if (typeof v !== 'object' || v === null) return null
  const m = v as { modelProviderId?: unknown; modelId?: unknown; billingKind?: unknown }
  if (typeof m.modelProviderId !== 'string' || typeof m.modelId !== 'string' || m.modelId === '') return null
  return { modelProviderId: m.modelProviderId, modelId: m.modelId, ...(isModelBillingKind(m.billingKind) ? { billingKind: m.billingKind } : {}) }
}

export const sameModel = (a: TabModel | undefined, b: TabModel | undefined): boolean =>
  a?.modelProviderId === b?.modelProviderId && a?.modelId === b?.modelId && a?.billingKind === b?.billingKind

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
    // A chat reopened on its profile whose agent did not take the profile's model (ruling 29): not reopened, whatever the
    // reason
    case 'MODEL_PROFILE_NOT_SELECTABLE':
      return { key: 'modelProfiles.refused.notSelectable' }
    // A reopening whose profile changed, where no one was asked (modelProfileChange.ts asks where a person reopens it)
    case 'MODEL_PROFILE_CHANGED':
      return { key: 'modelProfiles.changed.title' }
    default:
      return null
  }
}
