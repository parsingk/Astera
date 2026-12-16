// The explorer's opened folders (design: Security): only main's folder dialog adds one, a forgotten one allows nothing.
import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'
import { registerExplorerFolderIpc, explorerFolderRoot } from './explorerFolders'

const P = (p: string): string => path.resolve(p)

type Presence = 'present' | 'missing' | 'unreachable'

function setup(o: { opened?: string[]; picked?: string | null; presence?: Record<string, Presence> } = {}) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const opened = (o.opened ?? []).map(P)
  const store = {
    list: vi.fn(() => [...opened]),
    has: vi.fn((r: string) => opened.includes(P(r))),
    add: vi.fn(async (r: string) => void opened.unshift(P(r))),
    touch: vi.fn(async () => {}),
    remove: vi.fn(async (r: string) => {
      const i = opened.indexOf(P(r))
      if (i >= 0) opened.splice(i, 1)
    }),
  }
  const pickFolder = vi.fn(async () => (o.picked === undefined ? null : o.picked === null ? null : P(o.picked)))
  const presence = vi.fn(async (p: string): Promise<Presence> => o.presence?.[p] ?? 'present')
  registerExplorerFolderIpc({ handle: (c, fn) => void handlers.set(c, fn) }, { folders: store, pickFolder, presence })
  const call = (channel: string, ...a: unknown[]) => handlers.get(channel)!({}, ...a)
  return { call, store, pickFolder, presence }
}

describe('explorer opened folders', () => {
  it('openFolder adds only what the folder dialog chose', async () => {
    const t = setup({ picked: '/picked' })
    await expect(t.call('explorer.openFolder', P('/evil'))).resolves.toBe(P('/picked'))
    expect(t.store.add).toHaveBeenCalledTimes(1)
    expect(t.store.add).toHaveBeenCalledWith(P('/picked'))
  })

  it('openFolder answers null and adds nothing when the dialog is cancelled', async () => {
    const t = setup({ picked: null })
    await expect(t.call('explorer.openFolder')).resolves.toBeNull()
    expect(t.store.add).not.toHaveBeenCalled()
  })

  it('folders lists the store with presence', async () => {
    const a = P('/a')
    const b = P('/b')
    const c = P('/c')
    const t = setup({ opened: ['/a', '/b', '/c'], presence: { [b]: 'missing', [c]: 'unreachable' } })
    await expect(t.call('explorer.folders')).resolves.toEqual([
      { path: a, missing: false, unreachable: false },
      { path: b, missing: true, unreachable: false },
      { path: c, missing: false, unreachable: true },
    ])
  })

  it('forgetFolder refuses a path not on the list', async () => {
    const t = setup({ opened: ['/notes'] })
    await expect(t.call('explorer.forgetFolder', P('/other'))).rejects.toThrow('explorer: not an opened folder')
    expect(t.store.remove).not.toHaveBeenCalled()
    await t.call('explorer.forgetFolder', P('/notes'))
    expect(t.store.remove).toHaveBeenCalledWith(P('/notes'))
  })

  it('useFolder touches a listed path and leaves an unlisted one alone', async () => {
    const t = setup({ opened: ['/notes'] })
    await t.call('explorer.useFolder', P('/notes'))
    await t.call('explorer.useFolder', P('/other'))
    expect(t.store.touch).toHaveBeenCalledTimes(1)
    expect(t.store.touch).toHaveBeenCalledWith(P('/notes'))
  })

  it('a forgotten folder allows nothing', async () => {
    const t = setup({ opened: ['/notes'] })
    expect(explorerFolderRoot(t.store.list(), P('/notes/a.md'))).toBe(P('/notes'))
    await t.call('explorer.forgetFolder', P('/notes'))
    expect(explorerFolderRoot(t.store.list(), P('/notes/a.md'))).toBeUndefined()
  })

  it('explorerFolderRoot finds the listed folder holding a path', () => {
    expect(explorerFolderRoot([P('/notes')], P('/notes/a/b.md'))).toBe(P('/notes'))
    expect(explorerFolderRoot([P('/notes')], P('/notes-old/x'))).toBeUndefined()
  })

  it('explorerFolderRoot finds the folder for the folder path itself', () => {
    expect(explorerFolderRoot([P('/notes')], P('/notes'))).toBe(P('/notes'))
  })

  it.runIf(process.platform === 'win32')('explorerFolderRoot finds a listed drive root for a path inside it', () => {
    expect(explorerFolderRoot(['E:\\'], 'E:\\notes\\a.md')).toBe('E:\\')
  })

  it.runIf(process.platform === 'win32')('explorerFolderRoot finds a path that differs only in case on win32', () => {
    expect(explorerFolderRoot(['C:\\Notes'], 'c:\\notes\\a.md')).toBe('C:\\Notes')
  })
})
