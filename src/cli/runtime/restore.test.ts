// `astera runtime restore` (remote update design §5.8): a person on the remote puts the records from before a version back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runRestore, type RestoreDeps } from './restore'
import { makeCopy } from '../../core/profile/versionCopies'
import { openProfileVersion, readProfileVersion, withProfileVersionLock, writeProfileVersion } from '../../core/profile/versionFile'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-restore-'))
  await fs.writeFile(path.join(dir, 'orchestration.json'), 'old')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const T = (hour: number): Date => new Date(2026, 11, 26, hour, 0)
const copy = (writtenBy: string | null = '1.5.12', hour = 4) => makeCopy({ profileDir: dir, writtenBy, madeFor: 'before 1.6.0', now: T(hour) })
const rig = (o: Partial<RestoreDeps> = {}) => {
  const held: boolean[] = []
  const deps: RestoreDeps = { profileDir: dir, agentSession: false, installed: '1.6.0', hostAnswers: async () => false, holdService: vi.fn((on: boolean) => void held.push(on)), now: () => T(6), ...o }
  return { deps, held }
}
const records = (): Promise<string> => fs.readFile(path.join(dir, 'orchestration.json'), 'utf8')

describe('with no copy named', () => {
  it('lists the copies, newest first, and says which version wrote each', async () => {
    await copy(null, 3)
    await copy('1.5.12', 4)
    expect(await runRestore({}, rig().deps)).toEqual({
      ok: true,
      body: {
        copies: [
          { name: '2026-12-26-0400', writtenBy: '1.5.12', madeFor: 'before 1.6.0', at: T(4).toISOString() },
          { name: '2026-12-26-0300', writtenBy: null, madeFor: 'before 1.6.0', at: T(3).toISOString() }
        ]
      }
    })
  })

  it('a listing is no change: it answers with a Host running, and holds no service', async () => {
    const r = rig({ hostAnswers: async () => true })
    expect(await runRestore({}, r.deps)).toEqual({ ok: true, body: { copies: [] } })
    expect(r.held).toEqual([])
  })
})

describe('putting one back', () => {
  it('answers what was put back, where what was there went, what is not undone and how to start', async () => {
    const c = await copy()
    await fs.writeFile(path.join(dir, 'orchestration.json'), 'new')
    await writeProfileVersion(dir, '1.6.0')
    const r = rig()
    const said = await runRestore({ copy: c.name }, r.deps)
    expect(said).toMatchObject({ ok: true, body: { restored: c.name, writtenBy: '1.5.12', keptAs: '2026-12-26-0600' } })
    expect((said as unknown as { body: { notUndone: string } }).body.notUndone).toMatch(/work folders, branches/)
    expect(await records()).toBe('old')
    expect(await readProfileVersion(dir)).toBe('1.5.12')
    // The service starts no Host in the middle
    expect(r.held).toEqual([true, false])
  })

  it('is refused in an agent session, and while a Host runs, naming what stops it', async () => {
    const c = await copy()
    await fs.writeFile(path.join(dir, 'orchestration.json'), 'new')
    expect(await runRestore({ copy: c.name }, rig({ agentSession: true }).deps)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    const running = await runRestore({ copy: c.name }, rig({ hostAnswers: async () => true }).deps)
    expect(running).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect((running as { error: { message: string } }).error.message).toMatch(/systemctl --user stop astera-runtime.*astera host stop/)
    expect(await records()).toBe('new')
  })

  it('a copy a version newer than the installed one wrote is refused: it could not start on it', async () => {
    const c = await copy('1.7.0')
    expect(await runRestore({ copy: c.name }, rig().deps)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', details: { code: 'RECORDS_NEWER', installed: '1.6.0', writtenBy: '1.7.0' } }
    })
  })

  it('a name that is no copy is not found', async () => {
    expect(await runRestore({ copy: '2020-01-01-0000' }, rig().deps)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
  })

  it('a restore that breaks lets the service go again and says why', async () => {
    const c = await copy()
    await fs.rm(path.join(dir, 'version-copies', c.name, 'orchestration.json'))
    const r = rig()
    expect(await runRestore({ copy: c.name }, r.deps)).toMatchObject({ ok: false, error: { code: 'FAILED' } })
    expect(r.held).toEqual([true, false])
  })

  // Final review minor 1: it opens its stores long before it answers at its address
  it('is refused under a Host that opened the profile and does not answer yet', async () => {
    const c = await copy()
    await fs.writeFile(path.join(dir, 'orchestration.json'), 'new')
    await openProfileVersion({ profileDir: dir, mine: '1.6.0', package: false, pid: process.pid, hostAnswers: async () => false, records: async () => false, copy: async () => {}, log: () => {} })
    expect(await runRestore({ copy: c.name }, rig().deps)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(await records()).toBe('new')
  })

  it('says what a copy could not hold, in the list and when it is put back', async () => {
    await fs.mkdir(path.join(dir, 'orch'), { recursive: true })
    await fs.writeFile(path.join(dir, 'orch', 'continuity.sqlite'), 'not a database, and long enough to be read as a broken header')
    const c = await copy()
    expect(await runRestore({}, rig().deps)).toMatchObject({ body: { copies: [{ name: c.name, without: ['orch/continuity.sqlite'] }] } })
    expect(await runRestore({ copy: c.name }, rig().deps)).toMatchObject({ body: { restored: c.name, without: ['orch/continuity.sqlite'] } })
  })

  it('waits for a Host that is just opening the profile, and looks again whether one runs then', async () => {
    const c = await copy()
    await fs.writeFile(path.join(dir, 'orchestration.json'), 'new')
    let opened = false
    let let_go = (): void => {}
    let entered = (): void => {}
    const inside = new Promise<void>((r) => { entered = r })
    const opening = withProfileVersionLock(dir, () => new Promise<void>((r) => { let_go = () => { opened = true; r() }; entered() }))
    // Asked only once the other holds the lock: on a busy machine the restore could take it first
    await inside
    const said = runRestore({ copy: c.name }, rig({ hostAnswers: async () => opened }).deps)
    await new Promise((r) => setTimeout(r, 60))
    let_go()
    await opening
    expect(await said).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(await records()).toBe('new')
  })
})
