// The Git panel's IPC and its root rule (design §2): a work tree is read only when the path guard allows it, it is an
// opened repository, or main itself resolved it from one of those; and only main's folder dialog adds an opened one.
import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'
import { registerGitPanelIpc, type GitPanelIpcDeps } from './ipc'

const P = (p: string): string => path.resolve(p)

function setup(o: { allowed?: string[]; opened?: string[]; top?: Record<string, string | null>; picked?: string | null } = {}) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const allowed = (o.allowed ?? []).map(P)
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
  const reads = {
    repoTop: vi.fn(async (dir: string) => {
      const t = o.top?.[P(dir)]
      return t === undefined ? P(dir) : t === null ? null : P(t)
    }),
    readStatus: vi.fn(async () => ({ branch: 'main', head: 'h', upstream: null, ahead: null, behind: null, entries: [], total: 0 })),
    readLogPage: vi.fn(async () => ({ rows: [], more: false })),
    readRefs: vi.fn(async () => ({ branches: [], remotes: [], tags: [], stashes: [] })),
    readCommitDetail: vi.fn(async () => null),
    readDiff: vi.fn(async () => ({ diff: '', truncated: false, binary: false })),
    readWorkTrees: vi.fn(async (root: string) => [
      { path: P(root), branch: 'main', main: true },
      { path: P('/elsewhere/wt'), branch: 'side', main: false },
    ]),
  }
  const watcher = { watch: vi.fn(async () => {}), unwatch: vi.fn(async () => {}) }
  const deps: GitPanelIpcDeps = {
    assertAllowedPath: async (p: string) => {
      if (!allowed.some((a) => P(p) === a || P(p).startsWith(a + path.sep))) throw new Error('path not allowed')
      return p
    },
    opened: store,
    pickFolder: vi.fn(async () => (o.picked === undefined ? null : o.picked)),
    watcher,
    reads,
    gitInstalled: vi.fn(async () => true),
    presence: vi.fn(async (p: string) => (p === P('/gone') ? 'missing' : p === P('/nas') ? 'unreachable' : 'present')),
  }
  registerGitPanelIpc({ handle: (c, fn) => void handlers.set(c, fn) }, deps)
  const call = (channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve().then(() => handlers.get(channel)!({}, ...args))
  return { call, store, reads, watcher, deps, handlers }
}

describe('Git panel IPC', () => {
  it('refuses a root that is neither allowed, opened nor granted', async () => {
    const { call, reads } = setup()
    await expect(call('gitPanel.status', P('/x'))).rejects.toThrow('gitPanel: root not allowed')
    expect(reads.readStatus).not.toHaveBeenCalled()
  })

  it('reads an allowed root', async () => {
    const { call } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.status', P('/repo'))).resolves.toMatchObject({ branch: 'main' })
  })

  it('repoOf on an allowed subfolder grants its top level', async () => {
    const { call } = setup({ allowed: ['/repo/app'], top: { [P('/repo/app')]: '/repo' } })
    await expect(call('gitPanel.status', P('/repo'))).rejects.toThrow('gitPanel: root not allowed')
    expect(await call('gitPanel.repoOf', P('/repo/app'))).toEqual({ root: P('/repo') })
    await expect(call('gitPanel.status', P('/repo'))).resolves.toBeTruthy()
  })

  it('repoOf refuses a project the path guard refuses, and says when it is not a repository', async () => {
    const { call } = setup({ allowed: ['/plain'], top: { [P('/plain')]: null } })
    await expect(call('gitPanel.repoOf', P('/other'))).rejects.toThrow('path not allowed')
    expect(await call('gitPanel.repoOf', P('/plain'))).toEqual({ notRepo: true })
  })

  it('workTrees grants each work tree', async () => {
    const { call } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.status', P('/elsewhere/wt'))).rejects.toThrow('gitPanel: root not allowed')
    await call('gitPanel.workTrees', P('/repo'))
    await expect(call('gitPanel.status', P('/elsewhere/wt'))).resolves.toBeTruthy()
  })

  it('an opened repository is readable without a session', async () => {
    const { call } = setup({ opened: ['/opened'] })
    await expect(call('gitPanel.status', P('/opened'))).resolves.toBeTruthy()
  })

  it('lists the opened repositories and says which folders are gone or cannot be reached', async () => {
    const { call } = setup({ opened: ['/a', '/gone', '/nas'] })
    expect(await call('gitPanel.opened')).toEqual([
      { root: P('/a'), missing: false, unreachable: false },
      { root: P('/gone'), missing: true, unreachable: false },
      { root: P('/nas'), missing: false, unreachable: true },
    ])
  })

  it('runs no git in an opened repository whose folder cannot be reached (a sleeping network share)', async () => {
    const { call, reads, watcher } = setup({ opened: ['/nas'] })
    await expect(call('gitPanel.status', P('/nas'))).rejects.toThrow('gitPanel: repository cannot be reached')
    await expect(call('gitPanel.watch', P('/nas'))).rejects.toThrow('gitPanel: repository cannot be reached')
    expect(reads.readStatus).not.toHaveBeenCalled()
    expect(watcher.watch).not.toHaveBeenCalled()
  })

  it('openRepo adds only what the folder dialog chose', async () => {
    const { call, store } = setup({ picked: P('/picked/sub'), top: { [P('/picked/sub')]: '/picked' } })
    expect(await call('gitPanel.openRepo', P('/evil'))).toEqual({ root: P('/picked') })
    expect(store.add).toHaveBeenCalledTimes(1)
    expect(store.add).toHaveBeenCalledWith(P('/picked'))
    await expect(call('gitPanel.status', P('/picked'))).resolves.toBeTruthy()
  })

  it('openRepo on a folder outside any repository answers notRepo and adds nothing', async () => {
    const { call, store } = setup({ picked: P('/plain'), top: { [P('/plain')]: null } })
    expect(await call('gitPanel.openRepo')).toEqual({ notRepo: true })
    expect(store.add).not.toHaveBeenCalled()
  })

  it('openRepo answers null when the dialog is cancelled', async () => {
    const { call, store } = setup({ picked: null })
    expect(await call('gitPanel.openRepo')).toBeNull()
    expect(store.add).not.toHaveBeenCalled()
  })

  it('forget refuses a root not in the store', async () => {
    const { call, store } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.forget', P('/repo'))).rejects.toThrow('gitPanel: not an opened repository')
    expect(store.remove).not.toHaveBeenCalled()
  })

  it('forget stops a root that only the list allowed', async () => {
    const { call } = setup({ opened: ['/opened'] })
    await call('gitPanel.status', P('/opened'))
    await call('gitPanel.forget', P('/opened'))
    await expect(call('gitPanel.status', P('/opened'))).rejects.toThrow('gitPanel: root not allowed')
  })

  it('forget leaves a grant the project made: the project above a subfolder still reads', async () => {
    const { call } = setup({ allowed: ['/repo/app'], opened: ['/repo'], top: { [P('/repo/app')]: '/repo' } })
    await call('gitPanel.repoOf', P('/repo/app'))
    await call('gitPanel.forget', P('/repo'))
    await expect(call('gitPanel.status', P('/repo'))).resolves.toBeTruthy()
  })

  it('diff refuses a path outside the root and a hash that is not hex', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    const root = P('/repo')
    await expect(call('gitPanel.diff', { root, side: 'working', path: '../x' })).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.diff', { root, side: 'working', path: '.' })).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.diff', { root, side: 'working', path: 'a.txt', oldPath: '../../b' })).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.diff', { root, side: { commit: '--output=x' }, path: 'a.txt' })).rejects.toThrow('gitPanel: hash')
    await expect(call('gitPanel.diff', { root, side: 'other', path: 'a.txt' })).rejects.toThrow('gitPanel: side')
    await expect(call('gitPanel.detail', root, 'HEAD')).rejects.toThrow('gitPanel: hash')
    expect(reads.readDiff).not.toHaveBeenCalled()
    await call('gitPanel.diff', { root, side: { commit: 'abc1234' }, path: 'dir/a.txt', oldPath: 'b.txt' })
    expect(reads.readDiff).toHaveBeenCalledWith({ root, side: { commit: 'abc1234' }, path: 'dir/a.txt', oldPath: 'b.txt' })
  })

  it('log takes a page offset and a scope', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.log', P('/repo'), { skip: -1, scope: 'all' })).rejects.toThrow('gitPanel: page')
    await expect(call('gitPanel.log', P('/repo'), { skip: 0, scope: 'some' })).rejects.toThrow('gitPanel: page')
    await call('gitPanel.log', P('/repo'), { skip: 500, scope: 'current' })
    expect(reads.readLogPage).toHaveBeenCalledWith(P('/repo'), { skip: 500, scope: 'current' })
  })

  it('log takes a row count up to the cap, as a whole number', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    for (const count of [0, 1.5, 5001, '10']) {
      await expect(call('gitPanel.log', P('/repo'), { skip: 0, scope: 'all', count })).rejects.toThrow('gitPanel: page')
    }
    await call('gitPanel.log', P('/repo'), { skip: 0, scope: 'all', count: 5000 })
    expect(reads.readLogPage).toHaveBeenCalledWith(P('/repo'), { skip: 0, scope: 'all', count: 5000 })
  })

  it('watches only a root the rule accepts', async () => {
    const { call, watcher } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.watch', P('/x'))).rejects.toThrow('gitPanel: root not allowed')
    await call('gitPanel.watch', P('/repo'))
    expect(watcher.watch).toHaveBeenCalledWith(P('/repo'))
    await call('gitPanel.unwatch')
    expect(watcher.unwatch).toHaveBeenCalled()
  })

  it('says whether git is installed', async () => {
    const { call } = setup()
    expect(await call('gitPanel.probe')).toEqual({ installed: true })
  })
})
