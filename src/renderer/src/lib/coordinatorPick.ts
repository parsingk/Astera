// The coordinator pick of New Run and the source-Job screen (universal agents, app agent coordinator Task 6): what the
// pick sends to the Host, which agents it marks unverified, and when agents are offered at all. Node-free.
import { HOST_FEATURE_AGENT_COORDINATOR } from '../../../core/host/protocol'
import type { AgentLimitChoice } from '../../../core/agentTerminals/limitChoice'
import type { CommandReply } from './orchDoor'
import type { SessionPick } from './sessionPick'

/** The coordinator fields a create sends. An account pick is `coordinatorAccount`; an agent pick is `coordinatorAgent`
 *  with the Claude/Codex worker account it may hand work to, when one is picked, and the limit auto-resume choice when given. The two never go together. */
export function coordinatorArgsOf(
  pick: SessionPick, workerAccountId: string | null, limitResume?: AgentLimitChoice
): { coordinatorAccount: string } | { coordinatorAgent: string; workerAccount?: string; coordinatorLimitResume?: AgentLimitChoice } {
  if (pick.kind === 'account') return { coordinatorAccount: pick.id }
  return {
    coordinatorAgent: pick.id,
    ...(workerAccountId !== null && workerAccountId !== '' ? { workerAccount: workerAccountId } : {}),
    // Release step 9: an Antigravity coordinator's limit auto-resume, when the person ticked it
    ...(limitResume !== undefined ? { coordinatorLimitResume: limitResume } : {})
  }
}

/** The `ref`s of the coordinator entries an `agents-eligible --role coordinator` answer gives the status `unverified`.
 *  Empty for a refusal or an answer that is not a list. */
export function unverifiedCoordinators(reply: CommandReply): ReadonlySet<string> {
  const out = new Set<string>()
  if (reply.status < 200 || reply.status >= 300 || !Array.isArray(reply.body)) return out
  for (const e of reply.body as unknown[]) {
    if (typeof e !== 'object' || e === null) continue
    const o = e as Record<string, unknown>
    // A chat coordinator entry (`kind: 'chat'`) has a status of its own; this set is of the terminal pick
    if (o.kind === 'chat') continue
    if (o.role === 'coordinator' && o.status === 'unverified' && typeof o.ref === 'string' && o.ref !== '') out.add(o.ref)
  }
  return out
}

/** An agent pick that is no longer offered (agents stopped being offered after it was made): the screen resets it. */
export function staleAgentPick(value: SessionPick | null, agentsOffered: boolean): boolean {
  return value?.kind === 'agent' && !agentsOffered
}

/** Whether the screen lists Antigravity and OpenCode as coordinators: this computer's Host only (a paired Runtime's
 *  registrations are its own), with agent sessions on, and a Host that announces `agent-coordinator` (an older Host left
 *  running would ignore the field). */
export function agentCoordinatorsOffered(a: { remote: boolean; agentSessions: boolean; hostFeatures: readonly string[] | null }): boolean {
  return !a.remote && a.agentSessions && a.hostFeatures !== null && a.hostFeatures.includes(HOST_FEATURE_AGENT_COORDINATOR)
}
