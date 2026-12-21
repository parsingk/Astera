/** A server project's files for the workspace's views (remote workspace screens design §2.2): the Runtime's `files-*`
 *  commands, sent through main's orchestration router (`remoteCall`) with the project's id as `root` and paths relative to
 *  it, written with `/`. A reply never throws; it reads as a value or a failure, and every one tells the link store
 *  whether the Runtime could be reached. */
import type { ChangedFile } from '../../../core/git/changedFile'
import type { TextMatch } from '../../../core/files/textMatch'
import { remoteCall } from './remoteSessions'
import { noteServerAnswer } from './serverLinks'
import type { RemoteRoot } from './workspaceRoot'

export type ServerFailure = { status: number; code: string; message: string; current?: string; offline: boolean }
export type ServerAnswer<T> = { ok: true; value: T } | { ok: false; failure: ServerFailure }

export type ServerEntry = { name: string; kind: 'file' | 'dir' | 'link'; size?: number; mtime: string; target?: 'file' | 'dir'; outside?: true }
export type ServerRead = { content?: string; revision: string; size: number; mtime: string; binary: boolean; utf8: boolean; truncated: boolean }
export type ServerFind = { paths: string[]; indexing: boolean; unavailable?: true; refreshing?: true; truncated?: true }
export type ServerSearch = { matches: TextMatch[]; truncated: boolean; partial: boolean }
export type ServerChanges = { git: { branch: string | null; head: string | null; files: ChangedFile[]; total: number } | null; reason?: string }
export type ServerDiff = { file: ChangedFile; diff: string; truncated: boolean }

export interface ServerSource {
  root: RemoteRoot
  list(rel: string): Promise<ServerAnswer<{ entries: ServerEntry[]; truncated: boolean }>>
  read(rel: string): Promise<ServerAnswer<ServerRead>>
  write(rel: string, text: string, o: { expect: string } | { create: true }): Promise<ServerAnswer<{ revision: string; size: number }>>
  find(query: string, refresh: boolean): Promise<ServerAnswer<ServerFind>>
  search(query: string): Promise<ServerAnswer<ServerSearch>>
  changes(): Promise<ServerAnswer<ServerChanges>>
  diff(fileId: string): Promise<ServerAnswer<ServerDiff>>
}

type Call = (runtimeId: string, cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

/** The codes that mean the Runtime could not be reached or did not answer in time (main's link errors), and a bare
 *  503/504. A lost answer to a change (RUNTIME_OUTCOME_UNKNOWN) and an unpaired Runtime (404) are failures of their own. */
const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT'])

function failureOf(status: number, body: unknown): ServerFailure {
  const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const code = typeof b.code === 'string' ? b.code : ''
  const message = typeof b.error === 'string' ? b.error : ''
  const offline = OFFLINE_CODES.has(code) || (code === '' && (status === 503 || status === 504))
  return { status, code, message, ...(typeof b.current === 'string' ? { current: b.current } : {}), offline }
}

export function serverSource(root: RemoteRoot, call: Call = remoteCall): ServerSource {
  const ask = async <T>(cmd: string, args: Record<string, unknown>): Promise<ServerAnswer<T>> => {
    let r: { status: number; body: unknown }
    try {
      r = await call(root.runtimeId, cmd, { root: root.projectId, ...args })
    } catch (err) {
      // No answer at all (the call to main failed): a read the Runtime could not get, and a write that may or may not
      // have landed, never a rejection the screens would have to catch
      noteServerAnswer(root.runtimeId, true)
      const message = err instanceof Error ? err.message : String(err)
      return cmd === 'files-write'
        ? { ok: false, failure: { status: 409, code: 'RUNTIME_OUTCOME_UNKNOWN', message, offline: false } }
        : { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message, offline: true } }
    }
    if (r.status >= 200 && r.status < 300) {
      noteServerAnswer(root.runtimeId, false)
      return { ok: true, value: r.body as T }
    }
    const failure = failureOf(r.status, r.body)
    noteServerAnswer(root.runtimeId, failure.offline)
    return { ok: false, failure }
  }
  return {
    root,
    list: (rel) => ask('files-list', { path: rel }),
    read: (rel) => ask('files-read', { path: rel }),
    write: (rel, text, o) => ask('files-write', { path: rel, text, ...o }),
    find: (query, refresh) => ask('files-find', { query, refresh }),
    search: (query) => ask('files-search', { query }),
    changes: () => ask('files-changes', {}),
    diff: (fileId) => ask('files-diff', { file: fileId })
  }
}
