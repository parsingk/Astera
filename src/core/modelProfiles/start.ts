// A session start on a model profile (design 3.3), shared by the Host's agent terminals and agent chats: the profile read
// by id or name, and its Ollama checked once, against the allowed endpoints of that same read, before anything is written
// or started. The read refuses first; the check, a network request, is the start's to run once its own cheap refusals
// (folder, version, a held conversation) have passed. Each refusal is an Error with the code (and `reason`, or `details`)
// command.ts answers with. There is never a fallback to another model, another profile or OpenCode's own settings.
//
// A conversation reopened on the profile its session started on (design 3.5, modelProfileReopen) is held to the profile
// as it is now: the same one is put on again, and one that changed or went is refused MODEL_PROFILE_CHANGED until the
// person accepts the change.
//
// A chat reopened on a profile (ruling 29) is then set to the profile's model through its model option once its
// conversation is open (profileModelPick): OpenCode 2.x goes on with the conversation's last model at a load, whatever
// its config says. An agent that offers no model option, does not offer the profile's model or does not take it is
// refused MODEL_PROFILE_NOT_SELECTABLE (modelNotSelectable), never left on another model.
import { opencodeModelOf, opencodeProfileConfig } from './opencodeConfig'
import { ollamaFailureSentence } from './ollama'
import { bindingChange, bindingOf, findModelProfile, modelBindingOf } from './store'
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
 *  nobody made, or a caller with no model profiles (`port` absent, the app's own driver); MODEL_PROFILE_ARCHIVED; MODEL_PROFILE_UNSUPPORTED
 *  (`reason: 'agent'`) for an agent that is not OpenCode. A store that cannot be read rejects with its own error. */
export async function modelProfileStart(
  port: ModelProfilesPort | undefined,
  idOrName: string,
  agent: { name: string; opencode: boolean }
): Promise<ModelProfileStart> {
  if (port === undefined) throw refusal(`model profiles are not available to this caller, so ${idOrName} cannot be used here`, 'MODEL_PROFILE_UNKNOWN')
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
 *  record keeps, absent when the record is to keep none; `kept`, with a binding, the earlier models of the conversation a
 *  terminal record keeps (never the binding's own model). */
export interface ModelProfileReopen {
  start?: ModelProfileStart
  binding?: ModelBinding
  kept?: string[]
}

/** The last session on a conversation, of either manager (design 3.5): the profile it started on (absent for OpenCode's
 *  own settings), the earlier models a terminal's record keeps, and when it was last started. A new session on the
 *  conversation is compared against the latest of the two managers' (host/agentTerminals.ts, host/acpSessions.ts). */
export interface ConversationModel {
  binding?: ModelBinding
  kept?: string[]
  /** The bindings a terminal's record held before `binding` (heldBindingsOf), which a new terminal on the conversation keeps
   *  holding; absent for none, and never a chat's (a chat keys each turn when it finishes). */
  held?: ModelBinding[]
  /** ISO time of its last start: its create, or its last resume. */
  at: string
}

/** A record's earlier models as it keeps them, read whole: model ids, each once; anything else reads as none. */
export function keptModelsOf(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((m): m is string => typeof m === 'string' && m !== ''))]
}

/** A terminal record's earlier bindings (its `modelHeld`, final review I1) as it keeps them, oldest first: each a whole
 *  binding (modelBindingOf); anything else is left out, and a record without them reads as none. */
export function heldBindingsOf(v: unknown): ModelBinding[] {
  if (!Array.isArray(v)) return []
  return v.map(modelBindingOf).filter((b): b is ModelBinding => b !== undefined)
}

/** Whether two bindings count usage under the same row (usage.ts modelUsageKeyOf's fields): a binding put on again, or a
 *  profile edited back to the same model, is no other binding. */
const sameUsageKey = (a: ModelBinding, b: ModelBinding): boolean =>
  a.profileId === b.profileId && a.modelProviderId === b.modelProviderId && a.modelId === b.modelId && a.runtimeId === b.runtimeId && a.billingKind === b.billingKind

/** The bindings a terminal record holds after a start that went from binding `from` to `to` (none: a profile gone and
 *  accepted): `from` added last, once, when `to` counts usage under another row; else `held` as it is. Its conversation's
 *  answers on `from`'s model stay that binding's (readOpencodeUsage). */
export function bindingsHeldAfter(held: readonly ModelBinding[], from: ModelBinding, to: ModelBinding | undefined): ModelBinding[] {
  if (to !== undefined && sameUsageKey(from, to)) return [...held]
  return [...held.filter((b) => !sameUsageKey(b, from)), from]
}

/** `kept` with `add` after them, each once, without the model the session is on now. */
const keptBeside = (current: string, kept: readonly string[], add: readonly string[] = []): string[] => [...new Set([...kept, ...add])].filter((m) => m !== current)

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
 *   (OpenCode 2.x goes on with the conversation's last model, measured) keeps the model it leaves (`kept`); an address that
 *   moved adds none.
 * - Edited and edited back (a new revision with the same model and address): no change. Put on again as it is now, the
 *   record on the new revision, with nothing asked.
 * - Gone and accepted: no profile, and the record drops its binding.
 * `kept`: the earlier models of the conversation its last terminal record keeps. A terminal that `keepsLast` lists them
 * after the binding's model whenever a binding is put on, so a conversation still on one answers; a 1.x terminal and a
 * chat take the config's model and list none.
 * A caller with no model profiles (`port` absent) rejects MODEL_PROFILE_UNKNOWN, as a start on a profile does; a store that
 * cannot be read rejects with its own error; a profile put on for an agent that is not OpenCode rejects
 * MODEL_PROFILE_UNSUPPORTED. Never a fallback the person did not accept.
 */
export async function modelProfileReopen(
  port: ModelProfilesPort | undefined,
  binding: ModelBinding,
  agent: { name: string; opencode: boolean },
  o: { accept: boolean; keepsLast: boolean; kept?: readonly string[] }
): Promise<ModelProfileReopen> {
  if (port === undefined) throw refusal(`model profiles are not available to this caller, so ${binding.name} cannot be used here`, 'MODEL_PROFILE_UNKNOWN')
  const store = await port.read()
  const profile = store.profiles.find((p) => p.id === binding.profileId) ?? null
  const change = bindingChange(binding, profile)
  const kept = keptModelsOf(o.kept)
  /** The profile put on as it is now, with the earlier models a 2.x terminal lists after its own. */
  const putOn = (p: ModelProfile, b: ModelBinding, add: readonly string[] = []): ModelProfileReopen => {
    if (!agent.opencode) throw unsupported(agent)
    const nextKept = keptBeside(b.modelId, kept, add)
    return { start: { binding: b, config: opencodeProfileConfig(b, o.keepsLast ? nextKept : []), check: checkOf(port, p, store) }, binding: b, kept: nextKept }
  }
  // Null only for the profile itself, active and of the same revision: put on again as it is
  if (change === null) return putOn(profile!, binding)
  // Edited and edited back: the same model at the same address is no change, whatever the revision says
  if (change.kind === 'changed' && profile !== null && change.from.modelId === change.to.modelId && change.from.baseUrl === change.to.baseUrl) return putOn(profile, bindingOf(profile))
  if (!o.accept) {
    const details: ModelProfileChangeDetails = { change, terminalKeepsLast: o.keepsLast }
    // Whoever reads it, the choice is a person's: an agent is refused --accept-model-change (command.ts modelChangeAcceptRefusal)
    const who = 'The change must be accepted by a person, in Astera or with `astera sessions resume --accept-model-change`: an agent cannot accept it'
    const said =
      change.kind === 'gone'
        ? `model profile ${change.name}, which this conversation started on (${whereOf(change.from)}), is archived or gone: going on uses OpenCode's own settings. ${who}`
        : `model profile ${change.name} changed since this conversation started: ${whereOf(change.from)} is now ${whereOf(change.to)}. ${who}`
    throw Object.assign(new Error(said), { code: 'MODEL_PROFILE_CHANGED' as const, details })
  }
  if (change.kind === 'gone' || profile === null) return {}
  // The model it leaves, which a 2.x terminal's conversation may still be on; an address that moved leaves none
  return putOn(profile, bindingOf(profile), o.keepsLast && change.from.modelId !== change.to.modelId ? [change.from.modelId] : [])
}

/** Why a reopened chat could not be set to its profile's model (ruling 29): the agent offers no model option, does not
 *  offer the profile's model among its values, or did not take it (an error, no answer in time, or another model
 *  confirmed). */
export type ModelNotSelectableReason = 'no-model-option' | 'model-not-offered' | 'refused'

/** The model option among a session's config options: the one in the `model` category, whatever its id, as the chat's
 *  model menu (acpModelControl.ts, selectOf) and the usage key (usage.ts, observedModelOfOptions) find it, so the model a
 *  reopen sets is the one the menu shows and the usage is counted under. An option named `model` outside the category
 *  is not it. */
export function modelOptionOf<T extends { id: string; category?: string }>(options: readonly T[]): T | undefined {
  return options.find((o) => o.category === 'model')
}

/** What a chat reopened on `binding` sets (ruling 29): its model option to the binding's model as OpenCode values it
 *  (opencodeModelOf), whatever the agent says it is on now, so a 1.x agent already on it is set once more. A value spelled
 *  otherwise is not the binding's model. Or why there is nothing to set. */
export function profileModelPick(
  options: ReadonlyArray<{ id: string; category?: string; type: string; options?: ReadonlyArray<{ value: string }> }>,
  binding: Pick<ModelBinding, 'modelId'>
): { ok: true; configId: string; value: string } | { ok: false; reason: Exclude<ModelNotSelectableReason, 'refused'> } {
  const option = modelOptionOf(options)
  if (option === undefined) return { ok: false, reason: 'no-model-option' }
  const value = opencodeModelOf(binding)
  if (option.type !== 'select' || !(option.options ?? []).some((v) => v.value === value)) return { ok: false, reason: 'model-not-offered' }
  return { ok: true, configId: option.id, value }
}

/** The refusal of a chat reopened on `binding` whose agent could not be set to the profile's model (ruling 29), with its
 *  reason; `why`, for one the agent did not take, says what it answered. The model is named as OpenCode values it, and
 *  the profile by name, never a revision. */
export function modelNotSelectable(
  agent: { name: string },
  binding: Pick<ModelBinding, 'name' | 'modelId'>,
  reason: ModelNotSelectableReason,
  why?: string
): Error & { code: 'MODEL_PROFILE_NOT_SELECTABLE'; reason: ModelNotSelectableReason } {
  const model = opencodeModelOf(binding)
  const what =
    reason === 'no-model-option'
      ? `${agent.name} offers no model to pick, so the conversation cannot be put on ${model}, model profile ${binding.name}'s model`
      : reason === 'model-not-offered'
        ? `${agent.name} does not offer ${model}, model profile ${binding.name}'s model`
        : `${agent.name} did not take ${model}, model profile ${binding.name}'s model${why !== undefined && why !== '' ? ` (${why})` : ''}`
  const message = `${what}: the conversation was not reopened, and the session is left as it was`
  return Object.assign(new Error(message), { code: 'MODEL_PROFILE_NOT_SELECTABLE' as const, reason })
}
