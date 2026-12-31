// What the media viewer tab plays or shows, and the URL it loads a file through. Pure, no node:
// imports — the renderer decides which tab a link opens with mediaKindOf, and main's protocol handler
// (main/media/protocol.ts) reads the same tables, so the two can never disagree on what is media.
import { own } from './imageMime'

export type MediaKind = 'video' | 'image'

/** Extension (lowercase, no dot) → kind and MIME. An allowlist, like imageMime's table and for the
 *  same reason: the protocol serves a file under this MIME, so nothing outside the table is guessed.
 *  svg is left out on purpose — it is a document that can carry script, and this viewer has no reason
 *  to load one through a privileged scheme. */
const MEDIA: Record<string, { kind: MediaKind; mime: string }> = {
  mp4: { kind: 'video', mime: 'video/mp4' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  webm: { kind: 'video', mime: 'video/webm' },
  m4v: { kind: 'video', mime: 'video/x-m4v' },
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' },
  avif: { kind: 'image', mime: 'image/avif' },
  bmp: { kind: 'image', mime: 'image/bmp' },
  ico: { kind: 'image', mime: 'image/x-icon' }
}

/** Every extension of the table: what the viewer opens. The remote's ffprobe names a reader for each of these and for
 *  no other (host/media/probe.ts). */
export const MEDIA_EXTENSIONS: readonly string[] = Object.keys(MEDIA)

/** The extension of the last path segment, lowercase. '' for a name with no dot or a dot file
 *  (`.mp4` alone is a hidden file's name, not an mp4). Both separators count: a Windows path reaches
 *  this in the renderer, where there is no node:path to ask. */
export function mediaExtOf(p: string): string {
  const name = p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** 'video' or 'image' for a path the viewer handles, null for everything else. */
export function mediaKindOf(p: string): MediaKind | null {
  return own(MEDIA, mediaExtOf(p))?.kind ?? null
}

/** The MIME type the protocol answers with, undefined for a path that is not media. */
export function mediaMime(p: string): string | undefined {
  return own(MEDIA, mediaExtOf(p))?.mime
}

export const MEDIA_SCHEME = 'astera-media'
// The scheme is registered as standard (main/index.ts), so it needs a host; the path rides as one
// encoded segment after it. Encoding the whole path — separators and the drive colon too — keeps
// Chromium's URL normalisation from touching it: no `..` to fold, no backslash to turn around.
const PREFIX = `${MEDIA_SCHEME}://file/`

/** The URL the viewer loads `p` from. `version` (the file's mtime) goes in the query so a file
 *  regenerated under the same name is a different URL and the element reloads instead of showing the
 *  cached one; the protocol ignores the query. */
export function mediaUrl(p: string, version?: number | string): string {
  if (version === undefined) return PREFIX + encodeURIComponent(p)
  const v = typeof version === 'number' ? String(Math.trunc(version)) : version
  return `${PREFIX}${encodeURIComponent(p)}?v=${encodeURIComponent(v)}`
}

export interface MediaStat {
  mtimeMs: number
  size: number
  /** A remote file's device and file number (`files-chunk`): another file written over the name is a change even when
   *  the time and the size are the same. Absent for a file of this computer. */
  identity?: string
}

/** The URL version for a stat: mtime and size together, so a regenerated file that keeps one of the
 *  two (a coarse clock, an encoder that writes the same length) still gets a new URL. A remote file's
 *  identity goes in front. */
export function mediaVersion(st: MediaStat): string {
  const v = `${Math.trunc(st.mtimeMs)}-${st.size}`
  return st.identity === undefined ? v : `${st.identity}-${v}`
}

const sameStat = (a: MediaStat | null, b: MediaStat | null): boolean =>
  a === null || b === null ? a === b : a.mtimeMs === b.mtimeMs && a.size === b.size && a.identity === b.identity

/** The viewer's reload bookkeeping. `loaded`: what is on screen (undefined before the first answer,
 *  null when the file was found missing). `pending`: a new stat seen once and waiting for a second
 *  look (undefined when nothing is pending). `lastSeq`: the newest check whose answer was applied. */
export interface ReloadState {
  loaded: MediaStat | null | undefined
  pending: MediaStat | null | undefined
  lastSeq: number
}

/** One check's answer, applied. A generator rewriting a clip in place (ffmpeg -y truncates, then
 *  writes for seconds) shows a different, half-written stat on every check until it is done, so a
 *  change — a new stat, or the file missing — is acted on only when two checks in a row agree on it:
 *  'reload' (load the new bytes) or 'gone' (say it cannot be opened). Until then the old picture
 *  stays. The first answer is acted on at once: nothing is on screen yet. `seq` numbers the checks in
 *  the order they were started; an answer older than (or the same as) the newest applied one is
 *  dropped, because a poll, a focus and a second click run concurrently and can answer out of order. */
export function reloadStep(
  s: ReloadState,
  seq: number,
  next: MediaStat | null
): { state: ReloadState; action: 'none' | 'reload' | 'gone' } {
  if (seq <= s.lastSeq) return { state: s, action: 'none' }
  const act = (): { state: ReloadState; action: 'reload' | 'gone' } => ({
    state: { loaded: next, pending: undefined, lastSeq: seq },
    action: next === null ? 'gone' : 'reload'
  })
  if (s.loaded === undefined) return act()
  if (sameStat(s.loaded, next)) return { state: { ...s, pending: undefined, lastSeq: seq }, action: 'none' }
  if (s.pending !== undefined && sameStat(s.pending, next)) return act()
  return { state: { ...s, pending: next, lastSeq: seq }, action: 'none' }
}

/** Where to resume after a reload: the old position when the new file still runs past it, else the
 *  start. A duration of Infinity (no known end yet) covers any position; NaN (not known at all)
 *  covers none. */
export function resumeAt(prevTime: number, duration: number): number {
  if (!Number.isFinite(prevTime) || prevTime < 0 || Number.isNaN(duration)) return 0
  return prevTime < duration ? prevTime : 0
}

/** The absolute path a media URL names, or null when it is not one of ours. Never throws: the
 *  protocol handler answers a bad URL with an error status, not an exception. */
export function pathOfMediaUrl(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== `${MEDIA_SCHEME}:` || u.hostname !== 'file') return null
  const seg = u.pathname.replace(/^\//, '')
  if (seg === '') return null
  try {
    return decodeURIComponent(seg)
  } catch {
    return null
  }
}

/** A file of a remote project: the Runtime that holds it, the project there, and the path from the project's root. The
 *  three fields of a remote file tab's target (core/panes/tabId.ts RemoteFileTarget). */
export type RemoteMediaTarget = { runtimeId: string; projectId: string; path: string }

const REMOTE_PREFIX = `${MEDIA_SCHEME}://remote/`

/** The URL the viewer loads a remote file from (remote render and outputs design §7.2): the Runtime, the project and
 *  the path, each one encoded segment, so the path's own separators never meet Chromium's URL normalisation. `version`
 *  makes a changed file a new URL; `retry`, past zero, makes the same version one too, for an element that gave up
 *  while its Runtime could not be reached. Main reads the query for neither. */
export function remoteMediaUrl(t: RemoteMediaTarget, version?: string, retry?: number): string {
  return versioned(`${REMOTE_PREFIX}${encodeURIComponent(t.runtimeId)}/${encodeURIComponent(t.projectId)}/${encodeURIComponent(t.path)}`, version, retry)
}

function versioned(base: string, version?: string, retry?: number): string {
  if (version === undefined) return base
  const v = `?v=${encodeURIComponent(version)}`
  return retry !== undefined && retry > 0 ? `${base}${v}&r=${Math.trunc(retry)}` : `${base}${v}`
}

/** A Task's video or image on another computer: whose Run it is (a paired Runtime's id, or `local` for this computer's,
 *  whose Host has the links), the Task there, and the name its `tasks-media` gave. */
export type TaskMediaTarget = { runtimeId: string; taskId: string; file: string }

/** The URL the viewer loads one from (mobile outputs design §6), as remoteMediaUrl's. */
export function taskMediaUrl(t: TaskMediaTarget, version?: string, retry?: number): string {
  return versioned(`${MEDIA_SCHEME}://task/${encodeURIComponent(t.runtimeId)}/${encodeURIComponent(t.taskId)}/${encodeURIComponent(t.file)}`, version, retry)
}

/** Which of the scheme's hosts an address names: `file` for this computer's (mediaUrl), `remote` for a paired Runtime's
 *  (remoteMediaUrl), `task` for a Task's on another computer (taskMediaUrl); null for anything else. The handler picks its
 *  reader by this and nothing else. */
export function mediaHostOf(url: string): 'file' | 'remote' | 'task' | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== `${MEDIA_SCHEME}:`) return null
  return u.hostname === 'file' || u.hostname === 'remote' || u.hostname === 'task' ? u.hostname : null
}

/** The remote file a media URL names, or null when it is not a remote one of ours. Never throws. */
export function remoteOfMediaUrl(url: string): RemoteMediaTarget | null {
  const s = segmentsOf(url, 'remote')
  return s && { runtimeId: s[0], projectId: s[1], path: s[2] }
}

/** The Task's file a media URL names, or null when it is not one of ours. Never throws. */
export function taskOfMediaUrl(url: string): TaskMediaTarget | null {
  const s = segmentsOf(url, 'task')
  return s && { runtimeId: s[0], taskId: s[1], file: s[2] }
}

/** The three segments after `host`, none empty; null for an address of any other shape. */
function segmentsOf(url: string, host: 'remote' | 'task'): string[] | null {
  if (mediaHostOf(url) !== host) return null
  const segs = new URL(url).pathname.replace(/^\//, '').split('/')
  if (segs.length !== 3 || segs.some((x) => x === '')) return null
  try {
    return segs.map((x) => decodeURIComponent(x))
  } catch {
    return null
  }
}

/** What one look at a file found: its stat, null when it is not there (or may not be read), or 'unknown' when the
 *  look could not be made at all (its Runtime could not be asked). */
export type MediaLook = MediaStat | null | 'unknown'

/** reloadStep for a look that may not have been made: an unknown one changes nothing, so an outage neither removes
 *  what is on screen nor ends a change waiting for its second look. */
export function lookStep(s: ReloadState, seq: number, look: MediaLook): { state: ReloadState; action: 'none' | 'reload' | 'gone' } {
  return look === 'unknown' ? { state: s, action: 'none' } : reloadStep(s, seq, look)
}

/** A remote viewer's link to its Runtime, and whether the element now loaded has failed. */
export interface OutageState {
  down: boolean
  errored: boolean
}

/** What the viewer does when its Runtime's link goes down or comes back, its element fails, a file is `loaded`, or the
 *  file on screen is opened a second time (`reopen`) (design §7.2). An element error is shown (`broken`) only while the
 *  link is up: one during an outage is the stream giving up, kept quietly, and one shown before anything said the link
 *  was down is hidden when that is said (`broken` false on `down`: the band says it). Either way it is remembered until
 *  the next load, and the link coming back after being down asks for one `retry` of the same file: a tab that is not in
 *  front does not look at its file, so its stream can give up, and its error be shown, before anything has said the
 *  link is down. A second open of an element that gave up with the link up asks for that retry too: its file did not
 *  change, so nothing else would load it again. `look`: the link came back, and the file is looked at once; the link
 *  said to be up when it was never down (the viewer's mount, which looks itself) asks for none. */
export function outageStep(
  s: OutageState,
  ev: 'down' | 'up' | 'error' | 'loaded' | 'reopen'
): { state: OutageState; retry: boolean; broken: boolean; look: boolean } {
  const quiet = { retry: false, broken: false, look: false }
  if (ev === 'error') return { ...quiet, state: { down: s.down, errored: true }, broken: !s.down }
  if (ev === 'loaded') return { ...quiet, state: { down: s.down, errored: false } }
  if (ev === 'down') return { ...quiet, state: { down: true, errored: s.errored } }
  // During an outage the retry is the link's to ask for, when it is back
  if (ev === 'reopen') return s.down ? { ...quiet, state: s } : { ...quiet, state: { down: false, errored: false }, retry: s.errored }
  return s.down ? { state: { down: false, errored: false }, retry: s.errored, broken: false, look: true } : { ...quiet, state: s }
}
