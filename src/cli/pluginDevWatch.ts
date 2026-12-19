// `astera plugins dev` (Plugin Platform V2, Phase 2 step 4b, spec E4 dev): install a plugin folder once with the person's
// approval, as `plugins install` does, then watch it and, once a change has settled, check it and install it again with
// the grant first approved. A folder with problems is not installed; one that asks for anything new (a permission, a
// capability, another trust level) is asked about in dev's own terminal (PE-B part 3, the person's decision 2) and installs
// only on a yes, so dev never grants what nobody approved; with no console to ask in, it waits for dev to be run again.
// dev will not start over an install of the id it did not make, marks every install it makes (dev: true), and removes its
// install on every way out after the first, keeping the settings and secrets for the next dev (decision 3). Main notices
// each reinstall and an open panel takes the new page by itself (main/plugins/panelGuests.ts, PluginPanelTab.tsx).
import path from 'node:path'
import chokidar from 'chokidar'
import { codeForStatus, type CliError } from '../core/orchestration/cliOutput'
import { PLUGIN_SERVED_CAPABILITIES, parseManifest, trustWords } from '../core/plugins/manifest'
import { agentApprovalLines, type AgentDeclaration } from '../core/plugins/agentDeclarations'
import { isSamePath } from '../core/files/tree'
import { checkPluginFolder, type FolderCheck, type FolderProblem } from '../host/plugins/folderCheck'
import { readPackage } from '../host/plugins/packageFile'
import { logToStderr } from './host'
import { approvalMessage, installPlugin, type PluginCall } from './plugins'

/** What a plugin asks for: what an approval covers. */
export interface PluginAsks {
  permissions: string[]
  capabilities: string[]
  trust: string
  /** What its declared agents run, a line each (agentApprovalLines); absent when it declares none. */
  agents?: string[]
}

export type DevEvent =
  | { event: 'installed'; version: string; at: string }
  | { event: 'watching'; folder: string }
  | { event: 'problems'; problems: FolderProblem[] }
  /** The folder asks for other than the approval: what it adds and drops (permissions and capabilities) and a trust change.
   *  In --json output this is the question the console line answers. */
  | { event: 'needsApproval'; asks: PluginAsks; added: string[]; removed: string[]; trust?: { from: string; to: string } }
  /** The console is open and the question waits for its answer (--json output, where the prompt itself is not printed). */
  | { event: 'asking'; prompt: string }
  | { event: 'approved'; asks: PluginAsks }
  | { event: 'declined' }
  /** No console to ask in: it waits for dev to be run again, as before PE-B part 3. */
  | { event: 'notAsked' }
  | { event: 'failed'; message: string }
  | { event: 'unregistered'; keptData: boolean }
  | { event: 'unregisterFailed'; message: string }

/** A question put to the person: their answer (yes, no, or null when there is no console), and a way to withdraw it. */
export type DevAsk = (asks: PluginAsks, approved: PluginAsks) => { answer: Promise<boolean | null>; cancel(): void }

/** How long the folder must be quiet before it is checked: an editor's save is several writes. */
const QUIET_MS = 300

/** One event as the sentence `--human` prints. */
export function devEventLine(e: DevEvent): string {
  switch (e.event) {
    case 'installed':
      return `installed ${e.version} at ${e.at}`
    case 'watching':
      return `watching ${e.folder}; Ctrl+C stops and removes the install, keeping its settings and secrets`
    case 'problems':
      return `not installed: ${e.problems.map((p) => `${p.code}${p.field !== undefined ? ` ${p.field}` : ''}: ${p.message}`).join('; ')}`
    case 'needsApproval': {
      const parts = [
        ...(e.added.length > 0 ? [`adds ${e.added.join(', ')}`] : []),
        ...(e.removed.length > 0 ? [`drops ${e.removed.join(', ')}`] : []),
        ...(e.trust ? [`changes from ${trustWords(e.trust.from)} to ${trustWords(e.trust.to)}`] : [])
      ]
      return `the folder now asks for something other than what you approved: ${parts.join('; ')}`
    }
    case 'asking':
      return e.prompt
    case 'approved':
      return `approved: installing with ${e.asks.permissions.length > 0 ? e.asks.permissions.join(', ') : 'no permission'} as ${trustWords(e.asks.trust)}`
    case 'declined':
      return 'not installed: dev keeps watching, and installs again once the folder asks only for what you approved'
    case 'notAsked':
      return 'not installed: there is no console to ask in; stop dev and run it again to approve that'
    case 'failed':
      return `not installed: ${e.message}`
    case 'unregistered':
      return e.keptData ? 'stopped: the install is removed, its settings and secrets kept for the next plugins dev' : 'stopped: the install is removed'
    case 'unregisterFailed':
      return `stopped, but the install is still there: ${e.message}`
  }
}

/** An editor's side file: vim's swap and backup files and its 4913 write test, Emacs' lock links and autosaves. */
const EDITOR_SIDE_FILE = /^(?:\..*\.sw[a-p]|.*~|\.#.*|#.*#|4913)$/

/** Whether a path under the plugin folder (with / or \\) makes no round: .git, node_modules, an editor's side files. */
export function ignoredByDev(rel: string): boolean {
  const parts = rel.split(/[\\/]/)
  return parts.some((part) => part === '.git' || part === 'node_modules') || EDITOR_SIDE_FILE.test(parts[parts.length - 1])
}

/** The folder watched as main's watchers watch theirs (main/fileWatcher.ts): no event for what is already there, a file
 *  reported once its writes have settled, and what ignoredByDev names not looked at. A watcher error is said, not a crash. */
export function chokidarWatch(folder: string, onChange: () => void): () => void {
  const watcher = chokidar.watch(folder, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
    ignored: (p: string) => p !== folder && ignoredByDev(path.relative(folder, p))
  })
  watcher.on('all', () => onChange())
  watcher.on('error', (e: unknown) => logToStderr(`plugins dev: watching ${folder} failed: ${e instanceof Error ? e.message : String(e)}`))
  return () => void watcher.close()
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

/** Watches `folder` and installs it again as it changes. One round at a time: a change during one makes one more after
 *  it, with the folder as it is then. `idle` resolves once nothing is waiting or running (for tests). */
export function watchPluginFolder(d: {
  folder: string
  approved: PluginAsks & { grant: string[] }
  check: (folder: string) => Promise<FolderCheck>
  asks: (folder: string) => Promise<PluginAsks | null>
  install: (grant: string[]) => Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; message: string }>
  watch: (folder: string, onChange: () => void) => () => void
  emit: (e: DevEvent) => void
  /** Asks the person about a folder that asks for other than the approval (PE-B part 3); absent, it is never asked. */
  ask?: DevAsk
  /** Told each time the approval changes, so the next install carries what was approved. */
  onApproved?: (approved: PluginAsks & { grant: string[] }) => void
  now?: () => Date
  quietMs?: number
}): { stop(): void; poke(): void; idle(): Promise<void> } {
  const now = d.now ?? (() => new Date())
  let timer: ReturnType<typeof setTimeout> | null = null
  let running: Promise<void> | null = null
  let again = false
  let stopped = false
  let approved = d.approved
  let question: { cancel(): void } | null = null

  const round = async (): Promise<void> => {
    const checked = await d.check(d.folder)
    if (checked.problems.length > 0) return d.emit({ event: 'problems', problems: checked.problems })
    const asks = await d.asks(d.folder)
    if (asks === null) return d.emit({ event: 'failed', message: `${path.join(d.folder, 'package.json')} could not be read` })
    if (
      !sameSet(asks.permissions, approved.permissions) ||
      !sameSet(asks.capabilities, approved.capabilities) ||
      asks.trust !== approved.trust ||
      !sameSet(asks.agents ?? [], approved.agents ?? [])
    ) {
      const wanted: PluginAsks = { permissions: asks.permissions, capabilities: asks.capabilities, trust: asks.trust, ...(asks.agents !== undefined ? { agents: asks.agents } : {}) }
      const names = (a: PluginAsks): string[] => [...a.permissions, ...a.capabilities.map((c) => `the ${c} capability`), ...(a.agents ?? []).map((l) => `agent ${l}`)]
      const before = names(approved)
      const after = names(wanted)
      d.emit({
        event: 'needsApproval',
        asks: wanted,
        added: after.filter((x) => !before.includes(x)),
        removed: before.filter((x) => !after.includes(x)),
        ...(wanted.trust !== approved.trust ? { trust: { from: approved.trust, to: wanted.trust } } : {})
      })
      if (!d.ask) return d.emit({ event: 'notAsked' })
      // The question is about the folder as it is now; a change while it is open waits for the answer (this round holds
      // `running`), and a yes is installed by a fresh round that reads the folder again
      const q = d.ask(wanted, { permissions: approved.permissions, capabilities: approved.capabilities, trust: approved.trust, ...(approved.agents !== undefined ? { agents: approved.agents } : {}) })
      question = q
      const answer = await q.answer.finally(() => {
        question = null
      })
      if (stopped) return
      if (answer === null) return d.emit({ event: 'notAsked' })
      if (!answer) return d.emit({ event: 'declined' })
      // What was granted stays granted (a --grant that left one out keeps it out); what is new is granted whole, as --yes does
      const kept = approved.grant.filter((g) => wanted.permissions.includes(g))
      const added = wanted.permissions.filter((p) => !approved.permissions.includes(p))
      approved = { ...wanted, grant: [...kept, ...added] }
      d.onApproved?.(approved)
      d.emit({ event: 'approved', asks: wanted })
      again = true
      return
    }
    // Stopped while this round ran: nothing more is installed, so the removal that follows is the last word
    if (stopped) return
    const r = await d.install(approved.grant)
    if (!r.ok) return d.emit({ event: 'failed', message: r.message })
    d.emit({ event: 'installed', version: String(r.body.version ?? ''), at: now().toISOString() })
  }

  const go = (): void => {
    timer = null
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = round()
      .catch((e: unknown) => d.emit({ event: 'failed', message: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        running = null
        if (again && !stopped) {
          again = false
          go()
        }
      })
  }

  const changed = (): void => {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(go, d.quietMs ?? QUIET_MS)
  }
  const unwatch = d.watch(d.folder, changed)

  return {
    /** As if the folder had just changed. */
    poke: changed,
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      // An open question is withdrawn: Ctrl+C while it waits still ends dev (Review Focus 1)
      question?.cancel()
      unwatch()
    },
    async idle() {
      while (timer !== null || running !== null) await (running ?? new Promise((r) => setTimeout(r, 0)))
    }
  }
}

/** What the folder's package.json asks for, or null when it does not read as a manifest. */
async function asksOf(folder: string): Promise<PluginAsks | null> {
  const read = await readPackage(folder)
  if (!read.ok) return null
  const parsed = parseManifest(read.pkg)
  if (!parsed.ok) return null
  const m = parsed.manifest
  const agents = agentApprovalLines(m.contributes.agents)
  return { permissions: [...m.permissions], capabilities: [...m.capabilities], trust: m.trust, ...(agents.length > 0 ? { agents } : {}) }
}

/** A Host answer as one sentence. */
const messageOf = (r: PluginCall): string =>
  'unreachable' in r
    ? r.unreachable
    : 'stuck' in r
      ? r.stuck
      : typeof (r.body as { error?: unknown } | null)?.error === 'string'
        ? ((r.body as { error: string }).error)
        : `the Host answered ${r.status}`

/** The id the folder's package.json gives, or null when it does not read as a manifest. */
async function idOf(folder: string): Promise<string | null> {
  const read = await readPackage(folder)
  if (!read.ok) return null
  const parsed = parseManifest(read.pkg)
  return parsed.ok ? parsed.manifest.id : null
}

/** Where an install came from, as a person reads it. */
function sourceWords(source: unknown): string {
  const s = (typeof source === 'object' && source !== null ? source : {}) as Record<string, unknown>
  if (s.kind === 'folder') return `the folder ${String(s.path)}`
  if (s.kind === 'npm') return `npm (${String(s.spec)}@${String(s.version)})`
  if (s.kind === 'file') return `the package file ${String(s.path)}`
  if (s.kind === 'catalog') return `the catalog (${String(s.id)} ${String(s.version)})`
  return 'somewhere other than plugins dev'
}

/** Whether an install's source is a folder install from `folder` itself. */
const fromFolder = (source: unknown, folder: string): boolean => {
  const s = (typeof source === 'object' && source !== null ? source : {}) as { kind?: unknown; path?: unknown }
  return s.kind === 'folder' && typeof s.path === 'string' && isSamePath(path.resolve(s.path), folder)
}

/** How long dev waits for the Host to answer the removal of its install when it stops. */
const UNREGISTER_MS = 10_000

/** The whole command: the first install with the person's approval, then the watch until `onStop` is called, then the
 *  removal of the install it made (PE-B part 3). Ends with the first install's refusal, or ok once stopped. */
export async function runPluginDev(d: {
  args: Record<string, unknown>
  cwd: string
  version: string
  call: (cmd: string, args: Record<string, unknown>, request: string | undefined) => Promise<PluginCall>
  watch: (folder: string, onChange: () => void) => () => void
  emit: (e: DevEvent) => void
  onStop: (stop: () => void) => void
  /** Asks the person in dev's own terminal about a folder that asks for more (PE-B part 3). */
  ask?: DevAsk
  now?: () => Date
  check?: (folder: string) => Promise<FolderCheck>
  asks?: (folder: string) => Promise<PluginAsks | null>
  /** Holds the install by a connection to the Host, which removes it when that connection goes, however dev ends (the
   *  person's choice, 2026-12-03: Ctrl+C on Windows ends the CLI with no cleanup of its own). Null when no hold was made. */
  hold?: (id: string) => Promise<{ release(): void } | null>
  /** The plugin id the folder gives (tests). */
  manifestId?: (folder: string) => Promise<string | null>
  quietMs?: number
  unregisterMs?: number
}): Promise<{ ok: true } | { ok: false; error: CliError }> {
  if (typeof d.args.path !== 'string' || d.args.path === '') return { ok: false, error: { code: 'INVALID_ARGUMENTS', message: 'plugins dev needs --path <folder>' } }
  const folder = path.resolve(d.cwd, d.args.path)
  const refused = (r: PluginCall | { status: number; body: unknown }): { ok: false; error: CliError } =>
    'unreachable' in r
      ? { ok: false, error: { code: 'HOST_NOT_RUNNING', message: r.unreachable } }
      : 'stuck' in r
        ? { ok: false, error: { code: 'TIMEOUT', message: r.stuck } }
        : { ok: false, error: { code: codeForStatus(r.status), message: messageOf(r) } }

  // Not over an install it did not make: its removal when dev stops would take that install away (PE-B part 3). A dev
  // install left behind, one dev could not remove, is replaced and removed as usual
  const id = await (d.manifestId ?? idOf)(folder)
  if (id !== null) {
    const got = await d.call('plugins-get', { id }, undefined)
    if (!('status' in got)) return refused(got)
    if (got.status === 200) {
      const there = (got.body ?? {}) as Record<string, unknown>
      // An install from this very folder is taken over as dev's own (the person's choice, 2026-12-03): it is what the dev
      // before PE-B part 3 left behind, unmarked
      if (there.dev !== true && !fromFolder(there.source, folder))
        return {
          ok: false,
          error: {
            code: 'CONFLICT',
            message: `${id} is already installed from ${sourceWords(there.source)}, and plugins dev removes its install when it stops: remove that one first with astera plugins remove --id ${id} (which deletes its settings and secrets too), or develop the plugin under another name`
          }
        }
    } else if (got.status !== 404) return refused(got)
  }

  // Watched from before the first install, so a save made while it runs is installed after it (final review M8)
  let early = false
  const unwatchEarly = d.watch(folder, () => {
    early = true
  })
  const first = await installPlugin({ args: { ...d.args, path: folder }, cwd: d.cwd, request: undefined, call: d.call, dev: true }).finally(unwatchEarly)
  if ('approve' in first) return { ok: false, error: { code: 'INVALID_ARGUMENTS', message: approvalMessage(first.approve), details: { plugin: first.approve } } }
  if (!('status' in first) || first.status !== 200) return refused(first)
  const body = (first.body ?? {}) as Record<string, unknown>
  const installedId = String(body.id ?? id ?? '')
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  // What its agents run, as the Host installed them: what dev holds as approved (provider plugin SDK design §6)
  const installedAgents = agentApprovalLines((body.contributes as { agents?: AgentDeclaration[] } | undefined)?.agents)
  let approved: PluginAsks & { grant: string[] } = {
    grant: strings(body.permissions),
    permissions: strings(body.requested),
    capabilities: strings(body.capabilities),
    trust: String(body.trust ?? ''),
    ...(installedAgents.length > 0 ? { agents: installedAgents } : {})
  }
  const now = d.now ?? (() => new Date())
  d.emit({ event: 'installed', version: String(body.version ?? ''), at: now().toISOString() })
  // Only a Host that marks dev installs (it answered dev) knows to hold one
  const lease = body.dev === true && d.hold ? await d.hold(installedId).catch(() => null) : null

  try {
    const w = watchPluginFolder({
      folder,
      approved,
      check: d.check ?? ((f) => checkPluginFolder(f, { version: d.version, capabilities: PLUGIN_SERVED_CAPABILITIES })),
      asks: d.asks ?? asksOf,
      install: async (grant) => {
        // A renamed package is another plugin: dev neither checked it against other installs nor will remove it (final
        // review of PE-B part 3)
        const now = await (d.manifestId ?? idOf)(folder)
        if (now !== null && now !== installedId) return { ok: false, message: `the folder now holds ${now}, not ${installedId}: stop dev and run it again to develop ${now}` }
        // Nor does it write over an install of the id made some other way while it ran
        const there = await d.call('plugins-get', { id: installedId }, undefined)
        const thereBody = ('status' in there && there.status === 200 ? there.body : null) as { dev?: unknown; source?: unknown } | null
        if (thereBody !== null && thereBody.dev !== true && !fromFolder(thereBody.source, folder))
          return { ok: false, message: `${installedId} was installed from ${sourceWords(thereBody.source)} while dev ran, and dev leaves that install alone` }
        // What was approved goes with the install: the Host refuses a copy of another trust, and a folder asking for anything
        // else is refused before it is sent (final review I5)
        const held = { trust: approved.trust, permissions: approved.permissions, capabilities: approved.capabilities, agents: approved.agents ?? [] }
        const r = await installPlugin({ args: { path: folder, grant: grant.join(',') }, cwd: d.cwd, request: undefined, call: d.call, approved: held, dev: true })
        if ('approve' in r) return { ok: false, message: approvalMessage(r.approve) }
        if ('status' in r && r.status === 200) return { ok: true, body: (r.body ?? {}) as Record<string, unknown> }
        return { ok: false, message: messageOf(r as PluginCall) }
      },
      watch: d.watch,
      emit: d.emit,
      ...(d.ask ? { ask: d.ask } : {}),
      onApproved: (next) => {
        approved = next
      },
      now,
      ...(d.quietMs !== undefined ? { quietMs: d.quietMs } : {})
    })
    d.emit({ event: 'watching', folder })
    if (early) w.poke()
    await new Promise<void>((resolve) =>
      d.onStop(() => {
        w.stop()
        resolve()
      })
    )
    // A round under way finishes first (it installs nothing once stopped), so the removal is the last word: bounded, as a
    // question that is never answered still holds the round
    await Promise.race([w.idle(), new Promise((r) => setTimeout(r, d.unregisterMs ?? UNREGISTER_MS))])
  } finally {
    // A Host from before dev installs answers without dev and would take keepData for a removal of everything: the install
    // is left for the person instead (final review I3)
    // The removal first, then the connection that holds the install: let go first, the Host would remove it on its own
    if (body.dev === true) await unregister(d, installedId).finally(() => lease?.release())
    else d.emit({ event: 'unregisterFailed', message: `this Host does not know dev installs, so the install is left in place; remove it with astera plugins remove --id ${installedId}` })
  }
  return { ok: true }
}

/** Removes the install dev made, keeping its settings and secrets for the next dev, and says how it went; waits at most
 *  `unregisterMs` for the Host, and then says the install is still there and how to remove it. */
async function unregister(d: { call: (cmd: string, args: Record<string, unknown>, request: string | undefined) => Promise<PluginCall>; emit: (e: DevEvent) => void; unregisterMs?: number }, id: string): Promise<void> {
  const how = `remove it with astera plugins remove --id ${id}`
  const ms = d.unregisterMs ?? UNREGISTER_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  const late = new Promise<{ late: true }>((resolve) => {
    timer = setTimeout(() => resolve({ late: true }), ms)
  })
  try {
    const r = await Promise.race([d.call('plugins-remove', { id, keepData: true }, undefined), late])
    if ('late' in r) return d.emit({ event: 'unregisterFailed', message: `the Host did not answer within ${Math.round(ms / 1000)} s; ${how}` })
    if ('status' in r && r.status === 200) return d.emit({ event: 'unregistered', keptData: (r.body as { keptData?: unknown } | null)?.keptData === true })
    // Already gone is what was wanted; a Host's refusal already says what to do
    if ('status' in r && r.status === 404) return d.emit({ event: 'unregistered', keptData: false })
    const said = messageOf(r)
    // Refused because the install is not dev's: someone made it on purpose, so nothing advises removing it
    if ('status' in r && r.status === 409) return d.emit({ event: 'unregisterFailed', message: said })
    d.emit({ event: 'unregisterFailed', message: said.includes('astera plugins remove') ? said : `${said}; ${how}` })
  } catch (e) {
    d.emit({ event: 'unregisterFailed', message: `${e instanceof Error ? e.message : String(e)}; ${how}` })
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
