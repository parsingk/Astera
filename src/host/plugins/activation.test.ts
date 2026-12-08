// PE-D part 1: which installed copy may be kept as the previous version (spec §5.2 "the previous verified, compatible,
// non-revoked version"), and (Task 5) the watch that passes a copy after its steady run.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createActivationWatch, isVerifiedCopy } from './activation'
import type { PluginRecord } from './registry'

const record = (over: Partial<PluginRecord> = {}): PluginRecord => ({
  id: 'p',
  version: '1.0.0',
  folder: 'p',
  enabled: true,
  granted: [],
  installedAt: 1,
  source: { kind: 'folder', path: '/p' },
  ...over
})
const ok = { failed: false, incompatible: null, revoked: null }

describe('isVerifiedCopy', () => {
  it('a copy is verified when it is not checking, not failed, runs here and is not revoked', () => {
    expect(isVerifiedCopy(record(), ok)).toBe(true)
  })

  it('a copy under its check is not', () => {
    expect(isVerifiedCopy(record({ activation: { state: 'checking', since: 1, operationId: 'o' } }), ok)).toBe(false)
  })

  it('a failed copy is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, failed: true })).toBe(false)
  })

  it('a copy this Astera does not run is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, incompatible: 'the plugin needs Astera >=9.0.0' })).toBe(false)
  })

  it('a revoked copy is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, revoked: 'compromised' })).toBe(false)
  })
})

describe('createActivationWatch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const watch = () => {
    const passed: string[] = []
    const w = createActivationWatch({ stableMs: 100, onPass: (id, op) => passed.push(`${id} ${op}`) })
    return { w, passed }
  }

  it('passes after the steady window', () => {
    vi.useFakeTimers()
    const { w, passed } = watch()
    w.running('p', 'op1')
    vi.advanceTimersByTime(99)
    expect(passed).toEqual([])
    vi.advanceTimersByTime(1)
    expect(passed).toEqual(['p op1'])
  })

  it('a waiting or a stop before the window ends cancels the pass', () => {
    vi.useFakeTimers()
    const { w, passed } = watch()
    w.running('p', 'op1')
    vi.advanceTimersByTime(50)
    w.paused('p')
    vi.advanceTimersByTime(500)
    w.running('q', 'op2')
    w.drop('q')
    vi.advanceTimersByTime(500)
    expect(passed).toEqual([])
  })

  it('running again restarts the window', () => {
    vi.useFakeTimers()
    const { w, passed } = watch()
    w.running('p', 'op1')
    vi.advanceTimersByTime(80)
    w.running('p', 'op1')
    vi.advanceTimersByTime(80)
    expect(passed).toEqual([])
    vi.advanceTimersByTime(20)
    expect(passed).toEqual(['p op1'])
  })
})

// PE-D part 1 final review: a failed check is remembered, a dev copy and an unsettled pass, a restored copy's re-check
describe('isVerifiedCopy after the final review', () => {
  const checking = { state: 'checking' as const, since: 1, operationId: 'o' }

  it('a copy whose check failed is not, though the runtime no longer says failed', () => {
    expect(isVerifiedCopy(record({ checkFailed: { reason: 'boom', at: 1 } }), ok)).toBe(false)
  })

  it('a dev copy is not', () => {
    expect(isVerifiedCopy(record({ dev: true }), ok)).toBe(false)
  })

  it('a restored copy under its re-check is', () => {
    expect(isVerifiedCopy(record({ activation: { ...checking, recheck: true } }), ok)).toBe(true)
  })

  it('a copy whose window ended before its pass was settled is', () => {
    expect(isVerifiedCopy(record({ activation: checking }), { ...ok, passed: true })).toBe(true)
  })
})

describe('the watch remembers a pass until it is settled', () => {
  it('says which operation passed, until it is dropped or runs again', () => {
    let fire = (): void => {}
    const w = createActivationWatch({ stableMs: 10, onPass: () => {}, setTimer: (f) => (fire = f), clearTimer: () => {} })
    w.running('p', 'op-1')
    expect(w.passed('p')).toBeUndefined()
    fire()
    expect(w.passed('p')).toBe('op-1')
    w.running('p', 'op-2')
    expect(w.passed('p')).toBeUndefined()
    fire()
    w.drop('p')
    expect(w.passed('p')).toBeUndefined()
  })
})
