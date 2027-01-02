// Where the media viewer gets a file from (remote render and outputs design §7.2). One viewer, two sources: a file of
// this computer, as before, and a file of a paired Runtime's project. A source says what the bar calls the file, how to
// look at it (its stat, the thing that tells a changed file from the same one) and the address the player loads it by.
// The remote look has a third answer the local one never gives: the Runtime could not be asked, which is not the same
// as the file being gone, and must not take what is on screen away.

import { mediaUrl, remoteMediaUrl, taskMediaUrl, type MediaLook, type MediaStat } from '../../../core/files/media'
import { parentDir } from '../../../core/files/paths'
import { taskMediaTab, type RemoteFileTarget, type TaskFileTarget } from '../../../core/panes/tabId'
import { mediaFactsOf, type MediaFacts } from '../../../core/remote/outputs'
import { reasonOf, remoteCall } from './remoteSessions'
import { DISCONNECTED_CODE, noteServerAnswer, noteServerCode } from './serverLinks'

export interface MediaSource {
  /** What tells one file from another: the viewer starts over when it changes. */
  key: string
  /** The file as the bar's tooltip names it: an absolute path here, a path from the project's root on a remote. */
  path: string
  /** The file's name; '' when the path has none. */
  title: string
  /** Its folder; '' for a remote file at its project's root. */
  folder: string
  /** One look at the file. Never rejects. */
  stat(): Promise<MediaLook>
  /** The address of the file at `version`. `retry`, past zero, makes the same version a new address (a remote file
   *  whose player gave up during an outage); a local file has no use for it. */
  url(version: string, retry: number): string
}

export function localMediaSource(path: string): MediaSource {
  return {
    key: path,
    path,
    title: path.split(/[\\/]/).pop() ?? '',
    folder: parentDir(path),
    stat: () =>
      (window.api.media.stat(path) as Promise<MediaStat | null>).then(
        (st) => st ?? null,
        () => null
      ),
    url: (version) => mediaUrl(path, version)
  }
}

type Answer = { status: number; body: unknown }
/** The codes that mean the Runtime could not be reached or did not answer in time, and a bare 503/504 (the rule the
 *  remote explorer reads its answers by, lib/serverSource.ts). */
// A Runtime this computer disconnected from could not be asked either (remote status design §7.8)
// This computer's own Host is a link too, to the computer a Task of its Runs was given to (main/host/hostRoute.ts)
const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT', DISCONNECTED_CODE, 'HOST_NOT_RUNNING', 'HOST_LOST', 'TIMEOUT'])

const codeOf = (r: Answer): string | undefined => {
  const code = typeof r.body === 'object' && r.body !== null ? (r.body as Record<string, unknown>).code : undefined
  return typeof code === 'string' && code !== '' ? code : undefined
}

const unreachable = (r: Answer): boolean => {
  const code = codeOf(r)
  return code !== undefined ? OFFLINE_CODES.has(code) : r.status === 503 || r.status === 504
}

/** What a zero-length `files-chunk` says of the file: its stat; null when the Runtime answered that it is not there or
 *  may not be read (or answered in no shape this app knows); 'unknown' when the Runtime could not be asked. A Host from
 *  before the time was sent gives none: its identity and size still tell one file from another. */
export function remoteLookOf(r: Answer | 'failed'): MediaLook {
  if (r === 'failed') return 'unknown'
  const b = typeof r.body === 'object' && r.body !== null ? (r.body as Record<string, unknown>) : {}
  if (r.status === 200) {
    if (typeof b.identity !== 'string' || typeof b.size !== 'number') return null
    return { identity: b.identity, size: b.size, mtimeMs: typeof b.mtimeMs === 'number' ? b.mtimeMs : 0 }
  }
  return unreachable(r) ? 'unknown' : null
}

export function remoteMediaSource(t: RemoteFileTarget, call: (runtimeId: string, cmd: string, args: Record<string, unknown>) => Promise<Answer> = remoteCall): MediaSource {
  const slash = t.path.lastIndexOf('/')
  return {
    key: `${t.runtimeId}:${t.projectId}:${t.path}`,
    path: t.path,
    title: t.path.slice(slash + 1),
    folder: slash < 0 ? '' : t.path.slice(0, slash),
    stat: async () => {
      const r = await call(t.runtimeId, 'files-chunk', { root: t.projectId, path: t.path, offset: 0, length: 0 }).catch(() => 'failed' as const)
      const look = remoteLookOf(r)
      // A look is an answer from the Runtime like any other: it says when the link drops, and when it is back. One refused
      // because this computer disconnected from the Runtime says that instead
      if (r === 'failed' || !noteServerCode(t.runtimeId, codeOf(r), reasonOf(r))) noteServerAnswer(t.runtimeId, look === 'unknown')
      return look
    },
    url: (version, retry) => remoteMediaUrl(t, version, retry)
  }
}

/** A Task's file on another computer (mobile outputs design §6), looked at and loaded by its Task. */
export function taskMediaSource(
  t: TaskFileTarget,
  call: (runtimeId: string, args: Record<string, unknown>) => Promise<Answer> = (runtimeId, args) => window.api.media.task(runtimeId, args)
): MediaSource {
  const slash = t.file.lastIndexOf('/')
  return {
    key: taskMediaTab(t),
    path: t.file,
    title: t.file.slice(slash + 1),
    folder: slash < 0 ? '' : t.file.slice(0, slash),
    stat: () => call(t.runtimeId, { id: t.taskId, file: t.file, offset: 0, length: 0 }).then(remoteLookOf, () => 'unknown' as const),
    url: (version, retry) => taskMediaUrl(t, version, retry)
  }
}

/** The facts a `media-probe` answer carries (remote render and outputs design §7.6), each only when it is of the kind
 *  the bar writes; null when the Runtime has no ffprobe, could not read the file, or is from before the command. */
export function probeFactsOf(r: Answer | 'failed'): MediaFacts | null {
  if (r === 'failed' || r.status !== 200 || typeof r.body !== 'object' || r.body === null) return null
  return mediaFactsOf(r.body)
}

/** What a remote viewer has asked its Runtime's ffprobe: of which loaded version (counted from 1), and how that went. */
export interface ProbeAsk {
  version: number
  state: 'asking' | 'answered' | 'failed'
}

/** Whether the facts are asked for now (design §7.6): of each version the viewer loads, once, only of a Runtime that
 *  has the command and while its link is up; and again after a call the link dropped. So a Runtime whose hello comes
 *  after the tab (a restored tab, a reconnect) is asked then, about the version already on screen. */
export function probeDue(asked: ProbeAsk | null, now: { version: number; canProbe: boolean; linkDown: boolean }): boolean {
  if (now.version === 0 || !now.canProbe || now.linkDown) return false
  return asked === null || asked.version !== now.version || asked.state === 'failed'
}

/** A `media-probe` call the Runtime never answered: one to make again when the link is back, where any answer of the
 *  Runtime's own (no ffprobe, a file it cannot read) is final for that version. */
export function probeDropped(r: Answer | 'failed'): boolean {
  return r === 'failed' || unreachable(r)
}
