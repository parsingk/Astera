// Remote workspace screens design §2.4: the explorer on a server project. Its menu offers open and the two copies and
// nothing that changes the server; its header names the project and the Runtime.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteRoot } from '../lib/workspaceRoot'
import type { ServerSource } from '../lib/serverSource'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const box: RemoteRoot = { kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const never = <T,>(): Promise<T> => new Promise<T>(() => {})
const source: ServerSource = {
  root: box,
  list: never,
  read: never,
  write: never,
  find: never,
  search: never,
  changes: never,
  diff: never,
  image: never,
  mkdir: never,
  rename: never,
  rm: never,
  history: never,
  restore: never,
  watch: never,
  gitStatus: never,
  gitDiff: never,
  gitAmendInfo: never,
  gitStage: never,
  gitUnstage: never,
  gitDiscard: never,
  gitCommit: never,
  gitFetch: never,
  gitPull: never,
  gitPush: never
}
const picker = {
  following: null,
  pin: null,
  checking: false,
  tabProjects: [],
  opened: [],
  onFollow: () => {},
  onChoose: () => {},
  onForget: () => {},
  onOpenOther: () => {},
  onMenuOpen: () => {},
  servers: [],
  pinRemote: box,
  onChooseServer: () => {}
}
const load = async () => {
  vi.stubGlobal('window', { api: { platform: 'win32' }, addEventListener: () => {}, removeEventListener: () => {} })
  return import('./ServerExplorer')
}

describe('ServerExplorer', () => {
  it('offers open, copy path and copy relative path for a file, and only the copies for a folder', async () => {
    const { serverMenuItems } = await load()
    const t = (k: string): string => k
    const copy = vi.fn()
    const open = vi.fn()
    const none = { newFile: vi.fn(), newFolder: vi.fn(), rename: vi.fn(), remove: vi.fn(), download: vi.fn(), history: vi.fn() }
    // A read-only pairing on a Runtime without downloads: open and the copies, the download shown disabled
    const caps = { ops: true, chunk: false, write: false }
    const file = serverMenuItems({ rel: 'src/a.ts', name: 'a.ts', depth: 1, kind: 'file', outside: false }, box, 'linux', { open, copy, ...none }, caps, t)
    expect(file.map((i) => (typeof i === 'object' && 'label' in i ? i.label : i))).toEqual([
      'workspace.server.menu.open',
      'separator',
      'workspace.server.menu.download',
      'separator',
      'explorer.menu.copyPath',
      'explorer.menu.copyRelativePath'
    ])
    const folder = serverMenuItems({ rel: 'src', name: 'src', depth: 0, kind: 'dir', outside: false }, box, 'linux', { open, copy, ...none }, caps, t)
    expect(folder.map((i) => (typeof i === 'object' && 'label' in i ? i.label : i))).toEqual(['explorer.menu.copyPath', 'explorer.menu.copyRelativePath'])
    expect(none.download).not.toHaveBeenCalled()
    for (const i of file) if (typeof i === 'object' && 'onSelect' in i && i.disabled !== true) i.onSelect()
    expect(open).toHaveBeenCalledTimes(1)
    expect(copy.mock.calls).toEqual([['/srv/repo/src/a.ts'], ['src/a.ts']])
  })
  it('names the project and its Runtime in the header, and draws the rows it was given with their change marks', async () => {
    const { ServerExplorer } = await load()
    const { emptyServerTree, toggled, withListing } = await import('../lib/serverTree')
    let tree = withListing(emptyServerTree(), '', { ok: true, value: { entries: [{ name: 'src', kind: 'dir', mtime: 'm' }, { name: 'README.md', kind: 'file', mtime: 'm' }], truncated: false } })
    tree = withListing(toggled(tree, 'src'), 'src', { ok: true, value: { entries: [{ name: 'a.ts', kind: 'file', mtime: 'm' }], truncated: false } })
    const html = renderToStaticMarkup(
      React.createElement(ServerExplorer, {
        root: box,
        source,
        platform: 'linux',
        picker,
        refreshKey: 0,
        onOpenFile: () => {},
        onClose: () => {},
        onOutside: () => {},
        initial: { tree, files: [{ id: 'f1', path: 'src/a.ts', status: 'modified' }] }
      })
    )
    expect(html).toContain('repo')
    expect(html).toContain('build-box')
    expect(html.indexOf('src')).toBeLessThan(html.indexOf('a.ts'))
    expect(html.indexOf('a.ts')).toBeLessThan(html.indexOf('README.md'))
    expect(html).toMatch(/fx-git-mark git-modified[^>]*>M</)
    expect(html).toMatch(/fx-git-count[^>]*>1</)
    expect(html).not.toMatch(/explorer\.menu\.(newFile|newFolder|rename|delete)/)
  })
  // Server file operations design: the header's buttons, the delete question and the undo key
  it('the header has new file, new folder and deleted items for a full-control pairing', async () => {
    const { ServerExplorer } = await load()
    const props = { root: box, source, platform: 'linux', picker, refreshKey: 0, onOpenFile: () => {}, onClose: () => {}, onOutside: () => {}, initial: { tree: (await import('../lib/serverTree')).emptyServerTree(), files: [] } }
    const caps = { ops: true, watch: true, chunk: true }
    const full = renderToStaticMarkup(React.createElement(ServerExplorer, { ...props, caps, permission: 'full-control' as const }))
    for (const k of ['explorer.menu.newFile', 'explorer.menu.newFolder', 'workspace.server.menu.history']) expect(full, k).toContain(`aria-label="${k}"`)
    const ro = renderToStaticMarkup(React.createElement(ServerExplorer, { ...props, caps, permission: 'read-only' as const }))
    expect(ro).not.toContain('aria-label="explorer.menu.newFile"')
    expect(ro).toContain('aria-label="workspace.server.menu.history"')
  })
  it('the delete confirm uses the local keys, with an undo hint that names the deleted items window (real check)', () => {
    const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
    expect(src).toContain("t('workspace.server.delete.undoHint', { mod: modKey() })")
    expect(src).not.toContain("t('files.delete.undoHint'")
    expect(src).toMatch(/row\.kind === 'dir' \? t\('files\.delete\.confirmDirAll', \{ name: row\.name, undoHint \}\) : t\('files\.delete\.confirmOne', \{ name: row\.name, undoHint \}\)/)
    expect(src).toContain("snapshotSkipNotices(skipped, 'delete')")
  })
  it('publishes its folders to the watch, reads again the ones an answer names, and polls only while no watch runs', () => {
    const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
    expect(src).toContain('setWatchedDirs(watchKey, watchedDirs(tree))')
    expect(src).toMatch(/subscribeWatch\(watchKey, \(dirs\) =>/)
    expect(src).toMatch(/document\.hasFocus\(\) && !linkRef\.current\.down && !watchActive\(watchKey\)/)
    expect(src).toContain('CHANGES_EVERY_MS = 5_000')
  })
  it('shows the downloads strip below the tree', () => {
    const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
    expect(src.indexOf('<ServerDownloadsStrip />')).toBeGreaterThan(src.indexOf('className="fx-tree'))
  })
  it('Ctrl+Z pops this project\'s undo', () => {
    const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
    expect(src).toMatch(/\(ev\.ctrlKey \|\| ev\.metaKey\) && !ev\.shiftKey && !ev\.altKey && ev\.key\.toLowerCase\(\) === 'z'/)
    expect(src).toContain('popServerUndo(undoKey)')
  })
  it('says the top folder cannot be read, offline in its own words', async () => {
    const { ServerExplorer } = await load()
    const { emptyServerTree, withListing } = await import('../lib/serverTree')
    const tree = withListing(emptyServerTree(), '', { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })
    const html = renderToStaticMarkup(
      React.createElement(ServerExplorer, { root: box, source, platform: 'linux', picker, refreshKey: 0, onOpenFile: () => {}, onClose: () => {}, onOutside: () => {}, initial: { tree, files: [] } })
    )
    expect(html).toContain('workspace.server.picker.offline')
  })
})

describe('ServerExplorer reads (review M4, M13, M11)', () => {
  const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
  it('a new root resets and reads once; a refresh key moved since reads the open folders; a mount with a moved key reads once', async () => {
    const { explorerReads } = await import('./ServerExplorer')
    expect(explorerReads(null, { rootKey: 'k', refreshKey: 3 })).toBe('reset')
    expect(explorerReads({ rootKey: 'k', refreshKey: 3 }, { rootKey: 'k', refreshKey: 4 })).toBe('refresh')
    expect(explorerReads({ rootKey: 'k', refreshKey: 3 }, { rootKey: 'k2', refreshKey: 4 })).toBe('reset')
    expect(explorerReads({ rootKey: 'k', refreshKey: 3 }, { rootKey: 'k', refreshKey: 3 })).toBe('none')
    // one effect decides, and a reset empties the tree the next refresh reads from before it lists
    expect(src).toMatch(/const what = explorerReads\(lastReads\.current, next\)/)
    expect(src).toMatch(/treeRef\.current = empty\s*setTree\(empty\)/)
    expect(src).not.toMatch(/\}, \[refreshKey\]\)/)
  })
  it('a new root reads its top and its changes once: the poll does not read them again at once (final review m4)', () => {
    expect(src).toMatch(/pollWhileVisible\([\s\S]*?SERVER_TREE_POLL_MS,\s*document,\s*\{ immediate: false \}\s*\)/)
  })
  it('each changes answer reaches onChanges', () => {
    expect(src).toContain('onChangesRef.current?.(a.value)')
  })
  it('the server chips and rows use the theme hover token, not one no theme sets', () => {
    expect(readFileSync(join(__dirname, '..', 'styles.css'), 'utf8')).not.toContain('--bg-hover')
  })
})

describe('ServerExplorer notes and outside rows (review M10, M9)', () => {
  it('a folder that failed to list or was cut shows one note row under it', async () => {
    const { ServerExplorer } = await load()
    const { emptyServerTree, toggled, withListing } = await import('../lib/serverTree')
    let tree = withListing(emptyServerTree(), '', { ok: true, value: { entries: [{ name: 'src', kind: 'dir', mtime: 'm' }, { name: 'a.md', kind: 'file', mtime: 'm' }], truncated: true } })
    tree = withListing(toggled(tree, 'src'), 'src', { ok: false, failure: { status: 403, code: 'FILE_ACCESS_DENIED', message: 'denied', offline: false } })
    const html = renderToStaticMarkup(
      React.createElement(ServerExplorer, { root: box, source, platform: 'linux', picker, refreshKey: 0, onOpenFile: () => {}, onClose: () => {}, onOutside: () => {}, initial: { tree, files: [] } })
    )
    expect(html).toContain('workspace.server.explorer.listFailed')
    expect(html).toContain('workspace.server.explorer.listCut{&quot;count&quot;:2}')
  })
  it('opening an outside row calls onOutside and opens no tab', async () => {
    const { openServerRow } = await load()
    const a = { toggle: vi.fn(), openFile: vi.fn(), outside: vi.fn() }
    openServerRow({ rel: 'away', name: 'away', depth: 0, kind: 'file', outside: true }, a)
    expect(a.outside).toHaveBeenCalledTimes(1)
    expect(a.openFile).not.toHaveBeenCalled()
    openServerRow({ rel: 'a.ts', name: 'a.ts', depth: 0, kind: 'file', outside: false }, a)
    expect(a.openFile).toHaveBeenCalledWith('a.ts')
    openServerRow({ rel: 'src', name: 'src', depth: 0, kind: 'dir', outside: false }, a)
    expect(a.toggle).toHaveBeenCalledTimes(1)
    openServerRow({ rel: '\u0000note:', name: '', depth: 0, kind: 'note', outside: false, note: 'cut', count: 1 }, a)
    expect(a.openFile).toHaveBeenCalledTimes(1)
    expect(a.toggle).toHaveBeenCalledTimes(1)
  })
})

describe('ServerExplorer keyboard view and outside folders (final review I3, m10)', () => {
  const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
  it('a row the keys moved to out of sight is scrolled into view, by the least move', async () => {
    const { rowScrollTop } = await load()
    // below the view: its bottom meets the view's bottom
    expect(rowScrollTop(500, 22, 0, 200)).toBe(322)
    // above it: its top meets the view's top
    expect(rowScrollTop(10, 22, 100, 200)).toBe(10)
    // in view: nothing moves
    expect(rowScrollTop(120, 22, 100, 200)).toBe(100)
    // a key that moves the selection asks for it, and the row is found by its path
    expect(src).toMatch(/setSelected\(r\.selected\)\s*setRevealTick\(\(n\) => n \+ 1\)/)
    expect(src).toContain('data-rel={row.rel}')
    expect(src).toContain("aria-selected={selectedRow === row.rel}")
  })
  it('opening an outside folder says why and lists nothing', async () => {
    const { openServerRow } = await load()
    const a = { toggle: vi.fn(), openFile: vi.fn(), outside: vi.fn() }
    openServerRow({ rel: 'away', name: 'away', depth: 0, kind: 'dir', outside: true }, a)
    expect(a.outside).toHaveBeenCalledTimes(1)
    expect(a.toggle).not.toHaveBeenCalled()
    // a click on a folder goes the same way
    expect(src).toMatch(/if \(row\.kind === 'dir'\) open\(row\)/)
  })

  // Plugin "remote unsupported" marks (design 2026-12-23): a file a plugin's panel would offer to open on this computer
  // gets the App's lines after the explorer's own, and a folder or the empty area gets none
  it('adds what the App says about plugins after its own items, for a file row only', () => {
    const src = readFileSync(join(__dirname, 'ServerExplorer.tsx'), 'utf8')
    expect(src).toMatch(/openWith\?: \(rel: string\) => MenuItem\[\]/)
    expect(src).toMatch(/items=\{\[\s*\.\.\.serverMenuItems\([\s\S]*?\),\s*\.\.\.\(menu\.row\?\.kind === 'file' && openWith \? openWith\(menu\.row\.rel\) : \[\]\)\s*\]\}/)
  })
})
