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
