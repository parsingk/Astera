// Remote workspace screens design §2.2: the server source sends the Runtime's files commands with the project's id and
// relative / paths, and says which failures mean the Runtime cannot be reached.
import { describe, expect, it, vi } from 'vitest'
import { serverSource } from './serverSource'
import { serverLinkOf } from './serverLinks'
import type { RemoteRoot } from './workspaceRoot'

const box = (runtimeId = 'rt_box'): RemoteRoot => ({ kind: 'remote', runtimeId, runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' })
const reply = (status: number, body: unknown) => async () => ({ status, body })

describe('serverSource', () => {
  it('a call that never answers is a read the Runtime could not get, and a write whose outcome is unknown', async () => {
    const call = vi.fn(async () => {
      throw new Error('ipc gone')
    })
    const s = serverSource(box('rt_gone'), call)
    expect(await s.read('a.ts')).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OFFLINE', offline: true } })
    expect(serverLinkOf('rt_gone').down).toBe(true)
    expect(await s.write('a.ts', 'y', { expect: 'r1' })).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OUTCOME_UNKNOWN', offline: false } })
  })
  // R3 gap 2: a file read the Runtime could not answer because its Astera is off says so to the banner
  it('an offline answer whose Gateway closed marks the server off', async () => {
    const s = serverSource(box('rt_off'), reply(503, { error: 'the Runtime does not answer', code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' }))
    expect(await s.read('a.ts')).toMatchObject({ ok: false, failure: { offline: true } })
    expect(serverLinkOf('rt_off')).toMatchObject({ down: true, hostOff: true })
  })
  it('read sends the project id and the relative path to that Runtime', async () => {
    const call = vi.fn(async () => ({ status: 200, body: { content: 'x', revision: 'r1', size: 1, mtime: 'm', binary: false, utf8: true, truncated: false } }))
    const r = await serverSource(box(), call).read('src/a.ts')
    expect(call).toHaveBeenCalledWith('rt_box', 'files-read', { root: 'p1', path: 'src/a.ts' })
    expect(r).toMatchObject({ ok: true, value: { revision: 'r1' } })
  })
  it('each verb sends its own arguments', async () => {
    const call = vi.fn(async () => ({ status: 200, body: {} }))
    const s = serverSource(box(), call)
    await s.list('')
    await s.write('a.ts', 'y', { expect: 'r1' })
    await s.write('n.ts', '', { create: true })
    await s.find('ab', true)
    await s.search('needle')
    await s.changes()
    await s.diff('f1')
    expect(call.mock.calls).toEqual([
      ['rt_box', 'files-list', { root: 'p1', path: '' }],
      ['rt_box', 'files-write', { root: 'p1', path: 'a.ts', text: 'y', expect: 'r1' }],
      ['rt_box', 'files-write', { root: 'p1', path: 'n.ts', text: '', create: true }],
      ['rt_box', 'files-find', { root: 'p1', query: 'ab', refresh: true }],
      ['rt_box', 'files-search', { root: 'p1', query: 'needle' }],
      ['rt_box', 'files-changes', { root: 'p1' }],
      ['rt_box', 'files-diff', { root: 'p1', file: 'f1' }]
    ])
  })
  // Server file operations design: the tree's changes, the history and the watch
  it('make, rename, delete, history, restore and watch send their own arguments', async () => {
    const call = vi.fn(async () => ({ status: 200, body: {} }))
    const s = serverSource(box(), call)
    await s.mkdir('docs')
    await s.rename('a.ts', 'b.ts')
    await s.rm('b.ts')
    await s.history()
    await s.restore('h1')
    await s.watch({ watch: 'w1', dirs: [{ path: '', stamp: 's1' }], files: [{ path: 'a.ts', revision: null }], wait: 25_000 })
    expect(call.mock.calls).toEqual([
      ['rt_box', 'files-mkdir', { root: 'p1', path: 'docs' }],
      ['rt_box', 'files-rename', { root: 'p1', path: 'a.ts', to: 'b.ts' }],
      ['rt_box', 'files-rm', { root: 'p1', path: 'b.ts' }],
      ['rt_box', 'files-history', { root: 'p1' }],
      ['rt_box', 'files-restore', { root: 'p1', id: 'h1' }],
      ['rt_box', 'files-watch', { root: 'p1', watch: 'w1', dirs: [{ path: '', stamp: 's1' }], files: [{ path: 'a.ts', revision: null }], wait: 25_000 }]
    ])
  })
  it('a mutation whose call fails is RUNTIME_OUTCOME_UNKNOWN, a read\'s is RUNTIME_OFFLINE', async () => {
    const s = serverSource(box('rt_lost'), async () => {
      throw new Error('ipc gone')
    })
    for (const r of [await s.mkdir('d'), await s.rename('a', 'b'), await s.rm('a'), await s.restore('h1')])
      expect(r).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OUTCOME_UNKNOWN', offline: false } })
    for (const r of [await s.history(), await s.watch({ watch: 'w', dirs: [], files: [], wait: 1 })])
      expect(r).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OFFLINE', offline: true } })
  })
  it('a watch answer without dirs is BAD_ANSWER', async () => {
    const s = serverSource(box(), reply(200, { files: [], timedOut: true }))
    expect(await s.watch({ watch: 'w', dirs: [], files: [], wait: 1 })).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
    const t = serverSource(box(), reply(200, { dirs: [''], files: [], timedOut: false }))
    expect(await t.watch({ watch: 'w', dirs: [], files: [], wait: 1 })).toEqual({ ok: true, value: { dirs: [''], files: [], timedOut: false } })
  })
  it('a delete answer without history, a history without entries and a restore without a path are BAD_ANSWER', async () => {
    expect(await serverSource(box(), reply(200, {})).rm('a')).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
    expect(await serverSource(box(), reply(200, {})).history()).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
    expect(await serverSource(box(), reply(200, {})).restore('h')).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
    expect(await serverSource(box(), reply(200, {})).mkdir('d')).toEqual({ ok: true, value: {} })
  })
  it('a revision conflict keeps the revision it names', async () => {
    const call = reply(409, { error: 'changed', code: 'REVISION_CONFLICT', current: 'r2' })
    expect(await serverSource(box(), call).write('a.ts', 'y', { expect: 'r1' })).toEqual({
      ok: false,
      failure: { status: 409, code: 'REVISION_CONFLICT', message: 'changed', current: 'r2', offline: false }
    })
  })
  it('offline is RUNTIME_OFFLINE, REMOTE_TIMEOUT or a bare 503/504; an unknown outcome or an unpaired Runtime is not', async () => {
    const cases: Array<[number, unknown, boolean]> = [
      [503, { error: 'down', code: 'RUNTIME_OFFLINE' }, true],
      [504, { error: 'slow', code: 'REMOTE_TIMEOUT' }, true],
      [409, { error: 'slow', code: 'REMOTE_TIMEOUT' }, true],
      [503, { error: 'x' }, true],
      [504, null, true],
      [409, { error: 'lost', code: 'RUNTIME_OUTCOME_UNKNOWN' }, false],
      [404, { error: 'gone', code: 'RUNTIME_NOT_FOUND' }, false],
      [403, { error: 'no', code: 'RUNTIME_PERMISSION_DENIED' }, false],
      [501, { error: 'update', code: 'RUNTIME_CAPABILITY_MISSING' }, false]
    ]
    for (const [status, body, offline] of cases) {
      const r = await serverSource(box(), reply(status, body)).read('a.ts')
      expect(r.ok, JSON.stringify(body)).toBe(false)
      if (!r.ok) expect(r.failure.offline, JSON.stringify(body)).toBe(offline)
    }
  })
  it('every answer reaches the link store: offline marks the Runtime down, the next answer up', async () => {
    const s1 = serverSource(box('rt_s1'), reply(503, { error: 'down', code: 'RUNTIME_OFFLINE' }))
    await s1.list('')
    expect(serverLinkOf('rt_s1').down).toBe(true)
    const s2 = serverSource(box('rt_s1'), reply(404, { error: 'no', code: 'FILE_NOT_FOUND' }))
    await s2.read('x')
    expect(serverLinkOf('rt_s1').down).toBe(false)
    expect(serverLinkOf('rt_s1').lastReadAt).not.toBeNull()
  })
  // Remote status design §7.8: a refusal for a disconnect is not the Runtime answering
  it('a disconnected Runtime is not reached, and the link says disconnected rather than up', async () => {
    const s = serverSource(box('rt_s_cut'), reply(503, { error: 'build-box is disconnected on this computer.', code: 'RUNTIME_DISCONNECTED' }))
    expect(await s.read('a.ts')).toMatchObject({ ok: false, failure: { code: 'RUNTIME_DISCONNECTED', offline: true } })
    expect(serverLinkOf('rt_s_cut')).toMatchObject({ down: true, disconnected: true, hostOff: false })
  })
  it('a body that is not an object still reads as a failure with its status', async () => {
    const r = await serverSource(box(), reply(500, 'boom')).changes()
    expect(r).toEqual({ ok: false, failure: { status: 500, code: '', message: '', offline: false } })
  })
  it('image asks files-image with the project and path', async () => {
    const call = vi.fn(async () => ({ status: 200, body: { mime: 'image/png', size: 3, base64: 'AAAA' } }))
    expect(await serverSource(box(), call).image('img/a.png')).toEqual({ ok: true, value: { mime: 'image/png', size: 3, base64: 'AAAA' } })
    expect(call).toHaveBeenCalledWith('rt_box', 'files-image', { root: 'p1', path: 'img/a.png' })
  })
  it('an answer of the wrong shape is a BAD_ANSWER failure and still counts as the Runtime answering', async () => {
    const s = (body: unknown) => serverSource(box('rt_shape'), reply(200, body))
    const answers = [
      await s({ truncated: false }).list(''),
      await s({ content: 'x' }).read('a.ts'),
      await s({ size: 1 }).write('a.ts', 'x', { expect: 'r1' }),
      await s({ indexing: false }).find('a', false),
      await s({ truncated: false, partial: false }).search('a'),
      await s({ reason: 'x' }).changes(),
      await s({ truncated: false }).diff('f1'),
      await s({ mime: 'image/png', size: 1 }).image('a.png'),
      await s(null).read('a.ts')
    ]
    for (const a of answers) expect(a).toEqual({ ok: false, failure: { status: 502, code: 'BAD_ANSWER', message: '', offline: false } })
    expect(serverLinkOf('rt_shape').down).toBe(false)
  })
})

// Server Git writes (design Part 2): the Git view's commands, with the project's id; a write whose call fails may have
// landed, and a refused discard names the file it could not keep
describe('serverSource git', () => {
  it('sends the git commands with the project and treats an unanswered write as unknown', async () => {
    const call = vi.fn(async (_runtimeId: string, _cmd: string, _args: Record<string, unknown>) => ({ status: 200, body: { ok: true } }))
    const s = serverSource(box(), call)
    await s.gitStage(['a'])
    await s.gitUnstage('all')
    await s.gitDiscard(['b c'])
    await s.gitCommit({ message: 'm', amend: true })
    await s.gitFetch()
    await s.gitPull()
    await s.gitPush()
    expect(call.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['git-stage', { root: 'p1', paths: ['a'] }],
      ['git-unstage', { root: 'p1', paths: 'all' }],
      ['git-discard', { root: 'p1', paths: ['b c'] }],
      ['git-commit', { root: 'p1', message: 'm', amend: true }],
      ['git-fetch', { root: 'p1' }],
      ['git-pull', { root: 'p1' }],
      ['git-push', { root: 'p1' }],
    ])
    const lost = serverSource(
      box('rt_lost'),
      vi.fn(async () => {
        throw new Error('gone')
      })
    )
    expect(await lost.gitCommit({ message: 'm', amend: false })).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OUTCOME_UNKNOWN' } })
    expect(await lost.gitStatus()).toMatchObject({ ok: false, failure: { code: 'RUNTIME_OFFLINE' } })
  })
  it('reads status, a diff by side and amend info, and a body of the wrong shape is BAD_ANSWER', async () => {
    const call = vi.fn(async (_r: string, cmd: string) => ({ status: 200, body: cmd === 'git-diff' ? { diff: '', truncated: false, binary: false } : cmd === 'git-amend-info' ? { info: null } : { status: { entries: [] } } }))
    const s = serverSource(box(), call)
    expect(await s.gitStatus()).toMatchObject({ ok: true })
    expect(await s.gitDiff('src/a.js', 'staged')).toMatchObject({ ok: true })
    expect(call).toHaveBeenCalledWith('rt_box', 'git-diff', { root: 'p1', path: 'src/a.js', side: 'staged' })
    expect(await s.gitAmendInfo()).toEqual({ ok: true, value: { info: null } })
    const bad = serverSource(box('rt_badgit'), reply(200, { branch: 'main' }))
    expect(await bad.gitStatus()).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
    expect(await bad.gitStage(['a'])).toMatchObject({ ok: false, failure: { code: 'BAD_ANSWER' } })
  })
  it('a refused discard keeps the path it names', async () => {
    const s = serverSource(box(), reply(413, { error: 'too large', code: 'TOO_LARGE', path: 'big.bin' }))
    expect(await s.gitDiscard(['big.bin'])).toEqual({ ok: false, failure: { status: 413, code: 'TOO_LARGE', message: 'too large', path: 'big.bin', offline: false } })
  })
})
