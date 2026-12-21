/** A server file's buffer (remote workspace screens design §2.5): its text as the editor holds it (LF), what the
 *  server had at the last read or save, its own line endings, the revision a save must match, and why it is read-only
 *  when it is. Pure: App keeps the buffers by tab id and feeds each answer through here. */
import { detectEol, toLf, type Eol } from '../../../core/files/edit'
import type { ServerAnswer, ServerRead } from './serverSource'
import { parseRemoteFileTab, remoteFileTab } from '../../../core/panes/tabId'
import { baseName, serverPathOf } from './serverPath'
import type { RemoteRoot } from './workspaceRoot'

/** Why a buffer cannot be edited: a read-only pairing, a file the editor cannot show whole, one outside the project,
 *  a dropped link (Task 13), or a restored tab whose Runtime has not answered yet. */
export type ServerLock = 'pairing' | 'outside' | 'binary' | 'large' | 'offline' | 'waiting' | null
export type ServerBuffer = {
  content: string
  savedContent: string
  eol: Eol
  revision: string | null
  lock: ServerLock
  loading: boolean
  error: string | null
  changedOnServer: boolean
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

/** The buffer a read gives. */
export function bufferOfRead(read: ServerRead, permission: Permission | undefined, o: { outside?: boolean } = {}): ServerBuffer {
  const raw = read.content ?? ''
  const text = toLf(raw)
  const lock: ServerLock =
    read.binary || !read.utf8 ? 'binary' : read.truncated ? 'large' : o.outside ? 'outside' : permission === 'read-only' ? 'pairing' : null
  return { content: text, savedContent: text, eol: detectEol(raw), revision: read.revision, lock, loading: false, error: null, changedOnServer: false }
}

/** The buffers after `id`'s read answered. A tab closed meanwhile is not brought back; an offline answer leaves a tab
 *  still waiting as it is; another failure shows the Host's message. */
export function bufferAfterRead(
  buffers: Readonly<Record<string, ServerBuffer>>,
  id: string,
  a: ServerAnswer<ServerRead>,
  permission: Permission | undefined,
  o: { outside?: boolean } = {}
): Record<string, ServerBuffer> {
  const prev = buffers[id]
  if (!prev) return { ...buffers }
  if (a.ok) return { ...buffers, [id]: bufferOfRead(a.value, permission, o) }
  if (a.failure.offline && prev.lock === 'waiting') return { ...buffers }
  return { ...buffers, [id]: { ...prev, loading: false, error: a.failure.message || a.failure.code } }
}

/** Unsaved text the person could lose: a buffer that can be saved (or could once its link is back) whose text moved. */
export const isServerDirty = (b: ServerBuffer): boolean =>
  b.lock !== 'pairing' && b.lock !== 'binary' && b.lock !== 'large' && b.lock !== 'outside' && b.error === null && b.content !== b.savedContent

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
