// The Git panel's IPC and its root rule (design §2): a work tree is read only when the path guard allows it, it is an
// opened repository, or main itself resolved it from one of those; and only main's folder dialog adds an opened one.
import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'
import type { GitWriteEvent } from '../../core/git/panelTypes'
import { registerGitPanelIpc, type GitPanelIpcDeps } from './ipc'

const P = (p: string): string => path.resolve(p)

function setup(o: { allowed?: string[]; opened?: string[]; top?: Record<string, string | null>; picked?: string | null; holdFetch?: boolean } = {}) {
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
    readStashDetail: vi.fn(async () => null),
    readDiff: vi.fn(async () => ({ diff: '', truncated: false, binary: false })),
    readWorkTrees: vi.fn(async (root: string) => [
      { path: P(root), branch: 'main', main: true },
      { path: P('/elsewhere/wt'), branch: 'side', main: false },
    ]),
    readAmendInfo: vi.fn(async () => ({ message: 'm', upstream: null, pushed: false })),
    readRemoteNames: vi.fn(async () => ['origin', 'mirror']),
    readPullRebase: vi.fn(async () => true),
    readOperation: vi.fn(async () => ({ kind: 'merge' as const })),
    readLeaving: vi.fn(async () => ({ commits: 2, untracked: [] })),
  }
  const ok = { ok: true } as const
  const writes = {
    stage: vi.fn(async () => ok),
    unstage: vi.fn(async () => ok),
    discard: vi.fn(async () => ok),
    applyLines: vi.fn(async () => ok),
    commit: vi.fn(async () => ok),
  }
  /** Each fetch's signal, kept so a test can see it aborted; a fetch waits until the test lets it go. */
  const fetchSignals: AbortSignal[] = []
  let releaseFetch: () => void = () => {}
  const fetchGate = new Promise<void>((r) => (releaseFetch = r))
  const remotes = {
    fetch: vi.fn(async (_root: string, _o: { prune: boolean }, signal: AbortSignal) => {
      fetchSignals.push(signal)
      if (o.holdFetch) await fetchGate
      return signal.aborted ? ({ ok: false, reason: 'cancelled', output: '' } as const) : ok
    }),
    pull: vi.fn(async () => ok),
    push: vi.fn(async () => ok),
    deleteRemoteRef: vi.fn(async () => ok),
    addRemote: vi.fn(async () => ok),
    renameRemote: vi.fn(async () => ok),
    removeRemote: vi.fn(async () => ok),
  }
  const refWrites = {
    checkout: vi.fn(async () => ok),
    createBranch: vi.fn(async () => ok),
    renameBranch: vi.fn(async () => ok),
    deleteBranch: vi.fn(async () => ok),
    createTag: vi.fn(async () => ok),
    deleteTag: vi.fn(async () => ok),
  }
  const operations = {
    merge: vi.fn(async () => ok),
    rebase: vi.fn(async () => ok),
    cherryPick: vi.fn(async () => ok),
    revert: vi.fn(async () => ok),
    reset: vi.fn(async () => ok),
    continueOperation: vi.fn(async () => ok),
    abortOperation: vi.fn(async () => ok),
    skipOperation: vi.fn(async () => ok),
    resolveSide: vi.fn(async () => ok),
    markResolved: vi.fn(async () => ok),
  }
  const stash = {
    stashSave: vi.fn(async () => ok),
    applyStash: vi.fn(async () => ok),
    dropStash: vi.fn(async () => ok),
    stashSwitch: vi.fn(async () => ok),
  }
  const history = {
    searchCommits: vi.fn(async () => ({ rows: [], capped: false })),
    readFileHistory: vi.fn(async () => ({ rows: [], paths: {}, capped: false })),
    readCompare: vi.fn(async () => null),
    readBlame: vi.fn(async () => null),
  }
  const rebase = {
    readRebasePlan: vi.fn(async () => null),
    interactiveRebase: vi.fn(async () => ok),
  }
  const submodules = {
    readSubmodules: vi.fn(async () => [
      { path: 'sub dir', commit: 'c'.repeat(40), state: 'ok' as const },
      { path: 'a (b)', commit: 'c'.repeat(40), state: 'uninitialized' as const },
    ]),
    updateSubmodule: vi.fn(async () => ok),
  }
  const FLOW_CFG = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: 'v' }
  const flow = {
    readFlow: vi.fn(async () => ({ config: FLOW_CFG, pending: null, found: FLOW_CFG })),
    setupFlow: vi.fn(async () => ok),
    startFlow: vi.fn(async () => ok),
    finishFlow: vi.fn(async () => ok),
    forgetFlow: vi.fn(async () => ok),
  }
  const events: GitWriteEvent[] = []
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
    writes,
    remotes,
    refWrites,
    operations,
    stash,
    history,
    rebase,
    submodules,
    flow,
    trash: vi.fn(async () => {}),
    onWrite: (e) => void events.push(e),
  }
  const registered = registerGitPanelIpc({ handle: (c, fn) => void handlers.set(c, fn) }, deps)
  const call = (channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve().then(() => handlers.get(channel)!({}, ...args))
  return { call, store, reads, watcher, deps, handlers, registered, writes, remotes, refWrites, operations, stash, history, rebase, submodules, flow, events, fetchSignals, releaseFetch }
}

/** A presence probe of an opened repository that answers when the test says so: a root check that answers late. */
function latePresence(deps: GitPanelIpcDeps): () => void {
  let open!: () => void
  const gate = new Promise<void>((res) => {
    open = res
  })
  deps.presence = vi.fn(async () => {
    await gate
    return 'present' as const
  })
  return open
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

  it('diff takes a base commit for two commits compared, checked as a hash', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    const root = P('/repo')
    await expect(call('gitPanel.diff', { root, side: { commit: 'abc1234', base: 'HEAD~1' }, path: 'a.txt' })).rejects.toThrow('gitPanel: hash')
    await expect(call('gitPanel.diff', { root, side: { commit: 'abc1234', base: 5 }, path: 'a.txt' })).rejects.toThrow('gitPanel: hash')
    expect(reads.readDiff).not.toHaveBeenCalled()
    await call('gitPanel.diff', { root, side: { commit: 'abc1234', base: 'def5678' }, path: 'a.txt' })
    expect(reads.readDiff).toHaveBeenCalledWith({ root, side: { commit: 'abc1234', base: 'def5678' }, path: 'a.txt' })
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

  // Re-review follow-up: the panel's watch awaited its root check (an opened repository's presence probe, or the path
  // guard) before asking the watcher, so a check that answered late let a stale watch land after a later unwatch or
  // watch (main/watchSlot.ts).
  it('does not watch when an unwatch came while the root check was out', async () => {
    const { call, watcher, deps } = setup({ opened: ['/slow'] })
    const open = latePresence(deps)
    const pending = call('gitPanel.watch', P('/slow'))
    await call('gitPanel.unwatch')
    open()
    await pending
    expect(watcher.unwatch).toHaveBeenCalledTimes(1)
    expect(watcher.watch).not.toHaveBeenCalled()
  })

  it("watches only the later watch's checked root when an earlier check answers after it", async () => {
    const { call, watcher, deps } = setup({ opened: ['/a'], allowed: ['/b'] })
    const open = latePresence(deps)
    const a = call('gitPanel.watch', P('/a'))
    // Asked in another spelling: the check resolves it, and the resolved root is what is watched
    await call('gitPanel.watch', P('/b') + path.sep + '.')
    open()
    await a
    expect(watcher.watch.mock.calls).toEqual([[P('/b')]])
  })

  // The reload unwatch in main/ipc.ts goes through the same slot, so it drops a watch still being checked too
  it('returns the unwatch a new document uses, which drops a watch still being checked', async () => {
    const { call, watcher, deps, registered } = setup({ opened: ['/slow'] })
    const open = latePresence(deps)
    const pending = call('gitPanel.watch', P('/slow'))
    await vi.waitFor(() => expect(deps.presence).toHaveBeenCalled())
    await registered.unwatch()
    open()
    await pending
    expect(watcher.unwatch).toHaveBeenCalledTimes(1)
    expect(watcher.watch).not.toHaveBeenCalled()
  })

  it('says whether git is installed', async () => {
    const { call } = setup()
    expect(await call('gitPanel.probe')).toEqual({ installed: true })
  })
})

describe('Git panel write IPC', () => {
  const root = P('/repo')
  const lines = (o: Record<string, unknown> = {}) => ({ path: 'a.txt', side: 'working', shown: 'diff', rows: [5], action: 'stage', ...o })

  it('a write on a root that is neither granted, opened nor allowed is refused and runs nothing', async () => {
    const { call, writes } = setup()
    await expect(call('gitPanel.stage', P('/x'), ['a.txt'])).rejects.toThrow('gitPanel: root not allowed')
    await expect(call('gitPanel.commit', P('/x'), { message: 'm', amend: false })).rejects.toThrow('gitPanel: root not allowed')
    await expect(call('gitPanel.applyLines', P('/x'), lines())).rejects.toThrow('gitPanel: root not allowed')
    for (const w of Object.values(writes)) expect(w).not.toHaveBeenCalled()
  })

  it('a path outside the work tree is refused', async () => {
    const { call, writes } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.stage', root, ['ok.txt', '../x'])).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.unstage', root, ['.'])).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.discard', root, ['../../x'])).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.applyLines', root, lines({ path: '../x' }))).rejects.toThrow('gitPanel: path')
    for (const w of Object.values(writes)) expect(w).not.toHaveBeenCalled()
  })

  it('takes all or a list of 1 to 5000 paths, and discard only a list', async () => {
    const { call, writes } = setup({ allowed: ['/repo'] })
    for (const bad of [[], 'some', Array.from({ length: 5001 }, (_, i) => `f${i}`), [1]]) {
      await expect(call('gitPanel.stage', root, bad)).rejects.toThrow('gitPanel: paths')
    }
    await expect(call('gitPanel.discard', root, 'all')).rejects.toThrow('gitPanel: paths')
    await call('gitPanel.stage', root, 'all')
    await call('gitPanel.unstage', root, ['a.txt', 'b c.txt'])
    expect(writes.stage).toHaveBeenCalledWith(root, 'all')
    expect(writes.unstage).toHaveBeenCalledWith(root, ['a.txt', 'b c.txt'])
  })

  it('discard sends the files to the trash it was given', async () => {
    const { call, writes, deps } = setup({ allowed: ['/repo'] })
    await call('gitPanel.discard', root, ['a.txt'])
    expect(writes.discard).toHaveBeenCalledWith(root, ['a.txt'], deps.trash)
  })

  it('applyLines refuses an action that does not match the side', async () => {
    const { call, writes } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.applyLines', root, lines({ action: 'unstage' }))).rejects.toThrow('gitPanel: action')
    await expect(call('gitPanel.applyLines', root, lines({ side: 'staged', action: 'stage' }))).rejects.toThrow('gitPanel: action')
    await expect(call('gitPanel.applyLines', root, lines({ side: 'staged', action: 'discard' }))).rejects.toThrow('gitPanel: action')
    await expect(call('gitPanel.applyLines', root, lines({ side: { commit: 'abc1234' } }))).rejects.toThrow('gitPanel: action')
    expect(writes.applyLines).not.toHaveBeenCalled()
    await call('gitPanel.applyLines', root, lines({ side: 'staged', action: 'unstage' }))
    expect(writes.applyLines).toHaveBeenCalledWith(root, { path: 'a.txt', side: 'staged', shown: 'diff', rows: [5], action: 'unstage' })
  })

  it('applyLines refuses rows that are not non-negative integers, and a shown diff that is not text', async () => {
    const { call, writes } = setup({ allowed: ['/repo'] })
    for (const rows of [[], [-1], [1.5], ['2'], 'x']) {
      await expect(call('gitPanel.applyLines', root, lines({ rows }))).rejects.toThrow('gitPanel: rows')
    }
    await expect(call('gitPanel.applyLines', root, lines({ shown: 5 }))).rejects.toThrow('gitPanel: shown')
    await expect(call('gitPanel.applyLines', root, lines({ shown: 'x'.repeat(2 * 1024 * 1024 + 1) }))).rejects.toThrow('gitPanel: shown')
    expect(writes.applyLines).not.toHaveBeenCalled()
  })

  it('commit refuses a blank message and a non-boolean amend', async () => {
    const { call, writes } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.commit', root, { message: '  \n ', amend: false })).rejects.toThrow('gitPanel: message')
    await expect(call('gitPanel.commit', root, { message: 'x'.repeat(64 * 1024 + 1), amend: false })).rejects.toThrow('gitPanel: message')
    await expect(call('gitPanel.commit', root, { message: 'm', amend: 'yes' })).rejects.toThrow('gitPanel: amend')
    expect(writes.commit).not.toHaveBeenCalled()
    await call('gitPanel.commit', root, { message: '제목\n\n본문', amend: true })
    expect(writes.commit).toHaveBeenCalledWith(root, { message: '제목\n\n본문', amend: true })
  })

  it('writes go through the queue with their kind', async () => {
    const { call, events } = setup({ allowed: ['/repo'] })
    await call('gitPanel.stage', root, ['a.txt'])
    await new Promise((r) => setTimeout(r, 0))
    expect(events).toEqual([
      { root, kind: 'stage' },
      { root, kind: null },
    ])
  })

  it('a write on a folder inside the repository, not its top level, is refused and runs nothing', async () => {
    const sub = P('/repo/sub')
    const { call, writes } = setup({ allowed: ['/repo'], top: { [sub]: '/repo' } })
    await expect(call('gitPanel.stage', sub, ['a.txt'])).rejects.toThrow('gitPanel: root is not the top level')
    await expect(call('gitPanel.discard', sub, ['a.txt'])).rejects.toThrow('gitPanel: root is not the top level')
    await expect(call('gitPanel.commit', sub, { message: 'm', amend: false })).rejects.toThrow('gitPanel: root is not the top level')
    for (const w of Object.values(writes)) expect(w).not.toHaveBeenCalled()
  })

  it('amendInfo answers through reads.readAmendInfo', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    expect(await call('gitPanel.amendInfo', root)).toEqual({ message: 'm', upstream: null, pushed: false })
    expect(reads.readAmendInfo).toHaveBeenCalledWith(root)
  })

  const H = 'a'.repeat(40)
  const noCall = (fakes: Record<string, { mock: { calls: unknown[] } }>): void => {
    for (const [name, f] of Object.entries(fakes)) expect(f.mock.calls, name).toEqual([])
  }

  it('a remote that is not configured is refused before anything is queued', async () => {
    const { call, remotes, refWrites, events } = setup({ allowed: ['/repo'] })
    for (const remote of ['https://x/y.git', '../other', '--upload-pack=x']) {
      await expect(call('gitPanel.pull', root, { remote, branch: 'main', rebase: false })).rejects.toThrow('gitPanel: remote is not configured')
      await expect(call('gitPanel.push', root, { remote, branches: ['main'], tags: [], force: false })).rejects.toThrow('gitPanel: remote is not configured')
      await expect(call('gitPanel.deleteRemoteRef', root, { remote, kind: 'branch', name: 'x' })).rejects.toThrow('gitPanel: remote is not configured')
      await expect(call('gitPanel.checkout', root, { remote, branch: 'x' })).rejects.toThrow('gitPanel: remote is not configured')
    }
    noCall({ ...remotes, ...refWrites })
    expect(events).toEqual([])
    await call('gitPanel.pull', root, { remote: 'mirror', branch: 'main', rebase: true })
    expect(remotes.pull).toHaveBeenCalledWith(root, { remote: 'mirror', branch: 'main', rebase: true })
  })

  it('a ref name git would refuse or read as an option is refused', async () => {
    const { call, remotes, refWrites } = setup({ allowed: ['/repo'] })
    for (const bad of ['-x', 'a:b', 'a*', 'a b']) {
      const tries: [string, ...unknown[]][] = [
        ['gitPanel.createBranch', { name: bad, start: 'HEAD', switch: false }],
        ['gitPanel.renameBranch', { from: bad, to: 'ok' }],
        ['gitPanel.renameBranch', { from: 'ok', to: bad }],
        ['gitPanel.deleteBranch', { name: bad, force: false }],
        ['gitPanel.checkout', { branch: bad }],
        ['gitPanel.checkout', { remote: 'origin', branch: bad }],
        ['gitPanel.createTag', { name: bad, at: 'HEAD', message: '' }],
        ['gitPanel.deleteTag', bad],
        ['gitPanel.pull', { remote: 'origin', branch: bad, rebase: false }],
        ['gitPanel.push', { remote: 'origin', branches: [bad], tags: [], force: false }],
        ['gitPanel.push', { remote: 'origin', branches: [], tags: [bad], force: false }],
        ['gitPanel.deleteRemoteRef', { remote: 'origin', kind: 'tag', name: bad }],
      ]
      for (const [channel, arg] of tries) await expect(call(channel, root, arg), `${channel} ${bad}`).rejects.toThrow('is not a ref name git takes')
    }
    noCall({ ...remotes, ...refWrites })
  })

  it('a start point must be HEAD or a hash', async () => {
    const { call, refWrites } = setup({ allowed: ['/repo'] })
    for (const start of ['main', '--orphan', 'HEAD~1', '']) {
      await expect(call('gitPanel.createBranch', root, { name: 'b', start, switch: true })).rejects.toThrow('gitPanel: start')
      await expect(call('gitPanel.createTag', root, { name: 't', at: start, message: '' })).rejects.toThrow('gitPanel: start')
    }
    noCall(refWrites)
    await call('gitPanel.createBranch', root, { name: 'b', start: 'HEAD', switch: true })
    await call('gitPanel.createTag', root, { name: 't', at: H, message: '한글\n둘째' })
    expect(refWrites.createBranch).toHaveBeenCalledWith(root, { name: 'b', start: 'HEAD', switch: true })
    expect(refWrites.createTag).toHaveBeenCalledWith(root, { name: 't', at: H, message: '한글\n둘째' })
    await expect(call('gitPanel.createTag', root, { name: 't', at: H, message: 'x'.repeat(64 * 1024 + 1) })).rejects.toThrow('gitPanel: message')
  })

  it('a push request needs a branch or a tag', async () => {
    const { call, remotes } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.push', root, { remote: 'origin', branches: [], tags: [], force: false })).rejects.toThrow('gitPanel: push')
    await expect(call('gitPanel.push', root, { remote: 'origin', branches: Array(101).fill('b'), tags: [], force: false })).rejects.toThrow('gitPanel: push')
    await expect(call('gitPanel.push', root, { remote: 'origin', branches: ['main'], tags: [], force: 'yes' })).rejects.toThrow('gitPanel: push')
    await expect(call('gitPanel.push', root, { remote: 'origin', branches: ['main'], tags: 'some', force: false })).rejects.toThrow('gitPanel: push')
    noCall(remotes)
    await call('gitPanel.push', root, { remote: 'origin', branches: [], tags: 'all', force: false })
    expect(remotes.push).toHaveBeenCalledWith(root, { remote: 'origin', branches: [], tags: 'all', force: false })
  })

  it('cancelFetch aborts a running fetch and leaves other writes unsignalled', async () => {
    const { call, remotes, fetchSignals, releaseFetch } = setup({ allowed: ['/repo'], holdFetch: true })
    const running = call('gitPanel.fetch', root, { prune: true })
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(fetchSignals).toHaveLength(1)
    expect(fetchSignals[0].aborted).toBe(false)
    await call('gitPanel.cancelFetch', root)
    expect(fetchSignals[0].aborted).toBe(true)
    releaseFetch()
    expect(await running).toEqual({ ok: false, reason: 'cancelled', output: '' })
    expect(remotes.fetch).toHaveBeenCalledWith(root, { prune: true }, fetchSignals[0])
    await call('gitPanel.pull', root, { remote: 'origin', branch: 'main', rebase: false })
    expect(remotes.pull.mock.calls[0]).toHaveLength(2)
    // A fetch after the cancel gets a fresh signal
    releaseFetch()
    await call('gitPanel.fetch', root, { prune: false })
    expect(fetchSignals[1].aborted).toBe(false)
  })

  it('pullRebase answers through reads.readPullRebase', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    expect(await call('gitPanel.pullRebase', root)).toBe(true)
    expect(reads.readPullRebase).toHaveBeenCalledWith(root)
  })

  it('reads a stash detail by hash only', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.stashDetail', root, 'stash@{0}')).rejects.toThrow()
    await expect(call('gitPanel.stashDetail', root, '--all')).rejects.toThrow()
    expect(reads.readStashDetail).not.toHaveBeenCalled()
    await call('gitPanel.stashDetail', root, 'b'.repeat(40))
    expect(reads.readStashDetail).toHaveBeenCalledWith(root, 'b'.repeat(40))
  })

  it('refuses a leaving count for anything but a hash', async () => {
    const { call, reads } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.leaving', root, 'HEAD~1')).rejects.toThrow()
    await expect(call('gitPanel.leaving', root, '--all')).rejects.toThrow()
    expect(reads.readLeaving).not.toHaveBeenCalled()
    expect(await call('gitPanel.leaving', root, 'a'.repeat(40))).toEqual({ commits: 2, untracked: [] })
    expect(await call('gitPanel.operation', root)).toEqual({ kind: 'merge' })
  })

  it('refuses a merge or rebase target that is not a branch git takes, a configured remote or a hash', async () => {
    const { call, operations, events } = setup({ allowed: ['/repo'] })
    for (const target of [{ branch: '-x' }, { remote: 'nope', branch: 'a' }, { commit: 'HEAD' }, { commit: '--all' }, {}, 'main']) {
      await expect(call('gitPanel.merge', root, { target, noFf: false })).rejects.toThrow()
      await expect(call('gitPanel.rebase', root, target)).rejects.toThrow()
    }
    await expect(call('gitPanel.merge', root, { target: { branch: 'a' }, noFf: 'yes' })).rejects.toThrow()
    for (const h of ['HEAD', '--all', 'main']) {
      await expect(call('gitPanel.cherryPick', root, h)).rejects.toThrow()
      await expect(call('gitPanel.revert', root, h)).rejects.toThrow()
    }
    noCall(operations)
    expect(events).toEqual([])
    await call('gitPanel.merge', root, { target: { remote: 'mirror', branch: 'x' }, noFf: true })
    expect(operations.merge).toHaveBeenCalledWith(root, { target: { remote: 'mirror', branch: 'x' }, noFf: true })
    await call('gitPanel.rebase', root, { commit: 'abc1234' })
    expect(operations.rebase).toHaveBeenCalledWith(root, { commit: 'abc1234' })
  })

  it('reads a rebase plan above a hex base only', async () => {
    const { call, rebase } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.rebasePlan', root, { base: 'HEAD~2' })).rejects.toThrow()
    expect(rebase.readRebasePlan).not.toHaveBeenCalled()
    await call('gitPanel.rebasePlan', root, { base: 'abc1234' })
    expect(rebase.readRebasePlan).toHaveBeenCalledWith(root, 'abc1234')
  })

  it('checks every step of an interactive rebase before anything is queued, and queues it as a rebase', async () => {
    const { call, rebase, events } = setup({ allowed: ['/repo'] })
    const H = (c: string): string => c.repeat(40)
    const good = { base: H('0'), head: H('c'), branch: 'main', steps: [{ hash: H('a'), action: 'pick' }, { hash: H('b'), action: 'reword', message: 'new' }] }
    const bad = [
      { ...good, base: 'HEAD' },
      { ...good, head: 'main' },
      { ...good, branch: '-x' },
      { ...good, steps: [] },
      { ...good, steps: 'pick' },
      { ...good, steps: [{ hash: 'main', action: 'pick' }] },
      { ...good, steps: [{ hash: H('a'), action: 'edit' }] },
      { ...good, steps: [{ hash: H('a'), action: 'reword', message: '  ' }] },
      { ...good, steps: [{ hash: H('a'), action: 'reword' }] },
      { ...good, steps: [{ hash: H('a'), action: 'reword', message: 'x'.repeat(64 * 1024 + 1) }] },
      { ...good, steps: [{ hash: H('a'), action: 'reword', message: 'a' + String.fromCharCode(0) + 'b' }] },
      { ...good, steps: [{ hash: H('a'), action: 'pick' }, { hash: H('a'), action: 'drop' }] },
      { ...good, steps: [{ hash: H('a'), action: 'drop' }, { hash: H('b'), action: 'drop' }] },
      { ...good, steps: [{ hash: H('a'), action: 'drop' }, { hash: H('b'), action: 'squash' }] },
      { ...good, steps: [{ hash: H('a'), action: 'fixup' }, { hash: H('b'), action: 'pick' }] },
      { ...good, steps: Array.from({ length: 201 }, (_, i) => ({ hash: i.toString(16).padStart(40, '0'), action: 'pick' })) },
    ]
    for (const req of bad) await expect(call('gitPanel.interactiveRebase', root, req), JSON.stringify(req).slice(0, 120)).rejects.toThrow()
    expect(rebase.interactiveRebase).not.toHaveBeenCalled()
    // A message on a step that is not a reword is not passed on
    await call('gitPanel.interactiveRebase', root, { ...good, steps: [{ hash: H('a'), action: 'pick', message: 'x' }, good.steps[1]] })
    expect(rebase.interactiveRebase).toHaveBeenCalledWith(root, good)
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['rebase'])
  })

  it('refuses a reset mode other than soft, mixed or hard', async () => {
    const { call, operations } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.reset', root, { hash: 'a'.repeat(40), mode: 'keep' })).rejects.toThrow()
    await expect(call('gitPanel.reset', root, { hash: 'HEAD', mode: 'hard' })).rejects.toThrow()
    noCall(operations)
    await call('gitPanel.reset', root, { hash: 'a'.repeat(40), mode: 'hard' })
    expect(operations.reset).toHaveBeenCalledWith(root, { hash: 'a'.repeat(40), mode: 'hard' })
  })

  it('refuses a skip of a merge, an unknown kind and a path outside the work tree', async () => {
    const { call, operations, events } = setup({ allowed: ['/repo'] })
    const H = 'a'.repeat(40)
    for (const stop of ['cherryPick', { kind: 'merge', step: null, commit: null }, { kind: 'rebase', step: 'two', commit: null }, { kind: 'cherryPick', step: null, commit: 'HEAD' }, { kind: 'rebase', step: 1.5, commit: null }]) {
      await expect(call('gitPanel.skipOperation', root, stop)).rejects.toThrow()
    }
    for (const kind of ['bisect', '', null]) {
      await expect(call('gitPanel.continueOperation', root, kind)).rejects.toThrow()
      await expect(call('gitPanel.abortOperation', root, kind)).rejects.toThrow()
    }
    for (const p of ['../x.txt', P('/elsewhere/x.txt'), '']) {
      await expect(call('gitPanel.resolveSide', root, { path: p, pick: 'mine', kind: 'merge', force: false })).rejects.toThrow()
      await expect(call('gitPanel.markResolved', root, { path: p, force: false })).rejects.toThrow()
    }
    await expect(call('gitPanel.resolveSide', root, { path: 'a.txt', pick: 'ours', kind: 'merge', force: false })).rejects.toThrow()
    await expect(call('gitPanel.resolveSide', root, { path: 'a.txt', pick: 'mine', kind: 'bisect', force: false })).rejects.toThrow()
    await expect(call('gitPanel.resolveSide', root, { path: 'a.txt', pick: 'mine', kind: 'merge', force: 'yes' })).rejects.toThrow()
    await expect(call('gitPanel.markResolved', root, { path: 'a.txt', force: 'yes' })).rejects.toThrow()
    noCall(operations)
    expect(events).toEqual([])
    await call('gitPanel.continueOperation', root, 'rebase')
    await call('gitPanel.abortOperation', root, 'merge')
    await call('gitPanel.skipOperation', root, { kind: 'cherryPick', step: null, commit: H })
    await call('gitPanel.resolveSide', root, { path: 'a.txt', pick: 'other', kind: null, force: true })
    await call('gitPanel.markResolved', root, { path: 'a.txt', force: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(operations.skipOperation).toHaveBeenCalledWith(root, { kind: 'cherryPick', step: null, commit: H })
    expect(operations.resolveSide).toHaveBeenCalledWith(root, { path: 'a.txt', pick: 'other', kind: null, force: true })
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['continue', 'abort', 'skip', 'resolve', 'resolve'])
  })

  it('the history writes run in the queue under their kinds', async () => {
    const { call, events } = setup({ allowed: ['/repo'] })
    await call('gitPanel.merge', root, { target: { branch: 'a' }, noFf: false })
    await call('gitPanel.rebase', root, { branch: 'a' })
    await call('gitPanel.cherryPick', root, 'abc1234')
    await call('gitPanel.revert', root, 'abc1234')
    await call('gitPanel.reset', root, { hash: 'abc1234', mode: 'soft' })
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['merge', 'rebase', 'cherryPick', 'revert', 'reset'])
  })

  it('a remote to add needs a name git takes and a URL that is no option, one line, at most 2048 characters', async () => {
    const { call, remotes } = setup({ allowed: ['/repo'] })
    for (const name of ['-x', 'a b', 'a:b', '']) await expect(call('gitPanel.addRemote', root, { name, url: 'https://x/y.git' }), name).rejects.toThrow('gitPanel:')
    for (const url of ['', '-uupload', 'https://x/y.git' + String.fromCharCode(10) + 'x', 'h'.repeat(2049), 7]) await expect(call('gitPanel.addRemote', root, { name: 'up', url }), String(url).slice(0, 12)).rejects.toThrow('gitPanel: url')
    noCall(remotes)
    await call('gitPanel.addRemote', root, { name: 'up', url: 'git@example.invalid:u.git' })
    expect(remotes.addRemote).toHaveBeenCalledWith(root, { name: 'up', url: 'git@example.invalid:u.git' })
  })

  it('renames, removes and fetches only a configured remote, and renames it only to a name git takes', async () => {
    const { call, remotes } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.renameRemote', root, { from: 'gone', to: 'x' })).rejects.toThrow('gitPanel: remote is not configured')
    await expect(call('gitPanel.renameRemote', root, { from: 'origin', to: '-x' })).rejects.toThrow('is not a ref name git takes')
    await expect(call('gitPanel.removeRemote', root, 'gone')).rejects.toThrow('gitPanel: remote is not configured')
    await expect(call('gitPanel.fetch', root, { prune: false, remote: 'gone' })).rejects.toThrow('gitPanel: remote is not configured')
    noCall(remotes)
    await call('gitPanel.renameRemote', root, { from: 'mirror', to: 'home' })
    expect(remotes.renameRemote).toHaveBeenCalledWith(root, 'mirror', 'home')
    await call('gitPanel.removeRemote', root, 'origin')
    expect(remotes.removeRemote).toHaveBeenCalledWith(root, 'origin')
    await call('gitPanel.fetch', root, { prune: true, remote: 'mirror' })
    expect(remotes.fetch).toHaveBeenLastCalledWith(root, { prune: true, remote: 'mirror' }, expect.anything())
    await call('gitPanel.fetch', root, { prune: true })
    expect(remotes.fetch).toHaveBeenLastCalledWith(root, { prune: true }, expect.anything())
  })

  it('remote writes run in the queue as remote', async () => {
    const { call, events } = setup({ allowed: ['/repo'] })
    await call('gitPanel.addRemote', root, { name: 'up', url: 'https://x/y.git' })
    await call('gitPanel.renameRemote', root, { from: 'mirror', to: 'home' })
    await call('gitPanel.removeRemote', root, 'origin')
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['remote', 'remote', 'remote'])
  })

  it('each new write runs in the queue under its kind', async () => {
    const { call, events } = setup({ allowed: ['/repo'] })
    await call('gitPanel.fetch', root, { prune: false })
    await call('gitPanel.pull', root, { remote: 'origin', branch: 'main', rebase: false })
    await call('gitPanel.push', root, { remote: 'origin', branches: ['main'], tags: [], force: false })
    await call('gitPanel.deleteRemoteRef', root, { remote: 'origin', kind: 'branch', name: 'x' })
    await call('gitPanel.checkout', root, { branch: 'main' })
    await call('gitPanel.createBranch', root, { name: 'b', start: 'HEAD', switch: false })
    await call('gitPanel.renameBranch', root, { from: 'b', to: 'c' })
    await call('gitPanel.deleteBranch', root, { name: 'c', force: true })
    await call('gitPanel.createTag', root, { name: 't', at: 'HEAD', message: '' })
    await call('gitPanel.deleteTag', root, 't')
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['fetch', 'pull', 'push', 'push', 'checkout', 'branch', 'branch', 'branch', 'tag', 'tag'])
  })
})

describe('Git panel stash channels', () => {
  const root = P('/repo')
  const H = 'c'.repeat(40)
  it('queues a stash save with its options checked', async () => {
    const { call, stash, events } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.stashSave', root, { message: '', keepIndex: 'yes', untracked: false })).rejects.toThrow('gitPanel: keepIndex')
    await expect(call('gitPanel.stashSave', root, { message: 'x'.repeat(64 * 1024 + 1), keepIndex: false, untracked: false })).rejects.toThrow('gitPanel: message')
    await expect(call('gitPanel.stashSave', root, { message: 1, keepIndex: false, untracked: false })).rejects.toThrow('gitPanel: message')
    expect(stash.stashSave).not.toHaveBeenCalled()
    await call('gitPanel.stashSave', root, { message: '', keepIndex: true, untracked: false })
    expect(stash.stashSave).toHaveBeenCalledWith(root, { message: '', keepIndex: true, untracked: false })
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['stash'])
  })

  it('refuses a stash ref that is not stash@{n}', async () => {
    const { call, stash } = setup({ allowed: ['/repo'] })
    for (const ref of ['refs/heads/main', 'stash@{-1}', 'stash@{0}~1', 'stash@{01}', 'stash', '-x', 'stash@{1234567}']) {
      await expect(call('gitPanel.applyStash', root, { ref, hash: H, drop: false }), ref).rejects.toThrow('gitPanel: stash')
      await expect(call('gitPanel.dropStash', root, { ref, hash: H }), ref).rejects.toThrow('gitPanel: stash')
    }
    expect(stash.applyStash).not.toHaveBeenCalled()
    expect(stash.dropStash).not.toHaveBeenCalled()
  })

  it('queues apply as stashApply and drop as stashDrop', async () => {
    const { call, stash, events } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.applyStash', root, { ref: 'stash@{1}', hash: H, drop: 'no' })).rejects.toThrow('gitPanel: drop')
    await expect(call('gitPanel.applyStash', root, { ref: 'stash@{1}', hash: 'HEAD', drop: false })).rejects.toThrow('gitPanel: hash')
    await call('gitPanel.applyStash', root, { ref: 'stash@{1}', hash: H, drop: true })
    expect(stash.applyStash).toHaveBeenCalledWith(root, { ref: 'stash@{1}', hash: H, drop: true })
    await call('gitPanel.dropStash', root, { ref: 'stash@{12}', hash: H })
    expect(stash.dropStash).toHaveBeenCalledWith(root, { ref: 'stash@{12}', hash: H })
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['stashApply', 'stashDrop'])
  })

  it('checks a stash switch as a checkout, with a message', async () => {
    const { call, stash, events } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.stashSwitch', root, { checkout: { remote: 'nowhere', branch: 'x' }, message: 'm' })).rejects.toThrow('gitPanel: remote is not configured')
    await expect(call('gitPanel.stashSwitch', root, { checkout: { branch: '-x' }, message: 'm' })).rejects.toThrow('is not a ref name git takes')
    await expect(call('gitPanel.stashSwitch', root, { checkout: { branch: 'main' }, message: '  ' })).rejects.toThrow('gitPanel: message')
    expect(stash.stashSwitch).not.toHaveBeenCalled()
    await call('gitPanel.stashSwitch', root, { checkout: { remote: 'origin', branch: 'feat' }, message: 'before feat' })
    expect(stash.stashSwitch).toHaveBeenCalledWith(root, { checkout: { remote: 'origin', branch: 'feat' }, message: 'before feat' })
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['checkout'])
  })
})

describe('Git panel search, file history and compare channels', () => {
  const root = P('/repo')
  const A = 'a'.repeat(40)
  const B = 'b'.repeat(40)
  it('searches with a text of 1 to 200 characters on one line, a content flag and a scope', async () => {
    const { call, history } = setup({ allowed: ['/repo'] })
    const NL = String.fromCharCode(10)
    for (const req of [
      { text: '', content: false, scope: 'all' },
      { text: 'x'.repeat(201), content: false, scope: 'all' },
      { text: 'a' + NL + 'b', content: false, scope: 'all' },
      { text: 'a' + String.fromCharCode(0), content: false, scope: 'all' },
      { text: 1, content: false, scope: 'all' },
      { text: 'a', content: 'yes', scope: 'all' },
      { text: 'a', content: false, scope: 'some' },
    ]) {
      await expect(call('gitPanel.search', root, req), JSON.stringify(req)).rejects.toThrow('gitPanel: search')
    }
    await expect(call('gitPanel.search', P('/elsewhere'), { text: 'a', content: false, scope: 'all' })).rejects.toThrow()
    expect(history.searchCommits).not.toHaveBeenCalled()
    await call('gitPanel.search', root, { text: '-n1', content: true, scope: 'current' })
    expect(history.searchCommits).toHaveBeenCalledWith(root, { text: '-n1', content: true, scope: 'current' })
  })

  it('reads a file history for a path inside the work tree, in a scope', async () => {
    const { call, history } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.fileHistory', root, { path: '../x', scope: 'all' })).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.fileHistory', root, { path: 'a.txt', scope: 'some' })).rejects.toThrow('gitPanel: scope')
    expect(history.readFileHistory).not.toHaveBeenCalled()
    await call('gitPanel.fileHistory', root, { path: 'src/a.ts', scope: 'all' })
    expect(history.readFileHistory).toHaveBeenCalledWith(root, { path: 'src/a.ts', scope: 'all' })
  })

  it('compares two commits given as hashes', async () => {
    const { call, history } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.compare', root, { from: 'HEAD', to: B })).rejects.toThrow('gitPanel: hash')
    await expect(call('gitPanel.compare', root, { from: A, to: '--output=x' })).rejects.toThrow('gitPanel: hash')
    expect(history.readCompare).not.toHaveBeenCalled()
    await call('gitPanel.compare', root, { from: A, to: B })
    expect(history.readCompare).toHaveBeenCalledWith(root, { from: A, to: B })
  })

  it('blames a path inside the work tree, in the work tree or at a hash', async () => {
    const { call, history } = setup({ allowed: ['/repo'] })
    for (const rev of ['HEAD', 'main', '-n1', '', 1]) {
      await expect(call('gitPanel.blame', root, { rev, path: 'a.txt' }), String(rev)).rejects.toThrow('gitPanel: hash')
    }
    await expect(call('gitPanel.blame', root, { rev: 'working', path: '../x' })).rejects.toThrow('gitPanel: path')
    await expect(call('gitPanel.blame', P('/elsewhere'), { rev: 'working', path: 'a.txt' })).rejects.toThrow()
    expect(history.readBlame).not.toHaveBeenCalled()
    await call('gitPanel.blame', root, { rev: 'working', path: 'src/a.ts' })
    expect(history.readBlame).toHaveBeenCalledWith(root, { rev: 'working', path: 'src/a.ts' })
    await call('gitPanel.blame', root, { rev: A, path: 'src/a.ts' })
    expect(history.readBlame).toHaveBeenCalledWith(root, { rev: A, path: 'src/a.ts' })
  })

  it('reads the submodules, and updates only one the list holds, queued as a submodule write', async () => {
    const { call, submodules, events } = setup({ allowed: ['/repo'] })
    expect(await call('gitPanel.submodules', root)).toHaveLength(2)
    await expect(call('gitPanel.updateSubmodule', root, 'other')).rejects.toThrow()
    await expect(call('gitPanel.updateSubmodule', root, 7)).rejects.toThrow()
    expect(submodules.updateSubmodule).not.toHaveBeenCalled()
    expect(await call('gitPanel.updateSubmodule', root, 'a (b)')).toEqual({ ok: true })
    expect(submodules.updateSubmodule).toHaveBeenCalledWith(root, 'a (b)')
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['submodule'])
  })

  it('opens a populated submodule as an opened repository, answers null for an uninitialized one, refuses one not listed', async () => {
    const { call, store } = setup({ allowed: ['/repo'] })
    await expect(call('gitPanel.openSubmodule', root, '../x')).rejects.toThrow()
    expect(await call('gitPanel.openSubmodule', root, 'a (b)')).toBeNull()
    expect(store.add).not.toHaveBeenCalled()
    expect(await call('gitPanel.openSubmodule', root, 'sub dir')).toEqual({ root: path.join(root, 'sub dir') })
    expect(store.add).toHaveBeenCalledWith(path.join(root, 'sub dir'))
  })

  it('does not open a submodule whose folder answers as the outer repository', async () => {
    const { call, store } = setup({ allowed: ['/repo'], top: { [path.join(P('/repo'), 'sub dir')]: P('/repo') } })
    expect(await call('gitPanel.openSubmodule', root, 'sub dir')).toBeNull()
    expect(store.add).not.toHaveBeenCalled()
  })

  it('checks a git-flow setup: branch names git takes, prefixes that make one, the version tag prefix may be empty', async () => {
    const { call, flow, events } = setup({ allowed: ['/repo'] })
    const good = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: '' }
    const bad = [
      { ...good, production: '-x' },
      { ...good, develop: 'a..b' },
      { ...good, develop: 'main' },
      { ...good, feature: '' },
      { ...good, release: 'rel..' },
      { ...good, hotfix: '/hot' },
      { ...good, feature: 7 },
      { ...good, versionTag: 'v..' },
      'main',
    ]
    for (const cfg of bad) await expect(call('gitPanel.setupFlow', root, cfg), JSON.stringify(cfg)).rejects.toThrow()
    expect(flow.setupFlow).not.toHaveBeenCalled()
    await call('gitPanel.setupFlow', root, good)
    expect(flow.setupFlow).toHaveBeenCalledWith(root, good)
    await new Promise((r) => setTimeout(r, 0))
    expect(events.filter((e) => e.kind !== null).map((e) => e.kind)).toEqual(['flow'])
  })

  it('checks a flow start and finish name as the prefix and the name together, and a finish tag as a tag name', async () => {
    const { call, flow } = setup({ allowed: ['/repo'] })
    for (const req of [{ kind: 'bugfix', name: 'x' }, { kind: 'feature', name: 'a..b' }, { kind: 'feature', name: '' }, { kind: 'feature', name: 'x.lock' }]) {
      await expect(call('gitPanel.startFlow', root, req), JSON.stringify(req)).rejects.toThrow()
    }
    expect(flow.startFlow).not.toHaveBeenCalled()
    await call('gitPanel.startFlow', root, { kind: 'release', name: '1.6.0' })
    expect(flow.startFlow).toHaveBeenCalledWith(root, { kind: 'release', name: '1.6.0' })
    const good = { kind: 'release', name: '1.6.0', tag: 'v1.6.0', deleteBranch: true }
    for (const req of [{ ...good, tag: '-v' }, { ...good, tag: 'v 1' }, { ...good, deleteBranch: 'yes' }, { ...good, kind: 'feature' }, { ...good, name: '..' }]) {
      await expect(call('gitPanel.finishFlow', root, req), JSON.stringify(req)).rejects.toThrow()
    }
    expect(flow.finishFlow).not.toHaveBeenCalled()
    await call('gitPanel.finishFlow', root, good)
    expect(flow.finishFlow).toHaveBeenCalledWith(root, good)
    await call('gitPanel.finishFlow', root, { kind: 'feature', name: 'x', tag: '', deleteBranch: false })
    expect(flow.finishFlow).toHaveBeenLastCalledWith(root, { kind: 'feature', name: 'x', tag: '', deleteBranch: false })
  })

  it('refuses a flow start or finish while git-flow is not set up', async () => {
    const { call, flow } = setup({ allowed: ['/repo'] })
    flow.readFlow.mockResolvedValueOnce({ config: null, pending: null } as never)
    await expect(call('gitPanel.startFlow', root, { kind: 'feature', name: 'x' })).rejects.toThrow()
    expect(flow.startFlow).not.toHaveBeenCalled()
  })

  it('reads the flow state and forgets a stopped finish as a flow write', async () => {
    const { call, flow } = setup({ allowed: ['/repo'] })
    expect(await call('gitPanel.flow', root)).toMatchObject({ pending: null })
    expect(await call('gitPanel.forgetFlow', root)).toEqual({ ok: true })
    expect(flow.forgetFlow).toHaveBeenCalledWith(root)
  })
})
