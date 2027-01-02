import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PtyRegistry, type RegistryPty } from './registry'
import { createServerShells } from './serverShells'
import { SERVER_SHELLS_PER_PAIRING } from '../core/remote/serverShells'
import type { PtyOpenOptions } from '../core/host/protocol'

type Fake = RegistryPty & { sent: string[]; sizes: [number, number][]; killed: number; emit(d: string): void; exit(c: number): void }
function fakePty(pid: number): Fake {
  let onData: (d: string) => void = () => {}
  let onExit: (e: { exitCode: number }) => void = () => {}
  const p: Fake = {
    pid,
    sent: [],
    sizes: [],
    killed: 0,
    onData: (cb) => void (onData = cb),
    onExit: (cb) => void (onExit = cb),
    write: (d) => void p.sent.push(d),
    resize: (c, r) => void p.sizes.push([c, r]),
    kill: () => void (p.killed += 1),
    pause: () => {},
    resume: () => {},
    emit: (d) => onData(d),
    exit: (c) => onExit({ exitCode: c })
  }
  return p
}

const rig = (o: { throws?: boolean } = {}) => {
  const ptys: Fake[] = []
  const spawned: Array<{ file: string; args: string[] | string; opts: PtyOpenOptions }> = []
  const logs: string[] = []
  let pid = 100
  const registry = new PtyRegistry({
    spawn: (file, args, opts) => {
      if (o.throws) throw new Error('no such file: /bin/zsh')
      spawned.push({ file, args, opts })
      const p = fakePty(pid++)
      ptys.push(p)
      return p
    },
    log: (m) => logs.push(m)
  })
  let n = 0
  const shells = createServerShells({
    ptys: registry,
    spawn: async () => ({ file: '/bin/bash', args: ['-l'] }),
    env: () => ({ PATH: '/usr/bin', HOME: '/home/dev' }),
    log: (m) => logs.push(m),
    newId: () => String(++n)
  })
  const open = (owner: string, projectId = 'p1') => shells.open({ owner, projectId, root: '/srv/repo', title: 'repo', cols: 80, rows: 24 })
  return { registry, shells, ptys, spawned, logs, open }
}

const opened = async (r: Awaited<ReturnType<ReturnType<typeof rig>['open']>>) => {
  if (!r.ok) throw new Error(`not opened: ${r.code}`)
  return r.row
}

describe('createServerShells', () => {
  it("opens a login shell in the project folder, marked as its opener's", async () => {
    const h = rig()
    const row = await opened(await h.open('c1'))
    expect(row).toEqual({ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo', alive: true, exitCode: null })
    expect(h.spawned).toEqual([
      { file: '/bin/bash', args: ['-l'], opts: { cwd: '/srv/repo', cols: 80, rows: 24, env: { PATH: '/usr/bin', HOME: '/home/dev', TERM: 'xterm-256color' } } }
    ])
    expect(h.registry.metaOf('shell-1')).toEqual({ kind: 'shell', id: 'sh_1', restore: { owner: 'c1', projectId: 'p1', title: 'repo' } })
  })

  it("lists only the opener's shells, with how each ended", async () => {
    const h = rig()
    await h.open('c1')
    await h.open('c1', 'p2')
    await h.open('c2')
    h.ptys[0].exit(3)
    expect(h.shells.list('c1').map((r) => [r.id, r.alive, r.exitCode])).toEqual([
      ['sh_1', false, 3],
      ['sh_2', true, null]
    ])
    expect(h.shells.list('c2').map((r) => r.id)).toEqual(['sh_3'])
    expect(h.shells.list('c3')).toEqual([])
  })

  it('refuses a ninth live shell for one pairing, not for another', async () => {
    const h = rig()
    for (let i = 0; i < SERVER_SHELLS_PER_PAIRING; i++) expect((await h.open('c1')).ok).toBe(true)
    const ninth = await h.open('c1')
    expect(ninth).toMatchObject({ ok: false, code: 'RUNTIME_BUSY' })
    expect((await h.open('c2')).ok).toBe(true)
    h.ptys[0].exit(0)
    expect((await h.open('c1')).ok).toBe(true)
  })

  it("input and resize reach only the opener's live shell", async () => {
    const h = rig()
    const row = await opened(await h.open('c1'))
    expect(h.shells.input('c2', row.id, 'ls\r')).toBe('not-found')
    expect(h.shells.resize('c2', row.id, 100, 30)).toBe('not-found')
    expect(h.shells.input('c1', 'sh_none', 'ls\r')).toBe('not-found')
    expect(h.shells.input('c1', row.id, 'ls\r')).toBe('ok')
    expect(h.ptys[0].sent).toEqual(['ls\r'])
    expect(h.shells.resize('c1', row.id, 100, 30)).toBe('ok')
    expect(h.ptys[0].sizes).toEqual([[100, 30]])
    h.ptys[0].exit(0)
    expect(h.shells.input('c1', row.id, 'ls\r')).toBe('ended')
    expect(h.shells.resize('c1', row.id, 90, 30)).toBe('ended')
    expect(h.ptys[0].sent).toEqual(['ls\r'])
  })

  it('close ends a running shell and forgets it', async () => {
    const h = rig()
    const row = await opened(await h.open('c1'))
    expect(h.shells.close('c2', row.id)).toBe(false)
    expect(h.ptys[0].killed).toBe(0)
    expect(h.shells.close('c1', row.id)).toBe(true)
    expect(h.ptys[0].killed).toBe(1)
    expect(h.shells.list('c1')).toEqual([])
    expect(h.shells.close('c1', row.id)).toBe(false)
    // An ended one is forgotten without a kill
    const second = await opened(await h.open('c1'))
    h.ptys[1].exit(0)
    expect(h.shells.close('c1', second.id)).toBe(true)
    expect(h.ptys[1].killed).toBe(0)
    expect(h.shells.list('c1')).toEqual([])
  })

  it('endAllOf ends every shell of a revoked pairing and no other', async () => {
    const h = rig()
    await h.open('c1')
    await h.open('c1')
    await h.open('c2')
    expect(h.shells.endAllOf('c1')).toBe(2)
    expect(h.ptys.map((p) => p.killed)).toEqual([1, 1, 0])
    expect(h.shells.list('c1')).toEqual([])
    expect(h.shells.list('c2').map((r) => r.alive)).toEqual([true])
  })

  it('a spawn that throws answers SPAWN_FAILED with its message', async () => {
    const h = rig({ throws: true })
    const r = await h.open('c1')
    expect(r).toMatchObject({ ok: false, code: 'SPAWN_FAILED' })
    expect(r.ok === false && r.message).toContain('no such file: /bin/zsh')
    expect(h.shells.list('c1')).toEqual([])
  })

  it('a shell the registry no longer keeps drops out of the list', async () => {
    const h = rig()
    await h.open('c1')
    h.ptys[0].exit(0)
    const reg = h.registry as unknown as { entries: Map<string, unknown> }
    reg.entries.delete('shell-1')
    expect(h.shells.list('c1')).toEqual([])
  })

  it('logs nothing of what is typed', async () => {
    const h = rig()
    const row = await opened(await h.open('c1'))
    h.shells.input('c1', row.id, 'export TOKEN=hunter2\r')
    expect(h.logs.join('\n')).not.toContain('hunter2')
  })
})

// Real check: what `astera host stop` and `host status` count on the server is what holds the Host, and a server shell does
// not (it ends with its Host, server terminal design 1.3); the console reaper still waits for every pty, shells included
describe('what holds the Host', () => {
  const index = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
  it('counts every live pty but a server shell for a stop and the status', () => {
    expect(index).toContain('runningSessions: () => heldSessions({ registry, procs, acp: acpSessions })')
    expect(index).toContain('sessions: heldSessions({ registry, procs, acp: acpSessions })')
    expect(index).toContain('livePtys: () => registry.liveCount()')
  })
})

describe('every pairing\u2019s server shells at once (a Runtime\u2019s overview and stop-all)', () => {
  it('lists the live shells of every owner with who opened each', async () => {
    const r = rig()
    const a = await opened(await r.open('c1'))
    const b = await opened(await r.open('c2'))
    expect(r.shells.all()).toEqual([
      { id: a.id, owner: 'c1', ptyId: a.ptyId, title: 'repo' },
      { id: b.id, owner: 'c2', ptyId: b.ptyId, title: 'repo' }
    ])
  })

  it('leaves out a shell that has ended', async () => {
    const r = rig()
    await opened(await r.open('c1'))
    const b = await opened(await r.open('c2'))
    r.ptys[0].exit(0)
    expect(r.shells.all().map((s) => s.id)).toEqual([b.id])
  })

  it('ends every shell whoever owns it, says how many, and says in the log that stop-all did it', async () => {
    const r = rig()
    await opened(await r.open('c1'))
    await opened(await r.open('c2'))
    expect(r.shells.endEvery()).toBe(2)
    expect(r.ptys.map((p) => p.killed)).toEqual([1, 1])
    expect(r.shells.all()).toEqual([])
    expect(r.shells.list('c1')).toEqual([])
    expect(r.logs.some((l) => l.includes('stop-all'))).toBe(true)
    expect(r.logs.some((l) => l.includes('revoked'))).toBe(false)
  })

  it('ends nothing and logs nothing when there is none', () => {
    const r = rig()
    expect(r.shells.endEvery()).toBe(0)
    expect(r.logs).toEqual([])
  })
})
