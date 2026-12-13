// A session start on a model profile (design 3.3), shared by the Host's agent terminals and agent chats: the profile read
// by id or name and its Ollama checked once, against the allowed endpoints of that same read, before anything is written
// or started. Each refusal is an Error with the code (and `reason`) command.ts answers with. There is never a fallback to
// another model, another profile or OpenCode's own settings.
import { opencodeProfileConfig } from './opencodeConfig'
import { ollamaFailureSentence } from './ollama'
import { bindingOf, findModelProfile } from './store'
import type { ModelBinding, ModelProfilesPort } from './types'

export type ModelProfileStartCode = 'MODEL_PROFILE_UNKNOWN' | 'MODEL_PROFILE_ARCHIVED' | 'MODEL_PROFILE_UNSUPPORTED' | 'MODEL_PROFILE_CHECK_FAILED'

const refusal = (message: string, code: ModelProfileStartCode, reason?: string): Error & { code: ModelProfileStartCode; reason?: string } =>
  Object.assign(new Error(message), { code, ...(reason !== undefined ? { reason } : {}) })

/** What a start on `idOrName` runs on: the binding its record keeps and the inline config its child gets
 *  (opencodeProfileConfig). Rejects, in order: MODEL_PROFILE_UNKNOWN for a profile nobody made, or a Host that keeps no
 *  store (`port` absent); MODEL_PROFILE_ARCHIVED; MODEL_PROFILE_UNSUPPORTED (`reason: 'agent'`) for an agent that is not
 *  OpenCode; MODEL_PROFILE_CHECK_FAILED with the check's `reason`. A store that cannot be read rejects with its own error. */
export async function modelProfileStart(
  port: ModelProfilesPort | undefined,
  idOrName: string,
  agent: { name: string; opencode: boolean }
): Promise<{ binding: ModelBinding; config: Record<string, unknown> }> {
  if (port === undefined) throw refusal(`no model profile is named ${idOrName}: this Host keeps none`, 'MODEL_PROFILE_UNKNOWN')
  const store = await port.read()
  const profile = findModelProfile(store, idOrName)
  if (profile === null) throw refusal(`no model profile is named ${idOrName}`, 'MODEL_PROFILE_UNKNOWN')
  if (profile.status === 'archived') throw refusal(`model profile ${profile.name} is archived: restore it to start a session on it`, 'MODEL_PROFILE_ARCHIVED')
  if (!agent.opencode) throw refusal(`${agent.name} does not start on a model profile: only OpenCode does`, 'MODEL_PROFILE_UNSUPPORTED', 'agent')
  const checked = await port.check(profile, store.allowedEndpoints)
  if (!checked.ok) throw refusal(`model profile ${profile.name} cannot be used now: ${ollamaFailureSentence(checked.reason)}`, 'MODEL_PROFILE_CHECK_FAILED', checked.reason)
  const binding = bindingOf(profile)
  return { binding, config: opencodeProfileConfig(binding) }
}
