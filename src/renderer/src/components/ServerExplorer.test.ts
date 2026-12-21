// Remote workspace screens design §2.4: the explorer on a server project. Its menu offers open and the two copies and
// nothing that changes the server; its header names the project and the Runtime.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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
  image: never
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
    const file = serverMenuItems({ rel: 'src/a.ts', name: 'a.ts', depth: 1, kind: 'file', outside: false }, box, 'linux', { open, copy }, t)
    expect(file.map((i) => (typeof i === 'object' && 'label' in i ? i.label : i))).toEqual(['workspace.server.menu.open', 'explorer.menu.copyPath', 'explorer.menu.copyRelativePath'])
    const folder = serverMenuItems({ rel: 'src', name: 'src', depth: 0, kind: 'dir', outside: false }, box, 'linux', { open, copy }, t)
    expect(folder.map((i) => (typeof i === 'object' && 'label' in i ? i.label : i))).toEqual(['explorer.menu.copyPath', 'explorer.menu.copyRelativePath'])
    for (const i of file) if (typeof i === 'object' && 'onSelect' in i) i.onSelect()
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
  it('says the top folder cannot be read, offline in its own words', async () => {
    const { ServerExplorer } = await load()
    const { emptyServerTree, withListing } = await import('../lib/serverTree')
    const tree = withListing(emptyServerTree(), '', { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })
    const html = renderToStaticMarkup(
      React.createElement(ServerExplorer, { root: box, source, platform: 'linux', picker, refreshKey: 0, onOpenFile: () => {}, onClose: () => {}, initial: { tree, files: [] } })
    )
    expect(html).toContain('workspace.server.picker.offline')
  })
})
