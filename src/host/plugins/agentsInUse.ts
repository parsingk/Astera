// What uses the agents a plugin declares (provider plugin SDK §8): the Host's answer to the plugin manager's question
// before an update, a turn off or a removal, and the sessions Safe Mode and a revocation end at once. A declared agent's
// sessions are found by their catalog id, which is the agent's key `<plugin id>:<agent id>` (catalogIdOf), so a session
// of an agent its plugin no longer declares is still found by the plugin's id.
import { declaredAgentsOf, setDeclaredAgents, type DeclaredAgentList, type DormantCode } from '../../core/agents/declared'
import type { PluginAuditRecord } from '../../core/plugins/pluginAudit'
import type { HostSession } from '../../core/orchestration/command'
import { defaultSessionTitle } from '../../core/sessions/title'
import type { OrchState } from '../../core/orchestration/state'
import type { ExternalReviewer } from '../../core/settings/externalReviewers'
import type { AgentsInUse } from './manager'

type SessionRow = Pick<HostSession, 'id' | 'kind' | 'title' | 'alive' | 'agent'> & { cwd?: string | null }

/** A session's name as its tab shows it (agentTabTitle): its title, else its folder's name, else its id. */
const nameOf = (s: SessionRow): string => s.title ?? (s.cwd ? defaultSessionTitle(s.cwd) : s.id)

/** Whether a session's agent is one plugin `pluginId` declares. */
const ofPlugin = (s: SessionRow, pluginId: string): boolean => s.agent?.id.startsWith(`${pluginId}:`) === true

/** The live chats and terminals of plugin `pluginId`'s agents, by the name their tab shows,
 *  and the Tasks an agent of it works or reviews in this Host now: `inFlight` holds the Dispatches it runs, whose
 *  external agent or reviewer is a registration of one of those agents. */
export function agentsInUseOf(
  pluginId: string,
  o: { sessions: readonly SessionRow[]; inFlight: ReadonlySet<string>; state: OrchState | null; regs: readonly Pick<ExternalReviewer, 'id' | 'plugin'>[] }
): AgentsInUse {
  const sessions = o.sessions.filter((s) => s.alive && ofPlugin(s, pluginId)).map((s) => ({ id: s.id, title: nameOf(s), kind: s.kind, agent: s.agent?.id ?? '' }))
  const mine = new Set(o.regs.filter((r) => r.plugin?.startsWith(`${pluginId}:`) === true).map((r) => r.id))
  const busy = new Set<string>()
  for (const d of o.state?.dispatches ?? []) {
    if (!o.inFlight.has(d.id)) continue
    const reg = d.externalAgent?.id ?? d.externalReviewer?.id
    if (reg === undefined || !mine.has(reg)) continue
    busy.add(o.state?.tasks.find((t) => t.id === d.taskId)?.title ?? d.taskId)
  }
  return { sessions, busy: [...busy] }
}

/** The live sessions of a declared agent Safe Mode or a revocation has put to sleep: they end at once, the plugin now
 *  known bad or stopped with every other one. A person's turn off is not here: it waits for them (the manager's gate). */
export function sessionsToEnd(
  list: DeclaredAgentList,
  sessions: readonly SessionRow[]
): { id: string; title: string; plugin: string; agent: string; code: Extract<DormantCode, 'revoked' | 'safe-mode'> }[] {
  const asleep = new Map(list.agents.flatMap((a) => (a.dormant?.code === 'revoked' || a.dormant?.code === 'safe-mode' ? [[a.key, { a, code: a.dormant.code }] as const] : [])))
  return sessions.flatMap((s) => {
    const hit = s.alive && s.agent !== undefined ? asleep.get(s.agent.id) : undefined
    return hit ? [{ id: s.id, title: nameOf(s), plugin: hit.a.plugin.id, agent: hit.a.name, code: hit.code }] : []
  })
}

/** The Host's reading of the declared agents (§5, §8), called once at its start and after each change of the plugins: each
 *  read sets this process's list, and only the newest one is taken, so one that answers late never puts back a list since
 *  changed. The sessions of an agent Safe Mode or a revocation put to sleep end at once, each recorded; a revocation is
 *  told to the person by revokedWatch. Settles once those sessions were asked to end. Never throws. */
export function createDeclaredReader(d: {
  list(): Promise<{ status: number; body: unknown }>
  sessions(): readonly SessionRow[]
  record(e: PluginAuditRecord): void
  end(ids: readonly string[]): Promise<void>
  log(m: string): void
}): () => Promise<void> {
  let reads = 0
  return async () => {
    const ticket = ++reads
    let r: { status: number; body: unknown }
    try {
      r = await d.list()
    } catch (e) {
      return d.log(`plugins: the declared agents could not be read: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (ticket !== reads || r.status !== 200) return
    const list = declaredAgentsOf(r.body)
    setDeclaredAgents(list)
    const ending = sessionsToEnd(list, d.sessions())
    for (const s of ending)
      d.record({ plugin: s.plugin, event: 'stopped', by: 'host', detail: `ended the session ${s.title} of its agent ${s.agent}: ${s.code === 'revoked' ? 'the plugin was revoked' : 'Safe Mode is on'}` })
    if (ending.length > 0) await d.end(ending.map((s) => s.id))
  }
}
