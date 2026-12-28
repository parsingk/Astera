import { watch as fsWatch, existsSync } from 'node:fs'
import { dirIdentity, namesAPath } from '../files/watchedDir'
import path from 'node:path'
import { comparablePath } from '../files/tree'
import chokidar from 'chokidar'
import type { Account, HistoryEntry, ProjectSummary, Provider, TranscriptPreview } from '../types'
import { metaOf } from '../providers/meta'
import { descriptorOf, makeDescriptors, type ProviderDescriptor } from '../providers/descriptor'
import type { HistoryIo, HistoryStrategy } from './strategies/types'
import {
  cwdMemo,
  jsonlFilesByMtimeDesc,
  mapWithConcurrency,
  MemoryCwdStore,
  projectSummariesOf,
  resolveProjectCwd,
  rowMemo,
  signatureOf,
  subdirs,
  type CwdStore
} from './projects'
import { ScanProgress, type ScanProgressEvent } from './scanProgress'
import { PREVIEW_TURNS, lastTurns } from './parser'
import { agentEntryOf, agentProjectsOf, type AgentHistorySource, type WatchedFolder } from '../agentHistory/sources'
import type { AgentConversation } from '../agentHistory/types'

// Paths compare through comparablePath (core/files/tree.ts): case folded on win32 and darwin, exact on linux.

/** The renderer is notified this long after the last file event. A transcript is appended to
 *  continuously while a session runs, so coalescing is what keeps the sidebar from rebuilding the
 *  whole project list on every write. */
const UPDATE_DEBOUNCE_MS = 150
/** ...but a debounce that only ever resets never fires at all while a session keeps writing.
 *  chokidar's awaitWriteFinish used to hide that by staying silent mid-write; a native watcher emits
 *  per append, so the ceiling has to be stated. */
const UPDATE_MAX_WAIT_MS = 1000
/** A running agent writes its store about once a second, and every re-read is a copy of the whole store, so a source's
 *  watch drops its list at most once per this long. The last change of a burst is dropped at the end of the span, so
 *  the final state still lands; until then the list read last keeps being served. */
const AGENT_SOURCE_REREAD_MS = 5000
/** How often the folders of an agent that is not installed yet are looked for again. Slow on purpose: it runs for as long
 *  as any such folder is missing, and refresh() looks at once. */
const AGENT_DIR_CHECK_MS = 30_000

/** An agent source's read: its conversations, and whether the read failed (then there are none to show, and none known). */
interface AgentRead {
  list: AgentConversation[]
  failed: boolean
}

/** Either watcher kind behind the one thing this file does with them. */
interface WatchHandle {
  close(): void | Promise<void>
}

/** Group resume forks (same rootUuid) — keep only the newest one per conversation. A null rootUuid
 *  is excluded from grouping */
function groupForks(entries: HistoryEntry[]): HistoryEntry[] {
  const latestByRoot = new Map<string, HistoryEntry>()
  const ungrouped: HistoryEntry[] = []
  for (const e of entries) {
    if (e.rootUuid === null) {
      ungrouped.push(e)
      continue
    }
    const key = `${e.accountId}:${e.rootUuid}`
    const existing = latestByRoot.get(key)
    if (!existing || e.updatedAt > existing.updatedAt) latestByRoot.set(key, e)
  }
  return [...ungrouped, ...latestByRoot.values()]
}

/** Every account rolling has passed through is left with a transcript copy of the same sessionId —
 *  the unified view exposes only the newest file (an older copy is a subset of the newest relayed
 *  one, so no information is lost). */
function dedupeBySessionId(entries: HistoryEntry[]): HistoryEntry[] {
  const best = new Map<string, HistoryEntry>()
  for (const e of entries) {
    const cur = best.get(e.sessionId)
    if (!cur || e.updatedAt > cur.updatedAt) best.set(e.sessionId, e)
  }
  return [...best.values()]
}

const byUpdatedDesc = (x: { updatedAt: string }, y: { updatedAt: string }): number =>
  x.updatedAt < y.updatedAt ? 1 : x.updatedAt > y.updatedAt ? -1 : 0

/**
 * History index (lazy).
 *
 * It does not scan every transcript at startup. The project list is built cheaply from directory
 * enumeration + file mtime + the newest file's meta (its real cwd) alone (projectsPage), and the
 * session list parses only that one project when the project is expanded (page). The file watcher is
 * turned on in the background with startBackground() once the window is up, which gives live updates.
 */
export class HistoryIndex {
  // Parse cache for project (slug) directories: dirKey → { entries before grouping, file mtime signature }
  private dirCache = new Map<string, { entries: HistoryEntry[]; sig: string }>()
  /** Each folder's transcripts as last built, by name with the mtime and size they were built at (second pass C2-2): a
   *  folder read again after one transcript grew builds that one, not every file in it. Replaced whole per read, so a
   *  removed file goes with it. */
  private fileCache = new Map<string, Map<string, { mtimeMs: number; size: number; entry: HistoryEntry | null }>>()
  // projectPath(cwd) → slug directory (projectsPage fills it so page does not re-resolve directories)
  private dirByProject = new Map<string, string>()
  // The inverse: dirKey → projectPath. A changed directory has to be able to say which row it used to
  // represent, or a directory whose cwd moved would leave its old row behind forever.
  private projectByDir = new Map<string, string>()
  // entryId → entry (for preview lookups; page/preview fill it)
  private entryById = new Map<string, HistoryEntry>()
  // Per-account project rows. The unit of invalidation is one account (or one directory inside it, see
  // flushPendingDirs) rather than the whole list — one changed transcript used to discard every row,
  // and a running session changes one about once a second.
  private projectsByAccount = new Map<string, ProjectSummary[]>()
  // Directories whose row needs recomputing before the next notification: dirKey → what to recompute
  private pendingDirs = new Map<string, { account: Account; dir: string }>()
  // Cache of the project summary list (all accounts, sorted). Rebuilt from projectsByAccount, so
  // dropping it costs a concat and a sort, not a disk pass
  private projectsCache: ProjectSummary[] | null = null
  // Bumped by every invalidate, so a build that started before it does not write its stale result back
  private generation = 0
  // One handle per scan root (native), or one chokidar watcher per root on the fallback path
  private watchers: WatchHandle[] = []
  private updateTimer: ReturnType<typeof setTimeout> | null = null
  private updateDeadline = 0
  private reloading: Promise<void> = Promise.resolve()
  onUpdated?: () => void
  /** "Scanning Codex history… N/M": the rollout heads the index does not know yet, while they are
   *  being read (scanProgress.ts). Only codex has such a scan — claude's folder is its project. */
  onScanProgress?: (e: ScanProgressEvent) => void
  private readonly scan = new ScanProgress((e) => this.onScanProgress?.(e))
  // The rollout index (sessionCwdCache.ts). Survives invalidate(): it is keyed on (mtimeMs, size), so
  // a changed file misses on its own. Absent a persisted one (tests, a caller without userData), it
  // lives in memory for the life of this object.
  private readonly store: CwdStore
  // Each agent source's list as last read, and whether that read failed (a failed read is cached with no rows, so it is
  // told once). Dropped by invalidate() and by the source's own watch.
  private agentLists = new Map<string, AgentRead>()
  // Bumped by a source's watch, so a read that started before the change does not cache its pre-change list.
  // Per source, so a busy agent store leaves a Claude/Codex build alone.
  private agentVersions = new Map<string, number>()
  // The read of each source in progress, shared by every caller that asks meanwhile: after an update the project list
  // and each expanded project's sessions are asked for at once. Dropped with the list, so a caller after a change
  // never waits on a read that began before it.
  private agentReads = new Map<string, Promise<AgentRead>>()
  // Per source: when its watch last dropped the list, and the trailing drop a burst of changes is waiting on.
  private agentThrottles = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> | null }>()
  // The agent folders that were not there when their watch was tried: key → what to watch. Looked for again by refresh()
  // and by agentDirTimer, until each is watched.
  private missingAgentDirs = new Map<string, { source: AgentHistorySource; folder: WatchedFolder }>()
  private agentDirTimer: ReturnType<typeof setInterval> | null = null
  private agentStamp(): number {
    let n = 0
    for (const v of this.agentVersions.values()) n += v
    return n
  }

  constructor(
    private getAccounts: () => Account[],
    private descriptors: Record<Provider, ProviderDescriptor> = makeDescriptors(process.platform),
    cwdCache?: CwdStore,
    /** `watch`: a test seam, node's fs.watch when left out. `log`: where a closed watch is told. */
    private watchDeps: { watch?: typeof fsWatch; log?: (m: string) => void; exists?: (dir: string) => boolean } = {},
    /** Agents whose conversations are rows beside the accounts' (never accounts themselves, never deleted). A function is
     *  asked at the first use and after each reload(): an Antigravity account added or removed changes the list. */
    private sourcesOf: AgentHistorySource[] | (() => AgentHistorySource[]) = []
  ) {
    this.store = cwdCache ?? new MemoryCwdStore()
  }

  private sources: AgentHistorySource[] | null = null
  private get agentSources(): AgentHistorySource[] {
    return (this.sources ??= typeof this.sourcesOf === 'function' ? this.sourcesOf() : this.sourcesOf)
  }

  // The narrow interface handed to a strategy — ownership of the cache and file traversal stays here
  private readonly io: HistoryIo = {
    parseDir: (account, dir) => this.parseDir(account, dir),
    jsonlByMtimeDesc: (dir, status) => jsonlFilesByMtimeDesc(dir, status),
    subdirs: (dir, status) => subdirs(dir, status),
    resolveProjectCwd: (dir, files) => resolveProjectCwd(dir, files),
    // The persisted memo, when there is one (see projects.ts's cwdMemo and sessionCwdCache.ts)
    cwdMemo: (files, parse, scope) =>
      cwdMemo(files, parse, this.store, { scope, progress: (misses) => this.scan.begin(misses) }),
    rowMemo: (files, build) => rowMemo(files, build, this.store),
    // Not awaited: the store debounces and serializes its own writes (sessionCwdCache.ts flush)
    flushIndex: () => void this.store.flush().catch(() => undefined),
    samePath: (a, b) => comparablePath(a) === comparablePath(b),
    pathKey: (p) => comparablePath(p),
    cacheDirForProject: (accountId, projectPath, dir) => {
      this.dirByProject.set(accountId + '\0' + comparablePath(projectPath), dir)
      this.projectByDir.set(accountId + '\0' + comparablePath(dir), projectPath)
    }
  }

  /** The account a path under a scan root belongs to. */
  private ownerOf(filePath: string): Account | undefined {
    return this.getAccounts().find((a) => filePath.startsWith(this.scanRoot(a)))
  }

  private strategyFor(account: { provider?: Provider }): HistoryStrategy {
    return descriptorOf(this.descriptors, account).history
  }

  /** Turns on the file watcher (no scan). Cheap on the native path — a handle per scan root — but
   *  still called in the background after the window and IPC are ready, because the chokidar fallback
   *  is not. */
  async startBackground(): Promise<void> {
    await this.startWatcher()
  }

  async stop(): Promise<void> {
    await this.closeWatchers()
    if (this.updateTimer) clearTimeout(this.updateTimer)
    this.updateTimer = null
  }

  /** On adding/removing an account — clears the caches and rebuilds the watcher. Serialized even
   *  when calls overlap. */
  reload(): Promise<void> {
    this.reloading = this.reloading.then(() => this.doReload())
    return this.reloading
  }

  private async doReload(): Promise<void> {
    await this.closeWatchers()
    this.sources = null
    this.invalidate()
    await this.startWatcher()
    this.emitUpdated()
  }

  /** Manual refresh — clears the caches so the next lookup reads the disk again (the fallback for a
   *  watcher failure) */
  async refresh(): Promise<void> {
    this.invalidate()
    this.retryMissingAgentDirs(false) // an agent installed since the last look is watched from now on
    this.emitUpdated()
  }

  private invalidate(): void {
    this.generation++
    this.dirCache.clear()
    this.fileCache.clear()
    this.dirByProject.clear()
    this.projectByDir.clear()
    this.entryById.clear()
    this.projectsByAccount.clear()
    this.agentLists.clear()
    this.agentReads.clear()
    this.pendingDirs.clear() // the whole list is being reread, so a per-directory patch is moot
    this.projectsCache = null
  }

  /** An account's scan root — claude=projects/, codex=sessions/ (shared by the watcher and cache keys) */
  private scanRoot(account: Account): string {
    return this.strategyFor(account).scanRoot(account)
  }

  /** Per-project summary list — built cheaply from directory enumeration + mtime + the newest file's
   *  meta (cwd) alone (sessions are not parsed). */
  async projectsPage(req?: {
    accountId?: string
    offset?: number
    limit?: number
    hiddenPaths?: string[]
  }): Promise<{
    projects: ProjectSummary[]
    total: number
  }> {
    const all = await this.buildProjects()
    const byAccount = req?.accountId ? all.filter((p) => p.accountId === req.accountId) : all
    // Hidden projects drop out here rather than in the renderer: total comes from this list, and a
    // renderer-side filter would leave it counting hidden rows, so the infinite-scroll sentinel would
    // never resolve. comparablePath() is the one comparison rule (separators on win32, case on win32 and darwin).
    const hidden = new Set((req?.hiddenPaths ?? []).map((p) => comparablePath(p)))
    const filtered = hidden.size ? byAccount.filter((p) => !hidden.has(comparablePath(p.projectPath))) : byAccount
    // The same folder used by several accounts produces one entry per account, so merge by
    // normalized path (the newest one represents them) — in the unified view a project is one row
    // per folder. With an accountId filter it is a single account, so this is effectively a no-op
    const deduped = this.dedupeByProjectPath(filtered)
    const offset = req?.offset ?? 0
    const limit = req?.limit ?? 50
    return { projects: deduped.slice(offset, offset + limit), total: deduped.length }
  }

  /** For the file explorer guard — the project path list across all accounts. Reuses projectsCache
   *  and builds it if it has not been built. The basis list for allowing a project that shows up in
   *  the history to be browsed even when it has no sessions. */
  async knownProjectPaths(): Promise<string[]> {
    return (await this.buildProjects()).map((p) => p.projectPath)
  }

  /** The account part of the project list, without the folders only an agent store records. What the Host's run-create
   *  resolver sees too (host/projectRoots.ts); knownProjectPaths() stays the file guard's list. */
  async accountProjectPaths(): Promise<string[]> {
    return (await this.accountProjects(this.generation)).map((p) => p.projectPath)
  }

  /** Builds and caches the project summaries across all accounts (sorted). Reused until the watcher
   *  or refresh invalidates it. */
  private async buildProjects(): Promise<ProjectSummary[]> {
    if (this.projectsCache) return this.projectsCache
    const gen = this.generation
    const stamp = this.agentStamp()
    const projects = await this.accountProjects(gen)
    for (const source of this.agentSources) projects.push(...agentProjectsOf(source, await this.agentListOf(source)))
    projects.sort(byUpdatedDesc)
    // A build that started before an invalidate must not write its result back. At startup the first
    // projectsPage is still in flight when the ghost scan lands, and caching that ghost-less list here
    // made the history:updated re-query hand back exactly the list it was meant to replace.
    if (gen === this.generation && stamp === this.agentStamp()) this.projectsCache = projects
    return projects
  }

  /** Every account's project rows, unsorted. `gen` is the generation the caller started at: rows read before an
   *  invalidate are not written back. */
  private async accountProjects(gen: number): Promise<ProjectSummary[]> {
    const projects: ProjectSummary[] = []
    for (const account of this.getAccounts()) {
      // Only an account whose rows are actually gone is read from disk again
      const cached = this.projectsByAccount.get(account.id)
      if (cached) {
        projects.push(...cached)
        continue
      }
      const rows = await projectSummariesOf(account, this.descriptors, this.io)
      if (gen === this.generation) this.projectsByAccount.set(account.id, rows)
      projects.push(...rows)
    }
    return projects
  }

  /** A source's conversations. One that cannot be read shows none, so it never stops the others. */
  private async agentListOf(source: AgentHistorySource): Promise<AgentConversation[]> {
    return (await this.agentReadOf(source)).list
  }

  /** A source's last read: its conversations, and whether it failed. Callers that ask while a read is in progress share it. */
  private agentReadOf(source: AgentHistorySource): Promise<AgentRead> {
    const cached = this.agentLists.get(source.id)
    if (cached) return Promise.resolve(cached)
    const reading = this.agentReads.get(source.id)
    if (reading) return reading
    const read = this.readAgentList(source)
    this.agentReads.set(source.id, read)
    const done = (): void => {
      if (this.agentReads.get(source.id) === read) this.agentReads.delete(source.id)
    }
    read.then(done, done)
    return read
  }

  private async readAgentList(source: AgentHistorySource): Promise<AgentRead> {
    const gen = this.generation
    const version = this.agentVersions.get(source.id) ?? 0
    let read: AgentRead = { list: [], failed: false }
    try {
      read = { list: (await source.list()) ?? [], failed: false }
    } catch (err) {
      read = { list: [], failed: true }
      ;(this.watchDeps.log ?? ((m: string) => console.warn(m)))(`history: ${source.id} could not be read: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (gen === this.generation && version === (this.agentVersions.get(source.id) ?? 0)) this.agentLists.set(source.id, read)
    return read
  }

  /** Merge projects whose normalized path is the same (one folder used from several accounts) into
   *  one — keeping the newest updatedAt as the representative. */
  private dedupeByProjectPath(list: ProjectSummary[]): ProjectSummary[] {
    const byPath = new Map<string, ProjectSummary>()
    for (const p of list) {
      const key = comparablePath(p.projectPath)
      const cur = byPath.get(key)
      if (!cur || p.updatedAt > cur.updatedAt) byPath.set(key, p)
    }
    return [...byPath.values()].sort(byUpdatedDesc)
  }

  /** Every entry matching the filters, **before** forks and rolling copies are merged — one per file
   *  on disk. page() merges this down for display; deletionTargets() must not, because a merged-away
   *  entry is still a file that would survive the delete and reappear in the list. */
  private async rawEntries(accountId?: string, projectPath?: string): Promise<HistoryEntry[]> {
    const accounts = this.getAccounts().filter((a) => !accountId || a.id === accountId)
    const all: HistoryEntry[] = []
    for (const source of this.agentSources) {
      if (accountId && accountId !== source.id) continue
      for (const c of await this.agentListOf(source)) {
        if (projectPath && comparablePath(c.folder) !== comparablePath(projectPath)) continue
        const e = agentEntryOf(source, c)
        this.entryById.set(e.id, e)
        all.push(e)
      }
    }
    for (const account of accounts) {
      const forProject = this.strategyFor(account).entriesForProject
      if (projectPath && forProject) {
        // codex: the rollout index names the project's files, so the other projects' are not parsed
        const entries = await forProject(account, projectPath, this.io)
        // A hidden entry (a codex child thread) shares its parent's id: it must not stand in for it here.
        for (const e of entries) if (!e.hidden) this.entryById.set(e.id, e)
        all.push(...entries)
        continue
      }
      for (const dir of await this.dirsForProject(account, projectPath)) {
        const entries = await this.parseDir(account, dir)
        all.push(
          ...(projectPath ? entries.filter((e) => comparablePath(e.projectPath) === comparablePath(projectPath)) : entries)
        )
      }
    }
    return all
  }

  /** Whether an agent source still lists a conversation in this folder. Deleting a hidden project's history asks it:
   *  agent rows are never deleted, so such a folder would come back to the list if it were un-hidden. Rejects when no
   *  source that could be read lists it and one could not be read, twice: that store may hold the folder's conversations, so
   *  "none" would be false (final re-review N1). */
  async hasAgentHistory(projectPath: string): Promise<boolean> {
    const key = comparablePath(projectPath)
    const lists = (read: AgentRead): boolean => read.list.some((c) => comparablePath(c.folder) === key)
    const failed: [AgentHistorySource, AgentRead][] = []
    for (const source of this.agentSources) {
      const read = await this.agentReadOf(source)
      if (lists(read)) return true
      if (read.failed) failed.push([source, read])
    }
    // A source that could not be read is read once more before "could not tell" (review M5): a store locked for a moment
    // would otherwise be remembered as unreadable until it changed
    const unread: string[] = []
    for (const [source, read] of failed) {
      const again = await this.agentReadAgain(source, read)
      if (lists(again)) return true
      if (again.failed) unread.push(source.id)
    }
    if (unread.length > 0) throw new Error(`history: ${unread.join(', ')} could not be read`)
    return false
  }

  /** A source read afresh after `failed`: the failure is dropped from the cache (a read already under way is shared). One
   *  that reads now replaces it in the list too, so the panel, built while it could not be read, is told to ask again. */
  private async agentReadAgain(source: AgentHistorySource, failed: AgentRead): Promise<AgentRead> {
    if (this.agentLists.get(source.id) === failed) this.agentLists.delete(source.id)
    const read = await this.agentReadOf(source)
    if (!read.failed && this.agentLists.get(source.id) === read) {
      this.projectsCache = null
      this.emitUpdated()
    }
    return read
  }

  /** On expanding a project — parses only that project's (or those projects') transcripts to build
   *  the session list. */
  async page(req?: { accountId?: string; projectPath?: string; offset?: number; limit?: number }): Promise<{
    entries: HistoryEntry[]
    total: number
  }> {
    // Hidden entries are files to delete, not rows (HistoryEntry.hidden): left out before the merge, so a
    // child thread never wins its parent's session id.
    const shown = (await this.rawEntries(req?.accountId, req?.projectPath)).filter((e) => !e.hidden)
    const all = dedupeBySessionId(groupForks(shown)).sort(byUpdatedDesc)
    const offset = req?.offset ?? 0
    const limit = req?.limit ?? 50
    return { entries: all.slice(offset, offset + limit), total: all.length }
  }

  /**
   * What deleting one project's history would have to touch — every transcript file, the directories
   * holding them, and each account's scan root.
   *
   * **Only reports; deletes nothing.** The verdict on what may be removed lives in deletion.ts and
   * the removal itself in main (shell.trashItem), because this layer reaches disk through io alone.
   * scanRoots travels with the list so the caller can check each path against the boundary rather
   * than trusting these paths — a wrong path here is a file in the bin that cannot be reasoned back.
   *
   * Built from rawEntries, so forks and per-account rolling copies are all present: page() would have
   * merged them away, and each merged-away entry is a file that would outlive the delete.
   */
  async deletionTargets(projectPath: string): Promise<{
    files: string[]
    dirs: string[]
    scanRoots: string[]
  }> {
    // An agent row has no file: its store belongs to the agent, and nothing here may touch it.
    const files = [...new Set((await this.rawEntries(undefined, projectPath)).filter((e) => !e.agent).map((e) => e.filePath))]
    return {
      files,
      dirs: [...new Set(files.map((f) => path.dirname(f)))],
      scanRoots: [...new Set(this.getAccounts().map((a) => this.scanRoot(a)))]
    }
  }

  /** One row by its id, found as preview finds it (listed already, or located through its account or agent source); null
   *  for one this index does not know. The continue memo reads its row this way (release step 7, Task 5). */
  async entry(entryId: string): Promise<HistoryEntry | null> {
    return this.entryById.get(entryId) ?? (await this.locateEntry(entryId))
  }

  async preview(entryId: string): Promise<TranscriptPreview> {
    const entry = this.entryById.get(entryId) ?? (await this.locateEntry(entryId))
    if (!entry) throw new Error(`unknown history entry: ${entryId}`)
    if (entry.agent) {
      const source = this.agentSources.find((s) => s.id === entry.accountId)
      if (!source) throw new Error(`unknown history entry: ${entryId}`)
      const read = await source.preview(entry.sessionId)
      const last = lastTurns(read.messages, PREVIEW_TURNS)
      return { entryId, messages: last.messages, truncated: read.truncated || last.truncated }
    }
    const account = this.getAccounts().find((a) => a.id === entry.accountId)
    const { messages, truncated } = await this.strategyFor(account ?? {}).preview(entry.filePath)
    return { entryId, messages, truncated }
  }

  /** The most recent transcript file for (accountId, cwd) — for computing the active session's
   *  context (usageContext). */
  async latestFilePathFor(accountId: string, cwd: string): Promise<string | null> {
    const account = this.getAccounts().find((a) => a.id === accountId)
    if (!account) return null
    // Usage context is based on the statusLine payload, so it exists only for a provider that uses
    // that mechanism
    if (!metaOf(account).usesStatusLine) return null
    let best: { path: string; mtimeMs: number } | null = null
    for (const dir of await this.dirsForProject(account, cwd)) {
      for (const f of await jsonlFilesByMtimeDesc(dir)) {
        if (!best || f.mtimeMs > best.mtimeMs) best = { path: path.join(dir, f.name), mtimeMs: f.mtimeMs }
      }
    }
    return best?.path ?? null
  }

  // ---- internal helpers ------------------------------------------------

  // The file traversal (the directory listing, the cwd resolution and the cwd memo) lives in
  // projects.ts, which has no watcher, so the Host can list the same projects with Astera closed.

  /** The slug directories corresponding to projectPath. The dirByProject cache first; on a miss,
   *  found by enumeration + cwd resolution. With projectPath unspecified, every project directory of
   *  the account (when page is called with no filter). */
  private async dirsForProject(account: Account, projectPath?: string): Promise<string[]> {
    const s = this.strategyFor(account)
    if (!projectPath || !s.filtersByProject) return s.allDirs(account, this.io)
    const cached = this.dirByProject.get(account.id + '\0' + comparablePath(projectPath))
    if (cached) return [cached]
    return s.dirsMatchingProject(account, projectPath, this.io)
  }

  /** Parses every session in one slug directory (before grouping). Cached by the file mtime signature. */
  private async parseDir(account: Account, dir: string): Promise<HistoryEntry[]> {
    const files = await jsonlFilesByMtimeDesc(dir)
    const sig = signatureOf(files)
    const cacheKey = account.id + '\0' + comparablePath(dir)
    const cached = this.dirCache.get(cacheKey)
    if (cached && cached.sig === sig) return cached.entries
    // Per-file parsing (meta + a 256KB tail) in parallel up to the concurrency ceiling — sequential
    // parsing was what made the first expand slow. The input is in descending mtime order so the
    // results are too, but page() does the final sort, so the order itself does not matter.
    const before = this.fileCache.get(cacheKey)
    const now = new Map<string, { mtimeMs: number; size: number; entry: HistoryEntry | null }>()
    const built = await mapWithConcurrency(files, 24, async (f) => {
      const was = before?.get(f.name)
      const entry =
        was && was.mtimeMs === f.mtimeMs && was.size === f.size ? was.entry : await this.buildEntry(account, path.join(dir, f.name), f.mtimeMs)
      now.set(f.name, { mtimeMs: f.mtimeMs, size: f.size, entry })
      return entry
    })
    this.fileCache.set(cacheKey, now)
    const entries = built.filter((e): e is HistoryEntry => e !== null)
    for (const e of entries) this.entryById.set(e.id, e)
    this.dirCache.set(cacheKey, { entries, sig })
    return entries
  }

  /** One transcript file → HistoryEntry. Noise (helper/sidechain) is null. The per-provider body
   *  lives in the strategy. */
  private async buildEntry(account: Account, filePath: string, mtimeMs?: number): Promise<HistoryEntry | null> {
    return this.strategyFor(account).buildEntry(account, filePath, mtimeMs, this.io)
  }

  /** On an entryById miss — delegates to the strategy (strategyFor) to find the entry by sessionId.
   *  Loading the cache (entryById.set) is done here (the caller), not by the strategy. */
  private async locateEntry(entryId: string): Promise<HistoryEntry | null> {
    const source = this.agentSources.find((s) => entryId.startsWith(s.id + ':'))
    if (source) {
      const id = entryId.slice(source.id.length + 1)
      const c = (await this.agentListOf(source)).find((x) => x.id === id)
      if (!c) return null
      const entry = agentEntryOf(source, c)
      this.entryById.set(entry.id, entry)
      return entry
    }
    const idx = entryId.indexOf(':')
    if (idx < 0) return null
    const accountId = entryId.slice(0, idx)
    const sessionId = entryId.slice(idx + 1)
    const account = this.getAccounts().find((a) => a.id === accountId)
    if (!account) return null
    const entry = await this.strategyFor(account).locate(account, sessionId, this.io)
    if (entry) this.entryById.set(entry.id, entry)
    return entry
  }

  /** The transcript file for one (accountId, sessionId) pair, found the same way `locateEntry` finds it
   *  by entryId — a thin public wrapper for a caller that has the two parts separately (main/ipc.ts's
   *  chat subscriber, which learns a Claude session's threadId from a `ready` event and its accountId
   *  from `core.chat.info`) rather than the combined `accountId:sessionId` string `preview` takes. Does
   *  not touch `entryById`: this is a one-off lookup for a session that has not necessarily been listed. */
  async transcriptPathById(accountId: string, sessionId: string): Promise<string | null> {
    const account = this.getAccounts().find((a) => a.id === accountId)
    if (!account) return null
    const entry = await this.strategyFor(account).locate(account, sessionId, this.io)
    return entry?.filePath ?? null
  }

  /**
   * Registers the watch on every scan root — one native recursive handle each.
   *
   * This used to be a single chokidar watcher at depth 3, and it was the reason the first history
   * list felt slow. chokidar walks the tree and tracks every file individually: on a 3400-file
   * history that measured 5.5s and 6944 tracked entries, against 2.5ms here for the same roots. The
   * walk is fully async, but it runs on the same event loop and libuv threadpool as the first
   * `projectsPage` — which went from 197ms to 5576ms next to it. Nothing about awaiting it differently
   * helps; the fix is not doing the work.
   *
   * chokidar stays as the fallback for a platform without recursive support, where the per-directory
   * cost is unavoidable either way.
   *
   * A root that does not exist yet is skipped. chokidar did not pick up files created under a missing
   * root either (measured), so no behaviour is lost, and reload() re-registers whenever accounts change.
   */
  private async startWatcher(): Promise<void> {
    // Two accounts can share a configDir; chokidar deduped its own paths, a handle per root does not
    const roots = [...new Set(this.getAccounts().map((a) => this.scanRoot(a)))]
    const watch = this.watchDeps.watch ?? fsWatch
    const log = this.watchDeps.log ?? ((m: string) => console.warn(m))
    for (const root of roots) {
      // Read before the handle opens (watchedDir.ts): a root replaced in between reads as replaced.
      const rootId = dirIdentity(root)
      try {
        const w = watch(root, { recursive: true }, (_type, filename) => {
          // filename is relative to the root, and null when the platform cannot name the entry
          if (filename === null) return
          const name = String(filename)
          // **The root itself was removed** (a config folder deleted under the app): win32 then fires
          // events named after the root's own path without a pause, and each would drop the project
          // cache and send an update. Never an entry, so never one; a root that is no longer the one
          // opened closes its handle, and the next reload() (an account change) registers it again.
          if (namesAPath(name)) {
            if ((rootId === null || dirIdentity(root) !== rootId) && this.watchers.includes(w)) {
              log(`history: the watch on ${root} closed: the folder was removed or replaced`)
              this.watchers = this.watchers.filter((x) => x !== w)
              try {
                w.close()
              } catch {
                /* already gone */
              }
            }
            return
          }
          this.onFileEvent(path.join(root, name))
        })
        w.on('error', () => {
          /* watcher failure → fall back to the UI's manual refresh. The app keeps working */
        })
        this.watchers.push(w)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue // no history yet
        await this.startChokidarWatcher(root) // no recursive support (older linux), EMFILE, EPERM…
      }
    }
    for (const source of this.agentSources) this.watchAgentSource(source, watch, log)
  }

  /** A source's own folders: the files that change when its list does. A folder that is
   *  not there yet is kept in missingAgentDirs and looked for again (refresh(), and a slow check while any is missing). */
  private watchAgentSource(source: AgentHistorySource, watch: typeof fsWatch, log: (m: string) => void): void {
    for (const folder of source.watch()) this.watchAgentDir(source, folder, watch, log)
    this.syncAgentDirTimer()
  }

  /** True when the folder is watched now. */
  private watchAgentDir(source: AgentHistorySource, folder: WatchedFolder, watch: typeof fsWatch, log: (m: string) => void): boolean {
    const { dir, names, recursive } = folder
    const key = source.id + '\0' + dir
    const id = dirIdentity(dir)
    try {
      const w = watch(dir, recursive ? { recursive } : {}, (_type, filename) => {
        // The folder itself went (watchedDir.ts): closed, or it would be told without a pause, and looked for again
        if (filename !== null && namesAPath(String(filename))) {
          if ((id === null || dirIdentity(dir) !== id) && this.watchers.includes(w)) {
            log(`history: the watch on ${dir} closed: the folder was removed or replaced`)
            this.watchers = this.watchers.filter((x) => x !== w)
            try {
              w.close()
            } catch {
              /* already gone */
            }
            this.missingAgentDirs.set(key, { source, folder })
            this.syncAgentDirTimer()
            this.agentStoreChanged(source)
          }
          return
        }
        // A platform that cannot name the file might have changed any of them
        if (filename !== null && !names.test(String(filename))) return
        this.agentStoreChanged(source)
      })
      w.on('error', () => {
        /* the manual refresh is the fallback */
      })
      this.watchers.push(w)
      this.missingAgentDirs.delete(key)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') this.missingAgentDirs.set(key, { source, folder })
      else {
        // A folder that is there but cannot be watched (EPERM, EMFILE) is not looked for again every check: logged once,
        // and the manual refresh stays the fallback
        this.missingAgentDirs.delete(key)
        log(`history: could not watch ${dir}: ${(err as Error).message}`)
      }
      return false
    }
  }

  /** Watches the missing folders that are there now. `notify`: tell the source it changed (the slow check; refresh()
   *  has dropped the lists already). */
  private retryMissingAgentDirs(notify: boolean): void {
    if (this.missingAgentDirs.size === 0) return
    const watch = this.watchDeps.watch ?? fsWatch
    const log = this.watchDeps.log ?? ((m: string) => console.warn(m))
    const exists = this.watchDeps.exists ?? existsSync
    for (const { source, folder } of [...this.missingAgentDirs.values()]) {
      if (!exists(folder.dir)) continue
      if (this.watchAgentDir(source, folder, watch, log) && notify) this.agentStoreChanged(source)
    }
    this.syncAgentDirTimer()
  }

  /** The check runs only while a folder is missing, and never keeps the app alive. */
  private syncAgentDirTimer(): void {
    if (this.missingAgentDirs.size === 0) {
      if (this.agentDirTimer) clearInterval(this.agentDirTimer)
      this.agentDirTimer = null
      return
    }
    if (this.agentDirTimer) return
    this.agentDirTimer = setInterval(() => this.retryMissingAgentDirs(true), AGENT_DIR_CHECK_MS)
    this.agentDirTimer.unref?.()
  }

  /** A source's store changed: its list is dropped now when the last drop is AGENT_SOURCE_REREAD_MS old, else once at
   *  the end of that span, however many changes come meanwhile. */
  private agentStoreChanged(source: AgentHistorySource): void {
    let t = this.agentThrottles.get(source.id)
    if (!t) {
      t = { at: Number.NEGATIVE_INFINITY, timer: null }
      this.agentThrottles.set(source.id, t)
    }
    if (t.timer) return // the drop at the end of this span is already due
    const throttle = t
    // Clamped: a clock set back since the last drop would otherwise delay this one by the jump
    const wait = Math.min(AGENT_SOURCE_REREAD_MS, throttle.at + AGENT_SOURCE_REREAD_MS - Date.now())
    if (wait <= 0) {
      this.dropAgentList(source, throttle)
      return
    }
    throttle.timer = setTimeout(() => {
      throttle.timer = null
      this.dropAgentList(source, throttle)
    }, wait)
  }

  /** The version bump keeps a read that began before the change out of the cache; the next caller reads afresh. */
  private dropAgentList(source: AgentHistorySource, throttle: { at: number }): void {
    throttle.at = Date.now()
    this.agentVersions.set(source.id, (this.agentVersions.get(source.id) ?? 0) + 1)
    this.agentLists.delete(source.id)
    this.agentReads.delete(source.id)
    this.projectsCache = null
    this.emitUpdated()
  }

  /** The fallback path. Resolves once registration is done (chokidar `ready`); a failure before ready
   *  does not wait forever either. */
  private startChokidarWatcher(root: string): Promise<void> {
    const w = chokidar.watch(root, {
      ignoreInitial: true,
      // claude projects/<slug>/<file>=2, codex sessions/YYYY/MM/DD/<file>=3
      depth: 3,
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 }
    })
    const onChange = (filePath: string): void => this.onFileEvent(filePath)
    w.on('add', onChange)
    w.on('change', onChange)
    w.on('unlink', onChange)
    w.on('error', () => {
      /* watcher failure → fall back to the UI's manual refresh. The app keeps working */
    })
    this.watchers.push(w)
    return new Promise<void>((resolve) => {
      w.once('ready', () => resolve())
      w.once('error', () => resolve())
    })
  }

  /** An event under a scan root, naming either a transcript or the directory holding it.
   *
   *  **A native watcher does not always name the file.** Measured on Windows: removing one transcript
   *  reports `proj-b\s2.jsonl`, but removing its folder reports `change proj-c`, `rename
   *  proj-c\s3.jsonl` and `rename proj-c` — two of the three name the directory. Dropping those was
   *  safe here only because the file event came with them, and that is not a guarantee any platform
   *  makes: the macOS runner is where a single `rm` of one transcript went unreported for five
   *  seconds while every other platform saw it, which is the shape of a delivery that named the
   *  directory instead.
   *
   *  So an entry that is not a `.jsonl` file is taken to BE the directory. The roots are
   *  `<configDir>/projects` and `<configDir>/sessions`, which hold nothing but slug folders and
   *  transcripts, so the cost of being wrong about one is a single directory reread that finds
   *  nothing changed — projectSummaryForDir reads it through jsonlByMtimeDesc, which answers an empty
   *  list for anything it cannot read. */
  private onFileEvent(filePath: string): void {
    const dir = filePath.endsWith('.jsonl') ? path.dirname(filePath) : filePath
    const account = this.ownerOf(filePath)
    // The session cache is per directory and keyed on the file mtimes, so dropping the one directory
    // is all it needs
    this.dirCache.delete((account?.id ?? '') + '\0' + comparablePath(dir))
    // The project row is repaired in flushPendingDirs, just before the notification goes out. Doing it
    // here would mean a disk read per event, and a busy session emits one per append.
    if (account) this.pendingDirs.set(account.id + '\0' + comparablePath(dir), { account, dir })
    else this.projectsCache = null // outside every scan root: no idea what to patch, so reread it all
    this.emitUpdated()
  }

  /**
   * Repairs the project rows the pending directories affect, then lets the notification go out.
   *
   * This is what stops one changed transcript from costing a whole disk pass. A row is derived from a
   * single directory, so for a provider whose directory maps 1:1 to a project (claude) only that
   * directory is reread — a few milliseconds against a rebuild that grows with the entire history, once
   * a second for as long as a session is writing. codex offers no per-directory recompute (its folder
   * is a date, and the newest mtime for one cwd can live in another folder), so its rows are dropped
   * per account — still leaving the other accounts' rows standing.
   */
  private async flushPendingDirs(): Promise<void> {
    if (this.pendingDirs.size === 0) return
    const pending = [...this.pendingDirs.values()]
    this.pendingDirs.clear()
    const gen = this.generation
    for (const { account, dir } of pending) {
      const rows = this.projectsByAccount.get(account.id)
      if (!rows) continue // nothing cached for this account: the next build reads it whole anyway
      const forDir = this.strategyFor(account).projectSummaryForDir
      if (!forDir) {
        this.projectsByAccount.delete(account.id)
        continue
      }
      const dirKey = account.id + '\0' + comparablePath(dir)
      const was = this.projectByDir.get(dirKey)
      const next = await forDir(account, dir, this.io)
      if (gen !== this.generation) return // a full invalidate cut in; its reread wins
      // The row this directory used to stand for goes first — its cwd may have moved, or the directory
      // may have stopped being a project at all
      let updated = was ? rows.filter((p) => comparablePath(p.projectPath) !== comparablePath(was)) : rows
      if (next) {
        updated = [...updated, next] // forDir already refreshed both directory maps
      } else {
        // Drop both directions, or dirsForProject would keep handing page() a directory that no
        // longer holds that project
        this.projectByDir.delete(dirKey)
        if (was) this.dirByProject.delete(account.id + '\0' + comparablePath(was))
      }
      this.projectsByAccount.set(account.id, updated)
    }
    this.projectsCache = null // a concat and a sort over the rows already in memory
  }

  private async closeWatchers(): Promise<void> {
    // The agent folders' check and trailing drops die with the watches; startWatcher() sets up what is still needed
    this.missingAgentDirs.clear()
    this.syncAgentDirTimer()
    for (const t of this.agentThrottles.values()) {
      if (t.timer) clearTimeout(t.timer)
      t.timer = null
    }
    const open = this.watchers
    this.watchers = []
    for (const w of open) {
      try {
        await w.close()
      } catch {
        /* already gone */
      }
    }
  }

  /** Coalesces a burst of file events into one notification, but never past UPDATE_MAX_WAIT_MS from
   *  the first one — a plain resetting debounce would stay silent for as long as a session keeps
   *  appending, which is exactly when the sidebar most needs to move. */
  private emitUpdated(): void {
    const now = Date.now()
    if (this.updateTimer === null) this.updateDeadline = now + UPDATE_MAX_WAIT_MS
    else clearTimeout(this.updateTimer)
    this.updateTimer = setTimeout(
      () => {
        this.updateTimer = null
        // The rows are repaired before the renderer is told to re-query, so its fetch is a cache hit
        void this.flushPendingDirs().then(() => this.onUpdated?.())
      },
      Math.max(0, Math.min(UPDATE_DEBOUNCE_MS, this.updateDeadline - now))
    )
  }
}
