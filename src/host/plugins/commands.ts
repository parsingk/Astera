// The Host's `plugins-*` commands (plugin runtime design P5): for this machine's app and CLI, the changes refused to an
// agent's shell, answered by the plugin manager. MCP, a remote controller and a plugin never get here: no plugins
// command is on their gates' lists. orch.ts calls this below the receipt line, so a change marks the one effect that
// keeps its receipt.
import type { OrchCaller } from '../../core/host/orchProtocol'
import type { PluginManager, PluginsAnswer } from './manager'
import type { PluginAudit, PluginAuditRecord } from '../../core/plugins/pluginAudit'
import { removalDetail } from './pluginRemoval'

export const PLUGIN_COMMANDS: ReadonlySet<string> = new Set([
  'plugins-inspect',
  'plugins-install',
  'plugins-list',
  'plugins-get',
  'plugins-enable',
  'plugins-disable',
  'plugins-remove',
  'plugins-logs',
  'plugins-doctor',
  'plugins-settings',
  'plugins-configure',
  'plugins-audit',
  // Phase 4: the signed catalog
  'plugins-catalog',
  'plugins-catalog-configure',
  'plugins-catalog-inspect',
  'plugins-catalog-install',
  'plugins-safe-mode',
  // PE-B part 1: the panel broker
  'plugins-grants',
  'plugins-revoke',
  'plugins-grant-origin',
  'plugins-panel',
  // PE-B part 3: astera plugins dev holds its install by the connection it calls on
  'plugins-dev-hold',
  // PE-D part 2b: an install from the catalog updating by itself
  'plugins-auto-update',
  // PE-E part 1: what is being installed, and a person's cancel of it
  'plugins-progress',
  'plugins-cancel'
])

/** The ones that change what is installed or whether it runs. */
export const PLUGIN_CHANGES: ReadonlySet<string> = new Set([
  'plugins-install',
  'plugins-enable',
  'plugins-disable',
  'plugins-remove',
  'plugins-configure',
  'plugins-catalog-configure',
  'plugins-catalog-install',
  'plugins-safe-mode',
  'plugins-revoke',
  'plugins-grant-origin',
  'plugins-dev-hold',
  'plugins-auto-update',
  'plugins-cancel'
])

/** Asked by the app alone: a grant made by the person answering a panel's prompt, and a panel's own calls, whose plugin
 *  main decided from the guest that sent them. */
const APP_ONLY: ReadonlySet<string> = new Set(['plugins-grant-origin', 'plugins-panel'])

/** What answers a panel's calls for the app (host/plugins/panelBroker.ts). */
export interface PanelCommands {
  command(args: Record<string, unknown>): Promise<PluginsAnswer>
  /** Cancels a plugin's requests in flight, or every plugin's. */
  cancelAll(plugin?: string): void
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Where an install came from, as the audit says it: a path, an npm spec with the version it was, or a package file with
 *  the start of its sha256. */
const sourceOf = (source: unknown): string => {
  const s = (source ?? {}) as Record<string, unknown>
  if (s.kind === 'npm') return `npm ${str(s.spec) ?? '?'} (${str(s.version) ?? '?'})`
  if (s.kind === 'file') return `${str(s.path) ?? '?'} sha256 ${(str(s.sha256) ?? '').slice(0, 12)}`
  if (s.kind === 'catalog') return `the catalog ${str(s.url) ?? '?'} sha256 ${(str(s.sha256) ?? '').slice(0, 12)}`
  return str(s.path) ?? '?'
}

/** The audit record of a change command's answer (Workspace & Plugin Platform V2 spec E3, "audit"), or null: a change
 *  that was made, or one refused (403). Names only: a setting's key, never its value. */
function changeRecord(cmd: string, args: Record<string, unknown>, by: string, answer: PluginsAnswer): PluginAuditRecord | null {
  // The coalesce key comes with it from pluginsCommand: a refusal repeated in a loop is one line and a count
  const body = (typeof answer.body === 'object' && answer.body !== null ? answer.body : {}) as Record<string, unknown>
  if (answer.status === 403) {
    const plugin = str(args.id) ?? str(args.path) ?? str(args.npm) ?? str(args.file) ?? '?'
    return { plugin, event: 'change-refused', by, detail: `${cmd}: ${str(body.error) ?? 'refused'}` }
  }
  if (answer.status !== 200 || body.changed === false) return null
  const plugin = str(body.id) ?? str(args.id) ?? '?'
  const version = str(body.version)
  const at = { plugin, by, ...(version !== undefined ? { version } : {}) }
  switch (cmd) {
    case 'plugins-install':
    case 'plugins-catalog-install': {
      const granted = list(body.permissions)
      // PE-D part 1: the change's operation id, which its check's lines name too
      const op = str(body.operationId)
      // PE-D part 3 final review m8: what it did with a removed plugin's kept data
      const kept = body.keptDataUsed === true ? '; used the data kept from an earlier install' : body.keptDataDeleted === true ? '; deleted the data kept from an install from another place' : ''
      const what = `${str(body.trust) ?? 'trusted'}; granted ${granted.length > 0 ? granted.join(', ') : 'nothing'}; from ${sourceOf(body.source)}${op !== undefined ? `; operation ${op}` : ''}${kept}`
      const replaced = str(body.replaced)
      return replaced !== undefined ? { ...at, event: 'updated', detail: `was ${replaced}; ${what}` } : { ...at, event: 'installed', detail: what }
    }
    case 'plugins-enable':
      // Enabling a plugin that failed starts it again (design P11): a change though the flag stays (final review M4)
      return { ...at, event: 'enabled', ...(body.restarted === true ? { detail: 'started again' } : {}) }
    case 'plugins-disable':
      return { ...at, event: 'disabled' }
    case 'plugins-remove': {
      // PE-B part 3: what a dev removal kept
      if (body.keptData === true) return { ...at, event: 'removed', detail: 'by astera plugins dev; its settings and secrets kept for the next dev' }
      // PE-D part 3: what it kept, how many secrets went (names only, never a value), or kept data deleted for an id no
      // longer installed; as the CLI with no Host records it
      const detail = removalDetail(body, args.deleteData === true)
      return { ...at, event: 'removed', ...(detail !== undefined ? { detail } : {}) }
    }
    case 'plugins-configure': {
      const set = args.set !== null && typeof args.set === 'object' ? Object.keys(args.set) : []
      const unset = list(args.unset)
      const parts = [...(set.length > 0 ? [`set ${set.join(', ')}`] : []), ...(unset.length > 0 ? [`unset ${unset.join(', ')}`] : [])]
      return { plugin: str(args.id) ?? plugin, event: 'configured', by, ...(parts.length > 0 ? { detail: parts.join('; ') } : {}) }
    }
    case 'plugins-catalog-configure':
      // Names only: the address and the key ids, never a key (Phase 4 final review I7)
      return {
        plugin: '*',
        event: 'configured',
        by,
        detail:
          typeof body.autoCheck === 'boolean'
            ? `automatic catalog check ${body.autoCheck ? 'on' : 'off'}`
            : body.official === true
              ? 'catalog set back to the official one'
              : `catalog set: ${str(body.url) ?? '?'}, keys ${list(body.keys).join(', ')}`
      }
    case 'plugins-auto-update':
      return { plugin: str(args.id) ?? plugin, event: 'configured', by, detail: body.autoUpdate === true ? 'auto-update on' : 'auto-update off' }
    // PE-E part 1
    case 'plugins-cancel':
      return { plugin, event: 'cancelled', by, detail: 'by a person' }
    case 'plugins-safe-mode':
      return { plugin: '*', event: body.safeMode === true ? 'disabled' : 'enabled', by, detail: body.safeMode === true ? 'Safe Mode on' : 'Safe Mode off' }
    // Names only: the origin and the access, the secret's name, never its value
    case 'plugins-grant-origin':
      return {
        plugin: str(args.id) ?? plugin,
        event: 'access-granted',
        by,
        detail: `${str(args.origin) ?? '?'} ${str(args.access) ?? '?'}${args.private === true ? ' private' : ''}`
      }
    case 'plugins-revoke':
      return {
        plugin: str(args.id) ?? plugin,
        event: 'access-removed',
        by,
        detail: args.origin !== undefined ? `origin ${str(args.origin) ?? '?'}` : args.secret !== undefined ? `secret ${str(args.secret) ?? '?'}` : 'stored state'
      }
    default:
      return null
  }
}

/** `astera plugins grants` with --revoke-origin or --delete-secret takes one back: it is `plugins-revoke` then, a change
 *  an agent's shell is refused, recorded as one (PE-B part 1). Both flags at once are a 400 of their own. */
function asRevoke<T extends { cmd: string; args: Record<string, unknown> }>(a: T): T | { refused: PluginsAnswer } {
  if (a.cmd !== 'plugins-grants' || (a.args.revokeOrigin === undefined && a.args.deleteSecret === undefined)) return a
  if (a.args.revokeOrigin !== undefined && a.args.deleteSecret !== undefined)
    return { refused: { status: 400, body: { error: 'plugins grants takes one of --revoke-origin and --delete-secret' } } }
  return {
    ...a,
    cmd: 'plugins-revoke',
    args: { id: a.args.id, ...(a.args.revokeOrigin !== undefined ? { origin: a.args.revokeOrigin } : { secret: a.args.deleteSecret }) }
  }
}

export async function pluginsCommand(input: {
  manager: PluginManager | undefined
  cmd: string
  args: Record<string, unknown>
  role: OrchCaller['role'] | undefined
  /** The sentence an agent's shell is refused with, present exactly when the caller is one. */
  agentRefusal?: string
  marks: { effects: number }
  /** The Host's plugin audit log: each change made and each change refused is recorded there. */
  audit?: PluginAudit
  /** What answers `plugins-panel` (PE-B part 1); absent, it is not answered. */
  broker?: PanelCommands
  /** For tests: the clock a change's record takes its time from. */
  now?: () => number
  /** The server's number for the caller's connection (OrchCaller.socket): what plugins-dev-hold holds an install by. */
  socket?: number
  /** The caller's request id (orch.ts's receipt key), when it sent one: an install's operation id (PE-D part 1). */
  requestId?: string
}): Promise<PluginsAnswer> {
  const shaped = asRevoke(input)
  if ('refused' in shaped) return shaped.refused
  const a = shaped
  // A change starts or stops the plugin before it is answered: recorded at the moment it was asked for, what it caused
  // reads after it
  const asked = (a.now ?? Date.now)()
  const answer = await answerOf(a)
  if (a.audit && PLUGIN_CHANGES.has(a.cmd)) {
    const rec = changeRecord(a.cmd, a.args, a.role ?? 'unknown', answer)
    // A change refused again and again (an agent's shell in a loop) is one line and a count (final review M11)
    if (rec) a.audit.record({ ...rec, at: asked }, rec.event === 'change-refused' ? `${rec.plugin} change-refused ${a.cmd}` : undefined)
  }
  // A plugin turned off or removed has no panel left to answer: its requests in flight end (PE-B part 1). Safe Mode ends
  // every plugin's
  if (a.broker && answer.status === 200) {
    if ((a.cmd === 'plugins-disable' || a.cmd === 'plugins-remove') && typeof a.args.id === 'string') a.broker.cancelAll(a.args.id)
    if (a.cmd === 'plugins-safe-mode' && (answer.body as { safeMode?: unknown } | undefined)?.safeMode === true) a.broker.cancelAll()
  }
  // A version a fetched catalog revoked is turned off, and recorded, by the manager itself: its own check does it too
  // (PE-D part 2a)
  return answer
}

async function answerOf(a: Omit<Parameters<typeof pluginsCommand>[0], 'audit' | 'now'>): Promise<PluginsAnswer> {
  const { cmd, args, manager } = a
  if (a.role !== 'app' && a.role !== 'cli') return { status: 403, body: { error: `${cmd} is for this machine's app and CLI only` } }
  if (APP_ONLY.has(cmd) && a.role !== 'app') return { status: 403, body: { error: `${cmd} is for the app's panels only` } }
  if (PLUGIN_CHANGES.has(cmd) && a.agentRefusal !== undefined) return { status: 403, body: { error: a.agentRefusal } }
  if (!manager) return { status: 501, body: { error: 'this Host does not run plugins' } }
  let answer: PluginsAnswer
  switch (cmd) {
    case 'plugins-inspect':
      return manager.inspect({ path: args.path, npm: args.npm, ...(args.file !== undefined ? { file: args.file } : {}) })
    case 'plugins-list':
      return manager.list()
    case 'plugins-get':
      return manager.get(args.id)
    case 'plugins-logs':
      return manager.logs(args.id, args.lines)
    case 'plugins-doctor':
      return manager.doctor(args.id)
    case 'plugins-settings':
      return manager.settings(args.id)
    case 'plugins-audit':
      return manager.audit(args.id, args.lines)
    case 'plugins-catalog':
      return manager.catalog({ refresh: args.refresh })
    case 'plugins-grants':
      return manager.grants(args.id)
    case 'plugins-panel':
      return a.broker ? a.broker.command(args) : { status: 501, body: { error: 'this Host does not answer panel calls' } }
    case 'plugins-grant-origin':
      answer = await manager.grantOrigin({ id: args.id, origin: args.origin, access: args.access, private: args.private })
      break
    case 'plugins-revoke':
      answer = await manager.revoke({ id: args.id, origin: args.origin, secret: args.secret, storage: args.storage })
      break
    case 'plugins-catalog-inspect':
      // PE-D part 2b: older picks a version to go back to (plugins rollback)
      return manager.catalogInspect({ id: args.id, version: args.version, ...(args.older !== undefined ? { older: args.older } : {}) })
    case 'plugins-catalog-configure':
      answer = await manager.catalogConfigure({
        ...(args.url !== undefined ? { url: args.url } : {}),
        ...(args.keys !== undefined ? { keys: args.keys } : {}),
        ...(args.clear !== undefined ? { clear: args.clear } : {}),
        // PE-D part 2a: the Host's automatic check
        ...(args.autoCheck !== undefined ? { autoCheck: args.autoCheck } : {})
      })
      break
    case 'plugins-catalog-install':
      answer = await manager.catalogInstall({
        id: args.id,
        version: args.version,
        grant: args.grant,
        expect: args.expect,
        // PE-D part 2b: going back restores the data backed up from that version when asked
        ...(args.data !== undefined ? { data: args.data } : {}),
        // Provider plugin SDK §8: the sessions of its agents ended first, when asked
        ...(args.endSessions !== undefined ? { endSessions: args.endSessions } : {}),
        ...(a.requestId !== undefined ? { operationId: a.requestId } : {})
      })
      break
    case 'plugins-safe-mode':
      answer = await manager.safeMode({ on: args.on })
      break
    case 'plugins-auto-update':
      answer = await manager.autoUpdate({ id: args.id, on: args.on })
      break
    // PE-E part 1: what is being installed, and a person's cancel of it before it is placed
    case 'plugins-progress':
      answer = await manager.progress()
      break
    case 'plugins-cancel':
      answer = await manager.cancel(args.id)
      break
    case 'plugins-configure':
      answer = await manager.configure(args.id, args.set, args.unset)
      break
    case 'plugins-install':
      answer = await manager.install({
        ...(args.path !== undefined ? { path: args.path } : {}),
        ...(args.npm !== undefined ? { npm: args.npm } : {}),
        ...(args.file !== undefined ? { file: args.file } : {}),
        grant: args.grant,
        ...(args.expect !== undefined ? { expect: args.expect } : {}),
        // Only astera plugins dev sends it (PE-B part 3)
        ...(args.dev !== undefined ? { dev: args.dev } : {}),
        // PE-D part 2b: going back restores the data backed up from that version when asked
        ...(args.data !== undefined ? { data: args.data } : {}),
        // Provider plugin SDK §8: the sessions of its agents ended first, when asked
        ...(args.endSessions !== undefined ? { endSessions: args.endSessions } : {}),
        // The request id names the change (PE-D part 1 final review minor 8)
        ...(a.requestId !== undefined ? { operationId: a.requestId } : {})
      })
      break
    case 'plugins-enable':
      answer = await manager.setEnabled(args.id, true)
      break
    case 'plugins-disable':
      answer = args.endSessions !== undefined ? await manager.setEnabled(args.id, false, { endSessions: args.endSessions }) : await manager.setEnabled(args.id, false)
      break
    case 'plugins-remove':
      answer = await manager.remove(args.id, {
        ...(args.keepData !== undefined ? { keepData: args.keepData } : {}),
        // PE-D part 3: its settings and data go too only when asked; Settings' Delete asks for kept data only (final
        // review m9)
        ...(args.deleteData !== undefined ? { deleteData: args.deleteData } : {}),
        ...(args.keptOnly !== undefined ? { keptOnly: args.keptOnly } : {}),
        ...(args.endSessions !== undefined ? { endSessions: args.endSessions } : {})
      })
      break
    case 'plugins-dev-hold':
      return manager.holdDev(args.id, a.socket)
    default:
      return { status: 501, body: { error: `${cmd} is not answered by this Host` } }
  }
  const unchanged = typeof answer.body === 'object' && answer.body !== null && (answer.body as { changed?: unknown }).changed === false
  if (answer.status === 200 && !unchanged) a.marks.effects += 1
  return answer
}
