// The newest answer of an agent's conversation, from where that agent keeps it: what the Host gives for a terminal session
// and what the app's own Slack sends when a turn ends.
import { homeOf } from '../agents/homeSignIn'
import { agyHome, agyLastAnswer } from './agyStore'
import { homeLastAnswer } from './homeStores'
import { opencodeDbPath, opencodeLastAnswer } from './opencodeStore'
import type { AgentHistoryKind } from './types'

/** Null when the newest turn has no answer, and, told in `log`, for a store that cannot be read. `env` is the one the session
 *  was started with, `ownDir` the folder of its account, null for the PC's own. */
export function agentLastAnswer(
  kind: AgentHistoryKind,
  conversationId: string,
  o: { env: Record<string, string | undefined>; homedir: string; ownDir: string | null; log?: (m: string) => void }
): Promise<string | null> {
  if (kind === 'antigravity') return agyLastAnswer(agyHome(o.homedir, o.ownDir), conversationId, { log: o.log })
  if (kind === 'opencode') return opencodeLastAnswer(opencodeDbPath(o.env, o.homedir), conversationId, { log: o.log })
  return homeLastAnswer(kind, homeOf(kind, o.env, o.homedir, o.ownDir), conversationId, { log: o.log })
}
