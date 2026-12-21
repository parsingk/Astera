// The explorer on a server project (remote workspace screens design §2.4): its folders listed one at a time from the
// Runtime, its changes' letters from `files-changes`, and a menu that opens and copies and never changes the server.
// It reads again when a folder opens, when the window gets focus, after the person's own save (`refreshKey`), from its
// button, and every 10 s while the window has focus and the link is up: the server has no watch.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, X } from 'lucide-react'
import type { ChangedFile } from '../../../core/git/changedFile'
import { resolveFileIcon, resolveFolderIcon } from '../../../core/files/icons'
import { FileIcon } from './FileIcon'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { ExplorerFolderPicker, type ExplorerPicker, type PickerRequest } from './ExplorerFolderPicker'
import { useI18n } from '../i18n/I18nProvider'
import { pollWhileVisible } from '../lib/visiblePoll'
import { serverPathOf } from '../lib/serverPath'
import { useServerLink } from '../lib/serverLinks'
import type { ServerChanges, ServerSource } from '../lib/serverSource'
import {
  changeMarks,
  emptyServerTree,
  foldersToRefresh,
  moveServerSelection,
  rowsOf,
  toggled,
  withListing,
  type ServerKey,
  type ServerRow,
  type ServerTree
} from '../lib/serverTree'
import { revealScrollTop, ROW_H } from './explorerRows'
import type { RemoteRoot } from '../lib/workspaceRoot'

/** How often the open folders are read again while the window has focus and the link is up. */
export const SERVER_TREE_POLL_MS = 10_000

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

/** A row's menu: open for a file, then the server path and the relative path to copy. Nothing that changes the server. */
export function serverMenuItems(
  row: ServerRow,
  root: RemoteRoot,
  platform: string | undefined,
  a: { open(): void; copy(text: string): void },
  t: (key: 'workspace.server.menu.open' | 'explorer.menu.copyPath' | 'explorer.menu.copyRelativePath') => string
): MenuItem[] {
  return [
    ...(row.kind === 'file' ? [{ label: t('workspace.server.menu.open'), onSelect: a.open }] : []),
    { label: t('explorer.menu.copyPath'), onSelect: () => a.copy(serverPathOf(root, row.rel, platform)) },
    { label: t('explorer.menu.copyRelativePath'), onSelect: () => a.copy(row.rel) }
  ]
}

/** What one run of the explorer's read effect sends (review M4): a new root (or the first run) empties the tree and
 *  reads the top and the changes once; a refresh key moved since reads the open folders again; nothing else reads. */
export function explorerReads(
  prev: { rootKey: string; refreshKey: number } | null,
  next: { rootKey: string; refreshKey: number }
): 'reset' | 'refresh' | 'none' {
  if (prev === null || prev.rootKey !== next.rootKey) return 'reset'
  return prev.refreshKey !== next.refreshKey ? 'refresh' : 'none'
}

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
  initial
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
}): React.JSX.Element {
  const { t } = useI18n()
  const link = useServerLink(root.runtimeId)
  const [tree, setTree] = useState<ServerTree>(() => initial?.tree ?? emptyServerTree())
  const [files, setFiles] = useState<ChangedFile[]>(() => initial?.files ?? [])
  const [selected, setSelected] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; row: ServerRow } | null>(null)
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
  useEffect(() => {
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    // Not at once: the root's own effect has just read its top and changes
    const stop = pollWhileVisible(
      () => {
        if (document.hasFocus() && !linkRef.current.down) void refresh()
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

  const marks = changeMarks(files)
  const rows = rowsOf(tree)
  const top = tree.dirs['']
  // A selected row a read took away is no selection: the next key starts at the top
  const selectedRow = selected !== null && rows.some((r) => r.rel === selected && r.kind !== 'note') ? selected : null
  const onKey = (ev: React.KeyboardEvent): void => {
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
  return (
    <section className="file-explorer server-explorer">
      <header className="panel-header">
        <ExplorerFolderPicker root={root.path} label={root.projectName} picker={picker} request={pickerRequest ?? null} />
        <span className="server-chip" title={root.runtimeName}>
          {root.runtimeName}
        </span>
        <div className="panel-actions">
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
      <div className="fx-tree" role="tree" tabIndex={0} ref={treeEl} onKeyDown={onKey}>
        {rows.map((row) => {
          if (row.kind === 'note')
            return (
              <div key={row.rel} className="fx-row fx-row-note" style={{ paddingLeft: row.depth * 14 + 8 + 14 }} role="note">
                {row.note === 'cut' ? t('workspace.server.explorer.listCut', { count: row.count ?? 0 }) : t('workspace.server.explorer.listFailed')}
              </div>
            )
          const letter = row.kind === 'file' ? marks.files[row.rel] : undefined
          const count = row.kind === 'dir' ? (marks.folders[row.rel] ?? 0) : 0
          const opened = tree.expanded.has(row.rel)
          return (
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
        })}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={serverMenuItems(menu.row, root, platform, { open: () => open(menu.row), copy }, (k) => t(k))}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  )
}
