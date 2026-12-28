// The explorer's pure rules on a server project (server file operations design): names checked by the server's own rules,
// the menu by what the pairing and the Runtime allow, an undo stack per project, and a path moved with a rename.
import type { Message, MessageKey } from '../../../core/i18n'
import { validateName } from '../../../core/files/ops'
import type { MenuItem } from '../components/ContextMenu'
import { serverPathOf } from './serverPath'
import type { ServerFailure, ServerSource } from './serverSource'
import type { ServerRow } from './serverTree'
import type { RemoteRoot } from './workspaceRoot'

const MAX_NAME_BYTES = 255

/**
 * Whether a name can be made on the server. A Windows Runtime takes this computer's rules (validateName); any other takes
 * only what its disk refuses, so `a:b` or `CON` can be made on Linux, as a shell there would. A backslash is refused
 * everywhere: the explorer writes paths with `/`, and a name with `\` reads as a path on this side.
 */
export function validateServerName(name: string, platform: string | undefined): Message | null {
  if (platform === 'win32') return validateName(name)
  if (name === '') return { key: 'files.validate.empty' }
  if (name === '.' || name === '..') return { key: 'files.validate.reserved' }
  if (name.includes('/') || name.includes('\\')) return { key: 'files.validate.separator' }
  if (name.includes('\u0000')) return { key: 'files.validate.badChar', params: { char: 'U+0000' } }
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return { key: 'files.validate.tooLong' }
  return null
}

/** What the menu may offer: make, rename, delete and restore (`ops`), downloads (`chunk`), and changes at all (`write`: a
 *  full-control pairing). */
export type ServerMenuCaps = { ops: boolean; chunk: boolean; write: boolean }
export type ServerMenuActions = {
  open(): void
  copy(text: string): void
  newFile(): void
  newFolder(): void
  rename(): void
  remove(): void
  download(): void
  history(): void
}
type MenuKey =
  | 'workspace.server.menu.open'
  | 'workspace.server.menu.download'
  | 'workspace.server.menu.history'
  | 'workspace.server.ops.update'
  | 'explorer.menu.newFile'
  | 'explorer.menu.newFolder'
  | 'explorer.menu.rename'
  | 'explorer.menu.delete'
  | 'explorer.menu.copyPath'
  | 'explorer.menu.copyRelativePath'

/**
 * A row's menu, or the empty space's (`row` null). Groups, separated: open; new file and folder; rename and delete;
 * download; the two copies. A folder has no open and no download; the empty space has the new items and the deleted
 * items. A read-only pairing (`!write`) offers no change at all; a Runtime from before these commands shows them
 * disabled, saying to update it there.
 */
export function serverMenuItems(
  row: ServerRow | null,
  root: RemoteRoot,
  platform: string | undefined,
  a: ServerMenuActions,
  caps: ServerMenuCaps,
  t: (key: MenuKey) => string
): MenuItem[] {
  const update = t('workspace.server.ops.update')
  const gated = (label: string, onSelect: () => void, offered: boolean): MenuItem =>
    offered ? { label, onSelect } : { label, onSelect, disabled: true, title: update }
  const isFile = row !== null && row.kind === 'file'
  const groups: MenuItem[][] = []
  if (isFile) groups.push([{ label: t('workspace.server.menu.open'), onSelect: a.open }])
  if (caps.write) groups.push([gated(t('explorer.menu.newFile'), a.newFile, caps.ops), gated(t('explorer.menu.newFolder'), a.newFolder, caps.ops)])
  if (row === null) {
    groups.push([gated(t('workspace.server.menu.history'), a.history, caps.ops)])
  } else {
    if (caps.write) groups.push([gated(t('explorer.menu.rename'), a.rename, caps.ops), gated(t('explorer.menu.delete'), a.remove, caps.ops)])
    if (isFile) groups.push([gated(t('workspace.server.menu.download'), a.download, caps.chunk)])
    groups.push([
      { label: t('explorer.menu.copyPath'), onSelect: () => a.copy(serverPathOf(root, row.rel, platform)) },
      { label: t('explorer.menu.copyRelativePath'), onSelect: () => a.copy(row.rel) }
    ])
  }
  return groups.flatMap((g, i) => (i === 0 ? g : ['separator' as const, ...g]))
}

/** One change the person made in the explorer, and what undoes it. */
export type ServerUndo = { kind: 'created'; rel: string } | { kind: 'renamed'; from: string; to: string } | { kind: 'deleted'; id: string; rel: string }

/** How many changes a project keeps to undo: the local explorer's stack depth. */
const UNDO_DEPTH = 50
const stacks = new Map<string, ServerUndo[]>()

/** Keeps a change to undo, per project (`rootKey`: the Runtime and the project), dropping the oldest past the depth. */
export function pushServerUndo(rootKey: string, e: ServerUndo): void {
  const s = stacks.get(rootKey) ?? []
  s.push(e)
  if (s.length > UNDO_DEPTH) s.splice(0, s.length - UNDO_DEPTH)
  stacks.set(rootKey, s)
}

/** The project's newest change to undo, taken off its stack. */
export function popServerUndo(rootKey: string): ServerUndo | null {
  const s = stacks.get(rootKey)
  const e = s?.pop() ?? null
  if (s && s.length === 0) stacks.delete(rootKey)
  return e
}

/**
 * Undoes one change on the server: a made entry is deleted (with a copy kept, as any delete), a rename is renamed back,
 * a delete is restored from its copy. A delete that kept no copy says so, as the local undo does.
 */
export async function undoServerOp(source: ServerSource, e: ServerUndo): Promise<{ ok: true; notices: Message[] } | { ok: false; failure: ServerFailure }> {
  if (e.kind === 'renamed') {
    const r = await source.rename(e.to, e.from)
    return r.ok ? { ok: true, notices: [] } : { ok: false, failure: r.failure }
  }
  if (e.kind === 'deleted') {
    const r = await source.restore(e.id)
    return r.ok ? { ok: true, notices: [] } : { ok: false, failure: r.failure }
  }
  const r = await source.rm(e.rel)
  if (!r.ok) return { ok: false, failure: r.failure }
  const h = r.value.history
  const notices: Message[] =
    'skipped' in h ? [{ key: (h.skipped === 'too-large' ? 'files.undo.permanentTooLarge' : 'files.undo.permanentSnapshotFailed') satisfies MessageKey }] : []
  return { ok: true, notices }
}

/** Where a path is after `from` became `to`: the same place below `to` when it is `from` or under it, else null. The
 *  project's top is never renamed, so `from` is never empty. */
export function rebaseRel(rel: string, from: string, to: string): string | null {
  if (from === '') return null
  if (rel === from) return to
  return rel.startsWith(`${from}/`) ? `${to}${rel.slice(from.length)}` : null
}
