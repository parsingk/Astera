// A session start on a model profile (design 3.3), shared by the Host's agent terminals and agent chats: the profile read
// by id or name, and its Ollama checked once, against the allowed endpoints of that same read, before anything is written
// or started. The read refuses first; the check, a network request, is the start's to run once its own cheap refusals
// (folder, version, a held conversation) have passed. Each refusal is an Error with the code (and `reason`, or `details`)
// command.ts answers with. There is never a fallback to another model, another profile or OpenCode's own settings.
//
// A conversation reopened on the profile its session started on (design 3.5, modelProfileReopen) is held to the profile
// as it is now: the same one is put on again, and one that changed or went is refused MODEL_PROFILE_CHANGED until the
// person accepts the change.
import { opencodeProfileConfig } from './opencodeConfig'
import { ollamaFailureSentence } from './ollama'
import { bindingChange, bindingOf, findModelProfile } from './store'
import type { ModelBinding, ModelBindingChange, ModelProfile, ModelProfileStore, ModelProfilesPort } from './types'

export type ModelProfileStartCode = 'MODEL_PROFILE_UNKNOWN' | 'MODEL_PROFILE_ARCHIVED' | 'MODEL_PROFILE_UNSUPPORTED' | 'MODEL_PROFILE_CHECK_FAILED'

const refusal = (message: string, code: ModelProfileStartCode, reason?: string): Error & { code: ModelProfileStartCode; reason?: string } =>
  Object.assign(new Error(message), { code, ...(reason !== undefined ? { reason } : {}) })

/** The profile's Ollama check against the endpoints of the same read: rejects MODEL_PROFILE_CHECK_FAILED with its reason. */
const checkOf =
  (port: ModelProfilesPort, profile: ModelProfile, store: ModelProfileStore) =>
  async (): Promise<void> => {
    const checked = await port.check(profile, store.allowedEndpoints)
    if (!checked.ok) throw refusal(`model profile ${profile.name} cannot be used now: ${ollamaFailureSentence(checked.reason)}`, 'MODEL_PROFILE_CHECK_FAILED', checked.reason)
  }

const unsupported = (agent: { name: string }): Error => refusal(`${agent.name} does not start on a model profile: only OpenCode does`, 'MODEL_PROFILE_UNSUPPORTED', 'agent')

/** A start on a model profile, read: the binding its record keeps, the inline config its child gets
 *  (opencodeProfileConfig), and `check`, the profile's Ollama check, which the start runs once after its own cheap
 *  refusals and before anything is written, minted or spawned. */
export interface ModelProfileStart {
  binding: ModelBinding
  config: Record<string, unknown>
  /** Rejects MODEL_PROFILE_CHECK_FAILED with the check's `reason`; never a start without it. */
  check(): Promise<void>
}

/** The read half of a start on `idOrName`, with no request made. Rejects, in order: MODEL_PROFILE_UNKNOWN for a profile
 *  nobody made, or a Host that keeps no store (`port` absent); MODEL_PROFILE_ARCHIVED; MODEL_PROFILE_UNSUPPORTED
 *  (`reason: 'agent'`) for an agent that is not OpenCode. A store that cannot be read rejects with its own error. */
export async function modelProfileStart(
  port: ModelProfilesPort | undefined,
  idOrName: string,
  agent: { name: string; opencode: boolean }
): Promise<ModelProfileStart> {
  if (port === undefined) throw refusal(`no model profile is named ${idOrName}: this Host keeps none`, 'MODEL_PROFILE_UNKNOWN')
  const store = await port.read()
  const profile = findModelProfile(store, idOrName)
  if (profile === null) throw refusal(`no model profile is named ${idOrName}`, 'MODEL_PROFILE_UNKNOWN')
  if (profile.status === 'archived') throw refusal(`model profile ${profile.name} is archived: restore it to start a session on it`, 'MODEL_PROFILE_ARCHIVED')
  if (!agent.opencode) throw unsupported(agent)
  const binding = bindingOf(profile)
  // Against the endpoints of the same read
  return { binding, config: opencodeProfileConfig(binding), check: checkOf(port, profile, store) }
}

/** What MODEL_PROFILE_CHANGED carries (design 3.5): what moved under the binding, and whether the session is a terminal
 *  that goes on with its conversation's last model whatever the config says (OpenCode 2.x, measured), so the app can say
 *  which model will answer. Never a revision. */
export interface ModelProfileChangeDetails {
  change: ModelBindingChange
  terminalKeepsLast: boolean
}

/** A reopen's profile, resolved: `start` is what the session starts on (the same profile again, or the changed one the
 *  person accepted), absent for a profile gone and accepted, which starts on OpenCode's own settings; `binding` is what its
 *  record keeps, absent when the record is to keep none. */
export interface ModelProfileReopen {
  start?: ModelProfileStart
  binding?: ModelBinding
}

/** A binding's model and address as the CLI's sentence says them: never a revision. */
const whereOf = (m: { modelId: string; baseUrl: string }): string => `${m.modelId} at ${m.baseUrl}`

/**
 * A conversation reopened on the binding its session started on (design 3.5): a terminal's resume or a new terminal on it,
 * a chat's native resume, checkpoint restart or new chat on it. The profile is looked up by the binding's id alone.
 * - The same revision, still active: put on again as it is (the same binding; its `check` still runs), so a plain resume
 *   never drops the profile.
 * - Changed, archived or deleted, not `accept`ed: rejects MODEL_PROFILE_CHANGED with `details` (ModelProfileChangeDetails),
 *   before anything is written or started.
 * - Changed and accepted: the profile as it is now, its binding the record's from then on. A terminal that `keepsLast`
 *   (OpenCode 2.x goes on with the conversation's last model, measured) gets that model in its menu too when the model
 *   moved; an address that moved adds none.
 * - Gone and accepted: no profile, and the record drops its binding.
 * A Host that keeps no store (`port` absent) rejects MODEL_PROFILE_UNKNOWN, as a start on a profile does; a store that
 * cannot be read rejects with its own error; a profile put on for an agent that is not OpenCode rejects
 * MODEL_PROFILE_UNSUPPORTED. Never a fallback the person did not accept.
 */
export async function modelProfileReopen(
  port: ModelProfilesPort | undefined,
  binding: ModelBinding,
  agent: { name: string; opencode: boolean },
  o: { accept: boolean; keepsLast: boolean }
): Promise<ModelProfileReopen> {
  if (port === undefined) throw refusal(`no model profile is named ${binding.name}: this Host keeps none`, 'MODEL_PROFILE_UNKNOWN')
  const store = await port.read()
  const profile = store.profiles.find((p) => p.id === binding.profileId) ?? null
  const change = bindingChange(binding, profile)
  if (change === null) {
    // Null only for the profile itself, active and of the same revision: put on again as it is
    if (!agent.opencode) throw unsupported(agent)
    return { start: { binding, config: opencodeProfileConfig(binding), check: checkOf(port, profile!, store) }, binding }
  }
  if (!o.accept) {
    const details: ModelProfileChangeDetails = { change, terminalKeepsLast: o.keepsLast }
    const said =
      change.kind === 'gone'
        ? `model profile ${change.name}, which this conversation started on (${whereOf(change.from)}), is archived or gone: accept the change to go on with OpenCode's own settings (--accept-model-change)`
        : `model profile ${change.name} changed since this conversation started: ${whereOf(change.from)} is now ${whereOf(change.to)}. Accept the change to go on (--accept-model-change)`
    throw Object.assign(new Error(said), { code: 'MODEL_PROFILE_CHANGED' as const, details })
  }
  if (change.kind === 'gone' || profile === null) return {}
  if (!agent.opencode) throw unsupported(agent)
  const next = bindingOf(profile)
  const extra = o.keepsLast && change.from.modelId !== change.to.modelId ? [change.from.modelId] : []
  return { start: { binding: next, config: opencodeProfileConfig(next, extra), check: checkOf(port, profile, store) }, binding: next }
}
