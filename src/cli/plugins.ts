// `astera plugins install` (plugin runtime design P6): what the Host is asked, in what order. The folder is inspected
// first; without `--yes` or `--grant` nothing is installed and the person is shown what the plugin is and asks for.
// The install then carries what was shown (`expect`), so the Host refuses a folder that changed in between.
import path from 'node:path'
import { PLUGIN_DECLARATIVE_NOTICE, PLUGIN_RESTRICTED_UI_NOTICE, PLUGIN_TRUST_WARNING } from '../core/plugins/manifest'
import { agentApprovalLines, consentAgentsOf, type AgentDeclaration } from '../core/plugins/agentDeclarations'
import { describeSource, type InstallSource } from '../host/plugins/installSource'
import { deltaReasons, type UpdateChange } from '../host/plugins/updateChange'
import { localDay } from '../core/orchestration/cliHuman'

/** What one Host call came back as: an answer, or none (`callHost`). */
export type PluginCall = { status: number; body: unknown } | { unreachable: string } | { stuck: string }

/** The sentence a person reads before approving (spec §31). Inside an agent session the approval would be refused,
 *  so it says who can give it instead of how. */
export function approvalMessage(inspection: Record<string, unknown>, o: { agent?: boolean } = {}): string {
  const permissions = Array.isArray(inspection.permissions) ? (inspection.permissions as string[]) : []
  const asks = permissions.length > 0 ? permissions.join(', ') : 'no permissions'
  const installed = inspection.installed as { version?: unknown; source?: unknown; sourceChange?: unknown } | undefined
  // PE-D part 1: an install from another source says where the installed copy came from
  const changedFrom =
    installed?.sourceChange === true && typeof installed.source === 'object' && installed.source !== null ? describeSource(installed.source as InstallSource) : null
  const replaces =
    installed && typeof installed.version === 'string'
      ? changedFrom !== null
        ? ` It replaces ${installed.version} installed from ${changedFrom}.`
        : ` It replaces the installed ${installed.version}.`
      : ''
  const wontRun = inspection.compatible === false && typeof inspection.reason === 'string' ? ` It will not run here: ${inspection.reason}.` : ''
  // PE-D part 3: the kept data of a removed plugin of the same id, used or deleted
  const kept = inspection.kept as { keptAt?: unknown; used?: unknown } | undefined
  const keptWords =
    typeof kept === 'object' && kept !== null && typeof kept.keptAt === 'number'
      ? kept.used === true
        ? ` It uses the settings and panel data kept from the earlier install (${localDay(kept.keptAt)}).`
        : ` It deletes the settings and panel data kept from an earlier install from another place (${localDay(kept.keptAt)}).`
      : ''
  // A package file is approved by what it is: the file, and the sha256 of the bytes that will install (final review m8)
  const shown = (typeof inspection.source === 'object' && inspection.source !== null ? inspection.source : {}) as Record<string, unknown>
  // From the catalog (Phase 4): who published it, and the sha256 of the bytes the signed index names
  const catalog = (typeof inspection.catalog === 'object' && inspection.catalog !== null ? inspection.catalog : {}) as Record<string, unknown>
  const from =
    typeof shown.file === 'string' && typeof shown.sha256 === 'string'
      ? ` From ${shown.file}, sha256 ${shown.sha256}.`
      : typeof catalog.publisher === 'string' && typeof catalog.sha256 === 'string'
        ? ` From the catalog, published by ${catalog.publisher}, sha256 ${catalog.sha256}.`
        : ''
  // PE-J final review I2: a plugin its catalog no longer maintains is approved knowing it, and what replaces it
  const dep = (typeof catalog.deprecated === 'object' && catalog.deprecated !== null ? catalog.deprecated : null) as { reason?: unknown; replacement?: unknown; replacementName?: unknown } | null
  const by = dep && typeof dep.replacementName === 'string' ? dep.replacementName : dep && typeof dep.replacement === 'string' ? dep.replacement : null
  const deprecatedWords =
    dep && typeof dep.reason === 'string' ? ` The catalog says it is no longer maintained: ${dep.reason.replace(/[.!?]$/, '')}.${by !== null ? ` ${by} replaces it.` : ''}` : ''
  // PE-D part 2b: what an update changes, and on going back what happens to the data
  const change = (installed as { change?: UpdateChange } | undefined)?.change
  const changed = change ? changeWords(change, inspection, installed?.version) : ''
  const deltas = change ? deltaReasons(change).length > 0 : false
  const how = o.agent
    ? ' Installing it is for a person at their own shell or in the Astera app, not an agent session (an Astera agent session or agent shell): ask them to run astera plugins install with --yes.'
    : !change
      ? ' Approve with --yes, or name what to grant with --grant <list>.'
      : (deltas
          ? ' Approve with --grant <list>, naming what to grant; --yes is refused, as it grants only what was granted before.'
          : ' Approve with --yes, which grants what was granted before, or name what to grant with --grant <list>.') +
        (change.downgrade ? ' Going back also needs --restore-data or --keep-data.' : '')
  // ADR-008: a plugin with a UI and no host entry is restricted UI; one with neither only adds themes (Phase 2 remaining);
  // anything else, or a Host that does not say, is trusted code
  const trust =
    inspection.trust === 'restricted-ui' ? PLUGIN_RESTRICTED_UI_NOTICE : inspection.trust === 'declarative' ? PLUGIN_DECLARATIVE_NOTICE : PLUGIN_TRUST_WARNING
  // Plugin agent tools design §1: what agents may call through it, the tools that change things named
  const tools = Array.isArray(inspection.agentTools) ? (inspection.agentTools as Array<{ name?: unknown; effect?: unknown }>) : []
  const changing = tools.filter((t) => t.effect === 'change').map((t) => String(t.name))
  const toolWords =
    tools.length > 0
      ? ` Agents may call its tools: ${tools.map((t) => String(t.name)).join(', ')}${changing.length > 0 ? ` (${changing.join(', ')} ${changing.length === 1 ? 'changes' : 'change'} things, each time with your approval in its panel)` : ''}.`
      : ''
  // Provider plugin SDK §6: what each agent it adds runs on this computer, whatever is granted
  const agentWords = consentAgentWords(inspection)
  return (
    `${String(inspection.displayName)} ${String(inspection.version)} (${String(inspection.id)}) asks for: ${asks}.${toolWords}${agentWords}${from}${deprecatedWords}${replaces}${keptWords}${changed} ` +
    `${trust}${wontRun}${how}`
  )
}

/** The agents a plugin adds, each with the line each side runs (provider plugin SDK §6), with its leading space. */
function consentAgentWords(inspection: Record<string, unknown>): string {
  const agents = consentAgentsOf(inspection.contributes)
  if (agents.length === 0) return ''
  const one = agents.length === 1
  const each = agents.map((a) =>
    [
      `${a.name}${a.publisher !== '' ? ` by ${a.publisher}` : ''}`,
      ...(a.chat !== undefined ? [`chat: ${a.chat}${a.script ? ' (run on Astera’s Node)' : ''}`] : []),
      ...(a.terminal !== undefined ? [`terminal: ${a.terminal}${a.script ? ' (run on Astera’s Node)' : ''}`] : []),
      ...(a.ask !== undefined ? [`asking: ${a.ask}`] : []),
      ...(a.skip !== undefined ? [`without permission checks: ${a.skip}`] : []),
      ...(a.homeEnv !== undefined ? [`each account in its own folder (${a.homeEnv})`] : []),
      ...(a.signIn !== undefined ? [`sign in: ${a.signIn}${a.script ? ' (run on Astera’s Node)' : ''}`] : [])
    ].join(', ')
  )
  return ` It adds ${agents.length} agent${one ? '' : 's'}, which run${one ? 's' : ''} on this computer as you when a session opens (an update that changes what they run asks again): ${each.join('; ')}.`
}

/** What an update changes of its agents (provider plugin SDK §6): each line before and after, then the agents it adds and
 *  the ones it no longer adds, each sentence with its leading space. */
function agentChangeWords(c: UpdateChange, inspection: Record<string, unknown>): string[] {
  const a = c.agentChanges
  if (a === undefined) return []
  const names = new Map(consentAgentsOf(inspection.contributes).map((x) => [x.id, x.name]))
  const shown = (line: string): string => line.replace(/^acp: /, 'chat: ')
  const changed = a.changed.map(({ id, before, after }) => {
    const name = names.get(id) ?? id
    return after.length === 0
      ? `${name} no longer runs ${before.map(shown).join(', ')}`
      : before.length === 0
        ? `${name} now runs ${after.map(shown).join(', ')}`
        : `${name}, ${before.map(shown).join(', ')} becomes ${after.map(shown).join(', ')}`
  })
  return [
    ...(changed.length > 0 ? [` Its agents change what they run: ${changed.join('; ')}.`] : []),
    ...(a.added.length > 0 ? [` New agents: ${a.added.map((id) => names.get(id) ?? id).join(', ')}.`] : []),
    ...(a.removed.length > 0 ? [` No longer adds the agents: ${a.removed.join(', ')}.`] : [])
  ]
}

/** What an update changes, as the approval says it (PE-D part 2b), each sentence with its leading space. */
function changeWords(c: UpdateChange, inspection: Record<string, unknown>, installedVersion: unknown): string {
  const version = String(inspection.version)
  const fresh = [...c.newPermissions, ...c.newOrigins.map((o) => (o.widened ? `send access to ${o.origin}` : `origin ${o.origin} (${o.access})`))]
  const gone = [...c.removedPermissions, ...c.removedOrigins.map((o) => `origin ${o.origin}`)]
  const day = localDay
  return [
    ...(fresh.length > 0 ? [` New: ${fresh.join(', ')}.`] : []),
    ...(gone.length > 0 ? [` No longer asks for: ${gone.join(', ')}.`] : []),
    ...(c.trust ? [` Trust level changes from ${c.trust.from} to ${c.trust.to}.`] : []),
    ...(c.publisher ? [` Publisher changes from ${c.publisher.from} to ${c.publisher.to}.`] : []),
    ...(c.newTools !== undefined && c.newTools.length > 0 ? [` New agent tools: ${c.newTools.join(', ')}.`] : []),
    ...(c.toolsNowChange !== undefined && c.toolsNowChange.length > 0 ? [` Agent tools that now change things: ${c.toolsNowChange.join(', ')}.`] : []),
    ...agentChangeWords(c, inspection),
    ...(c.downgrade
      ? [
          ` This goes back from ${String(installedVersion)} to ${version}.`,
          c.backup
            ? ` --restore-data puts back the data backed up from ${version} on ${day(c.backup.at)} (recommended): settings and panel data changed since are replaced, secrets stay as they are, and today's data is backed up first. --keep-data keeps today's data, which the older version may not read.`
            : ` No data was backed up from ${version}: --keep-data keeps today's data, which the older version may not read.`
        ]
      : [])
  ].join('')
}

/** What an approval grants (PE-D part 2b, spec §5.2): `--grant` names it; `--yes` grants everything a first install asks
 *  for, and on an update only what was granted before and is still asked for, refused when the update asks for anything
 *  new or changes the trust level or publisher. Going back needs the data choice in words, `--restore-data` or
 *  `--keep-data`, except for a dev install, which backs up and restores nothing. `ask`: show the approval and install
 *  nothing. */
export function approvalOf(
  inspection: Record<string, unknown>,
  args: Record<string, unknown>,
  o: { dev?: boolean } = {}
): { grant: string[]; data?: 'restore' } | { ask: true } | { status: 400 | 409; body: { error: string } } {
  const restore = args.restoreData === true
  const keep = args.keepData === true
  const c = (inspection.installed as { change?: UpdateChange } | undefined)?.change
  const goingBack = c?.downgrade === true && o.dev !== true
  if (restore && keep) return { status: 400, body: { error: '--restore-data and --keep-data are two answers; give one' } }
  if ((restore || keep) && !goingBack) return { status: 400, body: { error: '--restore-data and --keep-data are for going back to an older version' } }
  if (restore && c?.backup === undefined) return { status: 409, body: { error: `there is no backup from ${String(inspection.version)} to restore; use --keep-data` } }
  const named = grantOf(args.grant)
  if (named === null && args.yes !== true) return { ask: true }
  if (goingBack && !restore && !keep) return { ask: true }
  const data = restore ? { data: 'restore' as const } : {}
  if (named !== null) return { grant: named, ...data }
  if (!c) return { grant: Array.isArray(inspection.permissions) ? (inspection.permissions as string[]) : [], ...data }
  const why = deltaReasons(c)
  if (why.length > 0)
    return { status: 400, body: { error: `--yes grants only what was granted before, and this update changes that: ${why.join('; ')}; approve with --grant <list>, naming what to grant` } }
  return { grant: c.carried, ...data }
}

/** How `plugins doctor` ends when a check failed: FAILED (exit 1), naming each failing check, with the checks in the
 *  details. Null when every check passed. */
export function doctorEnd(body: unknown): { code: 'FAILED'; message: string; details: Record<string, unknown> } | null {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  if (b.ok !== false) return null
  const failing = (Array.isArray(b.checks) ? (b.checks as Record<string, unknown>[]) : []).filter((c) => c.ok !== true)
  return {
    code: 'FAILED',
    message: `${String(b.id)} has problems: ${failing.map((c) => `${String(c.name)}: ${String(c.detail)}`).join('; ')}`,
    details: b
  }
}

/** `plugins configure`'s flags as the Host takes them (plugins 2c): `--set key=value` (split at the first `=`, as many
 *  as given), `--unset key`, and `--stdin key`, whose value is what standard input held with one trailing newline
 *  dropped, so a secret stays off the command line. */
export function configureArgs(
  args: Record<string, unknown>,
  stdinText: string | undefined
): { args: Record<string, unknown> } | { error: string } {
  const { set: rawSet, unset: rawUnset, stdin, ...rest } = args
  const set: Record<string, string> = {}
  const put = (key: string, value: string): string | null => {
    if (Object.hasOwn(set, key)) return `${key} is set twice`
    set[key] = value
    return null
  }
  for (const pair of Array.isArray(rawSet) ? (rawSet as unknown[]) : rawSet === undefined ? [] : [rawSet]) {
    const text = String(pair)
    const at = text.indexOf('=')
    // The text is not repeated (2c final review I5): a --set without its key may be the secret itself.
    if (at < 0) return { error: '--set needs key=value, and one has no =' }
    if (at === 0) return { error: '--set needs key=value, and one has no key before its =' }
    const twice = put(text.slice(0, at), text.slice(at + 1))
    if (twice) return { error: twice }
  }
  if (stdin !== undefined) {
    if (typeof stdin !== 'string' || stdin === '') return { error: '--stdin needs the key to set' }
    if (stdinText === undefined || stdinText === '') return { error: `--stdin ${stdin} read nothing from standard input` }
    const twice = put(stdin, stdinText.replace(/\r?\n$/, ''))
    if (twice) return { error: twice }
  }
  const unset = Array.isArray(rawUnset) ? (rawUnset as unknown[]).map(String) : rawUnset === undefined ? [] : [String(rawUnset)]
  return {
    args: { ...rest, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }
  }
}

/** Why `plugins configure` refuses a `-` for a flag's value, or null (2c final review I5): it reads standard input only for
 *  `--stdin <key>`, and a `-` would have it read standard input twice, the second time for nothing. Asked before
 *  standard input is read at all. */
export function configureStdinError(wantsStdin: readonly string[]): string | null {
  if (wantsStdin.length === 0) return null
  const flags = wantsStdin.map((k) => `--${k}`).join(' or ')
  return `plugins configure reads standard input only as --stdin <key>, as in --stdin token; a - after ${flags} is not one`
}

/** `--grant a,b`: the names, trimmed, with empty ones dropped. */
/** `--grant a,b`: the names given; null when no list was given. */
export const grantOf = (v: unknown): string[] | null =>
  typeof v === 'string'
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
    : null

export async function installPlugin<R extends PluginCall>(a: {
  args: Record<string, unknown>
  /** The shell's folder: a relative --path means one there, not one beside the Host. */
  cwd: string
  /** The request id this invocation carries; it goes on the install, the call that acts. */
  request: string | undefined
  call: (cmd: string, args: Record<string, unknown>, request: string | undefined) => Promise<R>
  /** What a person already approved (`plugins dev`): a folder asking for anything else is refused before the install, and
   *  the approved trust is what the Host must find in the copy it installs. */
  approved?: { trust: string; permissions: string[]; capabilities: string[]; agents?: string[] }
  /** `plugins dev` marks the installs it makes (PE-B part 3); no other command sends it. */
  dev?: boolean
}): Promise<R | { status: number; body: unknown } | { approve: Record<string, unknown> }> {
  const given = a.args.path
  const pkg = a.args.npm
  const file = a.args.file
  if ([given, pkg, file].filter((v) => v !== undefined).length > 1) return { status: 400, body: { error: 'plugins install takes one of --path, --npm and --file' } }
  // A folder or a package file (`plugins pack`), resolved against the shell's own; or a package on npm (plugins 2e), as
  // the person wrote it.
  const source =
    typeof pkg === 'string' && pkg !== ''
      ? { npm: pkg }
      : typeof given === 'string' && given !== ''
        ? { path: path.resolve(a.cwd, given) }
        : typeof file === 'string' && file !== ''
          ? { file: path.resolve(a.cwd, file) }
          : null
  if (source === null) return { status: 400, body: { error: 'plugins install needs --path <folder>, --npm <package> or --file <package.tgz>' } }
  // The parser reads a bare `--grant` as true; read as "no list", --yes would then grant everything.
  if (a.args.grant === true) return { status: 400, body: { error: '--grant needs a list of permissions; --grant "" grants none' } }
  const shown = await a.call('plugins-inspect', source, undefined)
  if (!('status' in shown) || shown.status !== 200) return shown
  const inspection = shown.body as Record<string, unknown>
  // PE-D part 2b: what --yes grants on an update, and the data choice on going back
  const approval = approvalOf(inspection, a.args, { dev: a.dev === true })
  if ('ask' in approval) return { approve: inspection }
  if ('status' in approval) return approval
  const grant = approval.grant
  const data = approval.data !== undefined ? { data: approval.data } : {}
  // The trust level shown goes too, so a folder that changed it in between is refused (final review M7); a package file's
  // sha256 too, so the bytes installed are the bytes shown
  const trust = typeof inspection.trust === 'string' ? { trust: inspection.trust } : {}
  const shownSource = (typeof inspection.source === 'object' && inspection.source !== null ? inspection.source : {}) as Record<string, unknown>
  const sha256 = 'file' in source && typeof shownSource.sha256 === 'string' ? { sha256: shownSource.sha256 } : {}
  const replaces = replacesShown(inspection)
  const dev = a.dev === true ? { dev: true } : {}
  // Provider plugin SDK §8: an update ends the sessions of the plugin's agents first only when asked
  const endSessions = a.args.endSessions === true ? { endSessions: true } : {}
  if (a.approved) {
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    const same = (x: string[], y: string[]): boolean => x.length === y.length && [...x].sort().join('\n') === [...y].sort().join('\n')
    // What its agents run counts as what it asks for (provider plugin SDK design §6)
    const agents = agentApprovalLines((inspection.contributes as { agents?: AgentDeclaration[] } | undefined)?.agents)
    if (
      inspection.trust !== a.approved.trust ||
      !same(strings(inspection.permissions), a.approved.permissions) ||
      !same(strings(inspection.capabilities), a.approved.capabilities) ||
      !same(agents, a.approved.agents ?? [])
    )
      return { status: 409, body: { error: 'the folder changed to ask for something other than what was approved; dev asks about it in the next round' } }
    return a.call('plugins-install', { ...source, grant, expect: { name: inspection.name, version: inspection.version, trust: a.approved.trust, ...sha256, ...replaces }, ...dev, ...endSessions }, a.request)
  }
  return a.call('plugins-install', { ...source, grant, expect: { name: inspection.name, version: inspection.version, ...trust, ...sha256, ...replaces }, ...dev, ...data, ...endSessions }, a.request)
}

/** The installed source an inspect showed as changed (PE-D part 1), carried back so the Host knows it was seen. */
export const replacesShown = (inspection: Record<string, unknown>): { replaces?: string } => {
  const installed = inspection.installed as { replaces?: unknown } | undefined
  return typeof installed?.replaces === 'string' ? { replaces: installed.replaces } : {}
}
