// Server file operations design: the explorer's pure rules on a server project. Names by the server's own rules, the
// menu by what the pairing and the Runtime allow, an undo stack per project, and a path moved with a rename.
import { describe, expect, it, vi } from 'vitest'
import type { MenuItem } from '../components/ContextMenu'
import type { ServerRow } from './serverTree'
import type { RemoteRoot } from './workspaceRoot'
import type { ServerSource } from './serverSource'
import { popServerUndo, pushServerUndo, rebaseRel, serverMenuItems, undoServerOp, validateServerName, type ServerMenuActions } from './serverOps'

const box: RemoteRoot = { kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const t = (k: string): string => k
const labels = (items: MenuItem[]): string[] => items.map((i) => (i === 'separator' ? '-' : 'label' in i ? i.label : 'heading'))
const actions = (): ServerMenuActions => ({
  open: vi.fn(),
  copy: vi.fn(),
  newFile: vi.fn(),
  newFolder: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  download: vi.fn(),
  history: vi.fn()
})
const file: ServerRow = { rel: 'src/a.ts', name: 'a.ts', depth: 1, kind: 'file', outside: false }
const folder: ServerRow = { rel: 'src', name: 'src', depth: 0, kind: 'dir', outside: false }
const all = { ops: true, chunk: true, write: true }

describe('validateServerName', () => {
  it('refuses : on win32 and allows it on linux', () => {
    expect(validateServerName('a:b', 'win32')?.key).toBe('files.validate.badChar')
    expect(validateServerName('a:b', 'linux')).toBeNull()
    expect(validateServerName('CON', 'linux')).toBeNull()
    expect(validateServerName('name.', 'linux')).toBeNull()
    expect(validateServerName('CON', 'win32')?.key).toBe('files.validate.windowsReserved')
  })
  it('refuses empty, dot names, slashes, NUL and 256 bytes everywhere', () => {
    for (const platform of ['linux', 'darwin', undefined]) {
      expect(validateServerName('', platform)?.key).toBe('files.validate.empty')
      expect(validateServerName('.', platform)?.key).toBe('files.validate.reserved')
      expect(validateServerName('..', platform)?.key).toBe('files.validate.reserved')
      expect(validateServerName('a/b', platform)?.key).toBe('files.validate.separator')
      expect(validateServerName('a\\b', platform)?.key).toBe('files.validate.separator')
      expect(validateServerName('a\u0000b', platform)).toEqual({ key: 'files.validate.badChar', params: { char: 'U+0000' } })
      expect(validateServerName('가'.repeat(86), platform)?.key).toBe('files.validate.tooLong')
      expect(validateServerName('a'.repeat(255), platform)).toBeNull()
    }
  })
})

describe('serverMenuItems', () => {
  it('menu for a file, a folder and the empty space', () => {
    const a = actions()
    expect(labels(serverMenuItems(file, box, 'linux', a, all, t))).toEqual([
      'workspace.server.menu.open',
      '-',
      'explorer.menu.newFile',
      'explorer.menu.newFolder',
      '-',
      'explorer.menu.rename',
      'explorer.menu.delete',
      '-',
      'workspace.server.menu.download',
      '-',
      'explorer.menu.copyPath',
      'explorer.menu.copyRelativePath'
    ])
    expect(labels(serverMenuItems(folder, box, 'linux', a, all, t))).toEqual([
      'explorer.menu.newFile',
      'explorer.menu.newFolder',
      '-',
      'explorer.menu.rename',
      'explorer.menu.delete',
      '-',
      'explorer.menu.copyPath',
      'explorer.menu.copyRelativePath'
    ])
    expect(labels(serverMenuItems(null, box, 'linux', a, all, t))).toEqual(['explorer.menu.newFile', 'explorer.menu.newFolder', '-', 'workspace.server.menu.history'])
    for (const i of serverMenuItems(file, box, 'linux', a, all, t)) if (i !== 'separator' && 'onSelect' in i) i.onSelect()
    expect(vi.mocked(a.copy).mock.calls).toEqual([['/srv/repo/src/a.ts'], ['src/a.ts']])
    for (const k of ['open', 'newFile', 'newFolder', 'rename', 'remove', 'download'] as const) expect(a[k], k).toHaveBeenCalledTimes(1)
  })
  it('a read-only pairing has no new, rename or delete', () => {
    const ro = { ops: true, chunk: true, write: false }
    expect(labels(serverMenuItems(file, box, 'linux', actions(), ro, t))).toEqual([
      'workspace.server.menu.open',
      '-',
      'workspace.server.menu.download',
      '-',
      'explorer.menu.copyPath',
      'explorer.menu.copyRelativePath'
    ])
    expect(labels(serverMenuItems(null, box, 'linux', actions(), ro, t))).toEqual(['workspace.server.menu.history'])
  })
  it('an older Runtime shows them disabled with the update title', () => {
    const items = serverMenuItems(file, box, 'linux', actions(), { ops: false, chunk: false, write: true }, t)
    const byLabel = new Map(items.flatMap((i) => (i !== 'separator' && 'onSelect' in i ? [[i.label, i] as const] : [])))
    for (const k of ['explorer.menu.newFile', 'explorer.menu.newFolder', 'explorer.menu.rename', 'explorer.menu.delete', 'workspace.server.menu.download'])
      expect(byLabel.get(k), k).toMatchObject({ disabled: true, title: 'workspace.server.ops.update' })
    expect(byLabel.get('workspace.server.menu.open')?.disabled).toBeUndefined()
    const space = serverMenuItems(null, box, 'linux', actions(), { ops: false, chunk: false, write: true }, t)
    expect(space.find((i) => i !== 'separator' && 'label' in i && i.label === 'workspace.server.menu.history')).toMatchObject({ disabled: true })
  })
})

const never = <T,>(): Promise<T> => Promise.reject(new Error('not called'))
const sourceWith = (over: Partial<ServerSource>): ServerSource => ({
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
  gitPush: never,
  ...over
})

describe('undoServerOp', () => {
  it('undo of created removes, of renamed renames back, of deleted restores', async () => {
    const rm = vi.fn(async () => ({ ok: true as const, value: { history: { id: 'h9' } } }))
    const rename = vi.fn(async () => ({ ok: true as const, value: {} }))
    const restore = vi.fn(async () => ({ ok: true as const, value: { path: 'gone.txt' } }))
    const s = sourceWith({ rm, rename, restore })
    expect(await undoServerOp(s, { kind: 'created', rel: 'new.txt' })).toEqual({ ok: true, notices: [] })
    expect(await undoServerOp(s, { kind: 'renamed', from: 'a.txt', to: 'b.txt' })).toEqual({ ok: true, notices: [] })
    expect(await undoServerOp(s, { kind: 'deleted', id: 'h1', rel: 'gone.txt' })).toEqual({ ok: true, notices: [] })
    expect(rm).toHaveBeenCalledWith('new.txt')
    expect(rename).toHaveBeenCalledWith('b.txt', 'a.txt')
    expect(restore).toHaveBeenCalledWith('h1')
  })
  it('undo of a removal past the cap answers files.undo.permanentTooLarge', async () => {
    const s = sourceWith({ rm: async () => ({ ok: true as const, value: { history: { skipped: 'too-large' as const } } }) })
    expect(await undoServerOp(s, { kind: 'created', rel: 'big' })).toEqual({ ok: true, notices: [{ key: 'files.undo.permanentTooLarge' }] })
    const f = sourceWith({ rm: async () => ({ ok: true as const, value: { history: { skipped: 'failed' as const } } }) })
    expect(await undoServerOp(f, { kind: 'created', rel: 'big' })).toEqual({ ok: true, notices: [{ key: 'files.undo.permanentSnapshotFailed' }] })
    const failure = { status: 409, code: 'FILE_EXISTS', message: 'x', offline: false }
    const r = sourceWith({ rename: async () => ({ ok: false as const, failure }) })
    expect(await undoServerOp(r, { kind: 'renamed', from: 'a', to: 'b' })).toEqual({ ok: false, failure })
  })
  it('the stack is per project and pops newest first', () => {
    pushServerUndo('rt_box\u0000p1', { kind: 'created', rel: 'a' })
    pushServerUndo('rt_box\u0000p1', { kind: 'created', rel: 'b' })
    pushServerUndo('rt_box\u0000p2', { kind: 'created', rel: 'c' })
    expect(popServerUndo('rt_box\u0000p1')).toEqual({ kind: 'created', rel: 'b' })
    expect(popServerUndo('rt_box\u0000p1')).toEqual({ kind: 'created', rel: 'a' })
    expect(popServerUndo('rt_box\u0000p1')).toBeNull()
    expect(popServerUndo('rt_box\u0000p2')).toEqual({ kind: 'created', rel: 'c' })
  })
})

describe('rebaseRel', () => {
  it('rebaseRel moves a path at or under from and leaves the rest', () => {
    expect(rebaseRel('src', 'src', 'lib')).toBe('lib')
    expect(rebaseRel('src/a/b.ts', 'src', 'lib')).toBe('lib/a/b.ts')
    expect(rebaseRel('src2/a.ts', 'src', 'lib')).toBeNull()
    expect(rebaseRel('other.ts', 'src', 'lib')).toBeNull()
    expect(rebaseRel('a.ts', 'a.ts', 'sub/a.ts')).toBe('sub/a.ts')
  })
})
