/** A server file's buffer (remote workspace screens design §2.5): its text as the editor holds it (LF), what the
 *  server had at the last read or save, its own line endings, the revision a save must match, and why it is read-only
 *  when it is. Pure: App keeps the buffers by tab id and feeds each answer through here. */
import { detectEol, toLf, type Eol } from '../../../core/files/edit'
import type { ServerAnswer, ServerFailure, ServerRead } from './serverSource'
import type { ServerLink } from './serverLinks'
import { parseRemoteFileTab, remoteFileTab } from '../../../core/panes/tabId'
import { baseName, serverPathOf } from './serverPath'
import type { RemoteRoot } from './workspaceRoot'

/** Why a buffer cannot be edited: a read-only pairing (or one not known yet), a file the editor cannot show whole, one
 *  outside the project, a dropped link, a restored tab whose Runtime has not answered yet, or a Runtime no longer
 *  paired (`gone`, review M7: its text is kept until it is paired again). */
export type ServerLock = 'pairing' | 'outside' | 'binary' | 'large' | 'offline' | 'waiting' | 'gone' | null
export type ServerBuffer = {
  content: string
  savedContent: string
  eol: Eol
  revision: string | null
  lock: ServerLock
  loading: boolean
  error: string | null
  changedOnServer: boolean
  /** While `changedOnServer`: the revision the read that marked it saw, null when the file was gone (server file
   *  operations design: the waiting watch sends it, so a change already shown is not answered again). */
  serverRevision?: string | null
  /** The text of a save whose answer was lost: found on the server later, it was saved after all, and is no change of
   *  somebody else's (remote verification, A7). */
  lostSave?: string
}
export type Permission = 'read-only' | 'full-control'

/** A tab placed before its first answer: a restored one, or one just opened. */
export const waitingBuffer = (): ServerBuffer => ({
  content: '',
  savedContent: '',
  eol: '\n',
  revision: null,
  lock: 'waiting',
  loading: true,
  error: null,
  changedOnServer: false
})

/** The buffer a read gives. A permission not known yet opens read-only until the paired list says otherwise (review
 *  M8, withPairing). */
export function bufferOfRead(read: ServerRead, permission: Permission | undefined, o: { outside?: boolean } = {}): ServerBuffer {
  const raw = read.content ?? ''
  const text = toLf(raw)
  const lock: ServerLock =
    read.binary || !read.utf8 ? 'binary' : read.truncated ? 'large' : o.outside ? 'outside' : permission !== 'full-control' ? 'pairing' : null
  return { content: text, savedContent: text, eol: detectEol(raw), revision: read.revision, lock, loading: false, error: null, changedOnServer: false }
}

/** The buffers after `id`'s read answered. A tab closed meanwhile is not brought back and an offline answer leaves a
 *  tab still waiting as it is, both the same object so nothing redraws (review M14); an offline answer to a tab never
 *  read waits for its link (T9); another failure shows the Host's message, or `describe`'s words for it. */
export function bufferAfterRead(
  buffers: Readonly<Record<string, ServerBuffer>>,
  id: string,
  a: ServerAnswer<ServerRead>,
  permission: Permission | undefined,
  o: { outside?: boolean; describe?: (f: ServerFailure) => string } = {}
): Readonly<Record<string, ServerBuffer>> {
  const prev = buffers[id]
  if (!prev) return buffers
  if (a.ok) return { ...buffers, [id]: bufferOfRead(a.value, permission, o) }
  if (a.failure.offline && prev.lock === 'waiting') return buffers
  if (a.failure.offline && prev.revision === null && prev.lock === null && prev.loading)
    return { ...buffers, [id]: { ...prev, lock: 'waiting', error: null } }
  // An offline answer to a tab that was read keeps it: the link's own lock says the rest (final review I1)
  if (a.failure.offline && prev.revision !== null) return prev.loading ? { ...buffers, [id]: { ...prev, loading: false } } : buffers
  // A refusal ends a wait: the tab says why and is not read again on every answer from its Runtime
  const error = o.describe ? o.describe(a.failure) : a.failure.message || a.failure.code
  return { ...buffers, [id]: { ...prev, lock: prev.lock === 'waiting' ? null : prev.lock, loading: false, error } }
}

/** A buffer as the paired list says its permission (review M8): only the permission's own lock moves, `null` to
 *  `pairing` for a read-only or unknown pairing and back for full control; every other lock stays, and the same buffer
 *  comes back when nothing moves. */
export function withPairing(b: ServerBuffer, permission: Permission | undefined): ServerBuffer {
  if (isFirstRead(b)) return b
  if (b.lock === null && permission !== 'full-control') return { ...b, lock: 'pairing' }
  if (b.lock === 'pairing' && permission === 'full-control') return { ...b, lock: null }
  return b
}

/** A tab whose first read is on its way: its answer sets the lock, from the permission known when it lands, so neither
 *  the link nor the paired list moves it meanwhile (final review I1: the link store tells the flow before the read that
 *  found the link down is taken). */
const isFirstRead = (b: ServerBuffer): boolean => b.revision === null && b.loading && b.lock === null

/** A buffer as the paired list says whether its Runtime is still paired (review M7): one no longer paired is `gone`, its
 *  text kept (a tab still waiting keeps waiting). Paired again, a tab with unsaved text is lifted, its text kept; any
 *  other waits for the read that follows (final review I2), read-only meanwhile, so no typing is lost to that read and
 *  a file shown in part, binary or outside gets its own lock back from it. The same buffer when nothing moves. */
export function goneFor(b: ServerBuffer, present: boolean): ServerBuffer {
  if (!present && b.lock !== 'gone' && b.lock !== 'waiting') return { ...b, lock: 'gone' }
  if (present && b.lock === 'gone')
    return b.revision !== null && b.content !== b.savedContent ? { ...b, lock: null } : { ...b, lock: 'waiting', loading: true, error: null }
  return b
}

/** Unsaved text the person could lose: a buffer whose text moved, unless it is one the editor never let them edit. A
 *  read-only pairing counts (final review m6): a Runtime paired again read-only keeps text typed before, and closing
 *  must still ask. */
export const isServerDirty = (b: ServerBuffer): boolean =>
  b.lock !== 'binary' && b.lock !== 'large' && b.lock !== 'outside' && b.error === null && b.content !== b.savedContent

/** A server file's tab: which Runtime and project it is of, the file by its relative path (`/`), and the server's own
 *  spelling of its path for the tooltip and the breadcrumb. `outside`: opened from a link that points outside the
 *  project. */
export type ServerFileTab = {
  id: string
  runtimeId: string
  runtimeName: string
  projectId: string
  projectName: string
  projectPath: string
  rel: string
  serverPath: string
  title: string
  outside: boolean
}

export function serverFileTabOf(root: RemoteRoot, rel: string, platform: string | undefined, outside: boolean): ServerFileTab {
  return {
    id: remoteFileTab({ runtimeId: root.runtimeId, projectId: root.projectId, path: rel }),
    runtimeId: root.runtimeId,
    runtimeName: root.runtimeName,
    projectId: root.projectId,
    projectName: root.projectName,
    projectPath: root.path,
    rel,
    serverPath: serverPathOf(root, rel, platform),
    title: baseName(rel),
    outside
  }
}

/** The project a tab is of, as the workspace and the sources take it. */
export const rootOfServerTab = (t: ServerFileTab): RemoteRoot => ({
  kind: 'remote',
  runtimeId: t.runtimeId,
  runtimeName: t.runtimeName,
  projectId: t.projectId,
  projectName: t.projectName,
  path: t.projectPath
})

/** A tab the layout saved (`SavedTabs.remoteFiles`), back as a tab; the project's path is the server path less the
 *  relative path and its separator, as serverPathOf built it. None for an id that is not a server file's. */
export function restoredServerTab(id: string, info: { runtimeName: string; projectName: string; serverPath: string }): ServerFileTab | null {
  const t = id.startsWith('rfile:') ? parseRemoteFileTab(id.slice('rfile:'.length)) : null
  if (!t) return null
  const projectPath = info.serverPath.length > t.path.length ? info.serverPath.slice(0, info.serverPath.length - t.path.length - 1) : info.serverPath
  return {
    id,
    runtimeId: t.runtimeId,
    runtimeName: info.runtimeName,
    projectId: t.projectId,
    projectName: info.projectName,
    projectPath,
    rel: t.path,
    serverPath: info.serverPath,
    title: baseName(t.path),
    outside: false
  }
}

/** The buffer after a write of `sent`: only a write the server answered moves what was saved and the revision; a
 *  conflict, a lost answer and a dropped link leave both as they were, so the text stays unsaved. Text typed while the
 *  write was on its way stays in `content`. */
export function afterWrite(
  b: ServerBuffer,
  sent: string,
  a: ServerAnswer<{ revision: string }>
): { buffer: ServerBuffer; outcome: 'saved' | 'conflict' | 'failed' } {
  if (a.ok) return { buffer: { ...b, savedContent: sent, revision: a.value.revision, changedOnServer: false, lostSave: undefined }, outcome: 'saved' }
  if (a.failure.code === 'RUNTIME_OUTCOME_UNKNOWN') return { buffer: { ...b, lostSave: sent }, outcome: 'failed' }
  // A file deleted on the server meanwhile is a conflict too, one with no current revision: the choice it offers
  // creates the file again (overwriteArgs)
  return { buffer: b, outcome: a.failure.code === 'REVISION_CONFLICT' || isGone(a.failure) ? 'conflict' : 'failed' }
}

/** What "overwrite" sends after a conflict: over the revision the server now has, or a new file when it has none. */
/** The Host's answer for a file that is not there (any more). */
const isGone = (f: ServerFailure): boolean => f.status === 404 && f.code === 'FILE_NOT_FOUND'

export const overwriteArgs = (f: ServerFailure): { expect: string } | { create: true } =>
  f.current !== undefined ? { expect: f.current } : { create: true }

/** Whether a save goes out: an unlocked buffer that was read (so a revision to match) with text to save, its link up. */
export const canSaveServer = (b: ServerBuffer, link: ServerLink): boolean =>
  b.lock === null && b.revision !== null && !link.down && isServerDirty(b)

/** A read of the open tab's file while the person works: the same revision changes nothing, a tab with nothing unsaved
 *  takes the server's text, and one with unsaved text keeps it and is marked (the choice comes at its save). */
export function onServerRevision(
  b: ServerBuffer,
  a: ServerAnswer<ServerRead>,
  permission?: Permission,
  o: { outside?: boolean } = {}
): { buffer: ServerBuffer; action: 'ignore' | 'reload' | 'mark' } {
  if (!a.ok) {
    // Deleted on the server: the tab says so, and its save meets the conflict choice (afterWrite)
    if (isGone(a.failure) && !(b.changedOnServer && b.serverRevision === null)) return { buffer: { ...b, changedOnServer: true, serverRevision: null }, action: 'mark' }
    return { buffer: b, action: 'ignore' }
  }
  if (a.value.revision === b.revision) {
    // Back at the text this tab read: nothing changed on the server any more, the unsaved text is only the person's
    if (b.changedOnServer && b.serverRevision !== undefined) return { buffer: { ...b, changedOnServer: false, serverRevision: undefined }, action: 'mark' }
    return { buffer: b, action: 'ignore' }
  }
  // The save whose answer was lost was made: what was typed since is all there is to save
  if (b.lostSave !== undefined && !a.value.truncated && a.value.content !== undefined && toLf(a.value.content) === b.lostSave)
    return { buffer: { ...b, savedContent: b.lostSave, revision: a.value.revision, changedOnServer: false, serverRevision: undefined, lostSave: undefined }, action: 'mark' }
  if (b.content === b.savedContent) {
    // The new read's lock: a file now binary, not UTF-8 or past 1 MiB is read-only, as one opened so would be; the
    // link's own lock is the link's to lift
    const read = bufferOfRead(a.value, permission, o)
    const lock = b.lock === 'offline' ? b.lock : read.lock
    return {
      buffer: { ...b, content: read.content, savedContent: read.content, eol: read.eol, revision: read.revision, lock, changedOnServer: false, serverRevision: undefined, lostSave: undefined },
      action: 'reload'
    }
  }
  if (b.changedOnServer && b.serverRevision === a.value.revision) return { buffer: b, action: 'ignore' }
  return { buffer: { ...b, changedOnServer: true, serverRevision: a.value.revision }, action: 'mark' }
}

/** Whether a read says that the tab's lost save was not made: the text the tab was read with is still there, somebody
 *  else's is, or the file is gone. A changed file shown in part does not say. */
export const lostSaveMissing = (b: ServerBuffer, a: ServerAnswer<ServerRead>): boolean =>
  b.lostSave !== undefined &&
  (a.ok
    ? a.value.revision === b.revision || (!a.value.truncated && a.value.content !== undefined && toLf(a.value.content) !== b.lostSave)
    : isGone(a.failure))

/** A buffer as its Runtime's link moves: down locks one with no lock as `offline`, its text kept and nothing saved by
 *  itself; up lifts `offline` and no other lock. The same buffer when nothing changes. */
export function lockedForLink(b: ServerBuffer, down: boolean): ServerBuffer {
  if (isFirstRead(b)) return b
  if (down && b.lock === null) return { ...b, lock: 'offline' }
  if (!down && b.lock === 'offline') return { ...b, lock: null }
  return b
}
