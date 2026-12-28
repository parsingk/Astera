// The agents the installed plugins declare, read from the Host's `plugins-list` answer the same way in the Host, in main
// and in the renderer (provider plugin SDK design §5): each process holds one list, which every catalog, picker and start
// reads. An agent whose plugin cannot run it now is listed asleep, with why, so a registration made from it says so
// instead of vanishing. Node-free: the renderer imports this.
import { agentDeclarationsOf, type AgentDeclaration } from '../plugins/agentDeclarations'
import { pluginFolderName } from '../plugins/manifest'
import { BUILTIN_IDENTITIES, declarationIdentities } from './programIdentity'
import type { Message } from '../i18n'
import { DECLARED_AGENT_KEY } from './declaredKey'

export { DECLARED_AGENT_KEY } from './declaredKey'

/** Why a declared agent cannot run now: its plugin is off, revoked, in Safe Mode, will not run on this Astera, was not
 *  granted agents.register; it runs a program Astera has built in since; or another plugin installed first runs it. */
export type DormantCode = 'off' | 'revoked' | 'safe-mode' | 'incompatible' | 'not-granted' | 'built-in' | 'conflict'

export interface DeclaredAgent extends AgentDeclaration {
  /** `<plugin id>:<agent id>`: what a registration made from it keeps. */
  key: string
  plugin: { id: string; displayName: string; folder: string; dir: string; installedAt: number }
  dormant: { code: DormantCode; reason: string } | null
}

export interface DeclaredAgentList {
  agents: readonly DeclaredAgent[]
  /** Every installed plugin, so a registration can tell a plugin removed from one that no longer declares its agent, with
   *  its version when the list says it (the agent list says it beside the plugin's name). */
  plugins: readonly { id: string; displayName: string; version?: string }[]
  /** False until a list was read: nothing is known yet, which is not the same as no plugin declaring anything. */
  read: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const programOf = (identity: string): string => identity.replace(/^\w+:/, '')

/** The declared agents of a `plugins-list` answer, each declaration checked again (a malformed one is left out) and put to
 *  sleep when its plugin cannot run it now. Unread when the answer has no list. */
export function declaredAgentsOf(body: unknown): DeclaredAgentList {
  const rows = isRecord(body) && Array.isArray(body.plugins) ? body.plugins.filter(isRecord) : null
  if (rows === null) return { agents: [], plugins: [], read: false }
  const safeMode = isRecord(body) && body.safeMode === true
  const plugins: { id: string; displayName: string; version?: string }[] = []
  const agents: DeclaredAgent[] = []
  for (const o of rows) {
    if (typeof o.id !== 'string' || typeof o.dir !== 'string') continue
    const displayName = typeof o.displayName === 'string' ? o.displayName : o.id
    plugins.push({ id: o.id, displayName, ...(typeof o.version === 'string' ? { version: o.version } : {}) })
    const declared = isRecord(o.contributes) ? agentDeclarationsOf(o.contributes.agents, [], { keepBuiltIn: true }) : []
    const plugin = { id: o.id, displayName, folder: pluginFolderName(o.id), dir: o.dir, installedAt: typeof o.installedAt === 'number' ? o.installedAt : 0 }
    const asleep = ((): DeclaredAgent['dormant'] => {
      if (safeMode) return { code: 'safe-mode', reason: 'Astera is in Safe Mode, which runs no plugin' }
      if (typeof o.revoked === 'string') return { code: 'revoked', reason: `${displayName} was revoked: ${o.revoked}` }
      if (o.enabled !== true) return { code: 'off', reason: `${displayName} is turned off` }
      if (o.status === 'incompatible') return { code: 'incompatible', reason: typeof o.reason === 'string' ? o.reason : `${displayName} does not run on this Astera` }
      if (!strings(o.permissions).includes('agents.register')) return { code: 'not-granted', reason: `${displayName} was not granted agents.register` }
      return null
    })()
    for (const d of declared) {
      const builtIn = declarationIdentities(d).find((x) => BUILTIN_IDENTITIES.has(x))
      const dormant = asleep ?? (builtIn !== undefined ? { code: 'built-in' as const, reason: `${programOf(builtIn)} is an agent Astera has built in now; add it from Settings` } : null)
      agents.push({ ...d, key: `${o.id}:${d.id}`, plugin, dormant })
    }
  }
  // Two plugins on one program (installed before Astera refused it): the one installed first runs it, the other sleeps.
  // One that cannot run it now (turned off, not granted, incompatible, or asleep itself) leaves it to the other
  for (const a of agents) {
    if (a.dormant !== null) continue
    const mine = declarationIdentities(a)
    const first = agents.find(
      (b) =>
        b.plugin.id !== a.plugin.id &&
        b.dormant === null &&
        (b.plugin.installedAt < a.plugin.installedAt || (b.plugin.installedAt === a.plugin.installedAt && b.plugin.id < a.plugin.id)) &&
        declarationIdentities(b).some((x) => mine.includes(x))
    )
    if (first !== undefined) {
      const shared = declarationIdentities(first).find((x) => mine.includes(x)) as string
      a.dormant = { code: 'conflict', reason: `${first.plugin.displayName} adds an agent that runs ${programOf(shared)} already` }
    }
  }
  return { agents, plugins, read: true }
}

let held: DeclaredAgentList = { agents: [], plugins: [], read: false }
const listeners = new Set<() => void>()

/** Takes `list` as this process's list of declared agents, and tells each listener. */
export function setDeclaredAgents(list: DeclaredAgentList): void {
  held = list
  for (const l of listeners) l()
}

/** This process's list of declared agents: unread until one is set. */
export const declaredAgents = (): DeclaredAgentList => held

/** The declared agent with `key`, asleep or not. */
export const declaredAgentOf = (key: string): DeclaredAgent | undefined => held.agents.find((a) => a.key === key)

/** Why the running work of the declared agent `key` ends now (§8): its plugin was revoked, known bad, or Safe Mode is on.
 *  Null for anything else, a turn off or a removal included, which waits for the work to end. */
export function declaredStopOf(key: string | undefined): string | null {
  const a = key === undefined ? undefined : declaredAgentOf(key)
  return a?.dormant?.code === 'revoked' || a?.dormant?.code === 'safe-mode' ? a.dormant.reason : null
}

/** Calls `listener` each time the list is set; the returned function stops it. */
export function subscribeDeclaredAgents(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The folder in the home folder each declared agent's accounts are under: `<root>/<plugin folder>+<agent id>`. */
export const DECLARED_ACCOUNTS_ROOT = '.astera-agent-accounts'

/** Why the account registration `r` of `a` cannot start: a variable of it names a folder of `a`'s accounts, and `a` no
 *  longer declares accounts under that variable (an update took its `account` away, or renamed `homeEnv`). Such an account
 *  must not start on the PC's own sign-in instead. Null for any other registration. */
export function declaredAccountRefusal(r: { name: string; env?: ReadonlyArray<{ name: string; secret: boolean; value?: string }> }, a: DeclaredAgent): string | null {
  const mark = `/${DECLARED_ACCOUNTS_ROOT}/${a.plugin.folder}+${a.id}/`.toLowerCase()
  const own = (r.env ?? []).find((v) => !v.secret && typeof v.value === 'string' && `${v.value.replace(/\\/g, '/')}/`.toLowerCase().includes(mark))
  if (own === undefined || own.name === a.account?.homeEnv) return null
  return `${r.name} is an account of ${a.name}, and ${a.plugin.displayName} no longer gives it accounts`
}

/** The declared agent a registration starts on `side`, or why it cannot, each case in its own words. */
export function declaredStartOf(
  r: { plugin?: string; name: string; env?: ReadonlyArray<{ name: string; secret: boolean; value?: string }> },
  side: 'acp' | 'terminal'
): { ok: true; agent: DeclaredAgent } | { ok: false; error: string; code: 'PLUGIN_AGENT_UNAVAILABLE' } {
  const no = (error: string) => ({ ok: false as const, error, code: 'PLUGIN_AGENT_UNAVAILABLE' as const })
  if (r.plugin === undefined) return no(`${r.name} does not come from a plugin`)
  if (!held.read) return no(`${r.name} comes from a plugin, and Astera has not read the plugins' list yet; try again in a moment`)
  const at = r.plugin.indexOf(':')
  const pluginId = r.plugin.slice(0, at)
  const agentId = r.plugin.slice(at + 1)
  const plugin = held.plugins.find((p) => p.id === pluginId)
  if (!plugin) return no(`${r.name} comes from the plugin ${pluginId}, which is not installed`)
  const agent = declaredAgentOf(r.plugin)
  if (!agent) return no(`${r.name} comes from ${plugin.displayName}, which no longer adds an agent ${agentId}`)
  if (agent.dormant) return no(`${r.name} cannot start: ${agent.dormant.reason}`)
  if (agent[side] === undefined) return no(`${r.name} has no ${side === 'acp' ? 'chat' : 'terminal'} side in ${plugin.displayName}`)
  const account = declaredAccountRefusal(r, agent)
  if (account !== null) return no(account)
  return { ok: true, agent }
}

/** Why the declared agent `key` cannot be registered now, in the words Settings › Agents shows; null when it can. */
export function declaredRefusal(key: string): Message | null {
  const list = declaredAgents()
  if (!list.read) return { key: 'agentList.declared.notRead' }
  const pluginId = key.includes(':') ? key.slice(0, key.indexOf(':')) : key
  const plugin = DECLARED_AGENT_KEY.test(key) ? list.plugins.find((p) => p.id === pluginId) : undefined
  if (plugin === undefined) return { key: 'agentList.orphan.not-installed', params: { plugin: pluginId } }
  const agent = declaredAgentOf(key)
  if (agent === undefined) return { key: 'agentList.orphan.dropped', params: { plugin: plugin.displayName } }
  return agent.dormant === null ? null : { key: `agentList.dormant.${agent.dormant.code}`, params: { plugin: plugin.displayName } }
}
