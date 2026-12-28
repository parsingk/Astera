// `astera runtime update` (remote update design §5.9, §6): a person on the remote changes it to the version installed there.
import { describe, expect, it, vi } from 'vitest'
import { CHANGE_WAIT_MS, OLD_SERVE_MS, runUpdate, type UpdateDeps } from './update'
import { SERVE_POLL_MS } from './serve'

const ANSWER = { state: 'waiting', installed: '1.6.0', running: '1.5.12', working: [{ kind: 'job', name: 'a' }], counts: { job: 1, session: 0, run: 0 }, more: 0, ends: { sessions: 2, terminals: 1, coordinated: 0 } }
type Reply = Awaited<ReturnType<UpdateDeps['hostCall']>>

const rig = (o: Partial<UpdateDeps> & { update?: Reply; status?: Reply[]; service?: boolean } = {}) => {
  const steps: string[] = []
  let at = 0
  const status = [...(o.status ?? [])]
  const deps: UpdateDeps = {
    agentSession: false,
    installed: '1.6.0',
    recordsVersion: async () => '1.5.12',
    hostCall: vi.fn(async (cmd: string, args: Record<string, unknown>): Promise<Reply> => {
      steps.push(cmd === 'runtime-update' ? `update ${String(args.when)}` : 'status')
      if (cmd === 'runtime-update') return o.update ?? { status: 200, body: ANSWER }
      return (status.length > 1 ? status.shift() : status[0]) ?? { down: true as const }
    }),
    unitActive: async () => o.service ?? false,
    unit: vi.fn(async (verb: 'stop' | 'start') => (steps.push(`unit ${verb}`), true)),
    retire: vi.fn(async () => (steps.push('retire'), 'stopped' as const)),
    startHost: vi.fn(async () => (steps.push('start'), { ok: true as const, body: {} })),
    holdServices: vi.fn((ms: number | null) => void steps.push(ms === null ? 'let go' : 'hold')),
    sleep: async (ms) => void (at += ms),
    now: () => at,
    ...o
  }
  return { deps, steps, passed: () => at }
}
const running = (hostVersion: string, more: Record<string, unknown> = {}): Reply => ({ status: 200, body: { hostVersion, appAttached: false, running: { jobs: 1, sessions: 2, runs: 0, terminals: 1 }, ...more } })
const errorOf = (r: Awaited<ReturnType<typeof runUpdate>>) => (r as { error: { code: string; message: string; details?: Record<string, unknown> } }).error

describe('astera runtime update', () => {
  it('asks the Host to change when the work is done, and answers what it waits for', async () => {
    const r = rig()
    expect(await runUpdate({}, r.deps)).toEqual({ ok: true, body: ANSWER })
    expect(r.steps).toEqual(['update idle'])
  })

  it('--cancel calls it off', async () => {
    const r = rig({ update: { status: 200, body: { ...ANSWER, state: 'none' } } })
    expect(await runUpdate({ cancel: true }, r.deps)).toMatchObject({ ok: true, body: { state: 'none' } })
    expect(r.steps).toEqual(['update cancel'])
  })

  it('once the Host leaves it waits until the new version answers', async () => {
    const r = rig({ update: { status: 200, body: { ...ANSWER, state: 'leaving' } }, status: [running('1.5.12'), { down: true }, { down: true }, running('1.6.0')] })
    expect(await runUpdate({ now: true }, r.deps)).toMatchObject({ ok: true, body: { state: 'changed', installed: '1.6.0', running: '1.6.0' } })
    expect(r.steps[0]).toBe('update now')
  })

  it('a new version that does not come up in two minutes is a timeout that says where to look', async () => {
    expect(CHANGE_WAIT_MS).toBe(120_000)
    const r = rig({ update: { status: 200, body: { ...ANSWER, state: 'leaving' } }, status: [{ down: true }] })
    const e = errorOf(await runUpdate({ now: true }, r.deps))
    expect(e.code).toBe('TIMEOUT')
    expect(e.message).toMatch(/host\.log/)
    expect(r.passed()).toBeGreaterThanOrEqual(CHANGE_WAIT_MS)
  })

  it('--now and --cancel together is a usage error, and an agent is refused, before anything is asked', async () => {
    const r = rig()
    expect(errorOf(await runUpdate({ now: true, cancel: true }, r.deps)).code).toBe('INVALID_ARGUMENTS')
    expect(errorOf(await runUpdate({}, { ...r.deps, agentSession: true })).code).toBe('PERMISSION_DENIED')
    expect(r.steps).toEqual([])
  })

  it('an astera that is no Host package has nothing to change to', async () => {
    const r = rig({ installed: null })
    expect(errorOf(await runUpdate({}, r.deps))).toMatchObject({ code: 'CONFLICT' })
    expect(r.steps).toEqual([])
  })

  it('an older version installed is refused: it could not read the records', async () => {
    const r = rig({ recordsVersion: async () => '1.7.0' })
    expect(errorOf(await runUpdate({ now: true }, r.deps))).toMatchObject({ code: 'CONFLICT', details: { code: 'RECORDS_NEWER', installed: '1.6.0', writtenBy: '1.7.0' } })
    expect(r.steps).toEqual([])
  })

  it('with no Host running there is nothing to change: the next one is the new version', async () => {
    const r = rig({ update: { down: true } })
    expect(await runUpdate({}, r.deps)).toEqual({ ok: true, body: { state: 'none', installed: '1.6.0', host: 'not running' } })
    expect(r.deps.startHost).not.toHaveBeenCalled()
  })

  it('what the Host refuses is passed on', async () => {
    const r = rig({ update: { status: 409, body: { error: 'the Astera app is open on this computer' } } })
    expect(errorOf(await runUpdate({}, r.deps))).toMatchObject({ code: 'CONFLICT', message: 'the Astera app is open on this computer' })
  })
})

// The first change to a version with this command (design §5.9): the Host that runs does not know it
describe('a Host from before this command', () => {
  const old: Reply = { status: 501, body: { error: 'unknown command: runtime-update' } }

  it('cannot wait for its work, says so with what runs, and names --now', async () => {
    const r = rig({ update: old, status: [running('1.5.11')] })
    const e = errorOf(await runUpdate({}, r.deps))
    expect(e).toMatchObject({ code: 'CONFLICT', details: { running: { jobs: 1, sessions: 2, runs: 0, terminals: 1 } } })
    expect(e.message).toMatch(/1\.5\.11.*cannot wait.*--now/)
    expect(r.steps).not.toContain('retire')
  })

  it('--now with a service: stops it, retires a Host the service only watched, and starts it again', async () => {
    const r = rig({ update: old, service: true, status: [running('1.5.11'), running('1.6.0')] })
    expect(await runUpdate({ now: true }, r.deps)).toMatchObject({ ok: true, body: { state: 'changed', running: '1.6.0' } })
    expect(r.steps.filter((s) => s !== 'status')).toEqual(['update now', 'unit stop', 'retire', 'unit start'])
  })

  // Real check U10: a supervisor of another kind kept its old `serve`, which started the old version on the new records at
  // the next crash. A `serve` of every version leaves with 75 at a hold, and its supervisor starts the new one
  it('--now with none this can stop: holds a `serve` of another supervisor off first, retires the Host and starts one', async () => {
    const r = rig({ update: old, status: [running('1.5.11'), running('1.6.0')] })
    await runUpdate({ now: true }, r.deps)
    expect(r.steps.filter((s) => s !== 'status')).toEqual(['update now', 'hold', 'retire', 'hold', 'start'])
    // Left to pass by itself: such a `serve` looks every ten seconds
    expect(r.deps.holdServices).toHaveBeenLastCalledWith(OLD_SERVE_MS)
    expect(OLD_SERVE_MS).toBeGreaterThanOrEqual(2 * SERVE_POLL_MS)
  })

  it('a Host that does not leave lets go of the hold again', async () => {
    const r = rig({ update: old, status: [running('1.5.11')], retire: async () => 'timeout' })
    expect(errorOf(await runUpdate({ now: true }, r.deps)).code).toBe('TIMEOUT')
    expect(r.steps.at(-1)).toBe('let go')
  })

  it('is left alone while the desktop app is open there, and when it does not leave', async () => {
    const open = rig({ update: old, status: [running('1.5.11', { appAttached: true })] })
    expect(errorOf(await runUpdate({ now: true }, open.deps)).code).toBe('CONFLICT')
    expect(open.steps).not.toContain('retire')
    expect(open.steps).not.toContain('hold')
    const stays = rig({ update: old, service: true, status: [running('1.5.11')], retire: async () => 'timeout' })
    expect(errorOf(await runUpdate({ now: true }, stays.deps)).code).toBe('TIMEOUT')
    // The service goes on as it was
    expect(stays.steps.at(-1)).toBe('unit start')
  })

  it('--cancel has nothing to call off', async () => {
    expect(await runUpdate({ cancel: true }, rig({ update: old }).deps)).toMatchObject({ ok: true, body: { state: 'none' } })
  })
})
