// The sentences Settings › Plugins shows (plugin runtime design slice 2d), apart from the component so each is tested
// as text: a permission and a status in words, the install warning (spec §31), what a settings form changed (§23-24),
// how a plugin stands after a save, and why a call came back with nothing.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { SettingField } from '../../../core/plugins/settings'
import { compareVersions } from '../../../core/plugins/catalog'
import { SAFE_MODE_REASON, SAFE_MODE_STILL_RUNNING } from '../../../core/plugins/safeModeReasons'
import type { ConfirmRequest } from '../lib/confirm'
import type { PluginAgentsInUse } from '../../../core/types'
import { consentAgentsOf, runLineParts, type ConsentAgent } from '../../../core/plugins/agentDeclarations'
import { declaredAgentOf } from '../../../core/agents/declared'
import { formatBytes } from './WorktreeCreateStatus'

type T = (key: MessageKey, params?: MessageParams) => string

const PERMISSIONS: Record<string, MessageKey> = {
  'projects.read': 'settings.plugins.perm.projects.read',
  'jobs.read': 'settings.plugins.perm.jobs.read',
  'jobs.create': 'settings.plugins.perm.jobs.create',
  'jobs.run': 'settings.plugins.perm.jobs.run',
  'runs.read': 'settings.plugins.perm.runs.read',
  'runs.control': 'settings.plugins.perm.runs.control',
  'tasks.read': 'settings.plugins.perm.tasks.read',
  'tasks.write': 'settings.plugins.perm.tasks.write',
  'questions.read': 'settings.plugins.perm.questions.read',
  'questions.answer': 'settings.plugins.perm.questions.answer',
  'completion.read': 'settings.plugins.perm.completion.read',
  'events.subscribe': 'settings.plugins.perm.events.subscribe',
  'github.read': 'settings.plugins.perm.github.read',
  'github.write': 'settings.plugins.perm.github.write',
  'how-it-works.read': 'settings.plugins.perm.how-it-works.read',
  // Plugin API 2's UI permissions (core/plugins/manifest.ts PLUGIN_UI_PERMISSIONS)
  'commands.register': 'settings.plugins.perm.commands.register',
  'panels.register': 'settings.plugins.perm.panels.register',
  'workspace.read': 'settings.plugins.perm.workspace.read',
  'themes.register': 'settings.plugins.perm.themes.register',
  // The panel broker's (PE-B part 1)
  'network.request': 'settings.plugins.perm.network.request',
  'files.read': 'settings.plugins.perm.files.read',
  'files.write': 'settings.plugins.perm.files.write',
  // Provider plugin SDK §6
  'agents.register': 'settings.plugins.perm.agents.register'
}

const STATUSES: Record<string, MessageKey> = {
  running: 'settings.plugins.status.running',
  starting: 'settings.plugins.status.starting',
  stopped: 'settings.plugins.status.stopped',
  failed: 'settings.plugins.status.failed',
  disabled: 'settings.plugins.status.disabled',
  incompatible: 'settings.plugins.status.incompatible',
  ready: 'settings.plugins.status.ready'
}

/** A permission in words; one this app does not know (a newer Host's) by its name. */
export const permissionLabel = (p: string, t: T): string => (Object.hasOwn(PERMISSIONS, p) ? t(PERMISSIONS[p]) : p)

export const statusLabel = (s: string, t: T): string => (Object.hasOwn(STATUSES, s) ? t(STATUSES[s]) : s)

/** A plugin's trust level in words (ADR-008). A Host that does not say runs only API 1 plugins, which are trusted code. */
export const trustLabel = (trust: unknown, t: T): string =>
  trust === 'restricted-ui'
    ? t('settings.plugins.trust.restrictedUi')
    : trust === 'declarative'
      ? t('settings.plugins.trust.declarative')
      : t('settings.plugins.trust.trusted')

/** The class a trust level is drawn with: an unknown one as trusted, as its label is. */
export const trustClass = (trust: unknown): 'trusted' | 'restricted-ui' | 'declarative' =>
  trust === 'restricted-ui' || trust === 'declarative' ? trust : 'trusted'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
/** The `{ origin, access }` entries of a list the Host answered, others left out. */
const originsOf = (v: unknown): { origin: string; access: string }[] =>
  Array.isArray(v)
    ? v.filter((x): x is { origin: string; access: string } => typeof x === 'object' && x !== null && typeof (x as { origin?: unknown }).origin === 'string').map((x) => ({ origin: x.origin, access: String(x.access) }))
    : []
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Where an installed plugin came from, in words (PE-D part 1, source pinning): a source this app does not know by its kind. */
export function sourceLabel(source: Record<string, unknown>, t: T): string {
  switch (source.kind) {
    case 'folder':
      return t('settings.plugins.source.folder', { path: str(source.path) })
    case 'npm':
      return t('settings.plugins.source.npm')
    case 'file':
      return t('settings.plugins.source.file')
    case 'catalog':
      return str(source.index) !== ''
        ? str(source.publisher) !== ''
          ? t('settings.plugins.source.catalogBy', { index: str(source.index), publisher: str(source.publisher) })
          : t('settings.plugins.source.catalog', { index: str(source.index) })
        : t('settings.plugins.source.catalogAny')
    default:
      return str(source.kind)
  }
}

/** What the catalog says about an installed plugin beside its revoked line (PE-D part 2a): an update, which newer version
 *  to install instead of a revoked one, and a revocation of a version installed from elsewhere (a warning). */
export function noticeLines(plugin: Record<string, unknown>, t: T): { text: string; warning: boolean }[] {
  const version = (v: unknown): string | null => (v !== null && typeof v === 'object' && typeof (v as { version?: unknown }).version === 'string' ? (v as { version: string }).version : null)
  const update = version(plugin.update)
  const instead = version(plugin.replacement)
  return [
    ...(update !== null ? [{ text: t('settings.plugins.update', { version: update }), warning: false }] : []),
    ...(instead !== null ? [{ text: t('settings.plugins.replacement', { version: instead }), warning: false }] : []),
    ...(typeof plugin.catalogRevoked === 'string' ? [{ text: t('settings.plugins.catalogRevoked', { reason: plugin.catalogRevoked }), warning: true }] : []),
    ...deprecatedLines(plugin.deprecated, t)
  ]
}

/** A deprecation's lines (PE-J design §2): why, as a warning, then what replaces it by name (its id when the catalog does
 *  not list it). Nothing for a value that is not one. */
export function deprecatedLines(v: unknown, t: T): { text: string; warning: boolean }[] {
  if (v === null || typeof v !== 'object' || typeof (v as { reason?: unknown }).reason !== 'string') return []
  const d = v as { reason: string; replacement?: unknown; replacementName?: unknown }
  const name = typeof d.replacementName === 'string' ? d.replacementName : typeof d.replacement === 'string' ? d.replacement : null
  return [{ text: t('settings.plugins.deprecated', { reason: d.reason }), warning: true }, ...(name !== null ? [{ text: t('settings.plugins.deprecatedReplacement', { name }), warning: false }] : [])]
}

/** The badge of a new copy inside its health check window (PE-D part 1), else null. */
export const checkingLabel = (plugin: Record<string, unknown>, t: T): string | null => (plugin.checking === true ? t('settings.plugins.status.checking') : null)

/** The line a plugin's last automatic rollback reads as, until its next install (PE-D part 1), else null. */
export function rolledBackLine(plugin: Record<string, unknown>, t: T): string | null {
  const back = (plugin.rolledBack ?? null) as { from?: unknown; to?: unknown; reason?: unknown } | null
  if (back === null || typeof back.from !== 'string' || typeof back.to !== 'string') return null
  return t('settings.plugins.rolledBack', { from: back.from, to: back.to, reason: str(back.reason) })
}

/** What a removal says (PE-D part 3): removed, with what it kept for an install from the same place, or what it could not
 *  delete; then the secrets it deleted, and that a token given to the plugin may still work at its service. */
export function removeDoneLines(name: string, body: Record<string, unknown>, t: T): string[] {
  const secrets = list(body.deletedSecrets)
  return [
    typeof body.warning === 'string'
      ? t('settings.plugins.remove.left', { name, warning: body.warning })
      : typeof body.kept === 'object' && body.kept !== null
        ? // Final review I4: where, and how to delete it
          t('settings.plugins.remove.kept', { name, dir: str((body.kept as { dir?: unknown }).dir), id: str(body.id) })
        : t('settings.plugins.remove.done', { name }),
    ...(secrets.length > 0 ? [t('settings.plugins.remove.secretsDeleted', { names: secrets.join(', ') })] : [])
  ]
}

/** One removed plugin's kept data as the list shows it (PE-D part 3): its id, the day it was kept, and what is kept. */
export function keptLine(entry: Record<string, unknown>, t: T): string {
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0)
  return t('settings.plugins.kept.row', {
    id: str(entry.id),
    date: typeof entry.keptAt === 'number' ? new Date(entry.keptAt).toLocaleDateString() : '',
    settings: String(n(entry.settings)),
    size: formatBytes(n(entry.storageBytes)),
    backups: String(n(entry.backups))
  })
}

/** Why Safe Mode is on, when the Host turned it on after a crash loop (PE-D part 3); null for a person's Safe Mode. */
export function safeModeLine(body: Record<string, unknown>, t: T): string | null {
  if (body.safeMode !== true || body.safeModeBy !== 'crash-loop' || typeof body.safeModeAt !== 'number') return null
  return t('settings.plugins.safeMode.crashLoop', { when: new Date(body.safeModeAt).toLocaleString() })
}

/** What an install does with the kept data of a removed plugin of the same id (PE-D part 3), else null. */
function keptInstallLine(inspection: Record<string, unknown>, t: T): string | null {
  const kept = inspection.kept as { keptAt?: unknown; used?: unknown } | undefined
  if (typeof kept !== 'object' || kept === null || typeof kept.keptAt !== 'number') return null
  const date = new Date(kept.keptAt).toLocaleDateString()
  return kept.used === true ? t('settings.plugins.install.keptUsed', { date }) : t('settings.plugins.install.keptDeleted', { date })
}

/** The installed source an inspect showed as changed, for the install to carry back (`expect.replaces`). */
export const replacesOf = (inspection: Record<string, unknown>): { replaces?: string } => {
  const installed = inspection.installed as { replaces?: unknown } | undefined
  return typeof installed?.replaces === 'string' ? { replaces: installed.replaces } : {}
}

/** The line an update's dialog says about the copy it replaces: where that came from when the install changes it. */
const replacesLine = (installed: Record<string, unknown>, version: string, t: T): string =>
  installed.sourceChange === true && typeof installed.source === 'object' && installed.source !== null
    ? t('settings.plugins.install.replacesFrom', { version, source: sourceLabel(installed.source as Record<string, unknown>, t) })
    : t('settings.plugins.install.replaces', { version })

/** The install warning (spec §31) for what `plugins.inspect` answered about `folder`: what it is, one choice a
 *  permission (unchecking one grants the rest, design P6), then the trust sentence in `footer`, below the choices.
 *  Every install asks again (P6); on an update, `previous` is the installed plugin as the list shows it, and a
 *  permission it asked for and was not granted starts unchecked, so a "no" given once is not turned into a "yes" by
 *  an Enter (2d final review I2). What the update newly asks for starts checked, as on a first install. */
export function installPrompt(
  inspection: Record<string, unknown>,
  /** The folder it is installed from, the npm package (plugins 2e), or the catalog (Phase 4). */
  from: string | { npm: string } | { catalog: { publisher: string; sha256: string } },
  t: T,
  previous?: { permissions?: unknown; requested?: unknown; origins?: unknown; network?: unknown }
): {
  title: string
  body: string
  footer: string
  confirmLabel: string
  choices: { id: string; label: string; hint: string; group?: string; defaultChecked: boolean }[]
  /** Provider plugin SDK §6: the agents it adds and what they run, or what an update changes of that. */
  notice?: AgentNotice
} {
  const permissions = list(inspection.permissions)
  const capabilities = list(inspection.capabilities)
  const agentTools = Array.isArray(inspection.agentTools) ? (inspection.agentTools as Array<{ name?: unknown; effect?: unknown }>) : []
  const installed = inspection.installed as { version?: unknown } | undefined
  // PE-D part 2b: what the Host says the update changes; nothing new starts checked
  const change = changeOf(inspection)
  // PE-D part 3: the kept data of a removed plugin of the same id, used or deleted
  const keptNow = keptInstallLine(inspection, t)
  const lines = [
    t('settings.plugins.install.what', { id: str(inspection.id), version: str(inspection.version) }),
    typeof from === 'string'
      ? t('settings.plugins.install.from', { folder: from })
      : 'npm' in from
        ? t('settings.plugins.install.fromNpm', { spec: from.npm })
        : t('settings.plugins.install.fromCatalog', { publisher: from.catalog.publisher, sha256: from.catalog.sha256 }),
    ...(installed && typeof installed.version === 'string' ? [replacesLine(installed as Record<string, unknown>, installed.version, t)] : []),
    ...(keptNow !== null ? [keptNow] : []),
    ...(change ? changeLines(change, str(installed?.version), str(inspection.version), t) : []),
    ...(str(inspection.description) !== '' ? [str(inspection.description)] : []),
    ...(capabilities.length > 0 ? [t('settings.plugins.install.capabilities', { list: capabilities.join(', ') })] : []),
    ...(agentTools.length > 0
      ? [
          t('settings.plugins.install.agentTools', {
            list: agentTools.map((x) => (x.effect === 'change' ? t('settings.plugins.install.agentToolChanges', { name: str(x.name) }) : str(x.name))).join(', ')
          })
        ]
      : []),
    ...(inspection.compatible === false ? [t('settings.plugins.install.incompatible', { reason: str(inspection.reason) })] : [])
  ]
  const granted = installed && previous ? list(previous.permissions) : null
  const asked = installed && previous ? list(previous.requested) : []
  const withheld = (p: string): boolean => granted !== null && asked.includes(p) && !granted.includes(p)
  // New in this version (PE-D part 2b): as the Host says, or, from a Host that does not, what the installed copy did not
  // ask for
  const isNew = (p: string): boolean => (change ? change.newPermissions.includes(p) : granted !== null && !asked.includes(p))
  // The origins it declares (PE-B part 1), each a choice beside the permissions: one declared before and not granted
  // then starts unchecked, as a withheld permission does
  const declared = originsOf(inspection.network)
  const declaredBefore = installed && previous ? originsOf(previous.network).map((o) => o.origin) : []
  const grantedOrigins = installed && previous ? originsOf(previous.origins).map((o) => o.origin) : []
  const originWithheld = (o: string): boolean => declaredBefore.includes(o) && !grantedOrigins.includes(o)
  // A new origin, or one it now wants to send to, starts unchecked too
  const originNew = (o: string): boolean => (change ? change.newOrigins.some((x) => x.origin === o) : installed !== undefined && previous !== undefined && !declaredBefore.includes(o))
  const restore = change?.downgrade === true && change.backup ? change.backup : null
  const notice = agentNoticeOf(inspection, change, str(installed?.version), t)
  return {
    title: t('settings.plugins.install.title', { name: str(inspection.displayName) || str(inspection.id) }),
    body: lines.join('\n'),
    ...(notice !== null ? { notice } : {}),
    footer: [
      permissions.length > 0
        ? // Provider plugin SDK §6: unchecking agents.register adds none of the agents listed above
          permissions.includes('agents.register') && consentAgentsOf(inspection.contributes).length > 0
          ? t('settings.plugins.install.uncheckAgents')
          : t('settings.plugins.install.uncheck')
        : t('settings.plugins.install.noPermissions'),
      '',
      // ADR-008: a UI-only plugin is never introduced as trusted code, and a plugin with code always is; a themes-only one
      // runs no code and shows no page (Phase 2 remaining)
      inspection.trust === 'restricted-ui'
        ? t('settings.plugins.install.restrictedUi')
        : inspection.trust === 'declarative'
          ? t('settings.plugins.install.declarative')
          : t('settings.plugins.install.trust')
    ].join('\n'),
    confirmLabel: t('settings.plugins.install.button'),
    choices: [
      ...permissions.map((p) => ({
        id: p,
        label: permissionLabel(p, t),
        hint: withheld(p) ? `${p} · ${t('settings.plugins.install.notGrantedBefore')}` : isNew(p) ? `${p} · ${t('settings.plugins.install.newInUpdate')}` : p,
        defaultChecked: !withheld(p) && !isNew(p)
      })),
      ...declared.map((o) => ({
        id: `origin:${o.origin}`,
        label: t('settings.plugins.install.origin', {
          origin: o.origin,
          access: t(o.access === 'send' ? 'settings.plugins.install.origin.send' : 'settings.plugins.install.origin.read')
        }),
        hint: originWithheld(o.origin)
          ? `${o.origin} · ${t('settings.plugins.install.notGrantedBefore')}`
          : originNew(o.origin)
            ? `${o.origin} · ${t('settings.plugins.install.newInUpdate')}`
            : o.origin,
        defaultChecked: !originWithheld(o.origin) && !originNew(o.origin)
      })),
      // PE-D part 2b (the person's decision 3): going back restores the backup from that version unless unchecked
      ...(restore
        ? [
            {
              id: RESTORE_CHOICE,
              label: t('settings.plugins.install.restore', { version: str(inspection.version), date: new Date(restore.at).toLocaleDateString() }),
              hint: t('settings.plugins.install.restoreHint'),
              group: t('settings.plugins.install.dataGroup'),
              defaultChecked: true
            }
          ]
        : [])
    ]
  }
}

/** The choice that restores the backup on going back (PE-D part 2b): no permission or origin is named like it. */
const RESTORE_CHOICE = 'data:restore'

/** What an update changes, as the Host's inspect says it (PE-D part 2b), or null for a first install or an older Host. */
/** The consent's box of agents (provider plugin SDK §6, the approved mockup): on an install a plain box with each agent it
 *  adds and the line each side runs; on an update a warning box with what changes, the old line struck through (`gone`).
 *  `mark`: the agent's own icon, null for the bot. */
export type AgentNotice = {
  tone: 'plain' | 'warn'
  title: string
  hint: string
  items: { label: string; meta?: string; mark: { viewBox: string; d: string } | null; rows: { label: string; value: string; code?: true; note?: string; gone?: true }[] }[]
}

/** The rows of one agent as an install lists it: each side's line, and where each account's folder goes. */
function agentRows(a: ConsentAgent, t: T): AgentNotice['items'][number]['rows'] {
  const script = a.script ? { note: t('settings.plugins.install.agents.script') } : {}
  return [
    ...(a.chat !== undefined ? [{ label: t('settings.plugins.install.agents.chat'), value: a.chat, code: true as const, ...script }] : []),
    ...(a.terminal !== undefined ? [{ label: t('settings.plugins.install.agents.terminal'), value: a.terminal, code: true as const, ...script }] : []),
    ...(a.ask !== undefined ? [{ label: t('settings.plugins.install.agents.ask'), value: a.ask, code: true as const }] : []),
    ...(a.skip !== undefined ? [{ label: t('settings.plugins.install.agents.skip'), value: a.skip, code: true as const }] : []),
    ...(a.homeEnv !== undefined ? [{ label: t('settings.plugins.install.agents.account'), value: t('settings.plugins.install.agents.accountFolder'), note: `(${a.homeEnv})` }] : []),
    ...(a.signIn !== undefined ? [{ label: t('settings.plugins.install.agents.signIn'), value: a.signIn, code: true as const, ...script }] : [])
  ]
}
/** Its publisher and the sides it has, as the mockup's quieter words beside the name. */
const agentMeta = (a: ConsentAgent, t: T): string =>
  [
    ...(a.publisher !== '' ? [a.publisher] : []),
    [...(a.chat !== undefined ? [t('settings.plugins.install.agents.chat')] : []), ...(a.terminal !== undefined ? [t('settings.plugins.install.agents.terminal')] : [])].join(', ')
  ]
    .filter((x) => x !== '')
    .join(' · ')
/** A run line's key in words (agentRunLines' keys); one Astera adds later reads as it is written until it is named here. */
const RUN_KEYS: Record<string, MessageKey> = {
  acp: 'settings.plugins.install.agents.chat',
  terminal: 'settings.plugins.install.agents.terminal',
  'terminal.prompt': 'settings.plugins.install.agents.prompt',
  'terminal.sessionId': 'settings.plugins.install.agents.sessionId',
  'terminal.resume': 'settings.plugins.install.agents.resume',
  'terminal.ask': 'settings.plugins.install.agents.ask',
  'terminal.skip': 'settings.plugins.install.agents.skip',
  'account.homeEnv': 'settings.plugins.install.agents.account',
  'account.secretFiles': 'settings.plugins.install.agents.secretFiles',
  'account.secretDirs': 'settings.plugins.install.agents.secretDirs',
  'account.signIn': 'settings.plugins.install.agents.signIn'
}

/** The box of agents an install or an update shows, or null when it adds none and changes nothing they run. */
function agentNoticeOf(inspection: Record<string, unknown>, change: UpdateChangeShown | null, installedVersion: string, t: T): AgentNotice | null {
  const agents = consentAgentsOf(inspection.contributes)
  const mark = (a: ConsentAgent | undefined) => a?.icon ?? null
  if (change === null) {
    if (agents.length === 0) return null
    return {
      tone: 'plain',
      title: t('settings.plugins.install.agents.title', { count: agents.length }),
      hint: t('settings.plugins.install.agents.hint'),
      items: agents.map((a) => ({ label: a.name, meta: agentMeta(a, t), mark: mark(a), rows: agentRows(a, t) }))
    }
  }
  const c = change.agentChanges
  if (c === undefined) return null
  const byId = (id: string) => agents.find((a) => a.id === id)
  const changed = c.changed.map(({ id, before, after }) => {
    // Each key's old lines struck through, then its new ones, the key named once
    const keys = [...new Set([...before, ...after].map((l) => runLineParts(l).key))]
    const rows = keys.flatMap((key) =>
      [...before.filter((l) => runLineParts(l).key === key).map((l) => ({ l, gone: true })), ...after.filter((l) => runLineParts(l).key === key).map((l) => ({ l, gone: false }))].map(
        ({ l, gone }, i) => {
          const p = runLineParts(l)
          const label = i === 0 ? (Object.hasOwn(RUN_KEYS, key) ? t(RUN_KEYS[key]) : key) : ''
          const value = key === 'account.homeEnv' ? { value: t('settings.plugins.install.agents.accountFolder'), note: `(${p.value})` } : { value: p.value, code: true as const }
          return { label, ...value, ...(p.script && key !== 'account.homeEnv' ? { note: t('settings.plugins.install.agents.script') } : {}), ...(gone ? { gone: true as const } : {}) }
        }
      )
    )
    return { label: byId(id)?.name ?? id, mark: mark(byId(id)), rows }
  })
  const added = c.added.flatMap((id) => {
    const a = byId(id)
    return a ? [{ label: a.name, meta: [agentMeta(a, t), t('settings.plugins.install.agentChanges.added')].filter((x) => x !== '').join(' · '), mark: mark(a), rows: agentRows(a, t) }] : []
  })
  const removed = c.removed.map((id) => ({ label: id, meta: t('settings.plugins.install.agentChanges.removed'), mark: null, rows: [] }))
  return {
    tone: 'warn',
    title: t('settings.plugins.install.agentChanges.title'),
    hint: t('settings.plugins.install.agentChanges.hint', { version: installedVersion }),
    items: [...changed, ...added, ...removed]
  }
}

type UpdateChangeShown = {
  newPermissions: string[]
  removedPermissions: string[]
  newOrigins: { origin: string }[]
  removedOrigins: { origin: string }[]
  trust?: { from: string; to: string; raised: boolean }
  publisher?: { from: string; to: string }
  downgrade?: true
  backup?: { version: string; at: number }
  newTools?: string[]
  toolsNowChange?: string[]
  /** Provider plugin SDK §6: the agents it adds and no longer adds, and the run lines it changes. */
  agentChanges?: { added: string[]; removed: string[]; changed: { id: string; before: string[]; after: string[] }[] }
}
function changeOf(inspection: Record<string, unknown>): UpdateChangeShown | null {
  const c = (inspection.installed as { change?: unknown } | undefined)?.change
  if (typeof c !== 'object' || c === null) return null
  const o = c as Record<string, unknown>
  const pairs = (v: unknown): { from: string; to: string } | undefined =>
    typeof v === 'object' && v !== null && typeof (v as { from?: unknown }).from === 'string' && typeof (v as { to?: unknown }).to === 'string' ? (v as { from: string; to: string }) : undefined
  const trust = pairs(o.trust)
  const publisher = pairs(o.publisher)
  const backup = o.backup as { version?: unknown; at?: unknown } | undefined
  return {
    newPermissions: list(o.newPermissions),
    removedPermissions: list(o.removedPermissions),
    newOrigins: originsOf(o.newOrigins).map((x) => ({ origin: x.origin })),
    removedOrigins: originsOf(o.removedOrigins),
    ...(trust ? { trust: { ...trust, raised: (o.trust as { raised?: unknown }).raised === true } } : {}),
    ...(publisher ? { publisher } : {}),
    ...(o.downgrade === true ? { downgrade: true as const } : {}),
    ...(backup && typeof backup.version === 'string' && typeof backup.at === 'number' ? { backup: { version: backup.version, at: backup.at } } : {}),
    ...(list(o.newTools).length > 0 ? { newTools: list(o.newTools) } : {}),
    ...(list(o.toolsNowChange).length > 0 ? { toolsNowChange: list(o.toolsNowChange) } : {}),
    ...agentChangesOf(o.agentChanges)
  }
}

/** The Host's `agentChanges` as it came, or nothing when it is not that (provider plugin SDK §6). */
function agentChangesOf(v: unknown): { agentChanges?: NonNullable<UpdateChangeShown['agentChanges']> } {
  if (typeof v !== 'object' || v === null) return {}
  const o = v as { added?: unknown; removed?: unknown; changed?: unknown }
  const changed = (Array.isArray(o.changed) ? o.changed : []).flatMap((x) => {
    const c = x as { id?: unknown; before?: unknown; after?: unknown }
    return typeof c === 'object' && c !== null && typeof c.id === 'string' ? [{ id: c.id, before: list(c.before), after: list(c.after) }] : []
  })
  return { agentChanges: { added: list(o.added), removed: list(o.removed), changed } }
}

/** The lines an update's dialog adds: what it no longer asks for, a lower trust level, and going back with its data. */
function changeLines(c: UpdateChangeShown, from: string, to: string, t: T): string[] {
  const gone = [...c.removedPermissions.map((p) => permissionLabel(p, t)), ...c.removedOrigins.map((o) => o.origin)]
  return [
    ...(c.newTools !== undefined && c.newTools.length > 0 ? [t('settings.plugins.install.newTools', { list: c.newTools.join(', ') })] : []),
    ...(c.toolsNowChange !== undefined && c.toolsNowChange.length > 0 ? [t('settings.plugins.install.toolsNowChange', { list: c.toolsNowChange.join(', ') })] : []),
    ...(gone.length > 0 ? [t('settings.plugins.install.removed', { list: gone.join(', ') })] : []),
    ...(c.trust && !c.trust.raised ? [t('settings.plugins.install.trustLowered', { from: trustLabel(c.trust.from, t), to: trustLabel(c.trust.to, t) })] : []),
    ...(c.downgrade ? [t('settings.plugins.install.goesBack', { from, to })] : []),
    ...(c.downgrade && !c.backup ? [t('settings.plugins.install.noBackup', { version: to })] : [])
  ]
}

/** The question asked before an update's dialog when it raises the trust level or changes the publisher (PE-D part 2b),
 *  or null. No button holds the focus, so a stray Enter does not say yes. */
export function updateConfirm(inspection: Record<string, unknown>, t: T): ConfirmRequest | null {
  const c = changeOf(inspection)
  const raised = c?.trust?.raised === true ? c.trust : null
  const publisher = c?.publisher ?? null
  if (!raised && !publisher) return null
  const name = str(inspection.displayName) || str(inspection.id)
  const trustSentence =
    raised?.to === 'restricted-ui' ? t('settings.plugins.install.restrictedUi') : raised?.to === 'declarative' ? t('settings.plugins.install.declarative') : t('settings.plugins.install.trust')
  return {
    title: raised ? t('settings.plugins.install.trustRaised.title', { name }) : t('settings.plugins.install.publisher.title', { name }),
    body: [
      ...(raised ? [t('settings.plugins.install.trustRaised.body', { from: trustLabel(raised.from, t), to: trustLabel(raised.to, t) })] : []),
      ...(publisher ? [t('settings.plugins.install.publisher.body', { from: publisher.from, to: publisher.to })] : []),
      ...(raised ? ['', trustSentence] : [])
    ].join('\n'),
    confirmLabel: t('settings.plugins.install.changeContinue'),
    focusNone: true
  }
}

/** The grant an approval's checked choices make, and whether it restores the backup (PE-D part 2b). */
export function splitChoices(checked: readonly string[]): { grant: string[]; data?: 'restore' } {
  return { grant: checked.filter((c) => c !== RESTORE_CHOICE), ...(checked.includes(RESTORE_CHOICE) ? { data: 'restore' as const } : {}) }
}

/** What a plugin's row says of auto-update (PE-D part 2b): what it installed, why it waits, the version a going back skips. */
export function autoUpdateLines(plugin: Record<string, unknown>, t: T): { text: string; warning: boolean }[] {
  const done = (plugin.autoUpdated ?? null) as { from?: unknown; to?: unknown } | null
  const wait = (plugin.autoUpdateWaits ?? null) as { version?: unknown; why?: unknown; detail?: unknown; items?: unknown } | null
  const WAITS: Record<string, MessageKey> = {
    changes: 'settings.plugins.autoUpdate.waits.changes',
    settings: 'settings.plugins.autoUpdate.waits.settings',
    'check-off': 'settings.plugins.autoUpdate.waits.checkOff',
    'rolled-back': 'settings.plugins.autoUpdate.waits.rolledBack',
    failed: 'settings.plugins.autoUpdate.waits.failed',
    // Provider plugin SDK §8: its agents are in use, named in `detail`
    'in-use': 'settings.plugins.autoUpdate.waits.inUse'
  }
  const waitKey = wait !== null && typeof wait.why === 'string' && Object.hasOwn(WAITS, wait.why) ? WAITS[wait.why] : null
  return [
    ...(done !== null && typeof done.from === 'string' && typeof done.to === 'string' ? [{ text: t('settings.plugins.autoUpdated', { from: done.from, to: done.to }), warning: false }] : []),
    ...(wait !== null && waitKey !== null
      ? [{ text: t(waitKey, { version: str(wait.version), detail: wait.why === 'changes' ? changeItemsWords(wait.items, t) ?? str(wait.detail) : str(wait.detail) }), warning: wait.why === 'failed' }]
      : []),
    ...(typeof plugin.autoUpdateSkip === 'string' ? [{ text: t('settings.plugins.autoUpdate.skipped', { version: plugin.autoUpdateSkip }), warning: false }] : []),
    // PE-E part 1: the version a person cancelled, which auto-update waits on until a newer one or a switch off and on
    ...(typeof plugin.autoUpdateCancelled === 'string' ? [{ text: t('settings.plugins.autoUpdate.cancelled', { version: plugin.autoUpdateCancelled }), warning: false }] : [])
  ]
}

const STAGES: Record<string, MessageKey> = {
  'installing-dependencies': 'settings.plugins.progress.installingDependencies',
  copying: 'settings.plugins.progress.copying',
  committing: 'settings.plugins.progress.committing'
}

/** What an install in flight is doing (PE-E part 1), from the Host's progress record: a download with its bytes when
 *  the Host counts them, then each stage; a stage a newer Host names is shown by its name, and a cancel taken says so.
 *  With `o.bytes` false a download says no bytes, so a screen reader hears the stage once and not every byte. */
export function progressLine(r: Record<string, unknown>, t: T, o: { bytes?: boolean } = {}): string {
  if (r.cancelling === true) return t('settings.plugins.progress.cancelling')
  const stage = str(r.stage)
  if (stage === 'downloading') {
    // No count yet (npm's own download, final review minor 1): the stage alone, not "0B"
    if (o.bytes === false || typeof r.bytes !== 'number') return t('settings.plugins.progress.downloadingStage')
    const got = formatBytes(r.bytes)
    return typeof r.total === 'number' && r.total > 0 ? t('settings.plugins.progress.downloading', { got, total: formatBytes(r.total) }) : t('settings.plugins.progress.downloadingUnknown', { got })
  }
  return Object.hasOwn(STAGES, stage) ? t(STAGES[stage]) : stage
}

/** One version of a catalog entry as its details list it. `needs` says why this Astera cannot use it (the Host's word:
 *  a newer Astera, or another platform), with `range` the Astera versions it names. */
export type ChangelogItem = { version: string; notes: string; platforms?: string; revoked?: string; needs?: 'astera' | 'platform'; range?: string }

/** Every version of a catalog entry (PE-E part 1), newest first, each with its release notes, the platforms it names
 *  (none: it runs everywhere), for one the catalog revoked why, and for one this Astera cannot use why not (final review
 *  I2), all from the Host's answer. */
export function changelogOf(entry: Record<string, unknown>): ChangelogItem[] {
  const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  const revoked = isRow(entry.revokedVersions) ? entry.revokedVersions : {}
  const unusable = isRow(entry.unusable) ? entry.unusable : {}
  const versions = (Array.isArray(entry.versions) ? entry.versions : []).filter((v): v is Record<string, unknown> => isRow(v) && typeof v.version === 'string')
  return versions
    .map((v): ChangelogItem => {
      const version = str(v.version)
      const platforms = (Array.isArray(v.platforms) ? v.platforms : []).filter(isRow).map((p) => `${str(p.os)}/${str(p.arch)}`)
      const needs = Object.hasOwn(unusable, version) ? unusable[version] : undefined
      return {
        version,
        notes: str(v.releaseNotes),
        ...(platforms.length > 0 ? { platforms: platforms.join(', ') } : {}),
        ...(Object.hasOwn(revoked, version) && typeof revoked[version] === 'string' ? { revoked: revoked[version] as string } : {}),
        ...(needs === 'astera' || needs === 'platform' ? { needs, range: str(v.asteraRange) } : {})
      }
    })
    .sort((a, b) => compareVersions(b.version, a.version))
}

/** Why this Astera cannot use a version, in the person's language, or null when it can. */
export function unusableLine(v: Pick<ChangelogItem, 'needs' | 'range'>, t: T): string | null {
  if (v.needs === 'astera') return t('settings.plugins.catalog.needsAstera', { range: v.range ?? '' })
  if (v.needs === 'platform') return t('settings.plugins.catalog.notThisPlatform')
  return null
}

/** What a refused Cancel says (final review I4): being placed, already cancelling, or no longer installing are what a
 *  late click meets, said as information in the person's language; anything else is the failure it is. */
export function cancelRefusal(r: { ok: false; code: string; message: string; reason?: string }, name: string, t: T): { text: string; info: boolean } {
  if (r.reason === 'committing') return { text: t('settings.plugins.progress.committing'), info: true }
  if (r.reason === 'cancelling') return { text: t('settings.plugins.progress.cancelling'), info: true }
  if (r.code === 'NOT_FOUND') return { text: t('settings.plugins.progress.notRunning', { name }), info: true }
  return { text: failureLine(r, t), info: false }
}

/** What an update newly asks for, as the Host's wait names it in items (final review M8), in the person's language; null
 *  from a Host that sends none, whose English words are shown then. */
function changeItemsWords(items: unknown, t: T): string | null {
  if (typeof items !== 'object' || items === null) return null
  const o = items as Record<string, unknown>
  const pair = (v: unknown): { from: string; to: string } | null =>
    typeof v === 'object' && v !== null && typeof (v as { from?: unknown }).from === 'string' && typeof (v as { to?: unknown }).to === 'string' ? (v as { from: string; to: string }) : null
  const trust = pair(o.trust)
  const publisher = pair(o.publisher)
  return [
    ...(o.unreadable === true ? [t('settings.plugins.autoUpdate.unreadable')] : []),
    ...list(o.permissions).map((p) => permissionLabel(p, t)),
    ...originsOf(o.origins).map((x) =>
      t('settings.plugins.install.origin', { origin: x.origin, access: t(x.access === 'send' ? 'settings.plugins.install.origin.send' : 'settings.plugins.install.origin.read') })
    ),
    ...(trust ? [`${trustLabel(trust.from, t)} → ${trustLabel(trust.to, t)}`] : []),
    ...(publisher ? [`${publisher.from} → ${publisher.to}`] : [])
  ].join(', ')
}

/** Asked before auto-update is turned on for a plugin with code (the person's decision 1), or null for any other. */
export function autoUpdateConfirm(plugin: Record<string, unknown>, t: T): ConfirmRequest | null {
  if (trustClass(plugin.trust) !== 'trusted') return null
  const name = str(plugin.displayName) || str(plugin.id)
  return { title: t('settings.plugins.autoUpdate.trustedTitle', { name }), body: t('settings.plugins.autoUpdate.trustedBody', { name }), confirmLabel: t('settings.plugins.install.changeContinue') }
}

/** What a settings form changed, as `plugins.configure` takes it, or null when nothing did. `draft` holds only what the
 *  person touched. An emptied field goes back to its default (unset), unless it showed that default already. A secret
 *  is never shown (spec §23): its empty box leaves it as it is, and only `clear` unsets it. */
export function configureChanges(
  fields: readonly SettingField[],
  shown: { values: Record<string, unknown>; secrets: Record<string, unknown> },
  draft: Record<string, string | boolean>,
  clear: ReadonlySet<string>
): { set: Record<string, string | boolean>; unset: string[] } | null {
  const set: Record<string, string | boolean> = {}
  const unset: string[] = []
  for (const f of fields) {
    const has = Object.hasOwn(draft, f.key)
    if (f.secret) {
      if (clear.has(f.key)) {
        if (shown.secrets[f.key] === 'set') unset.push(f.key)
      } else if (has && typeof draft[f.key] === 'string' && draft[f.key] !== '') set[f.key] = draft[f.key]
      continue
    }
    if (!has) continue
    const v = draft[f.key]
    const current = shown.values[f.key]
    if (f.type === 'boolean') {
      // One with no value shows unchecked, so unchecking it again is no change (2d final review M6).
      if (typeof v === 'boolean' && v !== (current === true)) set[f.key] = v
      continue
    }
    const text = String(v)
    if (current !== undefined && text === String(current)) continue
    if (text.trim() === '') {
      if (current !== undefined && current !== f.default) unset.push(f.key)
      continue
    }
    set[f.key] = text
  }
  return Object.keys(set).length > 0 || unset.length > 0 ? { set, unset } : null
}

/** How the plugin stands after a save (`plugins.configure`'s status, reason and restarted). */
export function configureDoneLine(body: Record<string, unknown>, t: T): string {
  if (body.restarted === true) return t('settings.plugins.done.restarted')
  switch (body.status) {
    case 'running':
    case 'starting':
      return t('settings.plugins.done.starting')
    case 'failed':
      return t('settings.plugins.done.failed')
    case 'disabled':
      return t('settings.plugins.done.disabled')
    default: {
      if (typeof body.reason !== 'string') return t('settings.plugins.done.saved')
      // Still held back: the settings it needs, in the app's words (2d final review M1).
      const keys = neededSettings(body.reason)
      return keys !== null ? t('settings.plugins.done.needs', { keys }) : t('settings.plugins.done.held', { reason: body.reason })
    }
  }
}

/** The settings a held-back plugin needs, read from the Host's reason (manager.ts `heldBack`, pinned by manager.test.ts),
 *  or null for any other reason. */
const neededSettings = (reason: string): string | null => /^needs settings: ([^;]+); set them with astera plugins configure\b/.exec(reason)?.[1] ?? null

/** The Host's reason a plugin does not run, as the tab shows it. A held-back plugin's names the settings it needs and
 *  points at the CLI; beside a Configure button it says that instead. Any other reason is the Host's, or the plugin's
 *  own words, as they came. */
export function reasonLine(reason: string, t: T): string {
  if (reason === SAFE_MODE_REASON) return t('settings.plugins.safeMode.banner')
  if (reason === SAFE_MODE_STILL_RUNNING) return t('settings.plugins.safeMode.stillRunning')
  const keys = neededSettings(reason)
  return keys !== null ? t('settings.plugins.needsSettings', { keys }) : reason
}

/** What a change waits on that would take a plugin from under its agents (provider plugin SDK §8). */
export type InUseAction = 'remove' | 'disable' | 'update'
const IN_USE_NOTE: Record<InUseAction, MessageKey> = {
  remove: 'settings.plugins.inUse.note.remove',
  disable: 'settings.plugins.inUse.note.disable',
  update: 'settings.plugins.inUse.note.update'
}
const IN_USE_CONFIRM: Record<InUseAction, MessageKey> = {
  remove: 'settings.plugins.inUse.confirm.remove',
  disable: 'settings.plugins.inUse.confirm.disable',
  update: 'settings.plugins.inUse.confirm.update'
}

/** A session a change would end, as the approved removal mockup names it: its agent and its kind ("Mock Agent 대화"), or
 *  its kind alone where this window no longer knows the agent. */
const inUseLabel = (s: PluginAgentsInUse['sessions'][number], t: T): string => {
  const agent = declaredAgentOf(s.agent)?.name
  if (agent === undefined) return t(s.kind === 'chat' ? 'settings.plugins.inUse.chat' : 'settings.plugins.inUse.terminal')
  return t(s.kind === 'chat' ? 'settings.plugins.inUse.chatOf' : 'settings.plugins.inUse.terminalOf', { agent })
}

/** The approved removal mockup: the chats and terminals a change would end, each by its agent and kind, its tab's name
 *  beside it and its agent's key (for its badge), and the label of the button that ends them first; or, while an agent of
 *  the plugin works on a Task, which no one ends, the sentence that says to wait. */
export function inUseAsk(
  use: PluginAgentsInUse,
  action: InUseAction,
  t: T
): { wait: string } | { notice: { title: string; items: { label: string; meta: string; agent: string }[]; note: string }; confirmLabel: string } {
  if (use.busy.length > 0) return { wait: t('settings.plugins.inUse.wait', { tasks: use.busy.join(', ') }) }
  return {
    notice: {
      title: t('settings.plugins.inUse.title', { count: use.sessions.length }),
      items: use.sessions.map((s) => ({ label: inUseLabel(s, t), meta: s.title, agent: s.agent })),
      note: t(IN_USE_NOTE[action])
    },
    confirmLabel: t(IN_USE_CONFIRM[action])
  }
}

/** What a plugin's own answer (`agentsInUse`) says uses its agents, read before its removal asks; null when nothing does. */
export function inUseOf(v: unknown): PluginAgentsInUse | null {
  if (typeof v !== 'object' || v === null) return null
  const u = v as { sessions?: unknown; busy?: unknown }
  if (!Array.isArray(u.sessions) || !Array.isArray(u.busy) || (u.sessions.length === 0 && u.busy.length === 0)) return null
  return { sessions: u.sessions as PluginAgentsInUse['sessions'], busy: u.busy.filter((b): b is string => typeof b === 'string') }
}

/** The removal dialog's body: what is kept and deleted, and for a plugin that adds agents (`agents`: their names) that their
 *  registrations and accounts stay, shown as gone until it is installed again (provider plugin SDK §8). */
export function removeBody(agents: readonly string[], t: T): string {
  const body = t('settings.plugins.remove.body')
  return agents.length === 0 ? body : `${body}\n\n${t('settings.plugins.remove.agents', { agents: agents.join(', ') })}`
}

/** Why a call came back with nothing: in the app's words when no Host answered or it runs no plugins, else the Host's
 *  own sentence. A change that was not answered may have been made, and the list says whether; a read that was not
 *  answered says only that, since the list is what failed (2d final review I1). */
export function failureLine(
  r: { ok: false; code: string; message: string; reason?: string; inUse?: PluginAgentsInUse; taken?: { program: string; plugin: string } },
  t: T,
  o: { read?: boolean } = {}
): string {
  switch (r.code) {
    // Provider plugin SDK §6: one agent to a program, across the installed plugins
    case 'PLUGIN_AGENT_TAKEN':
      return r.taken === undefined ? r.message : t('settings.plugins.fail.agentTaken', r.taken)
    // Provider plugin SDK §8: what keeps its agents in use, the Tasks to wait for before the sessions to end
    case 'PLUGIN_AGENT_IN_USE':
      if (r.inUse === undefined) return r.message
      return r.inUse.busy.length > 0
        ? t('settings.plugins.inUse.wait', { tasks: r.inUse.busy.join(', ') })
        : t('settings.plugins.inUse.sessions', { sessions: r.inUse.sessions.map((s) => inUseLabel(s, t)).join(', ') })
    case 'HOST_NOT_RUNNING':
      return t('settings.plugins.fail.noHost')
    case 'NOT_SUPPORTED':
      return t('settings.plugins.fail.notSupported', { message: r.message })
    case 'TIMEOUT':
      return o.read === true ? t('settings.plugins.fail.timeoutRead') : t('settings.plugins.fail.timeout')
    case 'HOST_LOST':
      return o.read === true ? t('settings.plugins.fail.lostRead') : t('settings.plugins.fail.lost')
    // The Host's sentence points at a CLI flag; the app has a folder button (2e final review M4).
    case 'PLUGIN_NPM_MISSING':
      return t('settings.plugins.fail.npmMissing')
    // Why Astera could not have its own npm (plugins 2e-2), a blocking network in so many words (the user's decision).
    case 'PLUGIN_NPM_BLOCKED':
      return t('settings.plugins.fail.npmBlocked', { reason: r.reason ?? r.message })
    case 'PLUGIN_NPM_ALTERED':
      return t('settings.plugins.fail.npmAltered')
    case 'PLUGIN_NPM_FETCH_FAILED':
      // Only the reason the Host gives on its own: the rest of its sentence is the advice the app's words give.
      return t('settings.plugins.fail.npmFailed', { message: r.reason ?? r.message })
    // What was picked is no plugin at all, most often a folder picked by mistake (test matrix T17 screen check)
    case 'PLUGIN_NO_PACKAGE':
      return t('settings.plugins.fail.noPackage')
    case 'PLUGIN_NOT_A_PLUGIN':
      return t('settings.plugins.fail.notPlugin')
    // A folder whose dependencies were never installed (Mac check 2026-12-08), with their names
    case 'PLUGIN_DEPENDENCIES_MISSING':
      return t('settings.plugins.fail.dependenciesMissing', { names: r.reason ?? r.message })
    default:
      return r.message
  }
}

/** Whether a failure is about npm itself, which the tab keeps as a notice under the package row until an install from
 *  npm works (the user's decision 2026-10-13), rather than a toast that goes. */
export const npmNotice = (r: { ok: false; code: string; message: string }): boolean => /^PLUGIN_NPM_(?:BLOCKED|ALTERED|FETCH_FAILED|MISSING)$/.test(r.code)

/** Why an install did not happen. Its one conflict is the folder changing between the warning and the install (the
 *  Host checks the copy against what was shown, design P6): said in the app's words, with that nothing was installed
 *  (2d final review M4). */
export function installFailureLine(r: { ok: false; code: string; message: string; taken?: { program: string; plugin: string } }, t: T): string {
  return r.code === 'CONFLICT' ? t('settings.plugins.install.changed') : failureLine(r, t)
}
