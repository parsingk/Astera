// The app's half of `sessions-models` and `sessions-model` for a chat it writes (mobile model design): the Host asks through
// the orch-acts HOST_ACT_CHAT_MODELS and HOST_ACT_CHAT_SET_MODEL, and ipc.ts answers them here. Never rejects, as
// interruptChat does not: the Host reads the reason from the value. `unlisted` is the asker's own mistake, a 400 there.
import type { SessionModels } from '../core/models/sessionModels'

type Refused = { reason: string; unlisted?: true }
const refused = (err: unknown): Refused => ({ reason: err instanceof Error ? err.message : String(err), ...(err instanceof RangeError ? { unlisted: true as const } : {}) })

export async function chatModels(chat: { has(id: string): boolean; modelsOf(id: string): Promise<SessionModels> }, args: unknown): Promise<SessionModels | Refused> {
  const [id] = Array.isArray(args) ? (args as unknown[]) : []
  if (typeof id !== 'string') return { reason: 'bad-args' }
  if (!chat.has(id)) return { reason: 'not-held' }
  return chat.modelsOf(id).catch(refused)
}

export async function setChatModel(
  chat: { has(id: string): boolean; pickModel(id: string, model: string, effort: string | null): Promise<SessionModels> },
  args: unknown
): Promise<SessionModels | Refused> {
  const [id, model, effort] = Array.isArray(args) ? (args as unknown[]) : []
  if (typeof id !== 'string' || typeof model !== 'string' || (effort !== null && typeof effort !== 'string')) return { reason: 'bad-args' }
  if (!chat.has(id)) return { reason: 'not-held' }
  return chat.pickModel(id, model, effort).catch(refused)
}
