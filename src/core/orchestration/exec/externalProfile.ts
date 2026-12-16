// The model profile an external attempt runs on (model profiles design 3.7): an external agent's work (externalWork.ts)
// and an external review (externalReview.ts) alike. The profile is read by its id at each attempt's start, as it is then,
// and its Ollama checked once, after the attempt's own version gate and before anything is spawned: an attempt after the
// profile changed runs on it as it is now, and one archived, deleted, or whose Ollama does not answer fails the attempt
// with the code as its reason, through the attempt's own failure path. Nothing is compared with an earlier attempt, and
// there is never a fallback: an attempt that names a profile never starts without it.
import { mergeOpencodeContent } from '../../modelProfiles/opencodeConfig'
import { modelProfileStart } from '../../modelProfiles/start'
import type { ModelBinding, ModelProfilesPort } from '../../modelProfiles/types'
import { presetOf, type ExternalReviewer } from '../../settings/externalReviewers'
import type { OrchState } from '../state'

/** The profile an attempt starts on, read and checked: the binding its Dispatch records, and the inline config its child
 *  gets over the person's own (attemptEnv). Or why it cannot: a sentence that ends in ` (code MODEL_PROFILE_…)`, with the
 *  check's reason after the code for MODEL_PROFILE_CHECK_FAILED. */
export type AttemptProfile = { ok: true; binding: ModelBinding; config: Record<string, unknown> } | { ok: false; reason: string }

/** Reads profile `profileId` for `agent` and runs its Ollama check (modelProfileStart). `port` absent (a process that keeps
 *  no store, the app's own driver) is MODEL_PROFILE_UNKNOWN; a store that cannot be read is said as such. Never throws. */
export async function attemptProfile(port: ModelProfilesPort | undefined, profileId: string, agent: ExternalReviewer): Promise<AttemptProfile> {
  try {
    const start = await modelProfileStart(port, profileId, { name: agent.name, opencode: presetOf(agent) === 'opencode' })
    await start.check()
    return { ok: true, binding: start.binding, config: start.config }
  } catch (e) {
    return { ok: false, reason: profileFailure(e) }
  }
}

/** A refusal of modelProfileStart as an attempt's reason: its sentence, then its code (and the check's reason). */
export function profileFailure(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e)
  const { code, reason } = (typeof e === 'object' && e !== null ? e : {}) as { code?: unknown; reason?: unknown }
  if (typeof code === 'string' && code.startsWith('MODEL_PROFILE_'))
    return `${message} (code ${code}${typeof reason === 'string' ? `, reason ${reason}` : ''})`
  return `the model profiles could not be read: ${message}`
}

/** The child's environment on the profile: `env` (agentChildEnv's) with OPENCODE_CONFIG_CONTENT the person's own (`own`,
 *  the base environment's) merged with the profile's provider and model (mergeOpencodeContent). */
export function attemptEnv(env: Record<string, string | undefined>, own: string | undefined, config: Record<string, unknown>): Record<string, string | undefined> {
  return { ...env, OPENCODE_CONFIG_CONTENT: mergeOpencodeContent(own, { profile: config }) }
}

/** The state with Dispatch `dispatchId` recording the binding its attempt starts on (Dispatch.modelBinding). */
export function withModelBinding(s: OrchState, dispatchId: string, binding: ModelBinding): OrchState {
  return { ...s, dispatches: s.dispatches.map((x) => (x.id === dispatchId ? { ...x, modelBinding: binding } : x)) }
}
