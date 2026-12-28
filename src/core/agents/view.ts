// The agents as `astera agents list` and `inspect` show them (universal agents Task 6): one row per catalog entry, then
// one per registration that matches no preset (`custom.<ext id>`), each with the accounts or registrations that are
// its instances and the roles it may take. Pure: nothing here starts a process or reads a file, so the Host, the CLI's
// `agents capabilities --json` and the later eligibility read all build the same rows.
import { ACP_CONTRACT, EVIDENCE, type EvidenceRecord } from './evidence'
import { BUILTIN_CATALOG, catalogIdOf, customEntry, declaredEntry, installGuideFor, orphanEntry } from './catalog'
import { DECLARED_AGENT_KEY, declaredAgents } from './declared'
import { bestState, externalStateOf, nativeStateOf, unregisteredStateOf, type AgentState, type AgentStateInput } from './agentState'
import { resolveAgent, type AdmissionContext, type AgentInstance, type RoleAdmission } from './resolve'
import { ROLES, type AgentCapabilities, type AgentDescriptor, type AgentKind, type CatalogEntry, type Role } from './types'
import type { Provider } from '../providers/meta'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'

export interface AgentRow {
  agentId: string
  name: string
  kind: AgentKind
  stage: CatalogEntry['stage']
  source: AgentDescriptor['source']
  instances: AgentInstance[]
  roles: Record<Role, RoleAdmission>
  /** Whether the agent may coordinate a Run from a chat session; only on a row whose entry implements it. */
  chatCoordinator?: RoleAdmission
  notice?: string
  /** The fields below come only with `state` input (the Host's list and inspect), not from offline `agents capabilities`. */
  state?: AgentState
  /** Whether the program is there: the instances' lookup, or main's search for an agent nobody registered. Absent when unknown. */
  found?: boolean
  /** When main's startup search ran. */
  foundAt?: string
  path?: string
  install?: { docs: string; command?: string }
}

/** A row with every capability of its entry and the evidence records its statuses rest on (`agents inspect`). */
export interface AgentDetail extends AgentRow {
  capabilities: AgentCapabilities
  evidence: Omit<EvidenceRecord, 'agentId'>[]
}

/** An account as the rows read it: which provider's. */
export interface AccountRef {
  id: string
  provider: Provider
}

/** Why a row with no instance takes no role: a native agent needs an account, an ACP one a registration. */
const NO_ACCOUNT = 'AUTH_REQUIRED: no account of this provider is in Astera; add one in Settings › Accounts'
const NO_REGISTRATION = 'NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents'

/** The registration as an instance: its id, name, command, arguments and preset, whether a person confirmed it (only when trust is
 *  known: `trusted` is not null), and the names of its variables with whether each is secret. A value, a plain one included, is never part of it. */
function externalOf(r: ExternalReviewer, trusted: ReadonlySet<string> | null, s?: AgentStateInput): AgentInstance {
  const preset = presetOf(r)
  const st = s !== undefined ? externalStateOf(r, trusted, s) : undefined
  return {
    kind: 'external',
    id: r.id,
    name: r.name,
    command: r.command,
    args: [...r.args],
    ...(preset !== null ? { preset } : {}),
    ...(trusted !== null ? { trusted: trusted.has(r.id) } : {}),
    env: (r.env ?? []).map((v) => ({ name: v.name, secret: v.secret })),
    ...(st !== undefined ? { state: st.state, found: st.found, ...(st.lastCheck !== undefined ? { lastCheck: st.lastCheck } : {}) } : {})
  }
}

/** The row's state fields: the best instance's state, where the program was found and how to install it. */
function stateFieldsOf(entry: CatalogEntry, instances: AgentInstance[], s: AgentStateInput): Partial<AgentRow> {
  const externals = instances.flatMap((i) => (i.kind === 'external' && i.state !== undefined ? [i] : []))
  let base: { state: AgentState; found?: boolean; path?: string }
  if (externals.length > 0) {
    base = {
      state: bestState(externals.map((i) => i.state as AgentState)),
      found: externals.some((i) => i.found === true),
      path: externals[0].command
    }
  } else if (entry.provider !== undefined) {
    const accountCount = instances.reduce((n, i) => n + (i.kind === 'account' ? i.accountIds.length : 0), 0)
    base = nativeStateOf(entry.id as 'claude' | 'codex', accountCount, s)
  } else base = unregisteredStateOf(entry.id, s)
  const install = installGuideFor(entry, s.platform)
  return {
    state: base.state,
    ...(base.found !== undefined ? { found: base.found } : {}),
    ...(s.search !== null ? { foundAt: s.search.searchedAt } : {}),
    ...(base.path !== undefined ? { path: base.path } : {}),
    ...(install !== undefined ? { install } : {})
  }
}

function rowOf(entry: CatalogEntry, instances: AgentInstance[], ctx: AdmissionContext, s?: AgentStateInput): AgentRow {
  const roles =
    instances.length > 0
      ? resolveAgent(entry, instances[0], ctx).roles
      : (Object.fromEntries(
          ROLES.map((role) => [
            role,
            { role, eligible: false, status: entry.capabilities.roles[role].status, reason: entry.kind === 'native' ? NO_ACCOUNT : NO_REGISTRATION }
          ])
        ) as Record<Role, RoleAdmission>)
  const cc = entry.capabilities.chatCoordinator
  const chatCoordinator: RoleAdmission | undefined =
    cc.status === 'unsupported'
      ? undefined
      : instances.length > 0
        ? resolveAgent(entry, instances[0], ctx).chatCoordinator
        : { role: 'coordinator', eligible: false, status: cc.status, reason: NO_REGISTRATION }
  return {
    agentId: entry.id,
    name: entry.name,
    kind: entry.kind,
    stage: entry.stage,
    source: entry.source,
    instances,
    roles,
    ...(chatCoordinator !== undefined ? { chatCoordinator } : {}),
    ...(entry.notice !== undefined ? { notice: entry.notice } : {}),
    ...(s !== undefined ? stateFieldsOf(entry, instances, s) : {})
  }
}

/** Catalog entries first in catalog order, then `custom.*` in registration order. A native entry's one instance holds
 *  every account of its provider; an ACP entry has one instance per registration of it. A row's roles are its first
 *  instance's, resolved with nothing installed asked (not checked) outside any sandbox. */
export function agentRows(input: { accounts: AccountRef[]; registrations: ExternalReviewer[]; platform: NodeJS.Platform; trusted: ReadonlySet<string> | null; state?: AgentStateInput }): AgentRow[] {
  const ctx: AdmissionContext = { platform: input.platform, jobSandboxed: false, callerSandboxed: false }
  const rows: AgentRow[] = []
  for (const entry of BUILTIN_CATALOG) {
    const instances: AgentInstance[] = []
    if (entry.provider !== undefined) {
      const accountIds = input.accounts.filter((a) => a.provider === entry.provider).map((a) => a.id)
      if (accountIds.length > 0) instances.push({ kind: 'account', provider: entry.provider, accountIds })
    } else {
      for (const r of input.registrations) if (catalogIdOf(r) === entry.id) instances.push(externalOf(r, input.trusted, input.state))
    }
    rows.push(rowOf(entry, instances, ctx, input.state))
  }
  // The agents plugins declare (provider plugin SDK §7): each live one, and an asleep one a registration is of
  const list = declaredAgents()
  const instancesOf = (key: string): AgentInstance[] => input.registrations.filter((r) => r.plugin === key).map((r) => externalOf(r, input.trusted, input.state))
  for (const a of list.agents) {
    const instances = instancesOf(a.key)
    if (a.dormant === null || instances.length > 0) rows.push(rowOf(declaredEntry(a), instances, ctx, input.state))
  }
  // A registration whose declared agent the list does not hold: one row per key, saying why it takes no role
  for (const key of new Set(input.registrations.flatMap((r) => (r.plugin !== undefined && !list.agents.some((a) => a.key === r.plugin) ? [r.plugin] : [])))) {
    const instances = instancesOf(key)
    rows.push(rowOf(orphanEntry(key, (instances[0] as { name: string }).name, orphanNotice(key)), instances, ctx, input.state))
  }
  for (const r of input.registrations) {
    const id = catalogIdOf(r)
    if (id.startsWith('custom.')) rows.push(rowOf(customEntry(id, r.name), [externalOf(r, input.trusted, input.state)], ctx, input.state))
  }
  return rows
}

/** Why the list holds no declared agent `key` that a registration is of: not read here (the offline CLI), the plugin gone,
 *  or the plugin no longer declaring it. */
function orphanNotice(key: string): string | undefined {
  const list = declaredAgents()
  if (!list.read) return "the plugins' list was not read here"
  const plugin = list.plugins.find((p) => p.id === key.slice(0, key.indexOf(':')))
  return plugin !== undefined ? `${plugin.displayName} no longer adds it` : undefined
}

/** The entry a row is of: a built-in one, a registered agent's `custom.<ext id>`, a declared agent's, or for a declared key
 *  the list no longer holds, an orphan's. */
export function rowEntryOf(row: Pick<AgentRow, 'agentId' | 'name' | 'notice'>): CatalogEntry | undefined {
  if (row.agentId.startsWith('custom.')) return customEntry(row.agentId, row.name)
  if (DECLARED_AGENT_KEY.test(row.agentId)) {
    const d = declaredAgents().agents.find((a) => a.key === row.agentId)
    return d !== undefined ? declaredEntry(d) : orphanEntry(row.agentId, row.name, row.notice)
  }
  return BUILTIN_CATALOG.find((e) => e.id === row.agentId)
}

/** The row an id names: a catalog id, `custom.<ext id>`, or a bare ext id, which is the row its registration is under. */
export function findAgent(rows: readonly AgentRow[], id: string): AgentRow | undefined {
  if (/^ext_[0-9a-f]{8}$/.test(id)) return rows.find((r) => r.instances.some((i) => i.kind === 'external' && i.id === id))
  return rows.find((r) => r.agentId === id)
}

/** The row with its entry's capabilities and evidence: a custom or declared agent's are the generic ACP contract's. */
export function agentDetail(row: AgentRow): AgentDetail {
  // A declared agent's, as a custom one's, rest on the generic ACP contract
  const custom = row.agentId.startsWith('custom.') || DECLARED_AGENT_KEY.test(row.agentId)
  const entry = rowEntryOf(row)
  if (entry === undefined) throw new Error(`no catalog entry for ${row.agentId}`)
  const evidence = custom
    ? ACP_CONTRACT.map((r) => ({ capability: r.capability, evidence: r.evidence }))
    : EVIDENCE.filter((r) => r.agentId === row.agentId).map((r) => ({ capability: r.capability, evidence: r.evidence }))
  return { ...row, capabilities: entry.capabilities, evidence }
}

export type AgentCommandName = 'agents-list' | 'agents-inspect' | 'agents-doctor' | 'agents-check-record'

/** The commands as the Host answers them (host/agents.ts); the command layer only refuses a probe to an agent, and
 *  `agents-check-record` to anyone but the app, first. `accounts` is the command layer's account list, read only by the commands that need it. */
export interface AgentCommands {
  command(a: { cmd: AgentCommandName; args: Record<string, unknown>; accounts(): Promise<AccountRef[]>
    /** Only the public `agents list` and `inspect` set it: the Host then gathers the state of every agent (search, last Tests,
     *  stored secret names, where each program is). Internal readers of the rows leave it out and get today's rows, at no cost. */
    withState?: boolean
  }): Promise<{ status: number; body: unknown }>
  /** Whether the registration `id` names is hidden (out of the account list), which the rows do not carry: a Job-making
   *  command refuses it as a coordinator (release step 2). False for an id nothing has, and when the registrations
   *  cannot be read, which `agents-list` has already answered. */
  registrationHidden?(id: string): Promise<boolean>
}
