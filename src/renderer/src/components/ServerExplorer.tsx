// The explorer on a server project (remote workspace screens design §2.4): its folders listed one at a time from the
// Runtime, its changes' letters from `files-changes`, and a menu that opens and copies.
// It reads again when a folder opens, when the window gets focus, after the person's own save (`refreshKey`), from its
// button, and every 10 s while the window has focus and the link is up: the server has no watch.
//
// Server file operations design: a full-control pairing makes files and folders, renames and deletes them (a copy kept
// first) and undoes that with Ctrl+Z, from the menu, the header and F2 and Delete, by the server's own name rules. The
// deleted items window lists what can be put back. A Runtime from before these commands shows them disabled.
import { Fragment, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FilePlus, FolderPlus, History, RefreshCw, X } from 'lucide-react'
import { snapshotSkipNotices } from '../../../core/files/localHistory'
import type { LocalHistoryEntry } from '../../../core/types'
import { LocalHistoryDialog, type HistorySource } from './LocalHistoryDialog'
import { FileOpStatusLine } from './ExplorerLoading'
import { confirmModal } from '../lib/confirm'
import { toast } from '../lib/toast'
import { deleteKey, isMac, modKey } from '../lib/platformKeys'
import { describeServerFailure } from '../lib/serverFailure'
import { serverPathOf } from '../lib/serverPath'
import type { ChangedFile } from '../../../core/git/changedFile'
import { resolveFileIcon, resolveFolderIcon } from '../../../core/files/icons'
import { FileIcon } from './FileIcon'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { ExplorerFolderPicker, type ExplorerPicker, type PickerRequest } from './ExplorerFolderPicker'
import { useI18n } from '../i18n/I18nProvider'
import { pollWhileVisible } from '../lib/visiblePoll'
import { popServerUndo, pushServerUndo, rebaseRel, serverMenuItems, undoServerOp, validateServerName, type ServerUndo } from '../lib/serverOps'
import { setWatchedDirs, subscribeWatch, watchActive, watchKeyOf } from '../lib/serverWatch'
import { ServerDownloadsStrip } from './ServerDownloads'
import { useServerLink } from '../lib/serverLinks'
import type { ServerChanges, ServerSource } from '../lib/serverSource'
import {
  changeMarks,
  emptyServerTree,
  foldersToRefresh,
  moveServerSelection,
  rowsOf,
  toggled,
  watchedDirs,
  withListing,
  type ServerKey,
  type ServerRow,
  type ServerTree
} from '../lib/serverTree'
import { revealScrollTop, ROW_H } from './explorerRows'
import type { RemoteRoot } from '../lib/workspaceRoot'

/** How often the open folders are read again while the window has focus and the link is up, and no waiting watch runs. */
export const SERVER_TREE_POLL_MS = 10_000
/** The changes' letters are read again at most this often for the watch's answers (a log written without pause would
 *  otherwise run git every 1.5 s). */
export const CHANGES_EVERY_MS = 5_000

const MARK_CLASS = { A: 'git-new', M: 'git-modified', D: 'git-deleted', R: 'git-modified' } as const

/** The keys the tree takes (review M10): the local tree's cursor keys, and Enter, Right and Left, the server tree's only
 *  keyboard way to open. */
const TREE_KEYS: Record<string, ServerKey> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'home',
  End: 'end',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'enter'
}

/** What opening a row does: a folder opens or closes, a file opens in a tab, and a link out of the project opens nothing
 *  and says why (review M9). A note does nothing. */
export function openServerRow(row: ServerRow, a: { toggle(row: ServerRow): void; openFile(rel: string): void; outside(): void }): void {
  if (row.kind === 'note') return
  if (row.outside) a.outside()
  else if (row.kind === 'dir') a.toggle(row)
  else a.openFile(row.rel)
}

/** The tree's scroll that shows a row (final review I3): the least move that brings its top and bottom into the view,
 *  the local tree's rule (revealScrollTop). */
export function rowScrollTop(rowTop: number, rowHeight: number, scrollTop: number, viewportH: number): number {
  return revealScrollTop([rowTop, rowTop + rowHeight], 0, scrollTop, viewportH)
}

/** A row's menu (server file operations design): its rules live in serverOps.ts. */
export { serverMenuItems }

/** What one run of the explorer's read effect sends (review M4): a new root (or the first run) empties the tree and
 *  reads the top and the changes once; a refresh key moved since reads the open folders again; nothing else reads. */
export function explorerReads(
  prev: { rootKey: string; refreshKey: number } | null,
  next: { rootKey: string; refreshKey: number }
): 'reset' | 'refresh' | 'none' {
  if (prev === null || prev.rootKey !== next.rootKey) return 'reset'
  return prev.refreshKey !== next.refreshKey ? 'refresh' : 'none'
}

/** The folder a path is in, `''` for the project's top. */
const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
const joinRel = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** The tree with what was at `from` now at `to`: its listings and its opened folders keep their place. */
function rekeyed(tr: ServerTree, from: string, to: string): ServerTree {
  return {
    dirs: Object.fromEntries(Object.entries(tr.dirs).map(([k, v]) => [rebaseRel(k, from, to) ?? k, v])),
    expanded: new Set([...tr.expanded].map((r) => rebaseRel(r, from, to) ?? r))
  }
}
/** The tree with nothing left at `rel` or under it. */
function withoutUnder(tr: ServerTree, rel: string): ServerTree {
  return {
    dirs: Object.fromEntries(Object.entries(tr.dirs).filter(([k]) => rebaseRel(k, rel, rel) === null)),
    expanded: new Set([...tr.expanded].filter((r) => rebaseRel(r, rel, rel) === null))
  }
}

/** The name row being typed: a new file or folder in `dir`, or a rename of `rel`. */
type Editing = { kind: 'newFile' | 'newFolder'; dir: string } | { kind: 'rename'; rel: string; isDir: boolean }

export function ServerExplorer({
  root,
  source,
  platform,
  picker,
  pickerRequest,
  refreshKey,
  onOpenFile,
  onClose,
  onChanges,
  onOutside,
  initial,
  caps,
  permission,
  onRenamed,
  onDeleted,
  onCreatedFile,
  onDownload,
  openWith
}: {
  root: RemoteRoot
  source: ServerSource
  /** The Runtime's platform (`remote.list`), for the server path a copy gives. */
  platform: string | undefined
  picker: ExplorerPicker
  pickerRequest?: PickerRequest | null
  /** Moved by the App after the person's own save: the open folders and the changes are read again. */
  refreshKey: number
  onOpenFile(rel: string, o: { outside: boolean }): void
  onClose(): void
  /** Each changes answer for the shown project (review M13: the status bar's branch reads it too). */
  onChanges?: (c: ServerChanges) => void
  /** A link out of the project was opened: nothing opens, the App says why. */
  onOutside(): void
  /** What is drawn before the first answers: the tests' tree and changes. */
  initial?: { tree: ServerTree; files: ChangedFile[] }
  /** What the Runtime's last hello said it serves (serverCaps): none until it is heard. */
  caps?: { ops: boolean; watch: boolean; chunk: boolean }
  /** The pairing's permission: only full control changes the server. */
  permission?: 'read-only' | 'full-control'
  /** An entry renamed or moved, by the person or an undo: the App moves its open tabs. */
  onRenamed?: (from: string, to: string) => void
  /** An entry deleted: the App closes its open tabs. */
  onDeleted?: (rel: string) => void
  /** A file made here: the App opens it. */
  onCreatedFile?: (rel: string) => void
  onDownload?: (rel: string) => void
  /** What the App adds to a file's menu after the explorer's own items: that a plugin cannot open a remote file
   *  (lib/pluginRemote.ts), as FileExplorer's openWith adds a plugin's "Open in" on this computer. */
  openWith?: (rel: string) => MenuItem[]
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const ops = caps?.ops === true
  const write = permission === 'full-control'
  const [editing, setEditing] = useState<Editing | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const link = useServerLink(root.runtimeId)
  const [tree, setTree] = useState<ServerTree>(() => initial?.tree ?? emptyServerTree())
  const [files, setFiles] = useState<ChangedFile[]>(() => initial?.files ?? [])
  const [selected, setSelected] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; row: ServerRow | null } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const treeRef = useRef(tree)
  treeRef.current = tree
  const linkRef = useRef(link)
  linkRef.current = link
  const onChangesRef = useRef(onChanges)
  onChangesRef.current = onChanges
  /** The root these answers are for: one that lands after the explorer moved to another project changes nothing. */
  const rootKey = `${root.runtimeId}:${root.projectId}`
  const current = useRef(rootKey)
  current.current = rootKey

  const listDir = async (dir: string): Promise<void> => {
    const asked = rootKey
    const a = await source.list(dir)
    if (current.current === asked) setTree((tr) => withListing(tr, dir, a))
  }
  const readChanges = async (): Promise<void> => {
    const asked = rootKey
    const a = await source.changes()
    if (current.current !== asked || !a.ok) return
    setFiles(a.value.git?.files ?? [])
    onChangesRef.current?.(a.value)
  }
  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    await Promise.all([...foldersToRefresh(treeRef.current).map(listDir), readChanges()])
    if (current.current === rootKey) setRefreshing(false)
  }

  // Another project: nothing of the last one stays, and its top and changes are read once; a save since reads the open
  // folders again (explorerReads). One effect for both, so a mount after a save does not read twice
  const lastReads = useRef<{ rootKey: string; refreshKey: number } | null>(null)
  useEffect(() => {
    const next = { rootKey, refreshKey }
    const what = explorerReads(lastReads.current, next)
    lastReads.current = next
    if (initial || what === 'none') return
    if (what === 'refresh') return void refresh()
    // The tree a refresh in this same turn reads its folders from is the new, empty one
    const empty = emptyServerTree()
    treeRef.current = empty
    setTree(empty)
    setFiles([])
    setSelected(null)
    setRefreshing(false)
    void listDir('')
    void readChanges()
    // The root and the refresh key are the whole reason to read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey, refreshKey])
  // The waiting watch (server file operations design): the folders shown are what the App's loop sends; the folders an
  // answer names are read again, and the changes' letters at most every CHANGES_EVERY_MS
  const watchKey = watchKeyOf(root)
  useEffect(() => {
    setWatchedDirs(watchKey, watchedDirs(tree))
  }, [tree, watchKey])
  useEffect(() => () => setWatchedDirs(watchKey, []), [watchKey])
  const lastChanges = useRef(0)
  const changesTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const changesSoon = (): void => {
      if (changesTimer.current !== null) return
      const wait = lastChanges.current + CHANGES_EVERY_MS - Date.now()
      const read = (): void => {
        changesTimer.current = null
        lastChanges.current = Date.now()
        void readChanges()
      }
      if (wait <= 0) read()
      else changesTimer.current = setTimeout(read, wait)
    }
    const off = subscribeWatch(watchKey, (dirs) => {
      const shown = new Set(foldersToRefresh(treeRef.current))
      for (const d of dirs) if (shown.has(d)) void listDir(d)
      changesSoon()
    })
    return () => {
      off()
      if (changesTimer.current !== null) clearTimeout(changesTimer.current)
      changesTimer.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchKey])
  useEffect(() => {
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    // Not at once: the root's own effect has just read its top and changes
    const stop = pollWhileVisible(
      () => {
        if (document.hasFocus() && !linkRef.current.down && !watchActive(watchKey)) void refresh()
      },
      SERVER_TREE_POLL_MS,
      document,
      { immediate: false }
    )
    return () => {
      window.removeEventListener('focus', onFocus)
      stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey])

  const toggle = (row: ServerRow): void => {
    const opening = !tree.expanded.has(row.rel)
    setTree((tr) => toggled(tr, row.rel))
    if (opening) void listDir(row.rel)
  }
  const open = (row: ServerRow): void => openServerRow(row, { toggle, openFile: (rel) => onOpenFile(rel, { outside: false }), outside: onOutside })
  const treeEl = useRef<HTMLDivElement>(null)
  /** Bumped by a key that moved the selection: once drawn, the selected row is scrolled into view. */
  const [revealTick, setRevealTick] = useState(0)
  const copy = (text: string): void => window.api.clipboard.writeText(text)

  /** The project's undo stack: each Runtime's project its own. */
  const undoKey = `${root.runtimeId}\u0000${root.projectId}`
  const failed = (action: string, f: { code: string; message: string; status: number; offline: boolean }): void =>
    void toast.error(t('workspace.server.ops.failed', { action, detail: describeServerFailure(f, t) }))

  /** Opens a folder whose new entry is being typed, so the name row shows inside it. */
  const reveal = (dir: string): void => {
    if (dir === '' || treeRef.current.expanded.has(dir)) return
    setTree((tr) => toggled(tr, dir))
    void listDir(dir)
  }
  /** Where a new entry goes from a row: into a folder, or beside a file. */
  const dirFor = (row: ServerRow | null): string => (row === null ? '' : row.kind === 'dir' ? row.rel : parentOf(row.rel))
  const startNew = (kind: 'newFile' | 'newFolder', row: ServerRow | null): void => {
    if (!write || !ops) return
    const dir = dirFor(row)
    reveal(dir)
    setEditValue('')
    setEditing({ kind, dir })
  }
  const startRename = (row: ServerRow): void => {
    if (!write || !ops || row.kind === 'note') return
    setEditValue(row.name)
    setEditing({ kind: 'rename', rel: row.rel, isDir: row.kind === 'dir' })
  }
  const cancelEdit = (): void => setEditing(null)
  const committing = useRef(false)
  const commitEdit = async (how: 'enter' | 'blur'): Promise<void> => {
    const e = editing
    if (!e || committing.current) return
    const name = editValue
    // A blur with nothing typed, or the same name, is a cancel; Enter on a name the server refuses keeps the row
    if (name === '' || (e.kind === 'rename' && name === baseOf(e.rel))) return cancelEdit()
    if (validateServerName(name, platform)) {
      if (how === 'blur') cancelEdit()
      return
    }
    committing.current = true
    try {
      if (e.kind === 'rename') {
        const to = joinRel(parentOf(e.rel), name)
        const r = await source.rename(e.rel, to)
        if (!r.ok) return failed(t('files.action.rename'), r.failure)
        pushServerUndo(undoKey, { kind: 'renamed', from: e.rel, to })
        setTree((tr) => rekeyed(tr, e.rel, to))
        setSelected(to)
        onRenamed?.(e.rel, to)
        void listDir(parentOf(to))
      } else {
        const rel = joinRel(e.dir, name)
        const r = e.kind === 'newFile' ? await source.write(rel, '', { create: true }) : await source.mkdir(rel)
        if (!r.ok) return failed(t('files.action.create'), r.failure)
        pushServerUndo(undoKey, { kind: 'created', rel })
        setSelected(rel)
        void listDir(e.dir)
        if (e.kind === 'newFile') onCreatedFile?.(rel)
      }
    } finally {
      committing.current = false
      setEditing(null)
    }
  }

  const remove = async (row: ServerRow): Promise<void> => {
    if (!write || !ops || row.kind === 'note' || deleting) return
    // The server's deleted items window, not this computer's Local History (real check)
    const undoHint = t('workspace.server.delete.undoHint', { mod: modKey() })
    const body = row.kind === 'dir' ? t('files.delete.confirmDirAll', { name: row.name, undoHint }) : t('files.delete.confirmOne', { name: row.name, undoHint })
    if (!(await confirmModal({ title: t('files.action.delete'), body, confirmLabel: t('files.action.delete') }))) return
    setDeleting(true)
    const r = await source.rm(row.rel).finally(() => setDeleting(false))
    if (!r.ok) {
      // A delete whose answer was lost may have happened: the folder is read again to show which
      if (r.failure.code === 'RUNTIME_OUTCOME_UNKNOWN') {
        toast.info(t('workspace.server.ops.unknown'))
        void listDir(parentOf(row.rel))
        return
      }
      return failed(t('files.action.delete'), r.failure)
    }
    const h = r.value.history
    const skipped = { tooLarge: 'skipped' in h && h.skipped === 'too-large', failed: 'skipped' in h && h.skipped === 'failed' }
    for (const n of snapshotSkipNotices(skipped, 'delete')) toast[n.level](t(n.message.key, n.message.params))
    if ('id' in h) pushServerUndo(undoKey, { kind: 'deleted', id: h.id, rel: row.rel })
    setTree((tr) => withoutUnder(tr, row.rel))
    setSelected(null)
    onDeleted?.(row.rel)
    void listDir(parentOf(row.rel))
  }

  const describeUndo = (e: ServerUndo): string =>
    e.kind === 'renamed'
      ? t('files.undo.desc.renamed', { from: baseOf(e.from), to: baseOf(e.to) })
      : t(e.kind === 'created' ? 'files.undo.desc.createdOne' : 'files.undo.desc.deletedOne', { name: baseOf(e.rel) })
  const undo = async (): Promise<void> => {
    if (!write || !ops) return
    const e = popServerUndo(undoKey)
    if (!e) return void toast.info(t('files.undo.empty'))
    const desc = describeUndo(e)
    const r = await undoServerOp(source, e)
    if (!r.ok) return void toast.error(t('files.undo.blocked', { desc, detail: describeServerFailure(r.failure, t) }))
    for (const n of r.notices) toast.error(t(n.key, n.params))
    toast.success(t('files.undo.done', { desc }))
    if (e.kind === 'renamed') {
      setTree((tr) => rekeyed(tr, e.to, e.from))
      onRenamed?.(e.to, e.from)
      void listDir(parentOf(e.from))
    } else if (e.kind === 'created') {
      setTree((tr) => withoutUnder(tr, e.rel))
      onDeleted?.(e.rel)
      void listDir(parentOf(e.rel))
    } else void listDir(parentOf(e.rel))
  }

  /** The deleted items window's source: the server project's history, restored there; read-only pairings only look. */
  const historySource: HistorySource = {
    canRestore: write && ops,
    list: async () => {
      const r = await source.history()
      if (!r.ok) throw new Error(describeServerFailure(r.failure, t))
      return r.value.entries.map(
        (e): LocalHistoryEntry => ({ id: e.id, originalPath: serverPathOf(root, e.path, platform), deletedAt: e.deletedAt, size: e.size, isDir: e.isDir })
      )
    },
    restore: async (id) => {
      const r = await source.restore(id)
      if (!r.ok) throw new Error(describeServerFailure(r.failure, t))
      void listDir(parentOf(r.value.path))
      return serverPathOf(root, r.value.path, platform)
    }
  }

  const marks = changeMarks(files)
  const rows = rowsOf(tree)
  const top = tree.dirs['']
  // A selected row a read took away is no selection: the next key starts at the top
  const selectedRow = selected !== null && rows.some((r) => r.rel === selected && r.kind !== 'note') ? selected : null
  const onKey = (ev: React.KeyboardEvent): void => {
    if (editing || menu || historyOpen) return
    // The changes' keys: F2 renames the selected row, Delete (Cmd+Backspace on a Mac) deletes it, Ctrl+Z undoes
    const row = rows.find((r) => r.rel === selectedRow)
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'z') {
      ev.preventDefault()
      void undo()
      return
    }
    if (ev.key === 'F2' && row) {
      ev.preventDefault()
      startRename(row)
      return
    }
    if (row && (ev.key === 'Delete' || (isMac() && ev.metaKey && ev.key === 'Backspace'))) {
      ev.preventDefault()
      void remove(row)
      return
    }
    const key = TREE_KEYS[ev.key]
    if (!key || ev.ctrlKey || ev.metaKey || ev.altKey || menu) return
    ev.preventDefault() // the tree's own scrolling is replaced by moving the selection
    const page = Math.max(1, Math.floor((treeEl.current?.clientHeight ?? 0) / ROW_H) - 1)
    const r = moveServerSelection(rows, selectedRow, key, tree.expanded, page)
    setSelected(r.selected)
    setRevealTick((n) => n + 1)
    const target = rows.find((x) => x.rel === (r.toggle ?? r.open))
    if (target) open(target)
  }
  useEffect(() => {
    const el = treeEl.current
    if (revealTick === 0 || !el || selected === null) return
    const row = [...el.querySelectorAll<HTMLElement>('[data-rel]')].find((x) => x.dataset.rel === selected)
    if (!row) return
    const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    const next = rowScrollTop(top, row.offsetHeight, el.scrollTop, el.clientHeight)
    if (next !== el.scrollTop) el.scrollTop = next
    // Only a key's move scrolls; a click is on a row already in view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTick])
  /** The name row: typed in place, checked by the server's rules as it is typed (the local explorer's fx-edit). */
  const editRow = (key: string, depth: number, isDir: boolean): React.JSX.Element => {
    const reason = tm(validateServerName(editValue, platform))
    return (
      <div key={key} className="fx-row fx-edit" style={{ paddingLeft: depth * 14 + 8 }}>
        <span className="fx-caret" />
        <FileIcon {...(isDir ? resolveFolderIcon(editValue || 'folder', false) : resolveFileIcon(editValue || 'file'))} />
        <div className="fx-edit-box">
          <input
            autoFocus
            className={reason && editValue !== '' ? 'invalid' : ''}
            value={editValue}
            onChange={(ev) => setEditValue(ev.target.value)}
            onFocus={(ev) => {
              // A rename selects the name before its extension
              if (editing?.kind === 'rename' && !isDir) {
                const dot = editValue.lastIndexOf('.')
                ev.target.setSelectionRange(0, dot > 0 ? dot : editValue.length)
              }
            }}
            onKeyDown={(ev) => {
              ev.stopPropagation()
              if (ev.key === 'Enter') void commitEdit('enter')
              else if (ev.key === 'Escape') cancelEdit()
            }}
            onBlur={() => void commitEdit('blur')}
          />
          {reason && editValue !== '' && <span className="fx-edit-reason">{reason}</span>}
        </div>
      </div>
    )
  }
  return (
    <section className="file-explorer server-explorer">
      <header className="panel-header">
        <ExplorerFolderPicker root={root.path} label={root.projectName} picker={picker} request={pickerRequest ?? null} />
        <span className="server-chip" title={root.runtimeName}>
          {root.runtimeName}
        </span>
        <div className="panel-actions">
          {write && (
            <>
              <button
                className="icon-btn"
                aria-label={t('explorer.menu.newFile')}
                title={ops ? t('explorer.menu.newFile') : t('workspace.server.ops.update')}
                disabled={!ops}
                onClick={() => startNew('newFile', rows.find((r) => r.rel === selectedRow) ?? null)}
              >
                <FilePlus size={14} />
              </button>
              <button
                className="icon-btn"
                aria-label={t('explorer.menu.newFolder')}
                title={ops ? t('explorer.menu.newFolder') : t('workspace.server.ops.update')}
                disabled={!ops}
                onClick={() => startNew('newFolder', rows.find((r) => r.rel === selectedRow) ?? null)}
              >
                <FolderPlus size={14} />
              </button>
            </>
          )}
          {permission !== undefined && (
            <button
              className="icon-btn"
              aria-label={t('workspace.server.menu.history')}
              title={ops ? t('workspace.server.menu.history') : t('workspace.server.ops.update')}
              disabled={!ops}
              onClick={() => setHistoryOpen(true)}
            >
              <History size={14} />
            </button>
          )}
          <button className="icon-btn" aria-label={t('explorer.refresh')} title={t('explorer.refresh')} onClick={() => void refresh()}>
            <RefreshCw size={14} className={refreshing ? 'fx-refreshing' : undefined} />
          </button>
          <button className="icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </header>
      {top?.error && rows.length === 0 && (
        <div className="fx-note" role="status">
          {top.error.offline ? t('workspace.server.picker.offline') : top.error.message}
        </div>
      )}
      <FileOpStatusLine status={deleting ? { kind: 'delete', stage: null, count: null } : null} />
      <div
        className="fx-tree"
        role="tree"
        tabIndex={0}
        ref={treeEl}
        onKeyDown={onKey}
        onContextMenu={(ev) => {
          // The empty space under the rows: new entries at the top, and the deleted items
          ev.preventDefault()
          setMenu({ x: ev.clientX, y: ev.clientY, row: null })
        }}
      >
        {editing && editing.kind !== 'rename' && editing.dir === '' && editRow('new:', 0, editing.kind === 'newFolder')}
        {rows.map((row) => {
          if (editing?.kind === 'rename' && editing.rel === row.rel) return editRow(row.rel, row.depth, editing.isDir)
          const newHere =
            editing && editing.kind !== 'rename' && editing.dir === row.rel && row.kind === 'dir'
              ? editRow(`new:${row.rel}`, row.depth + 1, editing.kind === 'newFolder')
              : null
          if (row.kind === 'note')
            return (
              <div key={row.rel} className="fx-row fx-row-note" style={{ paddingLeft: row.depth * 14 + 8 + 14 }} role="note">
                {row.note === 'cut' ? t('workspace.server.explorer.listCut', { count: row.count ?? 0 }) : t('workspace.server.explorer.listFailed')}
              </div>
            )
          const letter = row.kind === 'file' ? marks.files[row.rel] : undefined
          const count = row.kind === 'dir' ? (marks.folders[row.rel] ?? 0) : 0
          const opened = tree.expanded.has(row.rel)
          const rowEl = (
            <div
              key={row.rel}
              role="treeitem"
              data-rel={row.rel}
              aria-selected={selectedRow === row.rel}
              aria-expanded={row.kind === 'dir' ? opened : undefined}
              className={`fx-row${row.kind === 'file' ? ' file' : ''}${selectedRow === row.rel ? ' selected' : ''}${row.outside ? ' fx-row-outside' : ''}`}
              style={{ paddingLeft: row.depth * 14 + 8 }}
              title={row.rel}
              onClick={() => {
                setSelected(row.rel)
                if (row.kind === 'dir') open(row)
              }}
              onDoubleClick={() => row.kind === 'file' && open(row)}
              onContextMenu={(ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                setSelected(row.rel)
                setMenu({ x: ev.clientX, y: ev.clientY, row })
              }}
            >
              <span className="fx-caret">{row.kind === 'dir' ? opened ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}</span>
              <FileIcon {...(row.kind === 'dir' ? resolveFolderIcon(row.name, opened) : resolveFileIcon(row.name))} />
              <span className={`fx-name${letter ? ` ${MARK_CLASS[letter]}` : ''}`}>{row.name}</span>
              {letter && <span className={`fx-git-mark ${MARK_CLASS[letter]}`}>{letter}</span>}
              {count > 0 && (
                <span className="fx-git-count" title={t('explorer.git.folderCount', { count })}>
                  {count}
                </span>
              )}
            </div>
          )
          return newHere ? (
            <Fragment key={row.rel}>
              {rowEl}
              {newHere}
            </Fragment>
          ) : (
            rowEl
          )
        })}
      </div>
      <ServerDownloadsStrip />
      {historyOpen && (
        <LocalHistoryDialog
          projectPath={root.path}
          title={t('workspace.server.menu.history')}
          source={historySource}
          onRestored={() => setHistoryOpen(false)}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            ...serverMenuItems(
              menu.row,
              root,
              platform,
              {
                open: () => menu.row && open(menu.row),
                copy,
                newFile: () => startNew('newFile', menu.row),
                newFolder: () => startNew('newFolder', menu.row),
                rename: () => menu.row && startRename(menu.row),
                remove: () => void (menu.row && remove(menu.row)),
                download: () => menu.row && onDownload?.(menu.row.rel),
                history: () => setHistoryOpen(true)
              },
              { ops, chunk: caps?.chunk === true, write },
              (k) => (k === 'explorer.menu.delete' ? t(k, { del: deleteKey() }) : t(k))
            ),
            ...(menu.row?.kind === 'file' && openWith ? openWith(menu.row.rel) : [])
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  )
}
