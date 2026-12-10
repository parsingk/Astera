// What an external agent reported about its own usage, put on its Dispatch (universal agents Task 21c). The record is
// the agent's own words in the agent's own units: nothing is priced here, and it is never added to an account's tokens.
import type { AcpUsage } from '../../acp/client'
import type { OrchState } from '../state'

const TOKEN_KEYS = ['input', 'output', 'total', 'thought', 'cachedRead', 'cachedWrite'] as const

/** Two turns of one attempt as one: token counts of a prompt response add up, while the context and the cost of a
 *  `usage_update` are cumulative in the session, so the later turn's stand. Undefined when neither reported anything. */
export function mergeUsage(a: AcpUsage | undefined, b: AcpUsage | undefined): AcpUsage | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  const out: AcpUsage = {}
  if (a.tokens || b.tokens) {
    const tokens: NonNullable<AcpUsage['tokens']> = {}
    for (const k of TOKEN_KEYS) {
      const x = a.tokens?.[k]
      const y = b.tokens?.[k]
      if (x !== undefined || y !== undefined) tokens[k] = (x ?? 0) + (y ?? 0)
    }
    out.tokens = tokens
  }
  const context = b.context ?? a.context
  if (context) out.context = context
  const cost = b.cost ?? a.cost
  if (cost) out.cost = cost
  return out
}

interface Committer {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
}

/** Writes `usage` and the agent's id onto the Dispatch, when it is still open and the agent reported any. The state is
 *  read right before the commit, with no await between. */
export async function recordExternalUsage(c: Committer, dispatchId: string, agentId: string, usage: AcpUsage | undefined): Promise<void> {
  if (usage === undefined) return
  const s = c.getState()
  const d = s.dispatches.find((x) => x.id === dispatchId)
  if (!d || d.outcome || d.endedAt) return
  await c.setState({ ...s, dispatches: s.dispatches.map((x) => (x.id === dispatchId ? { ...x, externalUsage: { agentId, ...usage } } : x)) })
}
