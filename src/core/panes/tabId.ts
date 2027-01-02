// 탭 식별자. 페인이 담는 탭은 세션·파일·기록·미리보기고, 트리는 그 구분을 몰라야 하므로(tree.ts 머리주석의
// core 규약) 트리에는 불투명한 문자열만 들어간다. 그 문자열을 만들고 해석하는 책임이 이 모듈에 있다.
// 파일 탭 id는 이 모듈이 생기기 전부터 `file:${path}` 형식이었다(FileTabs.tsx의 FileTab.id) — 새 형식을
// 도입하는 것이 아니라 흩어져 있던 형식을 한 곳으로 모으는 것이다.
// node: import 없음 — 렌더러가 import한다.
import type { ObjectRef } from '../kube/cluster/types'
import type { GitBlameTarget, GitDiffSide, GitDiffTarget } from '../git/panelTypes'
import { contributionKey } from '../plugins/manifest'

export type TabKind = 'session' | 'file' | 'record' | 'browser' | 'app' | 'media' | 'kube' | 'plugin' | 'git' | 'rfile' | 'rdiff' | 'rmedia' | 'tmedia'
export type TabRef = { kind: TabKind; id: string }

export const sessionTab = (sessionId: string): string => `session:${sessionId}`
/** A session on a paired Runtime (remote runtime design D1.4): the renderer knows it by `<runtimeId>:<sessionId>`, so
 *  its tab is `sessionTab(key)` = `session:<runtimeId>:<sessionId>`. A local session's id has no colon, so the two never
 *  meet, and a local tab id does not change. */
export const remoteSessionKey = (runtimeId: string, sessionId: string): string => `${runtimeId}:${sessionId}`
export function parseRemoteSessionKey(key: string): { runtimeId: string; sessionId: string } | null {
  const i = key.indexOf(':')
  if (i <= 0 || i === key.length - 1) return null
  return { runtimeId: key.slice(0, i), sessionId: key.slice(i + 1) }
}
export const isRemoteSessionKey = (key: string): boolean => parseRemoteSessionKey(key) !== null
export const fileTab = (path: string): string => `file:${path}`
/** How It Works's record detail. Stands in the same row as a session or a file, and the tree does
 *  not tell the three apart. */
export const recordTab = (recordId: string): string => `record:${recordId}`
/** A preview (embedded browser) tab. The id is random (crypto.randomUUID() at the call site), never
 *  the URL: the address changes as the page navigates, and the tree node must not. */
export const browserTab = (id: string): string => `browser:${id}`
/** An agent app workspace's mirror tab (agent workspace plan ruling P7). One per session, so the id is
 *  the session's: a second open finds the first. */
export const appTab = (sessionId: string): string => `app:${sessionId}`
/** The media viewer (components/MediaViewer.tsx). The id is the file's absolute path, like a file
 *  tab's, so the tab needs no record of its own: everything it draws is that path. A second open of
 *  the same file finds this one (place.ts placeMediaTab). */
export const mediaTab = (path: string): string => `media:${path}`
/** A cluster object's read-only editor tab (kube cluster view spec 4.6). The id is the whole record, like a media
 *  tab's: the object is named by where it lives, so a second open of the same object finds this tab
 *  (place.ts placeKubeTab). Each part is encoded, so an EKS context's colons and slash cannot split it. */
export const kubeTab = (ref: ObjectRef): string =>
  'kube:' + [ref.context, ref.namespace ?? '', ref.resource, ref.kind, ref.name].map(encodeURIComponent).join('/')
/** The object a kube tab's id (the part after `kube:`) names; null for anything kubeTab did not make. */
export function parseKubeTab(id: string): ObjectRef | null {
  const parts = id.split('/')
  if (parts.length !== 5) return null
  let decoded: string[]
  try {
    decoded = parts.map(decodeURIComponent)
  } catch {
    return null // a broken escape
  }
  const [context, namespace, resource, kind, name] = decoded
  if (context === '' || resource === '' || kind === '' || name === '') return null
  return { context, namespace: namespace === '' ? null : namespace, resource, kind, name }
}

/** One file's diff opened from the Git panel (git panel design §6). The id is the whole record, like a kube tab's: the
 *  work tree, the side (a commit, the index or the work tree), the path and a rename's source, each part encoded, so a
 *  second open of the same diff finds this tab (place.ts placeGitDiffTab). */
export const gitDiffTab = (t: GitDiffTarget): string =>
  'git:' +
  [t.root, typeof t.side === 'object' ? (t.side.base !== undefined ? `c:${t.side.base}..${t.side.commit}` : `c:${t.side.commit}`) : t.side, t.path, t.oldPath ?? '']
    .map(encodeURIComponent)
    .join('/')
const GIT_TAB_HASH = /^c:([0-9a-f]{4,64})$/
/** Two commits compared (design §10): the older one first, as `git diff base..commit` reads. */
const GIT_TAB_RANGE = /^c:([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})$/
/** The diff a git tab's id (the part after `git:`) names; null for anything gitDiffTab did not make. */
export function parseGitDiffTab(id: string): GitDiffTarget | null {
  const parts = id.split('/')
  if (parts.length !== 4) return null
  let decoded: string[]
  try {
    decoded = parts.map(decodeURIComponent)
  } catch {
    return null // a broken escape
  }
  const [root, sideKey, path, oldPath] = decoded
  if (root === '' || path === '') return null
  let side: GitDiffSide
  if (sideKey === 'working' || sideKey === 'staged') side = sideKey
  else {
    const m = GIT_TAB_HASH.exec(sideKey)
    const range = m ? null : GIT_TAB_RANGE.exec(sideKey)
    if (m) side = { commit: m[1] }
    else if (range) side = { commit: range[2], base: range[1] }
    else return null
  }
  return { root, side, path, ...(oldPath !== '' ? { oldPath } : {}) }
}

/** A file's blame (design §10), in a git tab beside the diffs: the side part is `b:working` or `b:<commit>` and the
 *  fourth part is empty, so parseGitDiffTab refuses it and the pane slots tell the two apart. */
export const gitBlameTab = (t: GitBlameTarget): string =>
  'git:' + [t.root, `b:${t.rev}`, t.path, ''].map(encodeURIComponent).join('/')
const GIT_BLAME_REV = /^b:(working|[0-9a-f]{4,64})$/
/** The blame a git tab's id (the part after `git:`) names; null for anything gitBlameTab did not make. */
export function parseGitBlameTab(id: string): GitBlameTarget | null {
  const parts = id.split('/')
  if (parts.length !== 4) return null
  let decoded: string[]
  try {
    decoded = parts.map(decodeURIComponent)
  } catch {
    return null // a broken escape
  }
  const [root, revKey, path, rest] = decoded
  const m = GIT_BLAME_REV.exec(revKey)
  if (root === '' || path === '' || rest !== '' || !m) return null
  return { root, rev: m[1], path }
}

/** A plugin's panel (Phase 2 step 3, ADR-008): one tab per panel, so a second run of its command finds this tab
 *  (place.ts placePluginTab). The id is the panel's contribution key, `<plugin id>:<panel id>`; neither holds a colon
 *  (the manifest refuses one), so the part after `plugin:` splits at its colons. A tab the panel itself opened for one
 *  thing (`panels.open`, a table's rows say) has that thing's `key` after them, escaped, so it holds no colon either. */
export const pluginTab = (pluginId: string, panelId: string, key?: string): string =>
  `plugin:${contributionKey(pluginId, panelId)}${key === undefined ? '' : `:${encodeURIComponent(key)}`}`
/** The plugin, the panel and the key a plugin tab's id (the part after `plugin:`) names; null for anything pluginTab did
 *  not make. */
export function parsePluginTab(id: string): { pluginId: string; panelId: string; key?: string } | null {
  const parts = id.split(':')
  if (parts.length < 2 || parts.length > 3 || parts.includes('')) return null
  const [pluginId, panelId, key] = parts
  if (key === undefined) return { pluginId, panelId }
  try {
    return { pluginId, panelId, key: decodeURIComponent(key) }
  } catch {
    return null // a broken escape
  }
}

/** A file of a project on a paired Runtime (remote workspace screens design §2.5): `path` is relative to the project,
 *  written with `/`, exactly as the server spells it. */
export type RemoteFileTarget = { runtimeId: string; projectId: string; path: string }
/** One changed file's diff in a server project (§2.7): `fileId` is the id `files-changes` gave. */
export type RemoteDiffTarget = { runtimeId: string; projectId: string; fileId: string }

/** The three parts after `rfile:` or `rdiff:`: a Runtime's id and a project's id hold no colon, so the first two colons
 *  split them off and the rest, colons and backslashes included, is the path or the file id as it is. */
function remoteParts(rest: string): [string, string, string] | null {
  const a = rest.indexOf(':')
  const b = a < 0 ? -1 : rest.indexOf(':', a + 1)
  if (a <= 0 || b <= a + 1 || b === rest.length - 1) return null
  return [rest.slice(0, a), rest.slice(a + 1, b), rest.slice(b + 1)]
}

/** A server file's tab: `rfile:<runtimeId>:<projectId>:<path>`. The same path on two Runtimes or projects is two tabs. */
export const remoteFileTab = (t: RemoteFileTarget): string => `rfile:${t.runtimeId}:${t.projectId}:${t.path}`
/** The file a server file tab's id (the part after `rfile:`) names; null for anything remoteFileTab did not make. */
export function parseRemoteFileTab(rest: string): RemoteFileTarget | null {
  const p = remoteParts(rest)
  return p ? { runtimeId: p[0], projectId: p[1], path: p[2] } : null
}
/** A remote video's or image's viewer tab (remote render and outputs design §7.2): `rmedia:<runtimeId>:<projectId>:<path>`.
 *  The id is the whole record, as a media tab's is: nothing is kept beside it. */
export const remoteMediaTab = (t: RemoteFileTarget): string => `rmedia:${t.runtimeId}:${t.projectId}:${t.path}`
/** The file a remote media tab's id (the part after `rmedia:`) names; null for anything remoteMediaTab did not make. */
export function parseRemoteMediaTab(rest: string): RemoteFileTarget | null {
  const p = remoteParts(rest)
  return p ? { runtimeId: p[0], projectId: p[1], path: p[2] } : null
}
/** A Task's video or image on another computer (mobile outputs design §6): whose Run it is, as its address says it
 *  (core/files/media.ts TaskMediaTarget), and the paired Runtime the file is on, which the tab is named by and comes back
 *  with. They are the same for a Run of a paired Runtime. */
export type TaskFileTarget = { runtimeId: string; computer: string; taskId: string; file: string }
export const taskMediaTab = (t: TaskFileTarget): string => `tmedia:${t.runtimeId}:${t.computer}:${t.taskId}:${t.file}`
/** The file a Task media tab's id (the part after `tmedia:`) names; null for anything taskMediaTab did not make. */
export function parseTaskMediaTab(rest: string): TaskFileTarget | null {
  const i = rest.indexOf(':')
  const p = i <= 0 ? null : remoteParts(rest.slice(i + 1))
  return p ? { runtimeId: rest.slice(0, i), computer: p[0], taskId: p[1], file: p[2] } : null
}
/** A server change's diff tab: `rdiff:<runtimeId>:<projectId>:<fileId>`, found again by a second open (place.ts). */
export const remoteDiffTab = (t: RemoteDiffTarget): string => `rdiff:${t.runtimeId}:${t.projectId}:${t.fileId}`
/** The diff a server diff tab's id (the part after `rdiff:`) names; null for anything remoteDiffTab did not make. */
export function parseRemoteDiffTab(rest: string): RemoteDiffTarget | null {
  const p = remoteParts(rest)
  return p ? { runtimeId: p[0], projectId: p[1], fileId: p[2] } : null
}

/** A server change's staged or unstaged diff from the Git view (server Git writes, design Part 2), carried in a server diff
 *  tab's file id: `staged:<path>` or `working:<path>`. A `files-changes` id is base64url and holds no colon, so the two
 *  never meet. */
export const remoteGitDiffKey = (side: 'staged' | 'working', path: string): string => `${side}:${path}`
/** The side and path a git diff key names; null for a `files-changes` id or anything remoteGitDiffKey did not make. */
export function parseRemoteGitDiffKey(fileId: string): { side: 'staged' | 'working'; path: string } | null {
  const i = fileId.indexOf(':')
  if (i < 0) return null
  const side = fileId.slice(0, i)
  const path = fileId.slice(i + 1)
  if ((side !== 'staged' && side !== 'working') || path === '') return null
  return { side, path }
}

/** 탭 id가 아닌 문자열은 null — 던지지 않는다. 저장된 옛 상태나 다른 종류의 id를 만나도 화면이 죽지
 *  않아야 한다. Windows 경로의 드라이브 콜론 때문에 쪼개기는 첫 콜론에서만 한다. */
export function parseTab(tabId: string): TabRef | null {
  const i = tabId.indexOf(':')
  if (i <= 0) return null // 콜론이 없거나 맨 앞에 있으면 종류가 없다
  const kind = tabId.slice(0, i)
  const id = tabId.slice(i + 1)
  if (id === '') return null
  return kind === 'session' || kind === 'file' || kind === 'record' || kind === 'browser' || kind === 'app' || kind === 'media' || kind === 'kube' || kind === 'plugin' || kind === 'git' || kind === 'rfile' || kind === 'rdiff' || kind === 'rmedia' || kind === 'tmedia'
    ? { kind, id }
    : null
}
