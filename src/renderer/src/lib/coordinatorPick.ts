// The coordinator pick of New Run and the source-Job screen (universal agents, app agent coordinator Task 6): what the
// pick sends to the Host, which agents it marks unverified, and when agents are offered at all. Node-free.
import { isTerminalPreset } from '../../../core/agents/detect'
import { declaredAgentOf } from '../../../core/agents/declared'
import { HOST_FEATURE_AGENT_COORDINATOR, HOST_FEATURE_CHAT_COORDINATOR } from '../../../core/host/protocol'
import type { McpAccess } from '../../../core/types'
import type { AgentLimitChoice } from '../../../core/agentTerminals/limitChoice'
import type { CommandReply } from './orchDoor'
import type { PickItem, SessionPick } from './sessionPick'

/** How a registered agent coordinates: from a terminal session (the default) or a chat session that Astera's tools are handed to. */
export type CoordinatorKind = 'terminal' | 'chat'

/** The coordinator fields a create sends. An account pick is `coordinatorAccount`; an agent pick is `coordinatorAgent`
 *  with the Claude/Codex worker account it may hand work to, when one is picked, and the limit auto-resume choice when given. The two never go together. */
export function coordinatorArgsOf(
  pick: SessionPick, workerAccountId: string | null, limitResume?: AgentLimitChoice, kind?: CoordinatorKind
): { coordinatorAccount: string } | { coordinatorAgent: string; workerAccount?: string; coordinatorLimitResume?: AgentLimitChoice; coordinatorKind?: 'chat' } {
  if (pick.kind === 'account') return { coordinatorAccount: pick.id }
  return {
    coordinatorAgent: pick.id,
    ...(workerAccountId !== null && workerAccountId !== '' ? { workerAccount: workerAccountId } : {}),
    // A chat coordinator has no terminal to roll over, so it never sends the limit choice
    ...(kind === 'chat' ? { coordinatorKind: 'chat' as const } : {}),
    // Release step 9: an Antigravity coordinator's limit auto-resume, when the person ticked it
    ...(kind !== 'chat' && limitResume !== undefined ? { coordinatorLimitResume: limitResume } : {})
  }
}

/** The `ref`s of the coordinator entries an `agents-eligible --role coordinator` answer gives the status `unverified`, per
 *  session kind (an entry with no `kind` is a terminal one). Empty for a refusal or an answer that is not a list. */
export function unverifiedCoordinators(reply: CommandReply): { terminal: ReadonlySet<string>; chat: ReadonlySet<string> } {
  const terminal = new Set<string>()
  const chat = new Set<string>()
  if (reply.status < 200 || reply.status >= 300 || !Array.isArray(reply.body)) return { terminal, chat }
  for (const e of reply.body as unknown[]) {
    if (typeof e !== 'object' || e === null) continue
    const o = e as Record<string, unknown>
    if (o.role === 'coordinator' && o.status === 'unverified' && typeof o.ref === 'string' && o.ref !== '') (o.kind === 'chat' ? chat : terminal).add(o.ref)
  }
  return { terminal, chat }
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

/** Whether the Host takes a chat coordinator: agents are offered at all and it announces `chat-coordinator`. */
export function chatHostOffered(a: { agentsOffered: boolean; hostFeatures: readonly string[] | null }): boolean {
  return a.agentsOffered && a.hostFeatures !== null && a.hostFeatures.includes(HOST_FEATURE_CHAT_COORDINATOR)
}

/** Whether chat coordinators are offered: the Host takes them and MCP access is "Read and control" (the Host refuses one otherwise). */
export function chatCoordinatorsOffered(a: { chatHost: boolean; mcpAccess: McpAccess | null }): boolean {
  return a.chatHost && a.mcpAccess === 'control'
}

/** The session kind a pick coordinates from: a chat only agent (a custom registration) is chat; one with a terminal
 *  session too follows the choice while chat is offered; an account, Claude and Codex are terminal. */
export function coordinatorKindOf(item: PickItem | undefined, chosen: CoordinatorKind, chatOffered: boolean): CoordinatorKind {
  if (item === undefined || item.pick.kind !== 'agent') return 'terminal'
  if (item.kind === 'custom') return 'chat'
  // A plugin's agent coordinates from the side of the list it was picked from (declaredCoordinates)
  if (item.kind === 'plugin') return chatOffered ? 'chat' : 'terminal'
  if (isTerminalPreset(item.kind)) return chatOffered ? chosen : 'terminal'
  return 'terminal'
}

/** Whether the terminal or chat choice is drawn: for an agent that has both kinds, while chat is offered. */
export function kindToggleShown(item: PickItem | undefined, chatOffered: boolean): boolean {
  return chatOffered && item !== undefined && item.pick.kind === 'agent' && isTerminalPreset(item.kind)
}

/** Whether the declared agent `key` may coordinate from `side` (provider plugin SDK §7): only with the coordinator claim,
 *  from a chat side, or from a terminal side whose working and waiting Astera reads (osc7501). */
export function declaredCoordinates(key: string | undefined, side: CoordinatorKind): boolean {
  const a = key !== undefined ? declaredAgentOf(key) : undefined
  if (a === undefined || !a.roles.includes('coordinator')) return false
  return side === 'chat' ? a.acp !== undefined : a.terminal?.status === 'osc7501'
}
