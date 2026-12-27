/** A server project's files for the workspace's views (remote workspace screens design §2.2): the Runtime's `files-*`
 *  commands, sent through main's orchestration router (`remoteCall`) with the project's id as `root` and paths relative to
 *  it, written with `/`. A reply never throws; it reads as a value or a failure, and every one tells the link store
 *  whether the Runtime could be reached. */
import type { ChangedFile } from '../../../core/git/changedFile'
import type { GitAmendInfo, GitDiffReply, GitWriteReply } from '../../../core/git/panelTypes'
import type { ServerGitStatus } from '../../../core/remote/serverGit'
import type { TextMatch } from '../../../core/files/textMatch'
import { remoteCall } from './remoteSessions'
import { DISCONNECTED_CODE, isHostOff, noteServerAnswer, noteServerCode } from './serverLinks'
import type { RemoteRoot } from './workspaceRoot'

/** `path`: the file a refusal names (a discard too large to keep a copy of, server Git writes). */
/** `reason`: the case of a failure that is the link's (ssh's own, core/remote/linkFailures.ts). */
export type ServerFailure = { status: number; code: string; message: string; reason?: string; current?: string; path?: string; offline: boolean }
export type ServerAnswer<T> = { ok: true; value: T } | { ok: false; failure: ServerFailure }

export type ServerEntry = { name: string; kind: 'file' | 'dir' | 'link'; size?: number; mtime: string; target?: 'file' | 'dir'; outside?: true }
export type ServerRead = { content?: string; revision: string; size: number; mtime: string; binary: boolean; utf8: boolean; truncated: boolean }
export type ServerFind = { paths: string[]; indexing: boolean; unavailable?: true; refreshing?: true; truncated?: true }
export type ServerSearch = { matches: TextMatch[]; truncated: boolean; partial: boolean }
export type ServerChanges = { git: { branch: string | null; head: string | null; files: ChangedFile[]; total: number } | null; reason?: string }
export type ServerDiff = { file: ChangedFile; diff: string; truncated: boolean }
/** One picture for the markdown preview (`files-image`). */
export type ServerImage = { mime: string; size: number; base64: string }
/** One deleted entry (`files-history`), as the Host's remoteFileOps answers it: the renderer does not import node code. */
export type HistoryRow = { id: string; path: string; deletedAt: number; size: number; isDir: boolean }
export type ServerRemoved = { history: { id: string } | { skipped: 'too-large' | 'failed' } }
/** What a watch is sent: the folders and files the explorer shows, with what it last read of each (`null`: missing). */
export type WatchAsk = { watch: string; dirs: Array<{ path: string; stamp: string | null }>; files: Array<{ path: string; revision: string | null }>; wait: number }
export type WatchHeard = { dirs: string[]; files: string[]; timedOut: boolean }

export interface ServerSource {
  root: RemoteRoot
  /** `stamp` is the listing's fingerprint a watch compares (a Runtime from before server file operations sends none). */
  list(rel: string): Promise<ServerAnswer<{ entries: ServerEntry[]; truncated: boolean; stamp?: string }>>
  read(rel: string): Promise<ServerAnswer<ServerRead>>
  write(rel: string, text: string, o: { expect: string } | { create: true }): Promise<ServerAnswer<{ revision: string; size: number }>>
  find(query: string, refresh: boolean): Promise<ServerAnswer<ServerFind>>
  search(query: string): Promise<ServerAnswer<ServerSearch>>
  changes(): Promise<ServerAnswer<ServerChanges>>
  diff(fileId: string): Promise<ServerAnswer<ServerDiff>>
  image(rel: string): Promise<ServerAnswer<ServerImage>>
  mkdir(rel: string): Promise<ServerAnswer<Record<string, never>>>
  rename(rel: string, to: string): Promise<ServerAnswer<Record<string, never>>>
  rm(rel: string): Promise<ServerAnswer<ServerRemoved>>
  history(): Promise<ServerAnswer<{ entries: HistoryRow[] }>>
  restore(id: string): Promise<ServerAnswer<{ path: string }>>
  watch(a: WatchAsk): Promise<ServerAnswer<WatchHeard>>
  // Server Git writes (design Part 2): the Git view's reads and writes, paths relative to the project
  gitStatus(): Promise<ServerAnswer<{ status: ServerGitStatus }>>
  gitDiff(path: string, side: 'staged' | 'working'): Promise<ServerAnswer<GitDiffReply>>
  gitAmendInfo(): Promise<ServerAnswer<{ info: GitAmendInfo | null }>>
  gitStage(paths: string[] | 'all'): Promise<ServerAnswer<GitWriteReply>>
  gitUnstage(paths: string[] | 'all'): Promise<ServerAnswer<GitWriteReply>>
  gitDiscard(paths: string[]): Promise<ServerAnswer<GitWriteReply>>
  gitCommit(req: { message: string; amend: boolean }): Promise<ServerAnswer<GitWriteReply>>
  gitFetch(): Promise<ServerAnswer<GitWriteReply>>
  gitPull(): Promise<ServerAnswer<GitWriteReply>>
  gitPush(): Promise<ServerAnswer<GitWriteReply>>
}

/** The commands that change the server's files: a call to one that never answered may have landed, so it is said as
 *  RUNTIME_OUTCOME_UNKNOWN and never as a read the Runtime could not get. */
const MUTATIONS: ReadonlySet<string> = new Set([
  'files-write',
  'files-mkdir',
  'files-rename',
  'files-rm',
  'files-restore',
  'git-stage',
  'git-unstage',
  'git-discard',
  'git-commit',
  'git-fetch',
  'git-pull',
  'git-push'
])

type Call = (runtimeId: string, cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

/** The codes that mean the Runtime could not be reached or did not answer in time (main's link errors), and a bare
 *  503/504. A lost answer to a change (RUNTIME_OUTCOME_UNKNOWN) and an unpaired Runtime (404) are failures of their own. */
// A Runtime this computer disconnected from is not reached either (remote status design §7.8): a screen keeps what it shows
const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT', DISCONNECTED_CODE])

function failureOf(status: number, body: unknown): ServerFailure {
  const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const code = typeof b.code === 'string' ? b.code : ''
  const message = typeof b.error === 'string' ? b.error : ''
  const offline = OFFLINE_CODES.has(code) || (code === '' && (status === 503 || status === 504))
  return { status, code, message, ...(typeof b.reason === 'string' ? { reason: b.reason } : {}), ...(typeof b.current === 'string' ? { current: b.current } : {}), ...(typeof b.path === 'string' ? { path: b.path } : {}), offline }
}

/** What a screen reads from each answer (review M6): a 2xx body without it is a Runtime answering in a shape this app
 *  does not know, said as BAD_ANSWER rather than a view that breaks on a missing field. */
type Shape = (b: Record<string, unknown>) => boolean
const isString = (v: unknown): boolean => typeof v === 'string'
const SHAPES = {
  list: (b) => Array.isArray(b.entries),
  read: (b) => isString(b.revision),
  write: (b) => isString(b.revision),
  find: (b) => Array.isArray(b.paths),
  search: (b) => Array.isArray(b.matches),
  changes: (b) => 'git' in b && (b.git === null || (typeof b.git === 'object' && Array.isArray((b.git as Record<string, unknown>).files))),
  diff: (b) => isString(b.diff),
  image: (b) => isString(b.mime) && isString(b.base64),
  done: () => true,
  rm: (b) => typeof b.history === 'object' && b.history !== null,
  history: (b) => Array.isArray(b.entries),
  restore: (b) => isString(b.path),
  watch: (b) => Array.isArray(b.dirs) && Array.isArray(b.files) && typeof b.timedOut === 'boolean',
  gitStatus: (b) => typeof b.status === 'object' && b.status !== null && Array.isArray((b.status as Record<string, unknown>).entries),
  gitDiff: (b) => isString(b.diff),
  gitAmendInfo: (b) => 'info' in b,
  gitWrite: (b) => typeof b.ok === 'boolean'
} satisfies Record<string, Shape>
const BAD_ANSWER: ServerFailure = { status: 502, code: 'BAD_ANSWER', message: '', offline: false }

export function serverSource(root: RemoteRoot, call: Call = remoteCall): ServerSource {
  const ask = async <T>(cmd: string, args: Record<string, unknown>, shape: Shape): Promise<ServerAnswer<T>> => {
    let r: { status: number; body: unknown }
    try {
      r = await call(root.runtimeId, cmd, { root: root.projectId, ...args })
    } catch (err) {
      // No answer at all (the call to main failed): a read the Runtime could not get, and a write that may or may not
      // have landed, never a rejection the screens would have to catch
      noteServerAnswer(root.runtimeId, true)
      const message = err instanceof Error ? err.message : String(err)
      return MUTATIONS.has(cmd)
        ? { ok: false, failure: { status: 409, code: 'RUNTIME_OUTCOME_UNKNOWN', message, offline: false } }
        : { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message, offline: true } }
    }
    if (r.status >= 200 && r.status < 300) {
      noteServerAnswer(root.runtimeId, false)
      const b = r.body
      if (typeof b !== 'object' || b === null || !shape(b as Record<string, unknown>)) return { ok: false, failure: { ...BAD_ANSWER } }
      return { ok: true, value: b as T }
    }
    const failure = failureOf(r.status, r.body)
    // The reason an offline answer carries says whether the server's Astera is off (R3 gap 2); none keeps what was known
    const reason = (r.body as { reason?: unknown } | null)?.reason
    // The disconnect's refusal is not the Runtime failing to answer: the link store hears that first
    if (!noteServerCode(root.runtimeId, failure.code, failure.reason))
      noteServerAnswer(root.runtimeId, failure.offline, Date.now(), failure.offline && typeof reason === 'string' ? isHostOff(failure.code, reason) : undefined)
    return { ok: false, failure }
  }
  return {
    root,
    list: (rel) => ask('files-list', { path: rel }, SHAPES.list),
    read: (rel) => ask('files-read', { path: rel }, SHAPES.read),
    write: (rel, text, o) => ask('files-write', { path: rel, text, ...o }, SHAPES.write),
    find: (query, refresh) => ask('files-find', { query, refresh }, SHAPES.find),
    search: (query) => ask('files-search', { query }, SHAPES.search),
    changes: () => ask('files-changes', {}, SHAPES.changes),
    diff: (fileId) => ask('files-diff', { file: fileId }, SHAPES.diff),
    image: (rel) => ask('files-image', { path: rel }, SHAPES.image),
    mkdir: (rel) => ask('files-mkdir', { path: rel }, SHAPES.done),
    rename: (rel, to) => ask('files-rename', { path: rel, to }, SHAPES.done),
    rm: (rel) => ask('files-rm', { path: rel }, SHAPES.rm),
    history: () => ask('files-history', {}, SHAPES.history),
    restore: (id) => ask('files-restore', { id }, SHAPES.restore),
    watch: (a) => ask('files-watch', { ...a }, SHAPES.watch),
    gitStatus: () => ask('git-status', {}, SHAPES.gitStatus),
    gitDiff: (path, side) => ask('git-diff', { path, side }, SHAPES.gitDiff),
    gitAmendInfo: () => ask('git-amend-info', {}, SHAPES.gitAmendInfo),
    gitStage: (paths) => ask('git-stage', { paths }, SHAPES.gitWrite),
    gitUnstage: (paths) => ask('git-unstage', { paths }, SHAPES.gitWrite),
    gitDiscard: (paths) => ask('git-discard', { paths }, SHAPES.gitWrite),
    gitCommit: (req) => ask('git-commit', { message: req.message, amend: req.amend }, SHAPES.gitWrite),
    gitFetch: () => ask('git-fetch', {}, SHAPES.gitWrite),
    gitPull: () => ask('git-pull', {}, SHAPES.gitWrite),
    gitPush: () => ask('git-push', {}, SHAPES.gitWrite)
  }
}
