// What an external agent reported about its own usage, put on its Dispatch (universal agents Task 21c). The record is
// the agent's own words in the agent's own units: nothing is priced here, and it is never added to an account's tokens.
import type { AcpUsage } from '../../acp/client'
import type { OrchState } from '../state'

// Moved to acp/usage.ts, where the client takes it from too
export { mergeUsage } from '../../acp/usage'

interface Committer {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
}

/** Writes `usage` and the agent's id onto the Dispatch, when the agent reported any. By default only while the Dispatch is
 *  open; `closed: true` also writes onto one that has ended, which a cancel closes before the turn's end is seen: the field is
 *  a fact about what the attempt used, and adds nothing else to a closed record. Writes nothing when the record already holds
 *  the same. The state is read right before the commit, with no await between. */
export async function recordExternalUsage(
  c: Committer,
  dispatchId: string,
  agentId: string,
  usage: AcpUsage | undefined,
  o: { closed?: boolean } = {}
): Promise<void> {
  if (usage === undefined) return
  const s = c.getState()
  const d = s.dispatches.find((x) => x.id === dispatchId)
  if (!d || (o.closed !== true && (d.outcome || d.endedAt))) return
  const next = { agentId, ...usage }
  if (JSON.stringify(d.externalUsage) === JSON.stringify(next)) return
  await c.setState({ ...s, dispatches: s.dispatches.map((x) => (x.id === dispatchId ? { ...x, externalUsage: next } : x)) })
}
