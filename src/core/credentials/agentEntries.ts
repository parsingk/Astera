// The Credentials list's agent entries: every registered ACP agent that holds a secret environment variable, read from the
// registrations each time so the list cannot drift from Settings. Names only, never a value.
import { secretNamesOf } from '../agents/registrationEnv'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { agentEntryId, type AgentSecretEntry } from './types'

export function agentSecretEntries(regs: readonly ExternalReviewer[]): AgentSecretEntry[] {
  const out: AgentSecretEntry[] = []
  for (const r of regs) {
    const envNames = secretNamesOf(r)
    if (envNames.length === 0) continue
    out.push({ kind: 'agent-secret', id: agentEntryId(r.id), registrationId: r.id, agentName: r.name, envNames })
  }
  return out
}
