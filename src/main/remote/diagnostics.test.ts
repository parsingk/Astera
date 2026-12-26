import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createRemoteDiagnostics } from './diagnostics'

type Deps = Parameters<typeof createRemoteDiagnostics>[0]
const LIST = { logs: [{ name: 'host', group: 'astera', label: null, size: 3, at: '2026-12-26T05:00:00.000Z' }], total: 3 }
const PAGE = { name: 'host', text: 'a\n', start: '1.:0', end: '1.:2', atStart: true, atEnd: true }
const ZIP = Buffer.from('zip bytes')
const FILE = { name: 'astera-diagnostics-20261226-1403.zip', size: ZIP.length, sha256: createHash('sha256').update(ZIP).digest('hex'), base64: ZIP.toString('base64'), leftOut: ['x'] }
const OFF = { status: 503, body: { error: 'nothing listens', code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' } }

const rig = (o: { link?: Record<string, unknown> | ((cmd: string) => { status: number; body: unknown }); ssh?: Awaited<ReturnType<Deps['ssh']>>; off?: boolean } = {}) => {
  const linked: unknown[] = []
  const ran: unknown[] = []
  const knocks: string[] = []
  let now = 0
  const d = createRemoteDiagnostics({
    now: () => now,
    knock: (runtimeId) => void knocks.push(runtimeId),
    command: async (runtimeId, cmd, args) => {
      linked.push([runtimeId, cmd, args])
      return typeof o.link === 'function' ? o.link(cmd) : { status: 200, body: o.link }
    },
    isOff: () => o.off ?? false,
    ssh: async (runtimeId, args, opts) => (ran.push([runtimeId, args, opts.timeoutMs]), o.ssh ?? { ok: false, code: 'RUNTIME_SSH_ONLY', message: 'x is not reached over SSH' })
  })
  return { d, linked, ran, knocks, wait: (ms: number) => void (now += ms) }
}

describe('createRemoteDiagnostics (remote logs and diagnosis design §5.6, §5.7)', () => {
  it('a remote that answers is asked over the link, and no ssh runs', async () => {
    const list = rig({ link: LIST })
    expect(await list.d.logs('rt')).toEqual({ ok: true, value: LIST, over: 'link' })
    expect(list.linked).toEqual([['rt', 'runtime-logs', {}]])
    const page = rig({ link: PAGE })
    expect(await page.d.log('rt', { name: 'host', before: '1.:9', path: '/etc/passwd' } as never)).toEqual({ ok: true, value: PAGE, over: 'link' })
    expect(page.linked).toEqual([['rt', 'runtime-log', { name: 'host', before: '1.:9' }]])
    const file = rig({ link: FILE })
    expect(await file.d.diagnose('rt', { allLogs: true })).toEqual({ ok: true, value: FILE, over: 'link' })
    expect(file.linked).toEqual([['rt', 'runtime-diagnose', { allLogs: true }]])
    for (const r of [list, page, file]) expect(r.ran).toEqual([])
  })
  it('one known to be off is asked over ssh at once, with these words', async () => {
    const r = rig({ off: true, ssh: { ok: true, data: LIST } })
    expect(await r.d.logs('rt')).toEqual({ ok: true, value: LIST, over: 'ssh' })
    const p = rig({ off: true, ssh: { ok: true, data: PAGE } })
    expect(await p.d.log('rt', { name: 'plugin:@lee+notes', after: '12.0a1b2c3d4e5f:99' })).toEqual({ ok: true, value: PAGE, over: 'ssh' })
    const f = rig({ off: true, ssh: { ok: true, data: FILE } })
    await f.d.diagnose('rt', { allLogs: true })
    await f.d.diagnose('rt', { allLogs: false })
    expect([...r.ran, ...p.ran, ...f.ran]).toEqual([
      ['rt', ['runtime', 'logs', '--list', '--json'], 30_000],
      ['rt', ['runtime', 'logs', '--name', 'plugin:@lee+notes', '--page', '--after', '12.0a1b2c3d4e5f:99', '--json'], 30_000],
      ['rt', ['runtime', 'diagnose', '--stdout', '--json', '--all-logs'], 90_000],
      ['rt', ['runtime', 'diagnose', '--stdout', '--json'], 90_000]
    ])
    expect([...r.linked, ...p.linked, ...f.linked]).toEqual([])
  })
  it('one found to be off by the ask itself goes on over ssh', async () => {
    const r = rig({ link: () => OFF, ssh: { ok: true, data: LIST } })
    expect(await r.d.logs('rt')).toMatchObject({ ok: true, over: 'ssh' })
  })
  // Final review I4: nobody else may ask a remote that is off while its log is open, and only an answer says it is on again
  it('one read over ssh because it was off is asked over the link too, now and then, and never waited for', async () => {
    const r = rig({ off: true, ssh: { ok: true, data: PAGE } })
    for (let i = 0; i < 3; i++) await r.d.log('rt', { name: 'host' })
    expect(r.knocks).toEqual(['rt'])
    r.wait(16_000)
    await r.d.log('rt', { name: 'host' })
    await r.d.log('other', { name: 'host' })
    expect(r.knocks).toEqual(['rt', 'rt', 'other'])
    expect(r.linked).toEqual([])
  })
  // Declined by the final review, and fixed: a Host that hangs while its Gateway still takes connections
  it('one whose Host does not answer in time is asked over ssh, and at once for a minute after', async () => {
    const late = (): { status: number; body: unknown } => ({ status: 504, body: { error: 'did not answer', code: 'REMOTE_TIMEOUT' } })
    const r = rig({ link: late, ssh: { ok: true, data: PAGE } })
    expect(await r.d.log('rt', { name: 'host' })).toMatchObject({ ok: true, over: 'ssh' })
    await r.d.log('rt', { name: 'host' })
    expect(r.linked).toHaveLength(1)
    expect(r.ran).toHaveLength(2)
    r.wait(61_000)
    await r.d.log('rt', { name: 'host' })
    expect(r.linked).toHaveLength(2)
    // With no such route the link's own words stand
    expect(await rig({ link: late }).d.log('rt', { name: 'host' })).toEqual({ ok: false, code: 'REMOTE_TIMEOUT', message: 'did not answer' })
  })
  it('one that cannot be reached at all, or refuses, is answered with why, and no ssh runs', async () => {
    const lost = rig({ link: () => ({ status: 503, body: { error: 'timed out', code: 'RUNTIME_OFFLINE', reason: 'timeout' } }), ssh: { ok: true, data: LIST } })
    expect(await lost.d.logs('rt')).toEqual({ ok: false, code: 'RUNTIME_OFFLINE', message: 'timed out' })
    const reader = rig({ link: () => ({ status: 403, body: { error: 'needs full control', code: 'RUNTIME_PERMISSION_DENIED' } }) })
    expect(await reader.d.log('rt', { name: 'host' })).toEqual({ ok: false, code: 'RUNTIME_PERMISSION_DENIED', message: 'needs full control' })
    expect([...lost.ran, ...reader.ran]).toEqual([])
  })
  it('off with no ssh route is said as the gate says it', async () => {
    expect(await rig({ off: true }).d.logs('rt')).toEqual({ ok: false, code: 'RUNTIME_SSH_ONLY', message: 'x is not reached over SSH' })
  })
  it('a command line from before these commands is one to update, and a log that went is one code either way', async () => {
    const older = rig({ off: true, ssh: { ok: false, code: 'INVALID_ARGUMENTS', message: 'runtime needs one of: start, stop' } })
    expect(await older.d.logs('rt')).toMatchObject({ ok: false, code: 'RUNTIME_CAPABILITY_MISSING' })
    expect(await rig({ off: true, ssh: { ok: false, code: 'NOT_FOUND', message: 'no log is named' } }).d.log('rt', { name: 'host' })).toMatchObject({ ok: false, code: 'LOG_NOT_FOUND' })
    expect(await rig({ link: () => ({ status: 404, body: { error: 'x', code: 'LOG_NOT_FOUND' } }) }).d.log('rt', { name: 'host' })).toMatchObject({ ok: false, code: 'LOG_NOT_FOUND' })
  })
  it('an answer it cannot read is a failure, never an empty log', async () => {
    for (const link of [{}, { logs: 'x' }, null as never]) expect(await rig({ link }).d.logs('rt')).toMatchObject({ ok: false, code: 'FAILED' })
    expect(await rig({ off: true, ssh: { ok: true, data: { name: '../x' } } }).d.diagnose('rt', { allLogs: false })).toMatchObject({ ok: false, code: 'FAILED' })
  })
  it('a file whose bytes are not the ones its sum names is none', async () => {
    for (const bad of [{ ...FILE, base64: Buffer.from('zip bytez').toString('base64') }, { ...FILE, size: 3 }])
      expect(await rig({ link: bad }).d.bytes('rt', { allLogs: false })).toMatchObject({ ok: false, code: 'FAILED' })
    expect(await rig({ link: FILE }).d.bytes('rt', { allLogs: false })).toEqual({ ok: true, value: ZIP, over: 'link' })
  })
})
