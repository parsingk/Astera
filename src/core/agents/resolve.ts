// Which roles an agent instance may take, from the catalog entry, what is installed, what the agent declared at
// `initialize`, and policy (universal agents spec 3.2). It only narrows: a status is never raised above the catalog's.
import type { HandshakeFacts } from '../acp/handshake'
import type { AgentCheck } from './agentChecks'
import type { AgentState } from './agentStateNames'
import type { Provider } from '../providers/meta'
import type { PresetKey } from '../settings/externalReviewers'
import type { AgentCapabilities, Availability, Capability, CatalogEntry, ResumeKind, Role } from './types'
import { ROLES } from './types'

export type AgentInstance =
  | { kind: 'account'; provider: Provider; accountIds: string[] }
  | { kind: 'external'; id: string; name: string; command: string; args: string[]; preset?: PresetKey; trusted?: boolean; env?: { name: string; secret: boolean }[]; state?: AgentState; found?: boolean; lastCheck?: AgentCheck }

export interface AdmissionContext {
  platform: NodeJS.Platform
  /** undefined: not checked. */
  installed?: boolean
  /** Carried for display; no version floor is applied here (checkAgentVersion does that at spawn). */
  version?: string | null
  handshake?: HandshakeFacts
  jobSandboxed: boolean
  callerSandboxed: boolean
}

export interface RoleAdmission {
  role: Role
  eligible: boolean
  status: Availability
  reason?: string
}

export interface ResolvedAgent {
  agentId: string
  instance: AgentInstance
  roles: Record<Role, RoleAdmission>
  /** Whether the agent may coordinate a Run from a chat session: the coordinator role by its `chatCoordinator` capability. */
  chatCoordinator: RoleAdmission
  capabilities: AgentCapabilities
}

function narrowed<T>(c: Capability<T>, reason: string, value?: T): Capability<T> {
  if (c.status === 'unsupported') return c
  const n: Capability<T> = { status: 'unsupported', reason }
  if (value !== undefined) n.value = value
  return n
}

function withHandshake(caps: AgentCapabilities, h: HandshakeFacts): AgentCapabilities {
  const out = { ...caps }
  if (!h.loadSession && !h.sessionCapabilities.resume) {
    // Astera restarts it from its own record (checkpoint): the status and evidence stay, the way to resume changes.
    if (caps.resume.status !== 'unsupported') {
      out.resume = { ...caps.resume, value: 'checkpoint-restart', reason: 'the agent declared neither loadSession nor session resume at initialize: Astera restarts it from its record' }
    } else out.resume = narrowed<ResumeKind>(caps.resume, 'the agent declared neither loadSession nor session resume at initialize', 'none')
  }
  // stdio is mandatory in ACP v1, so a handshake that parsed always declares one; kept as the rule's data.
  if (!h.mcp.stdio && !h.mcp.http && !h.mcp.sse) out.mcp = narrowed(caps.mcp, 'the agent declared no MCP transport at initialize')
  return out
}

/** Why the instance itself cannot run any role, if it cannot. */
function instanceBlock(instance: AgentInstance, ctx: AdmissionContext): string | undefined {
  if (ctx.installed === false) return 'NOT_INSTALLED: the agent program was not found'
  if (instance.kind === 'account' && instance.accountIds.length === 0) return 'AUTH_REQUIRED: no account is signed in for this provider'
  return undefined
}

/** Why policy keeps an instance out of a role, if it does. Native sandboxing is supported; an external agent has none. */
function policyBlock(instance: AgentInstance, role: Role, ctx: AdmissionContext): string | undefined {
  if (instance.kind !== 'external') return undefined
  if (ctx.jobSandboxed && (role === 'worker' || role === 'reviewer')) return 'this Job runs in a sandbox, and an external agent cannot be sandboxed'
  if (ctx.callerSandboxed && role === 'worker') return 'a sandboxed caller cannot delegate to an external agent (sandbox)'
  return undefined
}

export function resolveAgent(entry: CatalogEntry, instance: AgentInstance, ctx: AdmissionContext): ResolvedAgent {
  const capabilities = ctx.handshake ? withHandshake(entry.capabilities, ctx.handshake) : entry.capabilities
  const block = instanceBlock(instance, ctx)
  const roles = {} as Record<Role, RoleAdmission>
  for (const role of ROLES) {
    const c = entry.capabilities.roles[role]
    const blocked = block ?? (c.status === 'unsupported' ? (c.reason ?? 'not supported') : policyBlock(instance, role, ctx))
    roles[role] = blocked === undefined ? { role, eligible: true, status: c.status } : { role, eligible: false, status: c.status, reason: blocked }
  }
  const cc = entry.capabilities.chatCoordinator
  const ccBlocked = block ?? (cc.status === 'unsupported' ? (cc.reason ?? 'not supported') : policyBlock(instance, 'coordinator', ctx))
  const chatCoordinator: RoleAdmission =
    ccBlocked === undefined ? { role: 'coordinator', eligible: true, status: cc.status } : { role: 'coordinator', eligible: false, status: cc.status, reason: ccBlocked }
  return { agentId: entry.id, instance, roles, chatCoordinator, capabilities }
}
