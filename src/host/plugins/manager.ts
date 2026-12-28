// The Host's plugin manager (SDK + Plugin spec §12, §27; plugin runtime design P4-P8): what is installed in
// `<profile>/plugins`, and the changes a person makes to it. Every change runs after the one before it finished, so two
// installs never write the registry over each other. 2a runs no plugin: an enabled, compatible plugin is `stopped`.
import { promises as fs } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { capabilityPermissionProblem, incompatibility, isSemver, parseManifest, pluginFolderName, type PluginManifest, type PluginPermission, contributionPermissionProblem, type PluginUiPermission, PLUGIN_SERVED_CAPABILITIES, satisfiesRange, trustWords } from '../../core/plugins/manifest'
import { declarationIdentities } from '../../core/agents/programIdentity'
import { PluginCopyRefused, copyPluginFolder, layoutProblem, missingDependencies } from './copyFolder'
import { readPackage } from './packageFile'
import type { PluginCalls } from '../../core/plugins/pluginCalls'
import { compareVersions, entryMismatch, isRevoked, latestCompatible, runsOn, type CatalogEntry, type CatalogPlatform, type CatalogVersion } from '../../core/plugins/catalog'
import { SourceRefused, catalogSourceProblem, createCatalogStore } from './catalogStore'
import type { CatalogKey } from './catalogVerify'
import type { OfficialCatalog } from './trustRoot'
import { parseNpmSpec } from '../../core/plugins/npmSpec'
import { SAFE_MODE_REASON, SAFE_MODE_STILL_RUNNING } from '../../core/plugins/safeModeReasons'
import { NpmFailed, NpmMissing, createNpm, installDependencies, packAndExtract, type NpmRun, type NpmRunner } from './npm'
import { NpmUnavailable } from './ownNpm'
import { PackageRefused, extractPackage } from './tarball'
import { RegistryUnreadable, pluginsRoot, previousFolder, readRegistry, writeRegistry, type PluginRecord } from './registry'
import { createActivationWatch, isVerifiedCopy } from './activation'
import { describeSource, sourceChanged, sourceKey } from './installSource'
import { CATALOG_CHECK_EVERY_MS, catalogFacts, fromCatalog, olderVersions, readAutoCheck, writeAutoCheck, type CatalogFacts } from './catalogWatch'
import { deltaReasons, updateChange, type AgentChanges } from './updateChange'
import { anyDataAt, keptDataList, keptOf, removalWarning, removePluginData, settleKeptData } from './pluginRemoval'
import { withPluginsEditLock } from './offline'
import { OperationCancelled, createProgress, track, type ProgressStage, type ProgressTracker } from './progress'
import {
  CRASH_LOOP_STARTS,
  CRASH_LOOP_WINDOW_MS,
  SAFE_MODE_FILE,
  START_SETTLE_MS,
  clearStarts,
  crashLoopOf,
  readStarts,
  safeModeReason,
  settleStart,
  writeCrashLoopSafeMode,
  writeStarts
} from './safeMode'
import { FileLockBusy } from '../../core/fileLock'
import { listBackups, pruneBackups, readRestoreMarker, removeRestoreMarker, takeBackup, writeRestoreMarker, type PluginBackup } from './pluginBackups'
import { moveRetrying, type Rename } from './moves'
import { PLUGIN_TIMINGS, REDACT_MIN, pluginLogFile, type PluginLaunch, type PluginRuntime } from './runtime'
import { coerceSetting, missingRequired, type SettingField, type SettingValue } from '../../core/plugins/settings'
import { PluginSettingsUnreadable, forgetKeptNote, forgetPluginData, keepPluginDataForDev, keptPluginData, pluginSecrets, pluginStorage, readPanelBindings, readSettings, restorePluginData, updatePanelBindings, writeSettings } from './pluginData'
import { isPrivateLiteral, originOf, type OriginAccess, type OriginGrant } from '../../core/plugins/broker'
import { AUDIT_APP_FILE, AUDIT_FILE, readPluginAudit, type PluginAudit } from '../../core/plugins/pluginAudit'
import { PluginBusy, createPluginLocks } from './locks'

/** `ready`: an enabled UI-only plugin (Plugin API 2, ADR-008) with nothing to start and nothing missing. */
export type PluginStatus = 'disabled' | 'incompatible' | 'stopped' | 'starting' | 'running' | 'failed' | 'ready'

/** A Host answer: an HTTP-like status and a body, `{ error }` when it is not 2xx. */
export interface PluginsAnswer {
  status: number
  body: unknown
}

export interface PluginManager {
  /** What a folder (`path`) or an npm package (`npm`, plugins 2e) holds, before it is approved. */
  inspect(a: { path?: unknown; npm?: unknown; file?: unknown }): Promise<PluginsAnswer>
  /** From a folder (`path`) or an npm package (`npm`, plugins 2e); an npm install needs `expect`. `dev: true` marks an
   *  install `astera plugins dev` makes (PE-B part 3). */
  install(a: { path?: unknown; npm?: unknown; file?: unknown; grant: unknown; expect?: unknown; dev?: unknown; operationId?: unknown; data?: unknown; endSessions?: unknown }): Promise<PluginsAnswer>
  list(): Promise<PluginsAnswer>
  /** What `list` answers, read beside a change in progress rather than after it: a person picking a job source's item
   *  must not wait for an npm install (plugin Phase 4, 4a final review I4). It changes nothing, so it needs no turn. */
  listNow(): Promise<PluginsAnswer>
  get(id: unknown): Promise<PluginsAnswer>
  /** Turning off a plugin whose agents are in use is refused PLUGIN_AGENT_IN_USE, unless `endSessions` (inUseGate). */
  setEnabled(id: unknown, enabled: boolean, o?: { endSessions?: unknown }): Promise<PluginsAnswer>
  /** With `keepData: true`, a dev install's removal: its settings and secrets stay for the next dev (PE-B part 3). With
   *  `keptOnly: true`, only the kept data of an id no longer installed (Settings' Delete, PE-D part 3 final review m9). */
  remove(id: unknown, o?: { keepData?: unknown; deleteData?: unknown; keptOnly?: unknown; endSessions?: unknown }): Promise<PluginsAnswer>
  /** Holds a dev install for the connection `socket` (PE-B part 3): when that connection goes, however `plugins dev`
   *  ended, the install is removed as dev's own removal would remove it. */
  holdDev(id: unknown, socket: unknown): Promise<PluginsAnswer>
  /** A connection went: each dev install it held that is still a dev install is removed, keeping its settings and
   *  secrets. Answers the ids removed. */
  devClientGone(socket: number): Promise<string[]>
  /** The registry as it is, for the plugin runtime (2b). Throws `RegistryUnreadable`. */
  records(): Promise<PluginRecord[]>
  /** Starts every enabled plugin this Astera runs: the Host calls it once it listens. Three earlier starts that never
   *  settled, within 10 minutes, turn Safe Mode on instead (PE-D part 3). */
  startAll(): Promise<void>
  /** The Host leaves on its own (PE-D part 3): its start settles, so it never counts toward a crash loop. Never rejects. */
  leaving(): Promise<void>
  /** What each install and catalog download is doing now (PE-E part 1): `{ changes }`, beside the change queue. */
  progress(): Promise<PluginsAnswer>
  /** Cancels the install or catalog download of `id` before it is placed (PE-E part 1). */
  cancel(id: unknown): Promise<PluginsAnswer>
  /** What the runtime said of a plugin (PE-D part 1): the health check of a copy under check is fed by it. */
  runtimeChanged(id: string, state: 'running' | 'waiting' | 'failed' | 'stopped', reason?: string): void
  /** The last lines of a plugin's log (design P13). */
  logs(id: unknown, lines: unknown): Promise<PluginsAnswer>
  /** The last records of the audit log, the Host's and the app's merged by time, of one plugin when `id` names one,
   *  installed or not (Workspace & Plugin Platform V2 spec E3). */
  audit(id: unknown, lines: unknown): Promise<PluginsAnswer>
  /** What could keep a plugin from running, one check at a time (spec §12 `doctor`). */
  doctor(id: unknown): Promise<PluginsAnswer>
  /** A plugin's settings as a person may see them: secret ones say only whether they are set (spec §23-§24). */
  settings(id: unknown): Promise<PluginsAnswer>
  /** Ends the npm still running for an install (2e final review M8): for a Host that leaves. */
  stopNpm(): void
  /** Sets and unsets a plugin's settings, and restarts it if it runs. */
  configure(id: unknown, set: unknown, unset: unknown): Promise<PluginsAnswer>
  /** Phase 4: the catalog's plugins from its last verified index, fetched again first with `refresh`; a revoked version
   *  installed from it is turned off when a fetched index names it. */
  catalog(a: { refresh?: unknown }): Promise<PluginsAnswer>
  /** Sets the catalog source (`url`, `keys`) or forgets it (`clear`). */
  catalogConfigure(a: { url?: unknown; keys?: unknown; clear?: unknown; autoCheck?: unknown }): Promise<PluginsAnswer>
  /** What installing `id` at `version` (the newest this Astera runs when absent) would install, from its artifact. With
   *  `older` (PE-D part 2b, going back), the version is the one named, older than the installed one, or the newest older. */
  catalogInspect(a: { id?: unknown; version?: unknown; older?: unknown }): Promise<PluginsAnswer>
  /** Installs that exact version, as `catalogInspect` showed it (`expect`), with `grant`. */
  catalogInstall(a: { id?: unknown; version?: unknown; grant?: unknown; expect?: unknown; operationId?: unknown; data?: unknown; endSessions?: unknown }): Promise<PluginsAnswer>
  /** Phase 4 (spec M3): Safe Mode on stops every plugin and starts none until it is off; off starts the enabled ones. It
   *  is a file in the plugins folder, so a Host that starts with it on starts nothing, and the CLI can set it with no
   *  Host. */
  safeMode(a: { on?: unknown }): Promise<PluginsAnswer>
  /** PE-B part 1: what a plugin's panels were allowed: its origins, its panel secrets by name with their origins, and the
   *  size of its stored state. Never a secret value. */
  grants(id: unknown): Promise<PluginsAnswer>
  /** A grant the person made answering a panel's prompt: widens an origin's access, never narrows it. */
  grantOrigin(a: { id: unknown; origin: unknown; access: unknown; private: unknown }): Promise<PluginsAnswer>
  /** PE-D part 2b: lets an install from the catalog that is set update by itself (`on`), or no longer. */
  autoUpdate(a: { id: unknown; on: unknown }): Promise<PluginsAnswer>
  /** Takes back one origin, one panel secret, or the stored state. */
  revoke(a: { id: unknown; origin?: unknown; secret?: unknown; storage?: unknown }): Promise<PluginsAnswer>
}

/** What the Host says and records when a crash loop turned Safe Mode on (PE-D part 3). */
const CRASH_LOOP_DETAIL = `Safe Mode on: the Host stopped ${CRASH_LOOP_STARTS} times within ${CRASH_LOOP_WINDOW_MS / 60_000} minutes while starting plugins`

/** A plugin's settings as stored, read against its installed schema (manager's settingsState). */
type SettingsState =
  | { ok: true; plain: Record<string, SettingValue>; secrets: Record<string, string>; redact: string[]; missing: string[]; invalid: string[] }
  | { ok: false; error: string }
type SettingsRead = Extract<SettingsState, { ok: true }>

/** A refusal: a status and the sentence the caller reads. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** A code the caller can say in its own words (2e final review M4: npm missing, in the app). */
    readonly code?: string,
    /** What went wrong in a few words, for a caller that words the rest itself (2e-2 final review M1). */
    readonly reason?: string,
    /** What the caller shows beside its own words: the sessions of a plugin's agents that keep it (PLUGIN_AGENT_IN_USE). */
    readonly details?: Record<string, unknown>
  ) {
    super(message)
  }
}

/** A catalog package that could not be downloaded: answered as any refusal, and tried again by auto-update at the next
 *  check (PE-D part 2b). */
class DownloadFailed extends Refused {}

const refused = (status: number, error: string, code?: string, reason?: string, details?: Record<string, unknown>): PluginsAnswer => ({
  status,
  body: { error, ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}), ...details }
})

/** What uses a plugin's agents now (provider plugin SDK §8): its chats and terminals by name (`agent`: the session's catalog
 *  id, its agent's key), and the Tasks its agents work. */
export type AgentsInUse = { sessions: { id: string; title: string; kind: 'chat' | 'terminal'; agent: string }[]; busy: string[] }
/** Its names in one line: the sessions', then the Tasks'. */
const inUseWords = (use: AgentsInUse): string => [...use.sessions.map((s) => s.title), ...use.busy].join(', ')

/** The manifest a folder's package.json holds, or the sentence saying why it holds none. `notPlugin` codes the two ways
 *  a folder is no plugin at all, which the app says in its own words (test matrix T17 screen check): no package.json, or
 *  one with no astera section. A plugin's own mistakes are the developer's sentence alone. */
async function readManifest(
  folder: string
): Promise<{ ok: true; manifest: PluginManifest } | { ok: false; error: string; notPlugin?: 'PLUGIN_NO_PACKAGE' | 'PLUGIN_NOT_A_PLUGIN' }> {
  const read = await readPackage(folder)
  if (!read.ok) return { ok: false, error: read.error, ...(read.missing ? { notPlugin: 'PLUGIN_NO_PACKAGE' as const } : {}) }
  const parsed = parseManifest(read.pkg)
  if (parsed.ok) return parsed
  const noSection = typeof read.pkg === 'object' && read.pkg !== null && !Array.isArray(read.pkg) && (read.pkg as Record<string, unknown>).astera === undefined
  return { ok: false, error: `${path.join(folder, 'package.json')}: ${parsed.problems.join('; ')}`, ...(noSection ? { notPlugin: 'PLUGIN_NOT_A_PLUGIN' as const } : {}) }
}

const isFolder = (p: string): Promise<boolean> => fs.stat(p).then((s) => s.isDirectory(), () => false)

/** The id a command names, or a 400 that says the flag. */
const idOf = (cmd: string, id: unknown): string => {
  if (typeof id !== 'string' || id === '') throw new Refused(400, `${cmd} needs --id`)
  return id
}

/** An absolute path to a folder on this machine, or a 400. */
async function folderOf(cmd: string, p: unknown): Promise<string> {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Refused(400, `${cmd} needs an absolute --path`)
  if (!(await isFolder(p))) throw new Refused(400, `not a folder on this machine: ${p}`)
  return p
}

const hex = (): string => randomBytes(6).toString('hex')

const LOG_LINES_DEFAULT = 100
const LOG_LINES_MAX = 1000

/** The error a failed change answers with when the earlier copy could not be moved back either: the person is told
 *  where it is, since nothing else will find it. */
const stranded = (first: unknown, retired: string): Error =>
  new Error(`${first instanceof Error ? first.message : String(first)}; the earlier copy could not be put back: it is in ${retired}`)

/** Removes a folder the Host no longer needs; a failure leaves it behind rather than failing the change it followed. */
const removeFolder = (p: string): Promise<void> => fs.rm(p, { recursive: true, force: true, maxRetries: 3 })

/** The largest package file `install --file` reads: the most a package may unpack to (tarball.ts), as no gzip of it is
 *  larger. */
const PACKAGE_FILE_MAX = 256 * 1024 * 1024

/** The plugin capabilities this Host serves: core/plugins/manifest.ts holds the list, which the CLI's folder check
 *  (`plugins validate`) reads too. */
export { PLUGIN_SERVED_CAPABILITIES }

/** The origins a record keeps after an install: this install's declared origins it was granted (`by: 'install'`), and
 *  the prompt grants the record had, an origin both name taking the wider of the two. The earlier install's grants go:
 *  this install's approval replaces them, as its permissions replace the earlier ones. */
function installGrants(granted: readonly { origin: string; access: OriginAccess }[], before: readonly OriginGrant[], at = Date.now()): OriginGrant[] {
  const out: OriginGrant[] = granted.map((o) => ({ origin: o.origin, access: o.access, private: isPrivateLiteral(o.origin), at, by: 'install' }))
  for (const g of before) {
    if (g.by !== 'prompt') continue
    const same = out.find((o) => o.origin === g.origin)
    if (!same) out.push(g)
    else if ((g.access === 'send' && same.access !== 'send') || (g.private && !same.private)) {
      // The person's prompt allowed more than the install: the grant stays theirs, so the next update keeps it too
      same.access = g.access === 'send' ? 'send' : same.access
      same.private = same.private || g.private
      same.by = 'prompt'
      same.at = g.at
    }
  }
  return out
}

/** The record's `origins` field: absent when there are none, as a record from before PE-B has none. */
const originsField = (origins: OriginGrant[]): { origins?: OriginGrant[] } => (origins.length > 0 ? { origins } : {})

export function createPluginManager(d: {
  profileDir: string
  hostVersion: string
  /** The plugin capabilities this Host serves (design P8): PLUGIN_SERVED_CAPABILITIES unless a test says otherwise. */
  capabilities?: readonly string[]
  now?: () => number
  /** For tests: one folder move, and the waits between tries of a refused one. */
  rename?: Rename
  renameWaitsMs?: readonly number[]
  /** For tests: the folder copy (`copyPluginFolder`). */
  copy?: (src: string, dest: string) => Promise<void>
  /** For tests: a folder's deletion, which Windows may refuse while something holds a file in it. */
  remove?: (p: string) => Promise<void>
  /** The person's own npm, for an install from npm (plugins 2e, design P14); a fake in tests. */
  npm?: NpmRun & Partial<Pick<NpmRunner, 'stopAll'>>
  /** What runs the enabled plugins (2b). Absent: nothing runs, and an enabled, compatible plugin is `stopped`. */
  runtime?: Pick<PluginRuntime, 'start' | 'restart' | 'stop' | 'status' | 'forget'>
  /** The Host's log: what no caller is there to hear, such as plugins that could not be started at the Host's start. */
  log?: (m: string) => void
  /** A plugin's Host command calls and refusals since the Host started (Phase 2 remaining, Plugin Inspector). */
  calls?: Pick<PluginCalls, 'of' | 'forget'>
  /** For tests: how an https catalog and its artifacts are fetched (Phase 4). */
  fetch?: typeof fetch
  /** For tests: the official catalog in place of the one compiled in (PE-C). */
  officialCatalog?: OfficialCatalog
  /** How long a new copy must run with no crash to pass its check (PE-D part 1): the runtime's steady window unless a
   *  test says otherwise. */
  checkMs?: number
  /** The plugin audit log: a check's verdict and a rollback are recorded here (PE-D part 1). Absent: nothing is. */
  audit?: Pick<PluginAudit, 'record'> & Partial<Pick<PluginAudit, 'flushed'>>
  /** The Host checks the catalog by itself once `startAll` has run, and every `everyMs` (PE-D part 2a); `timer` is for
   *  tests (an unref'd interval otherwise). Absent: only the start's check of the kept index, with no network. */
  watchCatalog?: { everyMs?: number; timer?: (tick: () => void, ms: number) => () => void }
  /** Told of each plugin the catalog turned off (PE-D part 2a, final review minor 9): the Host ends its panels' requests
   *  in flight, as a person's disable does. */
  onTurnedOff?: (id: string) => void
  /** How long a start waits for the CLI's edit lock before going on without it (PE-D part 3); 30 s unless a test says. */
  editLockWaitMs?: number
  /** How long the plugins run before the Host's start settles (PE-D part 3); START_SETTLE_MS unless a test says. */
  startSettleMs?: number
  /** Where this Astera runs, for choosing a catalog version (PE-E): this process's own unless a test says. */
  platform?: CatalogPlatform
  /** Told after each write of the registry and each change of Safe Mode (provider plugin SDK design §5): the Host reads
   *  its list of declared agents again. */
  onListChanged?: () => void
  /** What uses the agents plugin `pluginId` declares (provider plugin SDK §8): an update, a turn off and a removal wait
   *  for it. Absent: nothing does. */
  agentsInUse?: (pluginId: string) => Promise<AgentsInUse>
  /** Ends those chats and terminals, each as a person's close does, for a change asked to end them first. */
  endAgentSessions?: (ids: string[]) => Promise<void>
}): PluginManager {
  const root = pluginsRoot(d.profileDir)
  // The copies live one level down, so no plugin name can be plugins.json or one of the folders the Host keeps for
  // every plugin beside it (design P4). Staging and retired folders sit beside the copies and start with a dot, which
  // no npm name does.
  const installed = path.join(root, 'installed')
  /** Writes the registry, and says the list changed: the one way this manager writes it. */
  const writeRecords = async (records: PluginRecord[]): Promise<void> => {
    await writeRegistry(root, records)
    d.onListChanged?.()
  }
  /** A change that takes plugin `id` away from under its agents (an update, a turn off, a removal) waits while they are in
   *  use (the plan's decision 7): refused PLUGIN_AGENT_IN_USE with what uses them, or with `endSessions` their chats and
   *  terminals are ended first. A Task an agent of it works on is never ended: the change is refused until it is done. */
  async function inUseGate(id: string, endSessions: boolean): Promise<void> {
    const use = d.agentsInUse ? await d.agentsInUse(id) : { sessions: [], busy: [] }
    if (use.sessions.length === 0 && use.busy.length === 0) return
    if (use.busy.length > 0)
      throw new Refused(409, `${id}'s agents are working on ${use.busy.join(', ')}; wait until that work ends`, 'PLUGIN_AGENT_IN_USE', undefined, { sessions: use.sessions, busy: use.busy })
    if (!endSessions)
      throw new Refused(
        409,
        `${id}'s agents are in use by ${use.sessions.map((s) => s.title).join(', ')}; end them, or run it again with --end-sessions to end them first`,
        'PLUGIN_AGENT_IN_USE',
        undefined,
        { sessions: use.sessions, busy: [] }
      )
    await d.endAgentSessions?.(use.sessions.map((s) => s.id))
  }
  const host = { version: d.hostVersion, capabilities: d.capabilities ?? PLUGIN_SERVED_CAPABILITIES, platform: d.platform ?? { os: process.platform, arch: process.arch } }
  // The person's npm, or where there is none Astera's own, run on the Host's own Node (plugins 2e-2).
  const npm = d.npm ?? createNpm({ profileDir: d.profileDir, env: process.env, node: process.execPath })
  const now = d.now ?? Date.now
  const catalogStore = createCatalogStore({ root, now, ...(d.fetch ? { fetch: d.fetch } : {}), ...(d.officialCatalog ? { official: d.officialCatalog } : {}) })
  let queue: Promise<unknown> = Promise.resolve()
  /** Moves a folder, trying again while the system refuses for a moment. */
  const move = (from: string, to: string): Promise<void> =>
    moveRetrying(from, to, { ...(d.rename ? { rename: d.rename } : {}), ...(d.renameWaitsMs ? { waitsMs: d.renameWaitsMs } : {}) })
  /** Deletes a folder if it can; one the system will not let go of stays, and whoever needs it gone checks. */
  const discard = (p: string): Promise<void> => (d.remove ?? removeFolder)(p).catch(() => {})
  /** A change's operation id (final review minor 8): the caller's request id when it sent one, else one Astera mints. */
  const operationIdOf = (v: unknown): string => (typeof v === 'string' && v !== '' ? v : hex())
  /** Deletes a folder, and says whether it is gone. */
  const gone = async (p: string): Promise<boolean> => {
    await discard(p)
    return !(await isFolder(p))
  }

  /** Puts an earlier copy back after a failed change, and fails with both stories when it cannot. */
  async function putBack(first: unknown, retired: string | null, final: string): Promise<never> {
    if (retired) await move(retired, final).catch(() => Promise.reject(stranded(first, retired)))
    throw first
  }

  let swept: Promise<void> | null = null

  /** Clears what a change that never finished left in `installed` (final review m3): a staging folder goes; an earlier
   *  copy that stepped aside comes back when its plugin is still installed and nothing took its place, and goes
   *  otherwise. With a registry that cannot be read nothing retired is touched, since nothing says whose it is. */
  async function sweep(): Promise<void> {
    const names = await fs.readdir(installed).catch(() => [] as string[])
    const records = await readRegistry(root).catch(() => null)
    /** The version a copy's package.json holds, or null. */
    const versionOf = async (dir: string): Promise<string | null> => {
      const read = await readManifest(dir)
      return read.ok ? read.manifest.version : null
    }
    /** An earlier copy that stepped aside (`aside`) for the record `rec`: back in place when the record's copy is missing,
     *  or when the copy in place is not the one the record names (`swap`, or the versions prove it: PE-D part 1, a Host
     *  that stopped after the new copy moved in and before its record was written); gone otherwise. A copy the swap
     *  displaces that is the record's previous version, its folder empty, becomes it again (final review I1: a rollback
     *  that stopped between its two moves). */
    const settleAside = async (aside: string, rec: PluginRecord | undefined, swap = false): Promise<void> => {
      const final = rec ? path.join(installed, rec.folder) : null
      if (rec && final && !(await isFolder(final))) {
        await move(aside, final).catch(() => {})
        return
      }
      if (rec && final && (swap || ((await versionOf(final)) !== rec.version && (await versionOf(aside)) === rec.version))) {
        const out = retiredFor(rec.folder)
        if (await move(final, out).then(() => true, () => false)) {
          // Not back: the displaced copy returned to its place (or is the only copy left, for the next start to settle)
          if (!(await move(aside, final).then(() => true, () => move(out, final).then(() => false, () => false)))) return
          const prevDir = previousAt(rec.folder)
          if (rec.previous && (await versionOf(out)) === rec.previous.version && !(await isFolder(prevDir))) await move(out, prevDir).catch(() => discard(out))
          else await discard(out)
          return
        }
      }
      await discard(aside)
    }
    for (const n of names) {
      if (n.startsWith('.staging-')) {
        await discard(path.join(installed, n))
        continue
      }
      if (records === null) continue
      const retired = /^\.retired-(.+)-[0-9a-f]{12}$/.exec(n)
      if (retired) {
        await settleAside(path.join(installed, n), records.find((r) => r.folder === retired[1]))
        continue
      }
      // The previous version's folder (PE-D part 1): kept while its record's check runs. Left by a check that ended (its
      // deletion refused then), it goes now, and the record forgets it below.
      const kept = /^\.previous-(.+)$/.exec(n)
      if (!kept) continue
      const rec = records.find((r) => r.folder === kept[1])
      if (rec?.previous && rec.activation) continue
      if (rec?.previous) {
        await discard(path.join(installed, n))
        continue
      }
      // A record that names none: an update stepped the earlier copy aside and never wrote its record, since every path
      // that forgets a previous version deletes its folder first. The copy in place is the uncommitted one, whatever the
      // versions say (final review minor 6: a reinstall of the same version)
      await settleAside(path.join(installed, n), rec, true)
    }
    // A record that names a previous version whose folder is gone forgets it
    if (records !== null) {
      const now = await readRegistry(root).catch(() => null)
      if (now === null) return
      const lost: string[] = []
      for (const r of now) if (r.previous && !(await isFolder(path.join(installed, previousFolder(r.folder))))) lost.push(r.id)
      if (lost.length > 0) await writeRecords(now.map((r) => (lost.includes(r.id) ? (({ previous: _p, ...rest }) => rest)(r) : r))).catch(() => {})
      // PE-D part 2b: a going back that stopped in its restore. Its record written, the restore stands; not written, today's
      // data comes back from the backup the marker names
      const backupRoots = await fs.readdir(path.join(root, 'backups')).catch(() => [] as string[])
      for (const folder of backupRoots) {
        const marker = await readRestoreMarker(d.profileDir, folder)
        if (marker === null) continue
        // Only a change that did not finish is undone: the record still names the version it left (final review I2)
        if (now.find((r) => r.folder === folder)?.version === marker.from) {
          const today = (await listBackups(d.profileDir, folder)).find((b) => b.name === marker.backup)
          // One that cannot be restored now keeps its marker, for the next start to try again
          if (today && !(await restorePluginData(d.profileDir, folder, today.dir, today.files).then(() => true, () => false))) continue
        }
        await removeRestoreMarker(d.profileDir, folder).catch(() => {})
      }
    }
  }

  /** Where an earlier copy waits while a change is made: named for its folder, so a Host that stopped half way can
   *  tell whose it is. */
  const retiredFor = (folder: string): string => path.join(installed, `.retired-${folder}-${hex()}`)

  /** The global queue: one registry read-modify-write at a time (PE-D part 1 keeps only these in it; a plugin's download
   *  and staging run under that plugin's lock, beside the queue). Errors reach the caller as they are. */
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }
  /** Clears what a Host that stopped half way left behind, once, before anything stages: the sweep deletes staging
   *  folders, so no staging may begin before it has run. */
  /** `fn` under the plugins folder's edit lock, which the CLI holds while it edits with no Host (PE-D part 3): a starting
   *  Host waits for the edit. A lock held past the wait (a CLI stopped while holding it) is logged and the step goes on. */
  const underEditLock = <T>(fn: () => Promise<T>): Promise<T> =>
    withPluginsEditLock(root, fn, { waitMs: d.editLockWaitMs ?? 30_000 }).catch((e: unknown) => {
      if (!(e instanceof FileLockBusy)) throw e
      d.log?.('plugins: the plugins folder stayed locked by the CLI; going on')
      return fn()
    })
  const ready = (): Promise<void> => (swept ??= exclusive(() => underEditLock(sweep)))
  /** What each install and catalog download is doing (PE-E part 1). */
  const progress = createProgress({ now })
  /** `work` with a progress record of `id`, gone however it ends. */
  const tracked = <T,>(id: string, stage: ProgressStage, operationId: string | undefined, work: (t: ProgressTracker) => Promise<T>): Promise<T> =>
    track(progress, id, stage, operationId, work)
  /** Throws the person's cancel when it came, at a step that cannot itself be cut short (a copy, an extraction). */
  const goOn = (t: ProgressTracker | undefined): void => {
    if (t?.signal.aborted) throw t.signal.reason
  }
  /** Runs a command and answers its refusal, the registry's own complaint, or a busy plugin as an answer. */
  const answerOf = async (fn: () => Promise<PluginsAnswer>): Promise<PluginsAnswer> => {
    try {
      await ready()
      return await fn()
    } catch (e) {
      // PE-E part 1: a person cancelled it; nothing was placed
      if (e instanceof OperationCancelled) return { status: 409, body: { error: e.message, cancelled: true } }
      if (e instanceof Refused) return refused(e.status, e.message, e.code, e.reason, e.details)
      if (e instanceof PluginBusy) return refused(409, e.message)
      if (e instanceof RegistryUnreadable) return refused(500, e.message)
      // A file the system would not move or write: the change was undone where it could be, and the caller is told.
      return refused(500, e instanceof Error ? e.message : String(e))
    }
  }
  /** One at a time, each answered with its refusal or the registry's own complaint. */
  const serial = (fn: () => Promise<PluginsAnswer>): Promise<PluginsAnswer> => answerOf(() => exclusive(fn))
  const locks = createPluginLocks()
  /** A command that changes one plugin: after a change of that plugin running (PE-D part 1), then in the queue. Plugin's
   *  lock first, queue second, always. An id that is not one is the command's own 400, from inside. */
  const byId = (id: unknown, fn: () => Promise<PluginsAnswer>): Promise<PluginsAnswer> =>
    typeof id === 'string' && id !== '' ? answerOf(() => locks.run(id, 'other', hex(), () => exclusive(fn))) : serial(fn)

  // The health check (PE-D part 1, spec §5.1 Activating → Active / Failed). A copy under check (its record's `activation`)
  // passes after a steady run, which the watch times from the runtime's word, or fails when the runtime gives up on it.
  // The check holds no lock while it waits: only its verdict takes the plugin's lock and the queue, briefly, and a verdict
  // for another operation than the record's (a newer install came) changes nothing.
  const watch = createActivationWatch({ stableMs: d.checkMs ?? PLUGIN_TIMINGS.stableMs, onPass: (id, op) => verdict(id, op, settlePass) })
  const previousAt = (folder: string): string => path.join(installed, previousFolder(folder))
  /** The record once its check ended: without the check, and without its previous version unless that folder would not
   *  go (the sweep deletes it at the next start, and the record names it till then: final review minor 10). */
  const checked = (r: PluginRecord, previousGone: boolean): PluginRecord => {
    const { activation: _a, previous, ...rest } = r
    return previousGone || previous === undefined ? rest : { ...rest, previous }
  }
  const replaceRecord = async (r: PluginRecord): Promise<void> => {
    await writeRecords((await readRegistry(root)).map((x) => (x.id === r.id ? r : x)))
  }
  /** The operation a check's audit lines name (final review minor 8). */
  const operationOf = (r: PluginRecord): string => (r.activation ? `operation ${r.activation.operationId}` : '')
  const withOperation = (detail: string, r: PluginRecord): string => (r.activation ? `${detail}; ${operationOf(r)}` : detail)

  /** A check that passed, in the queue: the copy is the active version now, verified, and the previous one goes. Its folder
   *  goes before the record forgets it, so a Host stopped between the two finds a record naming a folder that is gone,
   *  which the sweep settles. */
  async function settlePass(r: PluginRecord): Promise<void> {
    watch.drop(r.id)
    const { checkFailed: _f, ...passed } = checked(r, await gone(previousAt(r.folder)))
    await replaceRecord(passed)
    d.audit?.record({ plugin: r.id, event: 'activated', version: r.version, ...(r.activation ? { detail: operationOf(r) } : {}) })
  }

  /** A check that failed, in the queue (and in the plugin's lock: the verdict's, or the install's that failed it). With a
   *  previous version, it is put back in place of the failed copy (spec §5.2), unless this Astera no longer runs it or
   *  the catalog revoked it: then the failed copy stays, failed, and the previous one goes. The failed copy is marked so,
   *  and is never kept as a previous version until a check of it passes (final review I4). A restore the system refuses
   *  leaves the failed copy in place, stopped and marked, with its check and previous version kept so that turning it on
   *  again, or the next start, tries once more (final review I2). */
  async function settleFailure(r: PluginRecord, reason: string): Promise<void> {
    watch.drop(r.id)
    const prev = r.previous
    const prevDir = previousAt(r.folder)
    const notRestored = prev ? await whyNotRestore(r, prev, prevDir) : null
    const failed = async (detail: string, rec: PluginRecord): Promise<void> => {
      await replaceRecord({ ...rec, checkFailed: { reason: detail, at: now() } })
      d.audit?.record({ plugin: r.id, event: 'activation-failed', version: r.version, detail: withOperation(detail, r) })
    }
    if (!prev || notRestored !== null) {
      await failed(notRestored !== null ? `${reason}; ${notRestored}` : reason, checked(r, await gone(prevDir)))
      return
    }
    try {
      await rollback(r, prev, prevDir, reason)
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      await failed(`${reason}; the previous version ${prev.version} could not be put back (${why}); turn the plugin on again to try once more`, r)
    }
  }

  /** Why the previous version cannot come back, asked again at the moment of the restore, or null. */
  async function whyNotRestore(r: PluginRecord, prev: NonNullable<PluginRecord['previous']>, prevDir: string): Promise<string | null> {
    const read = await readManifest(prevDir)
    if (!read.ok) return `the previous version ${prev.version} could not be read, so it was not restored`
    if (incompatibility(read.manifest, host) !== null) return `this Astera does not run the previous version ${prev.version}`
    const revoked = await revokedReason({ ...r, version: prev.version, source: prev.source })
    if (revoked !== null) return `the previous version ${prev.version} was revoked (${revoked}), so it was not restored`
    return null
  }

  /** Puts the previous copy back in place of the failed one, with the record it had, and checks it in turn. */
  async function rollback(r: PluginRecord, prev: NonNullable<PluginRecord['previous']>, prevDir: string, reason: string): Promise<void> {
    const final = path.join(installed, r.folder)
    // The previous version's origins, but for one taken back during the check (final review minor 5): a prompt grant the
    // failed record no longer has was revoked, and so was an install grant it lacks though the failed copy declares it;
    // one the failed copy does not declare was dropped by that version, not by the person, and comes back with its own.
    const failedCopy = await readManifest(final)
    const declared = failedCopy.ok ? (failedCopy.manifest.network?.origins ?? []).map((o) => o.origin) : []
    const still = new Set((r.origins ?? []).map((o) => o.origin))
    const origins = (prev.origins ?? []).filter((g) => still.has(g.origin) || (g.by === 'install' && !declared.includes(g.origin)))
    // The failed copy stops first: Windows will not move a folder a process runs from
    await d.runtime?.stop(r.id)
    // PE-D part 2b: a going back that restored data puts back the data it backed up, so the whole change is undone, not its
    // code alone. The data as it is now is backed up first and named by a marker (final review M3): a Host stopped before
    // the record says so, or a folder that will not move, puts it back, so the older copy never keeps the newer one's data.
    let current: PluginBackup | undefined
    const undoData = async (): Promise<void> => {
      if (!current) return
      await restorePluginData(d.profileDir, r.folder, current.dir, current.files).catch((e: unknown) =>
        d.log?.(`plugins: the data of ${r.id} could not be put back after a failed rollback: ${e instanceof Error ? e.message : String(e)}`)
      )
      await removeRestoreMarker(d.profileDir, r.folder).catch(() => {})
    }
    if (prev.data !== undefined) {
      const backup = (await listBackups(d.profileDir, r.folder)).find((b) => b.name === prev.data)
      if (backup) {
        current = await takeBackup(d.profileDir, r.folder, r.id, r.version, now())
        try {
          await writeRestoreMarker(d.profileDir, r.folder, current.name, r.version, prev.version)
          await restorePluginData(d.profileDir, r.folder, backup.dir, backup.files)
        } catch (e) {
          await undoData()
          throw e
        }
      } else d.log?.(`plugins: the data backed up before ${r.id} went back (${prev.data}) is gone, so it keeps the data it has`)
    }
    const retired = (await isFolder(final)) ? retiredFor(r.folder) : null
    if (retired) {
      try {
        await move(final, retired)
      } catch (e) {
        await undoData()
        throw e
      }
    }
    try {
      await move(prevDir, final)
    } catch (e) {
      await undoData()
      await putBack(e, retired, final)
    }
    const { activation: _a, previous: _p, rolledBack: _rb, origins: _o, checkFailed: _f, autoUpdated: _au, ...kept } = r
    const restored: PluginRecord = {
      ...kept,
      version: prev.version,
      source: prev.source,
      granted: prev.granted,
      installedAt: prev.installedAt,
      ...(origins.length > 0 ? { origins } : {}),
      rolledBack: { from: r.version, to: prev.version, reason, at: now() },
      // It passed a check before: checked again, it still counts as verified (final review minor 4)
      activation: { state: 'checking', since: now(), operationId: hex(), recheck: true }
    }
    try {
      await replaceRecord(restored)
    } catch (e) {
      // The record still names the failed copy: it goes back where it was, and the previous one with it
      await move(final, prevDir).catch(() => {})
      await undoData()
      await putBack(e, retired, final)
    }
    if (current) await removeRestoreMarker(d.profileDir, r.folder).catch(() => {})
    if (retired) await discard(retired)
    d.audit?.record({ plugin: r.id, event: 'rolled-back', version: prev.version, detail: withOperation(`from ${r.version} to ${prev.version}: ${reason}`, r) })
    await startIfRunnable(restored)
  }

  /** Settles the check of `id` with `settle`, when the record still names `operationId`'s check. */
  function verdict(id: string, operationId: string, settle: (r: PluginRecord) => Promise<void>): void {
    void locks
      .run(id, 'other', operationId, () =>
        exclusive(async () => {
          const r = (await readRegistry(root)).find((x) => x.id === id)
          if (r?.activation?.operationId !== operationId) return
          await settle(r)
        })
      )
      .catch((e: unknown) => d.log?.(`plugins: the check of ${id} could not be settled: ${e instanceof Error ? e.message : String(e)}`))
  }

  /** The runtime's word for each plugin, handled in the order it came. */
  const heard = new Map<string, Promise<void>>()
  function runtimeChanged(id: string, state: 'running' | 'waiting' | 'failed' | 'stopped', reason?: string): void {
    const handle = async (): Promise<void> => {
      if (state === 'waiting' || state === 'stopped') {
        watch.paused(id)
        return
      }
      const r = (await readRegistry(root)).find((x) => x.id === id)
      if (!r?.activation) return
      if (state === 'running') watch.running(id, r.activation.operationId)
      else verdict(id, r.activation.operationId, (rec) => settleFailure(rec, reason ?? 'it kept crashing'))
    }
    // A word lost to a registry that cannot be read leaves a check waiting until the next start: the log says so (final
    // review minor 9)
    const next = (heard.get(id) ?? Promise.resolve())
      .then(handle)
      .catch((e: unknown) => d.log?.(`plugins: what the runtime said of ${id} was not heard (${state}): ${e instanceof Error ? e.message : String(e)}`))
    heard.set(id, next)
    void next.then(() => {
      if (heard.get(id) === next) heard.delete(id)
    })
  }

  /** A plugin's settings as stored, read against its installed schema (spec §24): the plain values that are valid for
   *  a key it still has, defaults filled; its secret settings (for the plugin alone); every secret value of the plugin,
   *  to redact from its log; the required ones missing; and stored values that no longer fit. */
  async function settingsState(r: PluginRecord, m: PluginManifest): Promise<SettingsState> {
    try {
      const store = pluginSecrets(d.profileDir, r.folder)
      // Every secret value, the ones a plugin with no settings keeps for itself too (2c final review C1).
      const redact = await store.values()
      if (m.settings.length === 0) return { ok: true, plain: {}, secrets: {}, redact, missing: [], invalid: [] }
      const stored = await readSettings(d.profileDir, r.folder)
      const plain: Record<string, SettingValue> = {}
      const secrets: Record<string, string> = {}
      const invalid: string[] = []
      for (const f of m.settings) {
        if (f.secret) {
          const v = await store.setting.get(f.key)
          if (v !== undefined) secrets[f.key] = v
          else if (typeof f.default === 'string') secrets[f.key] = f.default
          continue
        }
        if (Object.hasOwn(stored, f.key)) {
          const c = coerceSetting(f, stored[f.key])
          if (c.ok) plain[f.key] = c.value
          else invalid.push(c.problem)
        }
        if (!Object.hasOwn(plain, f.key) && f.default !== undefined) plain[f.key] = f.default
      }
      const has = (k: string): boolean => Object.hasOwn(plain, k) || Object.hasOwn(secrets, k)
      const valueOf = (k: string): unknown => (Object.hasOwn(secrets, k) ? secrets[k] : plain[k])
      return { ok: true, plain, secrets, redact, missing: missingRequired(m.settings, has, valueOf), invalid }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Why an enabled, compatible plugin is held back by its settings, or null. */
  const heldBack = (r: PluginRecord, state: SettingsState): string | null =>
    !state.ok
      ? `the settings cannot be read: ${state.error}`
      : state.missing.length > 0
        ? `needs settings: ${state.missing.join(', ')}; set them with astera plugins configure --id ${r.id}`
        : null

  /** Why the record's grant cannot serve the capabilities its plugin names, or null (final review M7): an Astera that
   *  did not run event plugins (1.4.12, 1.4.13) installed one whatever was granted. It is held back rather than
   *  started into a failure, with what to do. */
  const ungranted = (r: PluginRecord, m: PluginManifest): string | null => {
    const problem = capabilityPermissionProblem(m.capabilities, r.granted) ?? contributionPermissionProblem(m.contributes, r.granted)
    return problem === null ? null : `${problem}, which it was not granted: install it again and grant it`
  }

  /** What the runtime needs to start the plugin a record names, with its installed copy's manifest and settings. */
  const launchOf = (r: PluginRecord, m: PluginManifest, state: SettingsRead): PluginLaunch => {
    const dir = path.join(installed, r.folder)
    return {
      id: r.id,
      version: m.version,
      folder: r.folder,
      dir,
      // runnable hands over only a plugin with a host entry
      entry: path.resolve(dir, m.entry ?? ''),
      granted: r.granted,
      capabilities: m.capabilities,
      // The plugin is trusted (design P1): it gets its secret settings beside the plain ones.
      settings: { ...state.plain, ...state.secrets },
      // A value this short would redact ordinary words from its log.
      redact: state.redact.filter((v) => v.length >= REDACT_MIN),
      // The status bar items its Host code may change (batch C design §1a)
      ...((m.contributes?.statusBar?.length ?? 0) > 0 ? { statusItems: (m.contributes?.statusBar ?? []).map((i) => i.id) } : {})
    }
  }

  /** The record's plugin, when it is enabled, this Astera runs it and its required settings are set; null otherwise. */
  async function runnable(r: PluginRecord): Promise<PluginLaunch | null> {
    if (!r.enabled) return null
    const read = await readManifest(path.join(installed, r.folder))
    // A UI-only plugin has no program to start (ADR-008)
    if (!read.ok || read.manifest.entry === undefined || incompatibility(read.manifest, host) !== null || ungranted(r, read.manifest) !== null) return null
    const state = await settingsState(r, read.manifest)
    if (!state.ok || heldBack(r, state) !== null) return null
    return launchOf(r, read.manifest, state)
  }

  const inSafeMode = (): Promise<boolean> => fs.stat(path.join(root, SAFE_MODE_FILE)).then(() => true, () => false)

  /** This Host's start, until it settles (PE-D part 3): its time in the starts file and the timer that removes it. */
  let unsettled: { at: number; timer: ReturnType<typeof setTimeout> } | null = null

  /** Set once the Host leaves on its own (final review m1): a start still waiting for the lock then counts nothing. */
  let left = false

  /** Counts this Host's start toward a crash loop, before anything starts: three unsettled starts within the window turn
   *  Safe Mode on, with its reason; otherwise this start is added and settles after `startSettleMs`. A start with Safe Mode
   *  already on, or one that would start no plugin process (none enabled and runnable here, or no runtime: final review
   *  m11), counts nothing. */
  async function countStart(kept: Parameters<typeof catalogFacts>[1]): Promise<void> {
    if (left || !d.runtime || (await inSafeMode())) return
    let runs = false
    for (const r of await readRegistry(root).catch(() => [] as PluginRecord[]))
      if (catalogFacts(r, kept, host.version, host.platform).revoked === undefined && (await runnable(r)) !== null) {
        runs = true
        break
      }
    if (!runs) return
    const at = now()
    const { recent, loop } = crashLoopOf(await readStarts(root), at)
    if (loop) {
      await writeCrashLoopSafeMode(root, at)
      d.onListChanged?.()
      await clearStarts(root)
      d.audit?.record({ plugin: '*', event: 'disabled', by: 'host', detail: CRASH_LOOP_DETAIL })
      d.log?.(`plugins: ${CRASH_LOOP_DETAIL}; turn off or remove the plugin at fault, then turn Safe Mode off`)
      return
    }
    await writeStarts(root, [...recent, at])
    const timer = setTimeout(() => void settle(), d.startSettleMs ?? START_SETTLE_MS)
    timer.unref?.()
    unsettled = { at, timer }
  }

  /** This Host's start settles: its plugins ran long enough, or the Host leaves on its own. Never rejects. */
  async function settle(): Promise<void> {
    const u = unsettled
    if (!u) return
    unsettled = null
    clearTimeout(u.timer)
    await settleStart(root, u.at).catch((e: unknown) => d.log?.(`plugins: the Host's start could not be settled: ${e instanceof Error ? e.message : String(e)}`))
  }

  /** Starts the record's plugin when it is enabled and runs here. */
  const startIfRunnable = async (r: PluginRecord): Promise<void> => {
    if (await inSafeMode()) return
    if (!d.runtime) return
    const launch = await runnable(r)
    if (launch) d.runtime.start(launch)
  }

  /** What the catalog says of a row, and whether it is an install from the catalog that is set (PE-D part 2b: only such an
   *  install can update by itself). */
  /** `publisherChange`: an install from this catalog's index whose entry another publisher now publishes (final review M5),
   *  with the newer version it would otherwise update to: auto-update waits on it, and the row says so. */
  type RowFacts = CatalogFacts & { fromCatalog?: true; publisherChange?: { from: string; to: string; version?: string } }
  const isFromCatalog = (r: PluginRecord, c: Parameters<typeof catalogFacts>[1]): boolean =>
    r.dev !== true && fromCatalog(r.source, c.url, c.catalog?.plugins.find((e) => e.id === r.id)?.publisher)
  const publisherChangeOf = (r: PluginRecord, c: Parameters<typeof catalogFacts>[1]): RowFacts['publisherChange'] => {
    const catalog = c.catalog
    if (r.dev === true || r.source.kind !== 'catalog' || r.source.publisher === undefined || !catalog) return undefined
    if (r.source.index !== undefined && r.source.index !== c.url) return undefined
    const entry = catalog.plugins.find((e) => e.id === r.id)
    if (!entry || entry.publisher === r.source.publisher) return undefined
    const best = c.expired === true ? null : latestCompatible(entry, host.version, (v) => isRevoked(catalog, r.id, v), host.platform)
    return { from: r.source.publisher, to: entry.publisher, ...(best && compareVersions(best.version, r.version) > 0 ? { version: best.version } : {}) }
  }
  const factsOf = (r: PluginRecord, c: Parameters<typeof catalogFacts>[1]): RowFacts => {
    const publisherChange = publisherChangeOf(r, c)
    return { ...catalogFacts(r, c, host.version, host.platform), ...(isFromCatalog(r, c) ? { fromCatalog: true as const } : {}), ...(publisherChange ? { publisherChange } : {}) }
  }

  // Auto-update's waits (PE-D part 2b), from the last check, in memory: the next check works them out again. A failure is
  // kept until the Host restarts, so a version that cannot be installed is not tried at every check. A wait on changes
  // names them as items too (final review M8), for the app to word in the person's language; `detail` is the CLI's words.
  type AutoItems = {
    permissions: string[]
    origins: { origin: string; access: 'read' | 'send' }[]
    trust?: { from: string; to: string }
    publisher?: { from: string; to: string }
    unreadable?: true
    /** What the version changes of the agents the plugin declares (provider plugin SDK design §6). */
    agents?: AgentChanges
  }
  type AutoWait = { version?: string; why: 'changes' | 'settings' | 'check-off' | 'rolled-back' | 'failed' | 'in-use'; detail?: string; items?: AutoItems }
  const autoWaits = new Map<string, AutoWait>()
  const autoFailed = new Map<string, { version: string; detail: string }>()
  const itemsOf = (c: ReturnType<typeof updateChange>): AutoItems => ({
    permissions: c.newPermissions,
    origins: c.newOrigins.map((o) => ({ origin: o.origin, access: o.access })),
    ...(c.trust ? { trust: { from: c.trust.from, to: c.trust.to } } : {}),
    ...(c.publisher ? { publisher: c.publisher } : {}),
    ...(c.unreadable ? { unreadable: true as const } : {}),
    ...(c.agentChanges ? { agents: c.agentChanges } : {})
  })

  /** Why auto-update has not installed the version the row offers, or null. */
  async function autoWaitOf(r: PluginRecord, f: RowFacts): Promise<AutoWait | null> {
    if (r.autoUpdate !== true || (f.fromCatalog !== true && !f.publisherChange)) return null
    const offered = f.update ?? f.replacement
    // Skipped (the person went back from it) is said by the skip itself
    const target = offered && !(r.autoUpdateSkip !== undefined && compareVersions(offered.version, r.autoUpdateSkip) <= 0) ? offered : undefined
    // The check off is a wait whether or not an update is offered: nothing would find one (final review M7)
    if (!(await readAutoCheck(root))) return { why: 'check-off', ...(target ? { version: target.version } : {}) }
    const pc = f.publisherChange
    if (pc?.version !== undefined)
      return { version: pc.version, why: 'changes', detail: `publisher ${pc.from} to ${pc.to}`, items: { permissions: [], origins: [], publisher: { from: pc.from, to: pc.to } } }
    if (!target) return null
    if (r.rolledBack?.from === target.version) return { version: target.version, why: 'rolled-back' }
    const failed = autoFailed.get(r.id)
    if (failed?.version === target.version) return { version: target.version, why: 'failed', detail: failed.detail }
    const wait = autoWaits.get(r.id)
    return wait?.version === target.version ? wait : null
  }

  /** A record as a person sees it, read with its installed copy's manifest and, while it runs, the runtime's word. */
  /** `facts` lets a list read the catalog once for every row (final review m3); a single view reads it itself. What the
   *  catalog says rides on the row (PE-D part 2a): revoked and what to install instead, an update, or a warning for an
   *  install from elsewhere. */
  async function view(r: PluginRecord, facts?: RowFacts): Promise<Record<string, unknown>> {
    const f = facts ?? factsOf(r, await catalogStore.current())
    const revoked = f.revoked ?? null
    const autoWait = await autoWaitOf(r, f)
    const dir = path.join(installed, r.folder)
    const read = await readManifest(dir)
    const m = read.ok ? read.manifest : null
    const incompatible = m ? incompatibility(m, host) : `the installed copy cannot be read: ${read.ok ? '' : read.error}`
    const uiOnly = m !== null && m.entry === undefined
    const run = r.enabled && incompatible === null && !uiOnly ? d.runtime?.status(r.id) : undefined
    let status: PluginStatus = !r.enabled ? 'disabled' : incompatible !== null ? 'incompatible' : (run?.status ?? 'stopped')
    let reason = incompatible ?? run?.reason ?? null
    // A plugin that is not running may be waiting for a grant or for its settings: say which.
    if (m && r.enabled && incompatible === null && status === 'stopped') reason = ungranted(r, m) ?? heldBack(r, await settingsState(r, m)) ?? reason
    // A copy whose check failed, and that nothing else holds back, is failed whatever the runtime says now (final review
    // I2, I4: a refused restore stopped it)
    if (r.checkFailed && r.enabled && incompatible === null && status === 'stopped' && reason === null) {
      status = 'failed'
      reason = r.checkFailed.reason
    }
    // A UI-only plugin with nothing missing is ready: it has nothing to start
    if (uiOnly && status === 'stopped' && reason === null) status = 'ready'
    // Safe Mode: nothing of an enabled plugin runs or draws (Phase 4). One still running (Safe Mode set with no Host
    // answering) is said to be running, and how to stop it (final review m9)
    if (r.enabled && incompatible === null && (await inSafeMode())) {
      if (run?.status === 'running' || run?.status === 'starting') reason = SAFE_MODE_STILL_RUNNING
      else {
        status = 'stopped'
        reason = SAFE_MODE_REASON
      }
    }
    return {
      id: r.id,
      name: m?.name ?? r.id,
      displayName: m?.displayName ?? r.id,
      version: m?.version ?? r.version,
      ...(m?.description !== undefined ? { description: m.description } : {}),
      enabled: r.enabled,
      status,
      ...(reason !== null ? { reason } : {}),
      // PE-D part 1: a new copy inside its check window, beside its status; a check waiting for its start says nothing
      ...(r.activation !== undefined && (run?.status === 'starting' || run?.status === 'running') ? { checking: true } : {}),
      ...(r.rolledBack !== undefined ? { rolledBack: r.rolledBack } : {}),
      ...(run?.pid !== undefined ? { pid: run.pid } : {}),
      // Batch C design §1a: what its Host code set in its status bar items, for an app that reads the list later
      ...(run?.statusText !== undefined && Object.keys(run.statusText).length > 0 ? { statusText: run.statusText } : {}),
      trust: m?.trust ?? 'trusted',
      ...(revoked !== null ? { revoked } : {}),
      ...(f.replacement ? { replacement: f.replacement } : {}),
      ...(f.update ? { update: f.update } : {}),
      ...(f.catalogRevoked !== undefined ? { catalogRevoked: f.catalogRevoked } : {}),
      ...(f.deprecated !== undefined ? { deprecated: f.deprecated } : {}),
      // PE-D part 2b: auto-update, on rows that can have it, why it waits, the version a going back skips, the last one
      ...(f.fromCatalog || f.publisherChange ? { autoUpdate: r.autoUpdate === true } : {}),
      ...(autoWait !== null ? { autoUpdateWaits: autoWait } : {}),
      // The skip matters only to auto-update, so the row says it only while auto-update is on
      ...(r.autoUpdateSkip !== undefined && r.autoUpdate === true ? { autoUpdateSkip: r.autoUpdateSkip } : {}),
      // PE-E part 1: said only while it is what auto-update would install; a newer version is installed as usual (final
      // review minor 7)
      ...(r.autoUpdateCancelled !== undefined && r.autoUpdate === true && (f.update ?? f.replacement)?.version === r.autoUpdateCancelled
        ? { autoUpdateCancelled: r.autoUpdateCancelled }
        : {}),
      ...(r.autoUpdated !== undefined ? { autoUpdated: r.autoUpdated } : {}),
      ...(m?.ui !== undefined ? { ui: m.ui } : {}),
      ...(m?.apiVersion === '2' ? { contributes: m.contributes } : {}),
      capabilities: m?.capabilities ?? [],
      permissions: r.granted,
      requested: m?.permissions ?? [],
      ...(r.origins !== undefined && r.origins.length > 0 ? { origins: r.origins } : {}),
      ...(m?.network !== undefined ? { network: m.network.origins } : {}),
      installedAt: r.installedAt,
      ...(r.installId !== undefined ? { installId: r.installId } : {}),
      dir,
      source: r.source,
      ...(r.dev === true ? { dev: true } : {})
    }
  }

  const find = (records: PluginRecord[], id: string): PluginRecord => {
    const r = records.find((x) => x.id === id)
    if (!r) throw new Refused(404, `no plugin ${id} is installed`)
    return r
  }

  /** Where an install comes from: a folder on this machine, a package on npm (plugins 2e), or a package file on this
   *  machine (`plugins pack`, Phase 2 step 4a). */
  async function sourceOf(
    cmd: string,
    a: { path?: unknown; npm?: unknown; file?: unknown }
  ): Promise<{ kind: 'folder'; folder: string } | { kind: 'npm'; spec: string; name: string } | { kind: 'file'; file: string }> {
    if ([a.path, a.npm, a.file].filter((v) => v !== undefined).length > 1) throw new Refused(400, `${cmd} takes one of --path, --npm and --file`)
    if (a.file !== undefined) {
      if (typeof a.file !== 'string' || !path.isAbsolute(a.file)) throw new Refused(400, `${cmd}: ${String(a.file)} is not an absolute path`)
      const st = await fs.stat(a.file).catch(() => null)
      if (!st?.isFile()) throw new Refused(400, `${cmd}: ${a.file} is not a file`)
      // Refused by its size before it is read into the Host: no package unpacks to more than the npm path's limit
      if (st.size > PACKAGE_FILE_MAX) throw new Refused(400, `${cmd}: ${a.file} is larger than any plugin package (${PACKAGE_FILE_MAX / 1024 / 1024} MiB)`)
      return { kind: 'file', file: a.file }
    }
    if (a.npm !== undefined) {
      // Checked before npm runs: only a registry name and a version ever reach it (design P14).
      const spec = parseNpmSpec(a.npm)
      if (!spec.ok) throw new Refused(400, spec.problem)
      return { kind: 'npm', spec: a.npm as string, name: spec.name }
    }
    if (a.path === undefined) throw new Refused(400, `${cmd} needs --path <folder>, --npm <package> or --file <package.tgz>`)
    return { kind: 'folder', folder: await folderOf(cmd, a.path) }
  }

  /** A refusal for what npm, or the package it fetched, could not do. */
  const npmRefusal = (e: unknown, spec: string): unknown =>
    e instanceof NpmMissing
      ? new Refused(500, e.message, e.code)
      : e instanceof NpmUnavailable
        ? new Refused(500, e.message, e.code, e.reason)
      : e instanceof NpmFailed
        ? new Refused(e.notFound ? 404 : 500, e.message)
        : e instanceof PackageRefused
          ? new Refused(400, `cannot install ${spec} from npm: ${e.message}`)
          : e

  /** Fetches `spec` with npm into a staging folder of its own (cleared at a Host's start like any staging folder) and
   *  hands `use` the extracted package; the folder goes when `use` is done. */
  async function fromNpm<T>(spec: string, use: (folder: string, got: { name: string; version: string }, staging: string) => Promise<T>, t?: ProgressTracker): Promise<T> {
    await fs.mkdir(installed, { recursive: true })
    const staging = path.join(installed, `.staging-npm-${hex()}`)
    await fs.mkdir(staging)
    try {
      let got: { name: string; version: string; folder: string }
      try {
        // PE-E part 1: npm's pack is the download, and a person's cancel ends it
        t?.stage('downloading')
        got = await packAndExtract(spec, staging, npm, t?.signal)
      } catch (e) {
        throw npmRefusal(e, spec)
      }
      return await use(got.folder, got, staging)
    } finally {
      await discard(staging)
    }
  }

  /** Reads the package file once, into a staging folder of its own: its sha256 is of the bytes that are then extracted,
   *  with the npm path's own extractor and limits, so a file changed meanwhile cannot slip in. `use` gets the extracted
   *  package; the folder goes when `use` is done. */
  async function fromFile<T>(file: string, use: (folder: string, sha256: string) => Promise<T>, t?: ProgressTracker): Promise<T> {
    await fs.mkdir(installed, { recursive: true })
    const staging = path.join(installed, `.staging-file-${hex()}`)
    await fs.mkdir(staging)
    try {
      const bytes = await fs.readFile(file)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const copy = path.join(staging, 'package.tgz')
      await fs.writeFile(copy, bytes)
      const folder = path.join(staging, 'package')
      t?.stage('copying')
      try {
        await extractPackage(copy, folder)
      } catch (e) {
        if (e instanceof PackageRefused) throw new Refused(400, `cannot install from ${file}: ${e.message}`)
        throw e
      }
      goOn(t)
      return await use(folder, sha256)
    } finally {
      await discard(staging)
    }
  }

  async function inspect(a: { path?: unknown; npm?: unknown; file?: unknown }): Promise<PluginsAnswer> {
    const source = await sourceOf('plugins-inspect', a)
    if (source.kind === 'folder') return { status: 200, body: await inspection(source.folder, source.folder, { kind: 'folder', path: source.folder }) }
    if (source.kind === 'file')
      return fromFile(source.file, async (folder, sha256) => ({
        status: 200,
        body: { ...(await inspection(folder, source.file, { kind: 'file', path: source.file, sha256 })), source: { file: source.file, sha256 } }
      }))
    return fromNpm(source.spec, async (folder, got) => {
      if (got.name !== source.name) throw new Refused(400, `npm answered ${source.spec} with a package that says it is ${got.name}@${got.version}`)
      return {
        status: 200,
        body: { ...(await inspection(folder, `${source.spec} from npm`, { kind: 'npm', spec: source.spec, version: got.version })), source: { npm: source.spec, version: got.version } }
      }
    })
  }

  /** A folder install refused while the folder's node_modules lacks a dependency it names (Mac check 2026-12-08), with a
   *  code and the names so the app words it. */
  async function folderDependencies(folder: string, shownAs: string): Promise<void> {
    const missing = await missingDependencies(folder)
    if (missing.length === 0) return
    const names = missing.join(', ')
    throw new Refused(
      400,
      `cannot install from ${shownAs}: ${names} ${missing.length === 1 ? 'is' : 'are'} not in its node_modules: run npm ci or npm install in the folder first`,
      'PLUGIN_DEPENDENCIES_MISSING',
      names
    )
  }

  /** What `folder` holds, as a person approves it; refusals name `shownAs`, where it came from. `incoming` is the source
   *  it would be installed from: an installed copy from another source says so (PE-D part 1, source pinning), with the key
   *  the install must carry back as `expect.replaces`. */
  async function inspection(folder: string, shownAs: string, incoming: PluginRecord['source']): Promise<Record<string, unknown>> {
    const layout = await layoutProblem(folder)
    if (layout !== null) throw new Refused(400, `cannot install from ${shownAs}: ${layout}`)
    const read = await readManifest(folder)
    if (!read.ok) throw new Refused(400, read.error.split(folder).join(shownAs), read.notPlugin)
    if (incoming.kind === 'folder') await folderDependencies(folder, shownAs)
    const m = read.manifest
    const installed = (await readRegistry(root)).find((r) => r.id === m.id)
    const reason = incompatibility(m, host)
    return {
      id: m.id,
      name: m.name,
      displayName: m.displayName,
      version: m.version,
      ...(m.description !== undefined ? { description: m.description } : {}),
      apiVersion: m.apiVersion,
      trust: m.trust,
      ...(m.entry !== undefined ? { entry: m.entry } : {}),
      ...(m.ui !== undefined ? { ui: m.ui } : {}),
      ...(m.apiVersion === '2' ? { contributes: m.contributes } : {}),
      capabilities: m.capabilities,
      permissions: m.permissions,
      ...(m.network !== undefined ? { network: m.network.origins } : {}),
      // Plugin agent tools design §1: what agents may call through the plugin, shown before it is approved
      ...(m.agentTools !== undefined ? { agentTools: m.agentTools.map((t) => ({ name: t.name, title: t.title, effect: t.effect })) } : {}),
      ...(m.minAsteraVersion !== undefined ? { minAsteraVersion: m.minAsteraVersion } : {}),
      ...(m.engines !== undefined ? { engines: m.engines } : {}),
      compatible: reason === null,
      ...(reason !== null ? { reason } : {}),
      ...(installed ? { installed: await installedShown(installed, incoming, m) } : {}),
      // PE-D part 3: what a removal kept of this id, and whether this install takes it over or deletes it
      ...(!installed ? await keptOf(d.profileDir, pluginFolderName(m.id), incoming).then((k) => (k ? { kept: k } : {})) : {})
    }
  }

  /** The installed copy as an approval shows it: its version, whether it runs, where it came from, whether this install
   *  changes that, and what it changes of what the plugin asks for (PE-D part 2b), with the backup a going back can
   *  restore. */
  const installedShown = async (rec: PluginRecord, incoming: PluginRecord['source'], m: PluginManifest): Promise<Record<string, unknown>> => {
    const sourceChange = sourceChanged(rec.source, incoming)
    const before = await readManifest(path.join(installed, rec.folder))
    const publisher = rec.source.kind === 'catalog' && incoming.kind === 'catalog' ? rec.source.publisher : undefined
    const change = updateChange(before.ok ? before.manifest : null, m, { ...rec, ...(publisher !== undefined ? { publisher } : {}) }, incoming.kind === 'catalog' ? incoming.publisher : undefined)
    // A dev install's data is not kept, so it offers no backup to restore (final review M1)
    const backup = change.downgrade && rec.dev !== true ? (await listBackups(d.profileDir, rec.folder)).find((b) => b.from === m.version) : undefined
    return {
      version: rec.version,
      enabled: rec.enabled,
      source: rec.source,
      sourceChange,
      ...(sourceChange ? { replaces: sourceKey(rec.source) } : {}),
      change: { ...change, ...(backup ? { backup: { version: backup.from, at: backup.at } } : {}) }
    }
  }

  /** What `folder` holds, if it can be installed with `grant` as the person saw it; refusals name `shownAs`, the folder
   *  the caller named. */
  async function installable(
    folder: string,
    shownAs: string,
    grant: readonly string[],
    expected: { name: string; version: string; trust?: string } | undefined
  ): Promise<{ manifest: PluginManifest; granted: (PluginPermission | PluginUiPermission)[]; origins: { origin: string; access: OriginAccess }[] }> {
    const read = await readManifest(folder)
    if (!read.ok) throw new Refused(400, read.error.split(folder).join(shownAs), read.notPlugin)
    const m = read.manifest
    if (expected !== undefined && (expected.name !== m.name || expected.version !== m.version))
      throw new Refused(409, `the folder changed after it was shown: it now holds ${m.name}@${m.version}; run the install again`)
    // A folder that gained a host entry while a restricted UI prompt was open must not install as trusted code (final review
    // M7); an expect without a trust level, from an older caller, is checked as before
    if (expected?.trust !== undefined && expected.trust !== m.trust)
      throw new Refused(409, `the folder changed after it was shown: it now holds ${m.name}@${m.version} as ${trustWords(m.trust)}; run the install again`)
    const granted: (PluginPermission | PluginUiPermission)[] = []
    // A declared origin is granted as `origin:<origin>` beside the permissions (PE-B part 1), so every install path asks
    // for it the way it asks for them
    const origins: { origin: string; access: OriginAccess }[] = []
    const declared = m.network?.origins ?? []
    for (const g of grant) {
      if (!g.startsWith('origin:')) continue
      const want = originOf(g.slice('origin:'.length))
      const d = declared.find((o) => o.origin === want)
      if (!d)
        throw new Refused(400, `${g} is not an origin the plugin declares; it declares: ${declared.length > 0 ? declared.map((o) => o.origin).join(', ') : 'none'}`)
      if (!origins.some((o) => o.origin === d.origin)) origins.push(d)
    }
    for (const g of grant) {
      if (g.startsWith('origin:')) continue
      if (!(m.permissions as string[]).includes(g))
        throw new Refused(400, `${g} is not one the plugin asks for; it asks for: ${m.permissions.length > 0 ? m.permissions.join(', ') : 'nothing'}`)
      if (!granted.includes(g as PluginPermission)) granted.push(g as PluginPermission)
    }
    // Plugin Phase 3 N4: refused before anything is copied, with the reason the manifest's own check gives
    const needs = capabilityPermissionProblem(m.capabilities, granted) ?? contributionPermissionProblem(m.contributes, granted)
    if (needs !== null) throw new Refused(400, needs)
    const isFile = (rel: string): Promise<boolean> => fs.stat(path.join(folder, rel)).then((s) => s.isFile(), () => false)
    if (m.entry !== undefined && !(await isFile(m.entry))) throw new Refused(400, `the entry ${m.entry} is not a file in the plugin`)
    if (m.ui !== undefined && !(await isFile(m.ui))) throw new Refused(400, `the ui ${m.ui} is not a file in the plugin`)
    for (const agent of m.contributes.agents ?? [])
      if (agent.script !== undefined && !(await isFile(agent.script))) throw new Refused(400, `the script ${agent.script} of agent ${agent.id} is not a file in the plugin`)
    const taken = await agentProgramTaken(m)
    if (taken !== null) throw new Refused(400, taken.error, 'PLUGIN_AGENT_TAKEN', undefined, { program: taken.program, plugin: taken.plugin })
    return { manifest: m, granted, origins }
  }

  /** Why one of `m`'s agents may not install: it runs a program an agent of another installed plugin runs (provider plugin
   *  SDK design §6, "the same program"), with the program and that plugin's name for a caller that words it itself. The
   *  plugin's own installed copy is not compared: an update replaces it. */
  async function agentProgramTaken(m: PluginManifest): Promise<{ error: string; program: string; plugin: string } | null> {
    const mine = (m.contributes.agents ?? []).map((a) => ({ id: a.id, programs: declarationIdentities(a) })).filter((a) => a.programs.length > 0)
    if (mine.length === 0) return null
    for (const r of await readRegistry(root)) {
      if (r.id === m.id) continue
      const other = await readManifest(path.join(installed, r.folder))
      if (!other.ok) continue
      const theirs = new Set((other.manifest.contributes.agents ?? []).flatMap((a) => declarationIdentities(a)))
      for (const a of mine) {
        const same = a.programs.find((p) => theirs.has(p))
        if (same === undefined) continue
        const program = same.replace(/^\w+:/, '')
        return { error: `astera.contributes.agents: ${a.id} runs ${program}, which ${other.manifest.displayName} already adds`, program, plugin: other.manifest.displayName }
      }
    }
    return null
  }

  async function install(a: { path?: unknown; npm?: unknown; file?: unknown; grant: unknown; expect?: unknown; dev?: unknown; operationId?: unknown; data?: unknown; endSessions?: unknown }): Promise<PluginsAnswer> {
    const source = await sourceOf('plugins-install', a)
    const o = { ...placeOptions(a.data), ...(a.endSessions === true ? { endSessions: true as const } : {}) }
    const dev = a.dev === true
    const grant = a.grant
    if (!Array.isArray(grant) || !grant.every((g) => typeof g === 'string'))
      throw new Refused(400, 'plugins-install needs a grant: the permissions you approve, from those the plugin asks for')
    const want = a.expect
    if (
      want !== undefined &&
      (typeof want !== 'object' || want === null || typeof (want as Record<string, unknown>).name !== 'string' || typeof (want as Record<string, unknown>).version !== 'string')
    )
      throw new Refused(400, 'expect must be { name, version }')
    const trustShown = want !== undefined ? (want as Record<string, unknown>).trust : undefined
    if (trustShown !== undefined && trustShown !== 'trusted' && trustShown !== 'restricted-ui' && trustShown !== 'declarative')
      throw new Refused(400, 'expect.trust must be trusted, restricted-ui or declarative')
    const expected = want as { name: string; version: string; trust?: string } | undefined
    // PE-D part 1: the change's operation id, in its answer and its lock; the plugin's lock is taken once its id is known
    const op = operationIdOf(a.operationId)
    if (source.kind === 'folder') {
      // Read before anything is copied: a registry that cannot be read refuses the change with nothing written.
      await readRegistry(root)
      // The folder is checked before it is copied, so a refusal costs no copy (final review m2), and the copy is checked
      // again, because the copy is what will run (design P6).
      const { manifest } = await installable(source.folder, source.folder, grant as string[], expected)
      await folderDependencies(source.folder, source.folder)
      return locks.run(manifest.id, 'change', op, () =>
        tracked(manifest.id, 'copying', op, (t) => place(source.folder, source.folder, grant as string[], expected, { kind: 'folder', path: source.folder }, op, dev, manifest.id, o, t))
      )
    }
    if (source.kind === 'file') {
      // Exactly the bytes that were shown: the sha256 the inspect answered, checked against the copy that is extracted
      const sha256 = (want as Record<string, unknown> | undefined)?.sha256
      if (expected === undefined || typeof sha256 !== 'string')
        throw new Refused(400, 'plugins-install --file needs expect: the { name, version, sha256 } its inspect showed')
      await readRegistry(root)
      return fromFile(source.file, async (folder, got) => {
        if (got !== sha256) throw new Refused(409, `${source.file} changed after it was shown; run the install again`)
        const { manifest } = await installable(folder, source.file, grant as string[], expected)
        return locks.run(manifest.id, 'change', op, () =>
          tracked(manifest.id, 'copying', op, (t) => place(folder, source.file, grant as string[], expected, { kind: 'file', path: source.file, sha256: got }, op, dev, manifest.id, o, t))
        )
      })
    }
    // From npm, exactly the version that was shown: an npm version never changes, so the code installed is the code
    // approved (design P14).
    if (expected === undefined) throw new Refused(400, 'plugins-install --npm needs expect: the { name, version } its inspect showed')
    if (expected.name !== source.name) throw new Refused(400, `expect names ${expected.name}, but --npm names ${source.name}`)
    // Checked here, so no other source reaches npm through the version (2e final review I3).
    if (!isSemver(expected.version)) throw new Refused(400, `expect.version ${expected.version} is not a version`)
    await readRegistry(root)
    const shownAs = `${source.spec} from npm`
    const exact = `${expected.name}@${expected.version}`
    // The npm name is the plugin's id: the lock is taken before npm fetches anything
    return locks.run(expected.name, 'change', op, () =>
      tracked(expected.name, 'downloading', op, (t) =>
        fromNpm(
          exact,
          async (folder, got, staging) => {
            // The tarball is what is installed, so it must be what was asked for (2e final review M3).
            if (got.name !== expected.name || got.version !== expected.version)
              throw new Refused(400, `npm answered ${exact} with a package that says it is ${got.name}@${got.version}`)
            // Checked before its dependencies are fetched, so a refusal costs no npm install.
            await installable(folder, shownAs, grant as string[], expected)
            t.stage('installing-dependencies')
            try {
              await installDependencies(folder, staging, npm, t.signal)
            } catch (e) {
              throw npmRefusal(e, source.spec)
            }
            return place(folder, shownAs, grant as string[], expected, { kind: 'npm', spec: source.spec, version: got.version }, op, dev, expected.name, o, t)
          },
          t
        )
      )
    )
  }

  /** What an install asks of its commit besides the copy (PE-D part 2b): `data: 'restore'` puts back the data backed up
   *  from the version it goes back to; `auto` marks an auto-update. */
  type PlaceOptions = { data?: 'restore'; auto?: true; endSessions?: true }
  /** An install's `data`: absent, or 'restore'. */
  const placeOptions = (data: unknown): PlaceOptions => {
    if (data === undefined) return {}
    if (data !== 'restore') throw new Refused(400, 'data must be restore')
    return { data }
  }

  /** Copies `src` into the profile, checks the copy, and puts it in place of any earlier copy of the plugin, which comes
   *  back if the change cannot be finished. The copy and its check run under the plugin's lock only; the swap and the
   *  record write run in the global queue, with the registry read there (PE-D part 1). */
  async function place(
    src: string,
    shownAs: string,
    grant: string[],
    expected: { name: string; version: string } | undefined,
    source: PluginRecord['source'],
    operationId: string,
    dev: boolean,
    /** The id whose lock this change holds: a copy that names another (a folder renamed while it was copied) is refused,
     *  never installed under that lock (final review minor 12). */
    lockedId: string,
    o: PlaceOptions = {},
    /** Its progress record (PE-E part 1): copying, then committing, after which a cancel is refused. */
    t?: ProgressTracker
  ): Promise<PluginsAnswer> {
    await fs.mkdir(installed, { recursive: true })
    const staging = path.join(installed, `.staging-${hex()}`)
    try {
      t?.stage('copying')
      try {
        await (d.copy ?? copyPluginFolder)(src, staging)
      } catch (e) {
        if (e instanceof PluginCopyRefused) throw new Refused(400, `cannot install from ${shownAs}: ${e.message}`)
        throw e
      }
      const checked = await installable(staging, shownAs, grant, expected)
      if (checked.manifest.id !== lockedId)
        throw new Refused(409, `${shownAs} changed while it was copied: it is ${checked.manifest.id} now, not ${lockedId}; run the install again`)
      // The last point a person's cancel stops it: from here it is placed whole or not at all (PE-E part 1). Both run with
      // no wait between them, so no cancel falls between the check and the stage
      goOn(t)
      t?.stage('committing')
      return await exclusive(() => commit(staging, checked, source, operationId, dev, (expected as { replaces?: unknown } | undefined)?.replaces, o))
    } finally {
      await discard(staging)
    }
  }

  /** The swap and the record write of an install whose copy is in `staging` and checked: in the global queue. */
  async function commit(
    staging: string,
    checked: { manifest: PluginManifest; granted: (PluginPermission | PluginUiPermission)[]; origins: { origin: string; access: OriginAccess }[] },
    source: PluginRecord['source'],
    operationId: string,
    dev: boolean,
    /** The installed source the approval showed (`expect.replaces`): needed when this install changes it. */
    replaces: unknown,
    o: PlaceOptions = {}
  ): Promise<PluginsAnswer> {
    {
      const { manifest: m, granted, origins } = checked
      const records = await readRegistry(root)
      const folder = pluginFolderName(m.id)
      const final = path.join(installed, folder)
      const previous = records.find((r) => r.id === m.id)
      // Source pinning (PE-D part 1): an install from another source than the installed copy's goes only with that change
      // approved, before anything stops or moves
      if (previous && sourceChanged(previous.source, source) && replaces !== sourceKey(previous.source))
        throw new Refused(409, `the plugin it would replace came from ${describeSource(previous.source)}; run the install again to see it`)
      // An update replaces the copy its agents run from only once nothing uses them (provider plugin SDK §8), before
      // anything stops or moves. A reinstall by astera plugins dev ends the developer's own chats of them first, as its
      // removal does, and still waits for a Task one works on
      if (previous) await inUseGate(m.id, o.endSessions === true || dev)
      // A restore marker this plugin's last change could not delete belongs to a change that finished: it goes before this
      // one can be confused with it (final review I2)
      if ((await readRestoreMarker(d.profileDir, folder)) !== null) await removeRestoreMarker(d.profileDir, folder)
      // PE-D part 2b: going back, and the backup from the version gone back to that it restores when asked; refused before
      // anything stops when there is nothing to restore
      const goingBack = previous !== undefined && compareVersions(m.version, previous.version) < 0
      let chosen: PluginBackup | undefined
      if (o.data === 'restore') {
        // A dev install keeps no backups (final review M1): nothing is restored to one, nor from one whose data goes
        if (dev) throw new Refused(400, 'an install by astera plugins dev restores no data')
        if (previous?.dev === true)
          throw new Refused(409, 'the installed copy was installed by astera plugins dev, whose data is not backed up; install again keeping the data')
        if (!goingBack) throw new Refused(400, 'data: restore is only for going back to an older version')
        chosen = (await listBackups(d.profileDir, folder)).find((b) => b.from === m.version)
        if (!chosen) throw new Refused(409, `there is no backup from ${m.version} to restore; install again keeping the data`)
      }
      // PE-D part 1: a copy with a host entry is checked once it starts. The earlier copy is kept as the previous version
      // when it is verified (asked before the stop below, which ends what the runtime knew of it), and a dev install keeps
      // none. An unverified earlier copy is discarded as before, and a verified previous version kept for it stays.
      const checks = m.entry !== undefined
      let keep = false
      if (previous && checks && !dev) {
        const earlier = await readManifest(final)
        keep = isVerifiedCopy(previous, {
          failed: d.runtime?.status(previous.id)?.status === 'failed',
          incompatible: earlier.ok ? incompatibility(earlier.manifest, host) : earlier.error,
          revoked: await revokedReason(previous),
          // Its window ended and its pass waits behind this change: it passed (final review minor 3)
          passed: previous.activation !== undefined && watch.passed(previous.id) === previous.activation.operationId
        })
      }
      const previousDir = previousAt(folder)
      const holdsOlder = !keep && checks && !dev && previous?.previous !== undefined && (await isFolder(previousDir))
      const kept: PluginRecord['previous'] = keep && previous
        ? { version: previous.version, source: previous.source, granted: previous.granted, ...(previous.origins ? { origins: previous.origins } : {}), installedAt: previous.installedAt }
        : holdsOlder
          ? previous?.previous
          : undefined
      // Any other previous folder goes now, before anything stops or moves: an older previous version the kept copy
      // replaces, or one no copy is kept for. The sweep reads a previous folder no record names as an update that never
      // finished, so none may outlive its record. One Windows will not let go of refuses the change, the plugin still
      // running (final review minor 10).
      if (!holdsOlder && !(await gone(previousDir)))
        throw new Refused(500, `${previousDir} could not be deleted; close what uses it and install again`)
      // PE-D part 2a: a version installed in place of one the catalog revoked and turned off is turned on (the person's
      // decision, final review I2)
      const turnOn = previous !== undefined && (await turnedOffByCatalog(previous))
      // A running copy stops before its folder moves: Windows will not move a folder a process runs from. If the change
      // then fails, the earlier copy is put back and started again.
      if (previous) await d.runtime?.stop(previous.id)
      const startPrevious = async (): Promise<void> => {
        if (previous) await startIfRunnable(previous)
      }
      // What a removal kept (PE-D part 3; PE-B part 3 for dev): an install from the source it came from takes it over, any
      // other deletes it (settleKeptData). Over a record, a non-dev install over a dev install never removed starts with
      // none (PE-B part 3 final review I5). Settled before anything moves, so a deletion that fails changes nothing.
      let settled: Awaited<ReturnType<typeof settleKeptData>> = 'none'
      try {
        if (!previous) settled = await settleKeptData(d.profileDir, folder, { source, dev })
        else {
          if ((await keptPluginData(d.profileDir, folder)) !== null) await forgetKeptNote(d.profileDir, folder)
          if (!dev && previous.dev === true) await forgetPluginData(d.profileDir, folder)
        }
      } catch (e) {
        await startPrevious()
        throw e
      }
      // PE-D part 2b (spec §5.2): a change of version backs up the plugin's data first, once it has stopped and before
      // anything moves. Not a reinstall of the same version, and not a dev install or the install taking over from one,
      // whose data is dev's. A backup that cannot be written refuses the change, the earlier copy running again.
      let today: PluginBackup | undefined
      if (previous && previous.version !== m.version && !dev && previous.dev !== true) {
        try {
          today = await takeBackup(d.profileDir, folder, m.id, previous.version, now())
        } catch (e) {
          await startPrevious()
          throw new Refused(500, `the plugin's data could not be backed up before the change (${e instanceof Error ? e.message : String(e)}); nothing was changed`)
        }
      }
      // An earlier copy steps aside first and comes back if the change cannot be finished: as the previous version when
      // it is kept, into a retired folder otherwise.
      const retired = (await isFolder(final)) ? (keep ? previousDir : retiredFor(folder)) : null
      if (retired) {
        try {
          await move(final, retired)
        } catch (e) {
          await startPrevious()
          throw e
        }
      }
      try {
        await move(staging, final)
      } catch (e) {
        await putBack(e, retired, final).finally(startPrevious)
      }
      // PE-D part 2b: the restore, once the copies are in place and before the record says so, behind a marker naming
      // today's backup (a Host stopped half way puts today's data back at its next start). If the restore or the record
      // fails, today's data comes back before the earlier copy does.
      const undoRestore = async (): Promise<void> => {
        if (!chosen) return
        await restorePluginData(d.profileDir, folder, today?.dir ?? '', today?.files ?? []).catch((e: unknown) =>
          d.log?.(`plugins: the data of ${m.id} could not be put back after a failed going back: ${e instanceof Error ? e.message : String(e)}`)
        )
        await removeRestoreMarker(d.profileDir, folder).catch(() => {})
      }
      if (chosen) {
        try {
          if (today && previous) await writeRestoreMarker(d.profileDir, folder, today.name, previous.version, m.version)
          await restorePluginData(d.profileDir, folder, chosen.dir, chosen.files)
        } catch (e) {
          await undoRestore()
          await discard(final)
          await putBack(e, retired, final).finally(startPrevious)
        }
      }
      // Going back by hand skips the version left, for auto-update (the person's decision 4); a newer version ends the
      // skip, and a reinstall of the same version keeps it
      const skip = goingBack && previous
        ? previous.autoUpdateSkip !== undefined && compareVersions(previous.autoUpdateSkip, previous.version) > 0
          ? previous.autoUpdateSkip
          : previous.version
        : previous?.version === m.version
          ? previous.autoUpdateSkip
          : undefined
      const record: PluginRecord = {
        id: m.id,
        version: m.version,
        folder,
        enabled: turnOn || (previous?.enabled ?? true),
        granted,
        installedAt: now(),
        installId: previous?.installId ?? hex(),
        source,
        ...originsField(installGrants(origins, previous?.origins ?? [], now())),
        ...(dev ? { dev: true as const } : {}),
        ...(checks ? { activation: { state: 'checking' as const, since: now(), operationId } } : {}),
        // The backup of today's data rides with the copy kept, so a rollback of this going back restores it too
        ...(kept ? { previous: chosen && keep && today ? { ...kept, data: today.name } : kept } : {}),
        ...(skip !== undefined ? { autoUpdateSkip: skip } : {}),
        // PE-D part 2b: the person's auto-update switch goes on with every install, as enabled does; the line saying what
        // auto-update installed lasts until the next install
        // An install from another source ends it (final review M6): going back to the catalog later does not resume it
        ...(previous?.autoUpdate === true && !sourceChanged(previous.source, source) ? { autoUpdate: true as const } : {}),
        ...(o.auto && previous ? { autoUpdated: { from: previous.version, to: m.version, at: now() } } : {})
      }
      try {
        await writeRecords([...records.filter((r) => r.id !== m.id), record].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)))
      } catch (e) {
        await undoRestore()
        await discard(final)
        await putBack(e, retired, final).finally(startPrevious)
      }
      // A takeover's note goes once the record names the install (final review I3); one left by a failure here sits beside
      // a record, where the next change of the id drops it and the kept list never shows it
      if (settled === 'taken-over') await forgetKeptNote(d.profileDir, folder).catch(() => {})
      if (retired && !keep) await discard(retired)
      // The three newest backups stay (PE-D part 2b), and one the record names and the one just restored; a prune that
      // fails leaves more, never fails the change
      if (previous && previous.version !== m.version) {
        const keepNames = [...(record.previous?.data !== undefined ? [record.previous.data] : []), ...(chosen ? [chosen.name] : [])]
        await pruneBackups(d.profileDir, folder, keepNames).catch(() => {})
      }
      if (chosen) await removeRestoreMarker(d.profileDir, folder).catch(() => {})
      // What it did with a removed plugin's kept data, so an install approved with --yes says it too (final review m8)
      const replaced = {
        ...(previous ? { replaced: previous.version } : {}),
        ...(settled === 'taken-over' ? { keptDataUsed: true } : settled === 'deleted' ? { keptDataDeleted: true } : {})
      }
      // A copy this Astera does not run cannot start, so its check fails now rather than waiting for a start that will
      // not come (PE-D part 1). Disabled, Safe Mode or a missing setting only delay the start: the check waits for it.
      const cannotRun = checks ? incompatibility(m, host) : null
      if (cannotRun !== null) {
        // The answer is the update as it was made, read before its verdict changes the folder, and the rollback that verdict
        // made, if any (final review I3)
        const made = { ...(await view(record)), ...replaced, operationId }
        await settleFailure(record, `this Astera does not run it: ${cannotRun}`)
        const after = (await readRegistry(root)).find((x) => x.id === record.id)
        return { status: 200, body: { ...made, ...(after?.rolledBack ? { rolledBack: after.rolledBack } : {}) } }
      }
      await startIfRunnable(record)
      return { status: 200, body: { ...(await view(record)), ...replaced, operationId, ...(checks ? { activation: 'checking' } : {}) } }
    }
  }

  /** Why the installed copy of `r` cannot start at all, as a check's failure says it, or null. */
  async function cannotRunReason(r: PluginRecord): Promise<string | null> {
    const read = await readManifest(path.join(installed, r.folder))
    if (!read.ok) return `the installed copy cannot be read: ${read.error}`
    const why = incompatibility(read.manifest, host)
    return why !== null ? `this Astera does not run it: ${why}` : null
  }

  /** Starts `r`; a copy under check that cannot start at all fails its check now, as an install's does, rather than
   *  waiting for a start that will not come (final review I2: a rollback a Host stopped or the system refused is tried
   *  again). In the queue, as every registry write is. */
  async function startOrFail(r: PluginRecord): Promise<void> {
    const cannot = r.enabled && r.activation ? await cannotRunReason(r) : null
    if (cannot !== null) await settleFailure(r, cannot)
    else await startIfRunnable(r)
  }

  async function setEnabled(id: unknown, enabled: boolean, o: { endSessions?: unknown } = {}): Promise<PluginsAnswer> {
    const want = idOf(enabled ? 'plugins-enable' : 'plugins-disable', id)
    const records = await readRegistry(root)
    const r = find(records, want)
    // Phase 4: a version the catalog revoked is not turned on again; it is updated or removed
    const revoked = enabled ? await revokedReason(r) : null
    if (revoked !== null) throw new Refused(409, `${r.id} ${r.version} was revoked by the catalog (${revoked}); update or remove it`)
    if (r.enabled === enabled) {
      // Safe Mode has one door: nothing starts again while it is on, a failed plugin included (Phase 4 final review I1)
      if (enabled && (await inSafeMode())) return { status: 200, body: { ...(await view(r)), changed: false, reason: SAFE_MODE_REASON } }
      // Enabling a plugin that failed starts it again (design P11): a change, though the flag stays as it was. A copy whose
      // check failed is failed whatever the runtime says now, and is checked again (final review I4); one that kept its
      // previous version, its restore refused, tries the rollback once more (I2).
      const run = d.runtime?.status(r.id)?.status
      if (enabled && (run === 'failed' || (r.checkFailed !== undefined && run !== 'running' && run !== 'starting'))) {
        const again: PluginRecord = r.checkFailed !== undefined && r.activation === undefined ? { ...r, activation: { state: 'checking', since: now(), operationId: hex() } } : r
        if (again !== r) await replaceRecord(again)
        const cannot = again.activation ? await cannotRunReason(again) : null
        if (cannot !== null) {
          await settleFailure(again, cannot)
          return { status: 200, body: { ...(await view(find(await readRegistry(root), want))), changed: true } }
        }
        const launch = await runnable(again)
        if (launch && d.runtime) {
          d.runtime.restart(launch)
          return { status: 200, body: { ...(await view(again)), changed: true, restarted: true } }
        }
        return { status: 200, body: { ...(await view(again)), changed: again !== r } }
      }
      return { status: 200, body: { ...(await view(r)), changed: false } }
    }
    // Turned off from under its agents only once nothing uses them (provider plugin SDK §8)
    if (!enabled) await inUseGate(r.id, o.endSessions === true)
    const next = { ...r, enabled }
    await writeRecords(records.map((x) => (x.id === want ? next : x)))
    if (enabled) await startOrFail(next)
    else await d.runtime?.stop(r.id)
    return { status: 200, body: { ...(await view(next)), changed: true } }
  }

  async function logs(id: unknown, lines: unknown): Promise<PluginsAnswer> {
    const want = idOf('plugins-logs', id)
    const n = linesOf('plugins-logs', lines)
    const r = find(await readRegistry(root), want)
    const file = pluginLogFile(d.profileDir, r.folder)
    const read = (f: string): Promise<string[]> =>
      fs.readFile(f, 'utf8').then(
        (t) => t.split(/\r?\n/).filter((l) => l !== ''),
        () => []
      )
    const all = [...(await read(`${file}.1`)), ...(await read(file))]
    return { status: 200, body: { id: r.id, file, lines: all.slice(-n) } }
  }

  /** A `--lines` value: a whole number from 1 to LOG_LINES_MAX, LOG_LINES_DEFAULT when absent; a 400 otherwise. */
  const linesOf = (cmd: string, lines: unknown): number => {
    const n = lines === undefined ? LOG_LINES_DEFAULT : typeof lines === 'string' && /^\d+$/.test(lines) ? Number(lines) : lines
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > LOG_LINES_MAX) throw new Refused(400, `${cmd} --lines must be a whole number from 1 to ${LOG_LINES_MAX}`)
    return n
  }

  async function audit(id: unknown, lines: unknown): Promise<PluginsAnswer> {
    // Not looked up in the registry: the history of a plugin removed is what the log is for
    if (id !== undefined && (typeof id !== 'string' || id === '')) throw new Refused(400, 'plugins-audit --id must name a plugin')
    const n = linesOf('plugins-audit', lines)
    const entries = await readPluginAudit([path.join(root, AUDIT_FILE), path.join(root, AUDIT_APP_FILE)], { ...(id !== undefined ? { plugin: id } : {}), lines: n })
    return { status: 200, body: { entries } }
  }

  async function doctor(id: unknown): Promise<PluginsAnswer> {
    const r = find(await readRegistry(root), idOf('plugins-doctor', id))
    const dir = path.join(installed, r.folder)
    /** `warn`: worth knowing, and no fault: it leaves `ok` as it is. */
    const checks: { name: string; ok: boolean; warn?: true; detail: string }[] = []
    const answer = (): PluginsAnswer => ({ status: 200, body: { id: r.id, ok: checks.every((c) => c.ok), checks } })
    const read = await readManifest(dir)
    if (!read.ok) {
      checks.push({ name: 'manifest', ok: false, detail: read.error })
      return answer()
    }
    const m = read.manifest
    checks.push({ name: 'manifest', ok: true, detail: `${m.name} ${m.version}, Plugin API ${m.apiVersion}` })
    const incompatible = incompatibility(m, host)
    checks.push({ name: 'compatible', ok: incompatible === null, detail: incompatible ?? 'this Astera runs it' })
    const fileIn = (rel: string): Promise<boolean> => fs.stat(path.resolve(dir, rel)).then((st) => st.isFile(), () => false)
    if (m.entry !== undefined) {
      const entry = await fileIn(m.entry)
      checks.push({ name: 'entry', ok: entry, detail: entry ? m.entry : `${m.entry} is not a file in the installed copy` })
    }
    if (m.ui !== undefined) {
      const ui = await fileIn(m.ui)
      checks.push({ name: 'ui', ok: ui, detail: ui ? m.ui : `${m.ui} is not a file in the installed copy` })
    }
    const grant = ungranted(r, m)
    if (grant !== null) checks.push({ name: 'permissions', ok: false, detail: grant })
    // Design P2: plugins run on the Node inside Astera. An addon loads there only if it was built for it, as N-API addons
    // are, so the doctor warns rather than fails (2b final review M4).
    const addons = (await fs.readdir(dir, { recursive: true }).catch(() => [] as string[]))
      .filter((f) => f.endsWith('.node'))
      .map((f) => f.split(path.sep).join('/'))
      .sort()
    checks.push({
      name: 'native-addons',
      ok: true,
      ...(addons.length > 0 ? { warn: true as const } : {}),
      detail:
        addons.length === 0
          ? 'none'
          : `${addons.length} native addon${addons.length === 1 ? '' : 's'} (${addons[0]}${addons.length > 1 ? `, and ${addons.length - 1} more` : ''}): ` +
            (addons.length === 1 ? 'it loads' : 'each loads') +
            ' only if it was built for the Node inside Astera, as N-API addons are'
    })
    const state = await settingsState(r, m)
    checks.push(
      !state.ok
        ? { name: 'settings', ok: false, detail: `the settings cannot be read: ${state.error}` }
        : state.missing.length > 0
          ? { name: 'settings', ok: false, detail: `needs settings: ${state.missing.join(', ')}` }
          : state.invalid.length > 0
            ? { name: 'settings', ok: false, detail: state.invalid.join('; ') }
            : { name: 'settings', ok: true, detail: m.settings.length === 0 ? 'none' : `${m.settings.length} settings, every required one set` }
    )
    // PE-D part 3: Safe Mode holds every plugin, and says why when the Host turned it on
    if (await inSafeMode()) {
      const why = await safeModeReason(root)
      checks.push({
        name: 'safe-mode',
        ok: true,
        warn: true,
        detail: why
          ? `${CRASH_LOOP_DETAIL} (${new Date(why.at).toISOString()}); turn off or remove the plugin at fault, then turn Safe Mode off`
          : 'Safe Mode is on: no plugin runs until it is turned off'
      })
    }
    const run = r.enabled && incompatible === null ? d.runtime?.status(r.id) : undefined
    checks.push(
      m.entry === undefined
        ? { name: 'runtime', ok: true, detail: 'none: a UI-only plugin starts no program' }
        : !r.enabled
        ? { name: 'runtime', ok: true, detail: 'disabled' }
        : incompatible !== null
          ? { name: 'runtime', ok: true, detail: 'not started' }
          : run?.status === 'failed'
            ? { name: 'runtime', ok: false, detail: `failed: ${run.reason ?? 'it kept crashing'}` }
            : { name: 'runtime', ok: true, detail: `${run?.status ?? 'stopped'}${run?.pid !== undefined ? ` (pid ${run.pid})` : ''}` }
    )
    return answer()
  }

  /** The installed copy's manifest for a command that needs it, or a 409 saying why there is none. */
  async function manifestOf(r: PluginRecord): Promise<PluginManifest> {
    const read = await readManifest(path.join(installed, r.folder))
    if (!read.ok) throw new Refused(409, `the installed copy of ${r.id} cannot be read: ${read.error}`)
    return read.manifest
  }

  /** Settings as a person sees them: a secret one says only whether it is set. */
  const settingsView = (r: PluginRecord, m: PluginManifest, state: SettingsRead): Record<string, unknown> => ({
    id: r.id,
    fields: m.settings,
    values: state.plain,
    secrets: Object.fromEntries(m.settings.filter((f) => f.secret).map((f) => [f.key, Object.hasOwn(state.secrets, f.key) ? 'set' : 'unset']))
  })

  async function settings(id: unknown): Promise<PluginsAnswer> {
    const r = find(await readRegistry(root), idOf('plugins-settings', id))
    const m = await manifestOf(r)
    const state = await settingsState(r, m)
    if (!state.ok) throw new Refused(500, state.error)
    return { status: 200, body: settingsView(r, m, state) }
  }

  async function configure(id: unknown, set: unknown, unset: unknown): Promise<PluginsAnswer> {
    const r = find(await readRegistry(root), idOf('plugins-configure', id))
    const m = await manifestOf(r)
    if (set !== undefined && (typeof set !== 'object' || set === null || Array.isArray(set)))
      throw new Refused(400, 'plugins-configure --set must be key=value pairs')
    if (unset !== undefined && (!Array.isArray(unset) || !unset.every((k) => typeof k === 'string')))
      throw new Refused(400, 'plugins-configure --unset must be a list of keys')
    const changes = Object.entries((set ?? {}) as Record<string, unknown>)
    const removals = (unset ?? []) as string[]
    if (changes.length === 0 && removals.length === 0) throw new Refused(400, 'plugins-configure needs --set or --unset')
    const fieldOf = (key: string): SettingField => {
      const f = m.settings.find((x) => x.key === key)
      if (!f)
        throw new Refused(
          400,
          `${key} is not a setting of ${r.id}; ${m.settings.length > 0 ? `its settings are: ${m.settings.map((x) => x.key).join(', ')}` : 'it has no settings'}`
        )
      return f
    }
    const both = changes.find(([k]) => removals.includes(k))
    if (both) throw new Refused(400, `${both[0]} is both set and unset`)
    const values = changes.map(([k, v]) => {
      const c = coerceSetting(fieldOf(k), v)
      if (!c.ok) throw new Refused(400, c.problem)
      return [k, c.value] as const
    })
    for (const k of removals) fieldOf(k)
    // A settings file broken by hand is written whole again: setting values is how a person repairs it.
    const stored = await readSettings(d.profileDir, r.folder).catch((e: unknown) => {
      if (e instanceof PluginSettingsUnreadable) return {} as Record<string, unknown>
      throw e
    })
    const secret = (k: string): boolean => fieldOf(k).secret === true
    const next = { ...stored }
    for (const [k, v] of values) if (!secret(k)) next[k] = v
    for (const k of removals) delete next[k]
    // A key an update made secret keeps no plain copy of what it held before (2c final review M8).
    for (const f of m.settings) if (f.secret) delete next[f.key]
    const before = d.runtime?.status(r.id)?.status
    const wasRunning = before === 'running' || before === 'starting'
    try {
      await writeSettings(d.profileDir, r.folder, next)
      const store = pluginSecrets(d.profileDir, r.folder)
      for (const [k, v] of values) if (secret(k)) await store.setting.set(k, String(v))
      for (const k of removals) if (secret(k)) await store.setting.delete(k)
    } finally {
      // A running plugin took its settings at its start: it starts again to take the new ones, and a change that was
      // written only in part still stops it, so it does not run on settings it no longer has (M8). One that was held
      // back for them starts now if it can. A failed one waits for `plugins enable`, as before.
      if (wasRunning) await d.runtime?.stop(r.id)
      if (before !== 'failed') await startIfRunnable(r)
    }
    const state = await settingsState(r, m)
    if (!state.ok) throw new Refused(500, state.error)
    // How it stands now, so a person is not told it restarted when it is held back, or left to guess that a failed one
    // still waits (2c final review M6).
    const now = await view(r)
    const runs = now.status === 'running' || now.status === 'starting'
    return {
      status: 200,
      body: {
        ...settingsView(r, m, state),
        status: now.status,
        ...(now.reason !== null && now.reason !== undefined ? { reason: now.reason } : {}),
        ...(wasRunning && runs ? { restarted: true } : {})
      }
    }
  }

  async function remove(id: unknown, o: { keepData?: unknown; deleteData?: unknown; keptOnly?: unknown; endSessions?: unknown } = {}): Promise<PluginsAnswer> {
    const want = idOf('plugins-remove', id)
    const keepData = o.keepData === true
    const records = await readRegistry(root)
    const r = records.find((x) => x.id === want)
    // Settings' Delete of kept data, read a moment ago: an id installed again since is not taken away (final review m9)
    if (r && o.keptOnly === true) throw new Refused(409, `${want} is installed again; remove it instead`)
    if (!r) {
      // An id no longer installed whose data a removal kept, or a removal stopped half way left with no note (final review
      // I3): that data goes now, and the answer says so (PE-B part 3)
      const folder = pluginFolderName(want)
      if (!keepData && ((await keptPluginData(d.profileDir, folder)) !== null || (await anyDataAt(d.profileDir, folder)))) {
        await forgetPluginData(d.profileDir, folder)
        return { status: 200, body: { id: want, removed: false, keptDataDeleted: true } }
      }
      throw new Refused(404, `no plugin ${want} is installed`)
    }
    // Kept for the next dev only when dev made it: a dev ending after the id was installed some other way must not take
    // that install away (PE-B part 3)
    if (keepData && r.dev !== true) throw new Refused(409, `${want} was not installed by astera plugins dev, so it is left as it is`)
    // Removed from under its agents only once nothing uses them (provider plugin SDK §8). A dev's removal, when plugins dev
    // ends, ends its chats and terminals: they were the developer's own tries of the agent going with it
    await inUseGate(r.id, o.endSessions === true || keepData)
    const final = path.join(installed, r.folder)
    // Stopped first, then out of the way before the record goes, so a folder Windows will not let go of fails the
    // removal whole; a removal that fails starts the plugin again.
    await d.runtime?.stop(r.id)
    const retired = (await isFolder(final)) ? retiredFor(r.folder) : null
    if (retired) {
      try {
        await move(final, retired)
      } catch (e) {
        await startIfRunnable(r)
        throw e
      }
    }
    try {
      await writeRecords(records.filter((x) => x.id !== want))
    } catch (e) {
      await putBack(e, retired, final).finally(() => startIfRunnable(r))
    }
    // Its data is handled right after the record goes, before the slow deletions below (final review I3): a Host stopped
    // during them leaves the note and no secret
    let answer: Record<string, unknown>
    if (keepData) {
      // A dev removal: its settings and secrets stay for the next dev, with a note saying so (the person's decision 3)
      await keepPluginDataForDev(d.profileDir, r.folder, { id: r.id, path: r.source.kind === 'folder' ? r.source.path : '', keptAt: now() })
      answer = { id: r.id, version: r.version, removed: true, keptData: true }
    } else {
      // PE-D part 3 (spec §5.3, the person's decision 1): its settings and panel data are kept unless asked, with a note
      // naming where it came from; its secrets and what its panels were allowed go. What cannot be deleted is said, not
      // swallowed (2c final review M12).
      const done = await removePluginData(d.profileDir, r.folder, {
        id: r.id,
        source: r.source,
        deleteData: o.deleteData === true,
        at: now(),
        ...(d.remove ? { removeFolder: d.remove } : {})
      })
      const warning = removalWarning(r.id, done)
      if (warning !== undefined) d.log?.(`plugins: ${r.id} was removed, but ${warning}`)
      answer = { id: r.id, version: r.version, removed: true, ...(done.kept ? { kept: done.kept } : {}), deletedSecrets: done.deletedSecrets, ...(warning !== undefined ? { warning } : {}) }
    }
    if (retired) await discard(retired)
    // A check in progress and the previous version it kept go with it (PE-D part 1)
    watch.drop(r.id)
    await discard(previousAt(r.folder))
    // Its log goes with it, the rotated generation too: nothing can read it once the plugin is gone. Let go of first, so
    // a line still buffered cannot write it again.
    await d.runtime?.forget(r.folder)
    d.calls?.forget(r.id)
    if (r.source.kind === 'catalog') await pruneDownloads()
    const log = pluginLogFile(d.profileDir, r.folder)
    await Promise.all([fs.rm(log, { force: true }), fs.rm(`${log}.1`, { force: true })]).catch(() => {})
    return { status: 200, body: answer }
  }

  /** The dev installs each connection holds (PE-B part 3), by the server's socket number. */
  const devHolds = new Map<number, Set<string>>()

  async function holdDev(id: unknown, socket: unknown): Promise<PluginsAnswer> {
    const want = idOf('plugins-dev-hold', id)
    if (typeof socket !== 'number') throw new Refused(400, 'plugins-dev-hold holds an install for a connection, and this call came on none')
    const r = find(await readRegistry(root), want)
    if (r.dev !== true) throw new Refused(409, `${want} was not installed by astera plugins dev, so no dev connection holds it`)
    const held = devHolds.get(socket) ?? new Set<string>()
    held.add(want)
    devHolds.set(socket, held)
    return { status: 200, body: { id: want, held: true } }
  }

  async function devClientGone(socket: number): Promise<string[]> {
    const held = devHolds.get(socket)
    devHolds.delete(socket)
    const removed: string[] = []
    for (const id of held ?? []) {
      // Each in the manager's turn, and only while it is still dev's: an install made some other way since stays
      const answer = await byId(id, async () => {
        const r = (await readRegistry(root)).find((x) => x.id === id)
        return r?.dev === true ? remove(id, { keepData: true }) : { status: 409, body: { error: `${id} is no longer a dev install` } }
      })
      if (answer.status === 200) removed.push(id)
      else if (answer.status !== 409)
        d.log?.(`plugins: ${id} was held by a plugins dev that went, and could not be removed: ${JSON.stringify(answer.body)}`)
    }
    return removed
  }

  /** What the record's panels were allowed (PE-B part 1): names and origins, never a secret's value. */
  async function grantsBody(r: PluginRecord): Promise<Record<string, unknown>> {
    const bindings = await readPanelBindings(d.profileDir, r.folder)
    const names = await pluginSecrets(d.profileDir, r.folder).panel.names()
    return {
      id: r.id,
      origins: r.origins ?? [],
      secrets: names.map((name) => ({ name, origins: bindings[name]?.origins ?? [] })),
      storageBytes: await pluginStorage(d.profileDir, r.folder).bytes()
    }
  }

  async function grants(id: unknown): Promise<PluginsAnswer> {
    const r = find(await readRegistry(root), idOf('plugins-grants', id))
    return { status: 200, body: await grantsBody(r) }
  }

  async function grantOrigin(a: { id: unknown; origin: unknown; access: unknown; private: unknown }): Promise<PluginsAnswer> {
    const want = idOf('plugins-grant-origin', a.id)
    const origin = originOf(a.origin)
    if (origin === null) throw new Refused(400, `plugins-grant-origin: ${String(a.origin)} is not an origin`)
    if (a.access !== 'read' && a.access !== 'send') throw new Refused(400, 'plugins-grant-origin needs access read or send')
    if (typeof a.private !== 'boolean') throw new Refused(400, 'plugins-grant-origin needs private: true or false')
    const records = await readRegistry(root)
    const r = find(records, want)
    if (!(r.granted as string[]).includes('network.request')) throw new Refused(403, `${r.id} was not granted network.request`)
    const before = r.origins ?? []
    const same = before.find((g) => g.origin === origin)
    const grant: OriginGrant = {
      origin,
      access: same?.access === 'send' || a.access === 'send' ? 'send' : 'read',
      private: same?.private === true || a.private,
      at: now(),
      // A prompt that widens an install grant makes it the person's: an update recomputing install grants keeps it
      by: 'prompt'
    }
    const unchanged = same !== undefined && same.access === grant.access && same.private === grant.private
    const next: PluginRecord = { ...r, origins: [...before.filter((g) => g.origin !== origin), grant] }
    if (!unchanged) await writeRecords(records.map((x) => (x.id === r.id ? next : x)))
    return { status: 200, body: { ...(await grantsBody(unchanged ? r : next)), changed: !unchanged } }
  }

  async function revoke(a: { id: unknown; origin?: unknown; secret?: unknown; storage?: unknown }): Promise<PluginsAnswer> {
    const want = idOf('plugins-revoke', a.id)
    const asked = [a.origin, a.secret, a.storage].filter((v) => v !== undefined)
    if (asked.length !== 1 || (a.storage !== undefined && a.storage !== true))
      throw new Refused(400, 'plugins-revoke takes one of origin, secret and storage')
    const records = await readRegistry(root)
    const r = find(records, want)
    let changed = false
    let now_ = r
    if (a.origin !== undefined) {
      const origin = originOf(a.origin) ?? String(a.origin)
      const before = r.origins ?? []
      const left = before.filter((g) => g.origin !== origin)
      changed = left.length !== before.length
      if (changed) {
        const { origins: _gone, ...rest } = r
        now_ = { ...rest, ...originsField(left) }
        await writeRecords(records.map((x) => (x.id === r.id ? now_ : x)))
      }
    } else if (a.secret !== undefined) {
      const store = pluginSecrets(d.profileDir, r.folder).panel
      const name = typeof a.secret === 'string' ? a.secret.toLowerCase() : ''
      changed = (await store.names()).includes(name)
      if (changed) {
        await store.delete(name)
        await updatePanelBindings(d.profileDir, r.folder, (b) => {
          const next = { ...b }
          delete next[name]
          return next
        })
      }
    } else {
      const st = pluginStorage(d.profileDir, r.folder)
      changed = (await st.keys()).length > 0
      await st.clear()
    }
    return { status: 200, body: { ...(await grantsBody(now_)), changed } }
  }

  /** `fn` with refusals answered as the queue answers them, without waiting in it: for network work (m4). */
  async function besideQueue<T>(fn: () => Promise<T>): Promise<T | PluginsAnswer> {
    try {
      return await fn()
    } catch (e) {
      // PE-E part 1: a catalog download a person cancelled, as answerOf says it
      if (e instanceof OperationCancelled) return { status: 409, body: { error: e.message, cancelled: true } }
      if (e instanceof Refused) return refused(e.status, e.message, e.code, e.reason, e.details)
      return refused(500, e instanceof Error ? e.message : String(e))
    }
  }

  /** An inspect or install from a catalog with no verified index yet (one just set, or never read) reads it first, as a
   *  refresh does, revocations included: the person asked for something from it, so it is contacted (2026-12-08 Mac
   *  check: `catalog-configure` then `catalog-install` answered "refresh it"). Setting a catalog alone still contacts
   *  nobody. What could not be read is the refusal's reason. */
  async function readCatalogIfNone(): Promise<void> {
    if ((await catalogStore.current()).catalog) return
    const fetched = await catalogStore.refresh()
    await serial(() => catalogRead(fetched))
    if (!fetched.ok) throw new Refused(409, `the catalog has no verified index yet (${fetched.problem}); refresh it`)
  }

  /** Downloads the package an inspect or install names before it waits in the queue; the queued step finds it in
   *  `.downloads` by its sha256 and checks it again. */
  async function catalogPrefetch(cmd: string, a: { id?: unknown; version?: unknown; older?: unknown }): Promise<{ ready: true }> {
    await readCatalogIfNone()
    const { entry, version } = await catalogPick(cmd, a)
    // PE-E part 1: the download a catalog inspect or install starts with, its bytes shown and a person able to cancel it
    await tracked(entry.id, 'downloading', undefined, (t) => catalogFile(entry, version, t))
    return { ready: true }
  }

  /** Why the catalog revoked `r`'s version, for a plugin installed from it, or null. The last verified index decides,
   *  expired or not: an expired index still knows what it revoked. */
  async function revokedReason(r: PluginRecord): Promise<string | null> {
    if (r.source.kind !== 'catalog') return null
    // PE-D part 2a: only for an install from the catalog that is set; one from another catalog is warned, not refused
    return catalogFacts(r, await catalogStore.current(), host.version, host.platform).revoked ?? null
  }

  // The Host's own check of the catalog (PE-D part 2a, spec §4.3 and §5.2). Off when the person turned it off, and with no
  // plugin installed: then a check protects nothing, and Astera contacts nobody. A check that cannot read the catalog
  // changes nothing installed; its problem stays for the catalog's answer, for that catalog only, until any refresh of it
  // reads it again or the catalog is set to another (final review I1).
  let watching = false
  let checkProblem: { url: string; problem: string } | null = null
  async function checkCatalog(): Promise<void> {
    if (!(await readAutoCheck(root))) return
    if ((await readRegistry(root).catch(() => [] as PluginRecord[])).length === 0) return
    const url = (await catalogStore.source()).url
    const fetched = await catalogStore.refresh()
    checkProblem = fetched.ok ? null : { url, problem: fetched.problem }
    if (!fetched.ok) d.log?.(`plugins: the catalog could not be checked: ${fetched.problem}`)
    const applied = await serial(() => catalogRead(fetched))
    // PE-D part 2b: then what may update by itself does, each under its plugin's lock, never from inside the queue
    if (fetched.ok) await autoUpdateAll()
    // What the check could not do (a turn-off the registry or the runtime refused) is said in the log, as nobody asked
    if (applied.status !== 200) d.log?.(`plugins: the catalog check could not be applied: ${(applied.body as { error?: string }).error ?? applied.status}`)
  }
  /** One check at a time: a check asked for while one runs (a tick, the switch turned on) runs once after it, so two never
   *  write and read the registry and the catalog's copy together (found by PE-J's CI on Windows, where a second check's
   *  registry read failed while the first wrote it, and it then checked nothing). */
  let checking = false
  let checkAgain = false
  const checkSoon = (): void => {
    if (checking) {
      checkAgain = true
      return
    }
    checking = true
    void (async () => {
      do {
        checkAgain = false
        await checkCatalog().catch((e: unknown) => d.log?.(`plugins: the catalog could not be checked: ${e instanceof Error ? e.message : String(e)}`))
      } while (checkAgain)
      checking = false
    })()
  }
  /** Arms the timer once, and checks now. */
  function watchCatalog(): void {
    if (!d.watchCatalog || watching) return
    watching = true
    const timer =
      d.watchCatalog.timer ??
      ((tick: () => void, ms: number): (() => void) => {
        const h = setInterval(tick, ms)
        h.unref?.()
        return () => clearInterval(h)
      })
    timer(checkSoon, d.watchCatalog.everyMs ?? CATALOG_CHECK_EVERY_MS)
    checkSoon()
  }

  /** Whether `r` is off because the catalog that is set revoked its version and turned it off, rather than because the
   *  person did (PE-D part 2a, final review I2, the person's decision): its last turn on or off in the audit log is the
   *  catalog's. An install in its place is then turned on; one the person turned off stays off. A log that no longer goes
   *  back that far reads as the person's. */
  async function turnedOffByCatalog(r: PluginRecord): Promise<boolean> {
    if (r.enabled || (await revokedReason(r)) === null) return false
    await d.audit?.flushed?.()
    const entries = await readPluginAudit([path.join(root, AUDIT_FILE), path.join(root, AUDIT_APP_FILE)], { plugin: r.id, lines: 200 })
    const last = [...entries].reverse().find((e) => e.event === 'enabled' || e.event === 'disabled')
    return last?.event === 'disabled' && last.by === 'catalog'
  }

  /** Turns off each enabled install from the catalog `c` belongs to whose version `c` revokes (spec §4.3): it is
   *  stopped, kept with its data, and recorded. A refresh does it from the fetched index, the Host's start from the one
   *  it kept (PE-D part 2a). In the queue. */
  async function turnOffRevoked(c: Parameters<typeof catalogFacts>[1]): Promise<string[]> {
    const off: string[] = []
    if (!c.catalog) return off
    for (const r of await readRegistry(root)) {
      if (!r.enabled || catalogFacts(r, c, host.version, host.platform).revoked === undefined) continue
      // Recorded at the moment it was decided, so the line comes before the stop it causes (final review minor 5)
      const at = now()
      await writeRecords((await readRegistry(root)).map((x) => (x.id === r.id ? { ...x, enabled: false } : x)))
      d.onTurnedOff?.(r.id)
      await d.runtime?.stop(r.id)
      d.audit?.record({ plugin: r.id, event: 'disabled', by: 'catalog', detail: 'revoked by the catalog', at })
      off.push(r.id)
    }
    return off
  }

  async function catalogRead(fetched: { ok: true } | { ok: false; problem: string } | null): Promise<PluginsAnswer> {
    const source = await catalogStore.source()
    const c = await catalogStore.current()
    // A fetched index that revokes a version installed from it turns that plugin off: it is not deleted (design call 6)
    const disabled = fetched?.ok === true ? await turnOffRevoked(c) : []
    const now = await readRegistry(root)
    const plugins = await Promise.all((c.catalog?.plugins ?? []).map(async (e) => {
      const rec = now.find((r) => r.id === e.id)
      const latest = latestCompatible(e, host.version, (v) => (c.catalog ? isRevoked(c.catalog, e.id, v) : null), host.platform)
      // PE-D part 2b: what the newest version asks for that the installed copy did not ask for, as an update's dialog
      // says it; a permission asked before and withheld is not new
      const asked = rec ? await readManifest(path.join(installed, rec.folder)).then((read) => (read.ok ? (read.manifest.permissions as string[]) : [])) : []
      const newPermissions = latest && rec ? latest.permissions.filter((p) => !asked.includes(p)) : []
      // PE-D part 2b: the versions an install from this catalog can go back to
      const older = rec ? olderVersions(rec, c, host.version, host.platform) : []
      // PE-E part 1: who publishes it, by name, and which of its versions the catalog revoked, for the details
      const publisherName = c.catalog?.publishers?.find((p) => p.id === e.publisher)?.name
      const revokedVersions = Object.fromEntries(
        e.versions.flatMap((v) => {
          const why = c.catalog ? isRevoked(c.catalog, e.id, v.version) : null
          return why !== null ? [[v.version, why]] : []
        })
      )
      // Final review I2: why each other version cannot be used here, a newer Astera before another platform
      const unusable = Object.fromEntries(
        e.versions.flatMap((v) =>
          Object.hasOwn(revokedVersions, v.version)
            ? []
            : satisfiesRange(host.version, v.asteraRange) !== true
              ? [[v.version, 'astera']]
              : !runsOn(v, host.platform)
                ? [[v.version, 'platform']]
                : []
        )
      )
      return {
        ...e,
        ...(publisherName !== undefined ? { publisherName } : {}),
        ...(Object.keys(revokedVersions).length > 0 ? { revokedVersions } : {}),
        ...(Object.keys(unusable).length > 0 ? { unusable } : {}),
        latest,
        installed: rec ? { version: rec.version, enabled: rec.enabled, fromCatalog: rec.source.kind === 'catalog' } : null,
        // PE-D part 2a (final review minor 15): the same rule as the plugin's row, revoked for an install from this
        // catalog, a softer warning for one from elsewhere
        ...(rec && catalogFacts(rec, c, host.version, host.platform).revoked !== undefined ? { installedRevoked: catalogFacts(rec, c, host.version, host.platform).revoked } : {}),
        ...(rec && catalogFacts(rec, c, host.version, host.platform).catalogRevoked !== undefined ? { installedCatalogRevoked: catalogFacts(rec, c, host.version, host.platform).catalogRevoked } : {}),
        ...(rec && latest && newPermissions.length > 0 ? { newPermissions } : {}),
        ...(older.length > 0 ? { older } : {})
      }
    }))
    // A refresh asked for answers its own outcome; a plain read also says what the Host's last check could not read
    // A refresh asked for answers its own outcome, and a good one ends what an earlier check could not read; a plain read
    // also says what the Host's last check of this catalog could not read
    if (fetched?.ok === true && checkProblem?.url === c.url) checkProblem = null
    const lastCheck = checkProblem !== null && checkProblem.url === c.url ? checkProblem.problem : undefined
    const problem = fetched ? (fetched.ok ? c.problem : fetched.problem) : (lastCheck ?? c.problem)
    return {
      status: 200,
      body: {
        // Always true now that the official catalog is the source when none is set: kept for readers of the old answer
        configured: true,
        official: c.official,
        url: c.url,
        ...(source.kind === 'own' ? { keys: source.keys.map((k) => k.id) } : {}),
        ...(c.catalog ? { sequence: c.catalog.sequence, expires: c.catalog.expires } : {}),
        ...(c.fetchedAt !== undefined ? { fetchedAt: c.fetchedAt } : {}),
        expired: c.expired === true,
        ...(problem !== undefined ? { problem } : {}),
        plugins,
        // Entries and versions only a newer Astera can use (PE-C): listed, never offered
        unavailable: c.catalog?.unavailable ?? [],
        ...(disabled.length > 0 ? { disabled } : {}),
        // PE-D part 2a: whether the Host checks the catalog by itself
        autoCheck: await readAutoCheck(root)
      }
    }
  }

  async function catalogConfigure(a: { url?: unknown; keys?: unknown; clear?: unknown; autoCheck?: unknown }): Promise<PluginsAnswer> {
    // PE-D part 2a: the Host's automatic check, on or off, alone; turned on, it checks at once
    if (a.autoCheck !== undefined) {
      if (typeof a.autoCheck !== 'boolean') throw new Refused(400, 'autoCheck must be true or false')
      if (a.url !== undefined || a.keys !== undefined || a.clear !== undefined) throw new Refused(400, 'plugins-catalog-configure takes autoCheck alone')
      const was = await readAutoCheck(root)
      await writeAutoCheck(root, a.autoCheck)
      if (a.autoCheck && !was && d.watchCatalog) checkSoon()
      return { status: 200, body: { configured: true, autoCheck: a.autoCheck, changed: was !== a.autoCheck } }
    }
    // Another catalog: what a check could not read of the one before is not this one's (final review I1)
    checkProblem = null
    if (a.clear === true) {
      // Back to the official catalog, whose floor clearing never drops (PE-C)
      const { changed } = await catalogStore.clearSource()
      return { status: 200, body: { configured: true, official: true, url: (await catalogStore.source()).url, changed } }
    }
    const problem = catalogSourceProblem({ url: a.url, keys: a.keys })
    if (problem !== null) throw new Refused(400, problem)
    try {
      await catalogStore.setSource({ url: a.url as string, keys: a.keys as CatalogKey[] })
    } catch (e) {
      if (e instanceof SourceRefused) throw new Refused(400, e.message)
      throw e
    }
    return { status: 200, body: { configured: true, url: a.url, keys: (a.keys as CatalogKey[]).map((k) => k.id), changed: true } }
  }

  /** The catalog entry and exact version an install names, from the last verified index that has not expired. */
  async function catalogPick(cmd: string, a: { id?: unknown; version?: unknown; older?: unknown }): Promise<{ entry: CatalogEntry; version: CatalogVersion }> {
    const c = await catalogStore.current()
    if (!c.catalog) throw new Refused(409, `the catalog has no verified index yet${c.problem ? ` (${c.problem})` : ''}; refresh it`)
    if (c.expired) throw new Refused(409, 'the catalog index expired; refresh it before installing')
    if (typeof a.id !== 'string' || a.id === '') throw new Refused(400, `${cmd} needs --id`)
    // PE-D part 2b: going back (`plugins rollback`), for an install from the catalog that is set: the version named, which
    // must be older, or the newest older one; then the checks every version gets below
    if (a.older === true) {
      const rec = (await readRegistry(root)).find((r) => r.id === a.id)
      if (!rec) throw new Refused(404, `no plugin ${a.id} is installed`)
      const entryOf = c.catalog.plugins.find((e) => e.id === a.id)
      if (!fromCatalog(rec.source, c.url, entryOf?.publisher))
        throw new Refused(
          409,
          `${rec.id} came from ${describeSource(rec.source)}, not the catalog that is set: go back by installing the older version from there (astera plugins install --npm <name>@<version>, --path <folder> or --file <package.tgz>)`
        )
      if (a.version === undefined) {
        const newest = olderVersions(rec, c, host.version, host.platform)[0]
        if (newest === undefined) throw new Refused(404, `the catalog has no older version of ${rec.id} this Astera runs that is not revoked`)
        a = { id: a.id, version: newest }
      } else if (typeof a.version !== 'string' || compareVersions(a.version, rec.version) >= 0)
        throw new Refused(400, `${String(a.version)} is not older than the installed ${rec.version}`)
    }
    // An entry or exact version only a newer Astera can use is refused by name, not as missing (PE-C)
    const unusable = c.catalog.unavailable.find((u) => u.id === a.id && (u.version === undefined || u.version === a.version))
    if (unusable) throw new Refused(409, `${unusable.id}${unusable.version !== undefined ? ` ${unusable.version}` : ''} ${unusable.reason}`)
    const entry = c.catalog.plugins.find((e) => e.id === a.id)
    if (!entry) throw new Refused(404, `the catalog lists no plugin ${a.id}`)
    const catalog = c.catalog
    const revoked = (v: string): string | null => isRevoked(catalog, entry.id, v)
    const version = a.version === undefined ? latestCompatible(entry, host.version, revoked, host.platform) : entry.versions.find((v) => v.version === a.version)
    if (!version) throw new Refused(404, a.version === undefined ? `the catalog has no version of ${entry.id} this Astera runs` : `the catalog lists no version ${String(a.version)} of ${entry.id}`)
    const why = revoked(version.version)
    if (why !== null) throw new Refused(409, `${entry.id} ${version.version} was revoked by the catalog (${why})`)
    // An exact version this Astera does not run is refused, not installed to sit idle (Phase 4 gate)
    if (satisfiesRange(host.version, version.asteraRange) !== true)
      throw new Refused(409, `${entry.id} ${version.version} runs on Astera ${version.asteraRange}, and this is ${host.version}`)
    // PE-E part 1: nor one for another platform
    if (!runsOn(version, host.platform))
      throw new Refused(409, `${entry.id} ${version.version} runs on ${(version.platforms ?? []).map((p) => `${p.os}/${p.arch}`).join(', ')}, not ${host.platform.os}/${host.platform.arch}`)
    return { entry, version }
  }

  /** The artifact downloaded and checked against the index, refusals said as the install's. */
  async function catalogFile(entry: CatalogEntry, version: CatalogVersion, t?: ProgressTracker): Promise<string> {
    t?.stage('downloading', { total: version.sizeBytes })
    try {
      return await catalogStore.download(version, t ? { signal: t.signal, onBytes: (got) => t.bytes(got) } : {})
    } catch (e) {
      // A person's cancel is said as such, not as a download that failed (PE-E part 1)
      if (e instanceof OperationCancelled) throw e
      throw new DownloadFailed(400, `${entry.id} ${version.version} from the catalog: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The package's manifest is the entry's: id, version and trust, asking for no more than it lists. */
  async function catalogMatch(folder: string, entry: CatalogEntry, version: CatalogVersion): Promise<void> {
    const read = await readManifest(folder)
    if (!read.ok) throw new Refused(400, `${entry.id} ${version.version} from the catalog: ${read.error.split(folder).join('the package')}`)
    const mismatch = entryMismatch(read.manifest, entry, version)
    if (mismatch !== null) throw new Refused(400, `${entry.id} ${version.version} from the catalog: ${mismatch}`)
    // The package's own range and capabilities too: one this Astera will not run is refused, not installed idle (m15)
    const wontRun = incompatibility(read.manifest, host)
    if (wontRun !== null) throw new Refused(409, `${entry.id} ${version.version} from the catalog will not run here: ${wontRun}`)
  }

  /** A catalog install's source as its record keeps it: the artifact, and the index and publisher it came from (PE-D
   *  part 1, source pinning). */
  async function catalogSourceOf(entry: CatalogEntry, version: CatalogVersion, sha256: string): Promise<PluginRecord['source']> {
    return { kind: 'catalog', id: entry.id, version: version.version, sha256, url: version.artifactUrl, index: (await catalogStore.source()).url, publisher: entry.publisher }
  }

  async function catalogInspect(a: { id?: unknown; version?: unknown; older?: unknown }): Promise<PluginsAnswer> {
    const { entry, version } = await catalogPick('plugins-catalog-inspect', a)
    const file = await catalogFile(entry, version)
    // PE-J final review I2: the deprecation the approval names, with the replacement's name when the index lists it
    const named = entry.deprecated?.replacement !== undefined ? (await catalogStore.current()).catalog?.plugins.find((e) => e.id === entry.deprecated?.replacement)?.name : undefined
    const deprecated = entry.deprecated ? { deprecated: { ...entry.deprecated, ...(named !== undefined ? { replacementName: named } : {}) } } : {}
    return fromFile(file, async (folder, sha256) => {
      await catalogMatch(folder, entry, version)
      const shown = await inspection(folder, `${entry.id} ${version.version} from the catalog`, await catalogSourceOf(entry, version, sha256))
      return {
        status: 200,
        body: {
          ...shown,
          catalog: {
            version: version.version,
            sha256,
            artifactUrl: version.artifactUrl,
            publisher: entry.publisher,
            ...(entry.license !== undefined ? { license: entry.license } : {}),
            ...(entry.sourceUrl !== undefined ? { sourceUrl: entry.sourceUrl } : {}),
            ...(version.releaseNotes !== undefined ? { releaseNotes: version.releaseNotes } : {}),
            ...deprecated
          }
        }
      }
    })
  }

  async function catalogInstall(a: { id?: unknown; version?: unknown; grant?: unknown; expect?: unknown; operationId?: unknown; data?: unknown; endSessions?: unknown }): Promise<PluginsAnswer> {
    const o = { ...placeOptions(a.data), ...(a.endSessions === true ? { endSessions: true as const } : {}) }
    if (typeof a.version !== 'string') throw new Refused(400, 'plugins-catalog-install needs --version: the exact version its inspect showed')
    const { entry, version } = await catalogPick('plugins-catalog-install', a)
    const grant = a.grant
    if (!Array.isArray(grant) || !grant.every((g) => typeof g === 'string'))
      throw new Refused(400, 'plugins-catalog-install needs a grant: the permissions you approve, from those the plugin asks for')
    const want = a.expect as Record<string, unknown> | undefined
    if (typeof want !== 'object' || want === null || typeof want.name !== 'string' || typeof want.version !== 'string' || typeof want.sha256 !== 'string')
      throw new Refused(400, 'plugins-catalog-install needs expect: the { name, version, sha256, trust } its inspect showed')
    // What was shown is what the index names, byte for byte
    if (want.sha256 !== version.sha256) throw new Refused(409, `the catalog's ${entry.id} ${version.version} changed after it was shown; run the install again`)
    const expected = {
      name: want.name,
      version: want.version,
      ...(typeof want.trust === 'string' ? { trust: want.trust } : {}),
      ...(want.replaces !== undefined ? { replaces: want.replaces } : {})
    }
    await readRegistry(root)
    const op = operationIdOf(a.operationId)
    return locks.run(entry.id, 'change', op, () =>
      tracked(entry.id, 'downloading', op, (t) =>
        withCatalogPackage(
          entry,
          version,
          async (folder, got) => {
            const shownAs = `${entry.id} ${version.version} from the catalog`
            await installable(folder, shownAs, grant as string[], expected)
            return place(folder, shownAs, grant as string[], expected, await catalogSourceOf(entry, version, got), op, false, entry.id, o, t)
          },
          t
        )
      )
    ).finally(pruneDownloads)
  }

  /** The catalog's package for `version`, downloaded, its bytes the index's and its manifest the entry's, handed to `use`. */
  async function withCatalogPackage<T>(entry: CatalogEntry, version: CatalogVersion, use: (folder: string, sha256: string) => Promise<T>, t?: ProgressTracker): Promise<T> {
    const file = await catalogFile(entry, version, t)
    return fromFile(
      file,
      async (folder, got) => {
        if (got !== version.sha256) throw new Refused(409, `${entry.id} ${version.version} from the catalog changed after it was shown; run the install again`)
        await catalogMatch(folder, entry, version)
        return use(folder, got)
      },
      t
    )
  }

  async function setAutoUpdate(a: { id: unknown; on: unknown }): Promise<PluginsAnswer> {
    const want = idOf('plugins-auto-update', a.id)
    if (typeof a.on !== 'boolean') throw new Refused(400, 'plugins-auto-update needs on: true or false')
    const records = await readRegistry(root)
    const r = find(records, want)
    // Only an install from the catalog that is set: a signed index speaks for its next version (the person's decision 1)
    if (a.on && !isFromCatalog(r, await catalogStore.current()))
      throw new Refused(409, `${r.id} was not installed from the catalog that is set, so it cannot update by itself`)
    if ((r.autoUpdate === true) === a.on) return { status: 200, body: { ...(await view(r)), changed: false } }
    // PE-E part 1: any change of the switch ends a version a cancel left waiting
    const { autoUpdate: _was, autoUpdateCancelled: _cancelled, ...rest } = r
    const next: PluginRecord = a.on ? { ...rest, autoUpdate: true } : rest
    await writeRecords(records.map((x) => (x.id === r.id ? next : x)))
    return { status: 200, body: { ...(await view(next)), changed: true } }
  }

  /** Auto-update after a check that read a verified index (PE-D part 2b): each plugin that may, one after another. */
  async function autoUpdateAll(): Promise<void> {
    if (await inSafeMode()) return
    const c = await catalogStore.current()
    if (!c.catalog || c.expired) return
    for (const r of await readRegistry(root)) {
      if (r.autoUpdate !== true) continue
      await autoUpdateOne(r, c).catch((e: unknown) => d.log?.(`plugins: ${r.id} could not update by itself: ${e instanceof Error ? e.message : String(e)}`))
    }
  }

  /** The version auto-update would install for `r` now, or null: auto-update on, an install from the catalog that is set,
   *  not under a check, not in Safe Mode, on (or turned off by the catalog's revocation: then it is replaced and turned on),
   *  past the skip, and not a version a check rolled back from or one that failed since the Host started. Asked before the
   *  plugin's lock and again under it (final review I1), so a person's no given meanwhile holds. */
  async function autoTarget(r: PluginRecord, c: Parameters<typeof catalogFacts>[1]): Promise<{ entry: CatalogEntry; version: CatalogVersion } | null> {
    const entry = c.catalog?.plugins.find((e) => e.id === r.id)
    if (r.autoUpdate !== true || !entry || !isFromCatalog(r, c) || r.activation !== undefined || (await inSafeMode())) return null
    if (!r.enabled && !(await turnedOffByCatalog(r))) return null
    const f = catalogFacts(r, c, host.version, host.platform)
    const target = f.update ?? f.replacement
    if (!target) return null
    if (r.autoUpdateSkip !== undefined && compareVersions(target.version, r.autoUpdateSkip) <= 0) return null
    if (r.rolledBack?.from === target.version || autoFailed.get(r.id)?.version === target.version) return null
    // PE-E part 1: the version a person cancelled the auto-update of is not given again by itself
    if (r.autoUpdateCancelled === target.version) return null
    const version = entry.versions.find((v) => v.version === target.version)
    return version ? { entry, version } : null
  }

  /** Installs the version the index offers `r` when nothing about its access changes; otherwise says why it waits. */
  async function autoUpdateOne(r: PluginRecord, c: Parameters<typeof catalogFacts>[1]): Promise<void> {
    autoWaits.delete(r.id)
    const target = await autoTarget(r, c)
    if (!target) return
    const { entry, version } = target
    const wait = (why: AutoWait['why'], detail: string, items?: AutoItems): void =>
      void autoWaits.set(r.id, { version: version.version, why, detail, ...(items ? { items } : {}) })
    // The index first, so an update that will wait on a permission or a trust level is not downloaded. An installed copy
    // that cannot be read compares with nothing, so a person decides (final review I3)
    const before = await readManifest(path.join(installed, r.folder))
    if (!before.ok) return wait('changes', 'the installed copy cannot be read', { permissions: [], origins: [], unreadable: true })
    const asked = before.manifest.permissions as string[]
    const newPermissions = version.permissions.filter((p) => !asked.includes(p))
    const trust = before.manifest.trust !== entry.trustLevel ? { from: before.manifest.trust, to: entry.trustLevel } : undefined
    if (newPermissions.length > 0 || trust)
      return wait(
        'changes',
        [...newPermissions.map((p) => `new permission ${p}`), ...(trust ? [`trust level ${trust.from} to ${trust.to}`] : [])].join('; '),
        { permissions: newPermissions, origins: [], ...(trust ? { trust } : {}) }
      )
    // Its agents in use: the next check tries again (provider plugin SDK §8), what uses them said meanwhile
    const use = d.agentsInUse ? await d.agentsInUse(r.id) : { sessions: [], busy: [] }
    if (use.sessions.length > 0 || use.busy.length > 0) return wait('in-use', inUseWords(use))
    const op = hex()
    try {
      await locks.run(r.id, 'change', op, () =>
        tracked(r.id, 'downloading', op, (t) => withCatalogPackage(entry, version, async (folder, sha256) => {
          // Read again under the lock: a change that ran meanwhile decides, a person's no included (final review I1)
          const rec = (await readRegistry(root)).find((x) => x.id === r.id)
          if (!rec || rec.version !== r.version) return
          const again = await autoTarget(rec, await catalogStore.current())
          if (again?.version.version !== version.version) return
          const now_ = await readManifest(path.join(installed, rec.folder))
          const read = await readManifest(folder)
          if (!read.ok) throw new Refused(400, read.error)
          const publisher = rec.source.kind === 'catalog' ? rec.source.publisher : undefined
          const change = updateChange(now_.ok ? now_.manifest : null, read.manifest, { ...rec, ...(publisher !== undefined ? { publisher } : {}) }, entry.publisher)
          const why = deltaReasons(change)
          if (why.length > 0) return wait('changes', why.join('; '), itemsOf(change))
          // A required setting with no default it does not have would leave a working plugin held back
          const state = await settingsState(rec, read.manifest)
          if (state.ok && state.missing.length > 0) return wait('settings', state.missing.join(', '))
          const shownAs = `${entry.id} ${version.version} from the catalog`
          const expected = { name: read.manifest.name, version: read.manifest.version, trust: read.manifest.trust }
          await installable(folder, shownAs, change.carried, expected)
          const answer = await place(folder, shownAs, change.carried, expected, await catalogSourceOf(entry, version, sha256), op, false, entry.id, { auto: true }, t)
          if (answer.status === 200)
            d.audit?.record({
              plugin: r.id,
              event: 'updated',
              by: 'auto-update',
              version: version.version,
              detail: `was ${rec.version}; granted ${change.carried.length > 0 ? change.carried.join(', ') : 'nothing'}; operation ${op}`
            })
        }, t))
      )
    } catch (e) {
      // A person's change of the plugin running: the next check tries again
      if (e instanceof PluginBusy) return
      // Its agents came into use while it downloaded: as above
      if (e instanceof Refused && e.code === 'PLUGIN_AGENT_IN_USE') return wait('in-use', inUseWords(e.details as AgentsInUse))
      // PE-E part 1: a person cancelled it; that version waits for them, kept in the record so a restart keeps it
      if (e instanceof OperationCancelled) {
        d.log?.(`plugins: ${r.id}'s update to ${version.version} was cancelled; auto-update waits for a newer version`)
        await exclusive(async () => {
          const rec = (await readRegistry(root)).find((x) => x.id === r.id)
          if (rec && rec.version === r.version) await replaceRecord({ ...rec, autoUpdateCancelled: version.version })
        }).catch((err: unknown) => d.log?.(`plugins: the cancelled update of ${r.id} could not be noted: ${err instanceof Error ? err.message : String(err)}`))
        return
      }
      const why = e instanceof Error ? e.message : String(e)
      d.log?.(`plugins: ${r.id} could not update by itself to ${version.version}: ${why}`)
      // A download that failed is tried again at the next check; any other refusal waits until the Host restarts
      if (!(e instanceof DownloadFailed)) autoFailed.set(r.id, { version: version.version, detail: why })
    } finally {
      await pruneDownloads()
    }
  }

  /** Keeps in `.downloads` only the packages catalog installs name (final review m5). */
  async function pruneDownloads(): Promise<void> {
    const keep = (await readRegistry(root).catch(() => [] as PluginRecord[])).flatMap((r) => (r.source.kind === 'catalog' ? [r.source.sha256] : []))
    await catalogStore.prune(keep)
  }

  /** The list's answer: every plugin, and Safe Mode when it is on. */
  async function listBody(): Promise<Record<string, unknown>> {
    const records = await readRegistry(root)
    // The catalog read once, when anything is listed: its verification is not repeated per row (m3). Every install needs
    // it now, since one from elsewhere is warned of a version the catalog revokes (PE-D part 2a)
    const c = records.length > 0 ? await catalogStore.current() : null
    const plugins = await Promise.all(records.map((r) => view(r, c ? factsOf(r, c) : {})))
    // PE-D part 3: the kept data of removed plugins, beside the installed ones
    const kept = await keptDataList(d.profileDir, new Set(records.map((r) => r.folder)))
    if (!(await inSafeMode())) return { plugins, kept }
    // PE-D part 3: why, when the Host turned it on
    const why = await safeModeReason(root)
    return { plugins, kept, safeMode: true, ...(why ? { safeModeBy: why.by, safeModeAt: why.at } : {}) }
  }

  async function safeMode(a: { on?: unknown }): Promise<PluginsAnswer> {
    if (typeof a.on !== 'boolean') throw new Refused(400, 'plugins-safe-mode needs on: true or false')
    const was = await inSafeMode()
    if (was === a.on) return { status: 200, body: { safeMode: a.on, changed: false } }
    const file = path.join(root, SAFE_MODE_FILE)
    if (a.on) {
      await fs.mkdir(root, { recursive: true })
      await fs.writeFile(file, '')
      for (const r of await readRegistry(root)) if (d.runtime?.status(r.id)?.status === 'running' || d.runtime?.status(r.id)?.status === 'starting') await d.runtime.stop(r.id)
    } else {
      await fs.rm(file, { force: true })
      // PE-D part 3: the crash loop's reason went with the file; the starts it counted go too
      await clearStarts(root)
      for (const r of await readRegistry(root)) await startIfRunnable(r)
    }
    d.onListChanged?.()
    return { status: 200, body: { safeMode: a.on, changed: true } }
  }

  return {
    safeMode: (a) => serial(() => safeMode(a)),
    grants: (id) => serial(() => grants(id)),
    grantOrigin: (a) => byId(a.id, () => grantOrigin(a)),
    revoke: (a) => byId(a.id, () => revoke(a)),
    autoUpdate: (a) => byId(a.id, () => setAutoUpdate(a)),
    // The network work (a refresh's fetch, a package's download) runs beside the queue, so the plugin list the app and
    // the panels read every few seconds does not wait on it; what reads or changes the registry runs in the queue
    // (final review m4)
    catalog: async (a) => {
      const fetched = a.refresh === true ? await catalogStore.refresh() : null
      return serial(() => catalogRead(fetched))
    },
    catalogConfigure: (a) => serial(() => catalogConfigure(a)),
    catalogInspect: (a) => besideQueue(() => catalogPrefetch('plugins-catalog-inspect', a)).then((pre) => ('status' in pre ? pre : serial(() => catalogInspect(a)))),
    // PE-D part 1: an install takes its plugin's lock and the global queue itself, for its commit only
    catalogInstall: (a) => besideQueue(() => catalogPrefetch('plugins-catalog-install', a)).then((pre) => ('status' in pre ? pre : answerOf(() => catalogInstall(a)))),
    // An inspect only reads: its npm fetch or package read waits on no other plugin, and holds none up
    inspect: (p) => answerOf(() => inspect(p)),
    install: (a) => answerOf(() => install(a)),
    list: () => serial(async () => ({ status: 200, body: await listBody() })),
    listNow: async () => {
      try {
        return { status: 200, body: await listBody() }
      } catch (e) {
        return refused(500, e instanceof Error ? e.message : String(e))
      }
    },
    get: (id) =>
      serial(async () => {
        const want = idOf('plugins-get', id)
        const r = find(await readRegistry(root), want)
        // The counts ride on one plugin's answer only: the list main watches would otherwise change with every call
        // PE-D part 2b: the backups of its data, newest first, on one plugin's answer only, as the counts are
        const backups = (await listBackups(d.profileDir, r.folder)).map((b) => ({ version: b.from, at: b.at }))
        // Provider plugin SDK §8: what uses its agents now, which Settings shows in the dialog that asks to remove it
        const use = d.agentsInUse ? await d.agentsInUse(r.id) : null
        const inUse = use !== null && (use.sessions.length > 0 || use.busy.length > 0) ? { agentsInUse: use } : {}
        return { status: 200, body: { ...(await view(r)), ...(d.calls ? { calls: d.calls.of(r.id) } : {}), backups, ...inUse } }
      }),
    setEnabled: (id, enabled, o) => byId(id, () => setEnabled(id, enabled, o)),
    remove: (id, o) => byId(id, () => remove(id, o)),
    holdDev: (id, socket) => byId(id, () => holdDev(id, socket)),
    devClientGone: (socket) => devClientGone(socket),
    logs: (id, lines) => serial(() => logs(id, lines)),
    audit: (id, lines) => serial(() => audit(id, lines)),
    doctor: (id) => serial(() => doctor(id)),
    settings: (id) => serial(() => settings(id)),
    configure: (id, set, unset) => byId(id, () => configure(id, set, unset)),
    stopNpm: () => npm.stopAll?.(),
    runtimeChanged,
    startAll: () =>
      serial(() =>
        // PE-D part 3: under the CLI's edit lock, so an edit made with no Host finishes before anything starts
        underEditLock(async () => {
          const kept = await catalogStore.current()
          // PE-D part 3: counted before anything starts, so a crash loop starts nothing
          await countStart(kept).catch((e: unknown) => d.log?.(`plugins: the Host's start could not be counted toward a crash loop: ${e instanceof Error ? e.message : String(e)}`))
          // PE-D part 2a: what the kept index revokes is turned off before anything starts, with no network and expired or
          // not (an expired index still knows what it revoked)
          await turnOffRevoked(kept).catch((e: unknown) => d.log?.(`plugins: a version the kept catalog revokes could not be turned off at start: ${e instanceof Error ? e.message : String(e)}`))
          // One that could not be turned off is still not started (final review minor 4)
          for (const r of await readRegistry(root)) if (catalogFacts(r, kept, host.version, host.platform).revoked === undefined) await startOrFail(r)
          // PE-D part 3 final review m14: a package a removal with no Host left behind goes now
          await pruneDownloads().catch(() => {})
          return { status: 200, body: {} }
        })
      ).then((a) => {
        // Nobody asked, so nobody would hear the refusal: the Host's log says why nothing runs (2b final review M5).
        if (a.status !== 200) d.log?.(`plugins: no plugin was started: ${(a.body as { error?: string }).error ?? a.status}`)
        // PE-D part 2a: then the catalog is checked, never before the plugins have started
        watchCatalog()
      }),
    leaving: () => {
      left = true
      return settle()
    },
    // PE-E part 1: beside the change queue, so a read or a cancel never waits behind the change it is about
    progress: () => answerOf(async () => ({ status: 200, body: { changes: progress.list() } })),
    cancel: (id) =>
      answerOf(async () => {
        const want = idOf('plugins-cancel', id)
        const r = progress.cancel(want)
        if (r === 'none') throw new Refused(404, `nothing of ${want} is being installed`)
        if (r === 'committing') throw new Refused(409, `${want} is being placed; it can no longer be cancelled`, undefined, 'committing')
        // Final review minor 2: a cancel already taken is not taken (or audited) again
        if (r === 'cancelling') throw new Refused(409, `${want} is already being cancelled`, undefined, 'cancelling')
        return { status: 200, body: { id: want, cancelled: true } }
      }),
    records: () => readRegistry(root)
  }
}
