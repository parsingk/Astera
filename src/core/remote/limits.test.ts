import { describe, it, expect } from 'vitest'
import { holdRulesChanged, LIMIT_DEFAULTS, LIMIT_KEYS, LIMIT_RANGES, admit, holdOf, limitsOf, limitsProblem, type GateFigures, type Hold } from './limits'
import { GIB } from './overview'

const roomy = { disk: { free: 100 * GIB }, memory: { total: 16 * GIB, available: 8 * GIB } }

describe("a Runtime's limits (remote short resources design §5.1)", () => {
  it('six work agents at once, 5 GB of disk and 5 % of memory kept free, unless someone set them', () => {
    expect(LIMIT_DEFAULTS).toEqual({ jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 })
    expect(LIMIT_RANGES).toEqual({ jobWorkers: [1, 32], freeDiskGb: [0, 1000], freeMemoryPercent: [0, 50] })
    expect([...LIMIT_KEYS]).toEqual(['jobWorkers', 'freeDiskGb', 'freeMemoryPercent'])
  })

  describe('what a file holds is read forgivingly', () => {
    it('nothing there reads as the defaults', () => {
      expect(limitsOf(undefined)).toEqual(LIMIT_DEFAULTS)
      expect(limitsOf(null)).toEqual(LIMIT_DEFAULTS)
      expect(limitsOf('six')).toEqual(LIMIT_DEFAULTS)
      expect(limitsOf([4])).toEqual(LIMIT_DEFAULTS)
    })
    it('a value that is not a whole number in range reads as its default, and the others stand', () => {
      expect(limitsOf({ jobWorkers: '4', freeDiskGb: -1, freeMemoryPercent: 2.5 })).toEqual(LIMIT_DEFAULTS)
      expect(limitsOf({ jobWorkers: 33, freeDiskGb: 9 })).toEqual({ jobWorkers: 6, freeDiskGb: 9, freeMemoryPercent: 5 })
      expect(limitsOf({ jobWorkers: Number.NaN })).toEqual(LIMIT_DEFAULTS)
    })
    it('only what was set differs from the defaults', () => {
      expect(limitsOf({ jobWorkers: 4 })).toEqual({ jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 })
    })
    it('zero is a value for disk and memory: never wait for that reason', () => {
      expect(limitsOf({ freeDiskGb: 0, freeMemoryPercent: 0 })).toEqual({ jobWorkers: 6, freeDiskGb: 0, freeMemoryPercent: 0 })
    })
  })

  describe('what someone sends is read strictly', () => {
    it('a good patch has no problem', () => {
      expect(limitsProblem({ jobWorkers: 32, freeDiskGb: 0 })).toBeNull()
      expect(limitsProblem({ freeMemoryPercent: 50 })).toBeNull()
    })
    it('names the range a value is outside of', () => {
      expect(limitsProblem({ jobWorkers: 0 })).toMatch(/jobWorkers .*1 to 32/)
      expect(limitsProblem({ freeDiskGb: 1001 })).toMatch(/freeDiskGb .*0 to 1000/)
      expect(limitsProblem({ freeMemoryPercent: 51 })).toMatch(/freeMemoryPercent .*0 to 50/)
    })
    it('a number that is not whole, and a value that is not a number, are problems', () => {
      expect(limitsProblem({ jobWorkers: 3.5 })).toMatch(/whole number/)
      expect(limitsProblem({ jobWorkers: '4' })).toMatch(/whole number/)
    })
    it('a key that is not a limit is named', () => {
      expect(limitsProblem({ other: 1 })).toMatch(/"other"/)
    })
    it('a patch that changes nothing, or is not an object, is a problem', () => {
      expect(limitsProblem({})).toMatch(/no limit/)
      expect(limitsProblem(null)).not.toBeNull()
      expect(limitsProblem([1])).not.toBeNull()
    })
  })
})

describe('may a Job work agent start (design §5.2)', () => {
  const limits = LIMIT_DEFAULTS

  it('with room, says how many more may start', () => {
    expect(admit({ limits, ...roomy, open: 2 })).toEqual({ ok: true, room: 4 })
    expect(admit({ limits, ...roomy, open: 0 })).toEqual({ ok: true, room: 6 })
  })
  it('holds for the disk when less is free than is kept', () => {
    const disk = { free: 3 * GIB }
    expect(admit({ limits, ...roomy, disk, open: 0 })).toEqual({ ok: false, hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB } })
    // exactly the kept amount is enough
    expect(admit({ limits, ...roomy, disk: { free: 5 * GIB }, open: 0 })).toEqual({ ok: true, room: 6 })
  })
  it('holds for memory when a smaller share is available than is kept', () => {
    const memory = { total: 16 * GIB, available: 0.6 * GIB }
    expect(admit({ limits, ...roomy, memory, open: 0 })).toEqual({
      ok: false,
      hold: { why: 'memory', total: 16 * GIB, available: 0.6 * GIB, keepPercent: 5 }
    })
    expect(admit({ limits, ...roomy, memory: { total: 100, available: 5 }, open: 0 })).toEqual({ ok: true, room: 6 })
  })
  it('holds at the limit, and above it when the limit was lowered: never a negative room', () => {
    expect(admit({ limits, ...roomy, open: 6 })).toEqual({ ok: false, hold: { why: 'limit', limit: 6, open: 6 } })
    expect(admit({ limits, ...roomy, open: 8 })).toEqual({ ok: false, hold: { why: 'limit', limit: 6, open: 8 } })
  })
  it('the disk is named before memory, and memory before the limit', () => {
    const short = { disk: { free: 1 * GIB }, memory: { total: 16 * GIB, available: 0.1 * GIB } }
    expect(admit({ limits, ...short, open: 9 })).toMatchObject({ ok: false, hold: { why: 'disk' } })
    expect(admit({ limits, ...short, disk: { free: 50 * GIB }, open: 9 })).toMatchObject({ ok: false, hold: { why: 'memory' } })
  })
  it('a figure that could not be read never holds', () => {
    expect(admit({ limits, disk: null, memory: null, open: 0 })).toEqual({ ok: true, room: 6 })
    expect(admit({ limits, disk: { free: Number.NaN }, memory: { total: 0, available: 0 }, open: 0 })).toEqual({ ok: true, room: 6 })
    expect(admit({ limits, disk: { free: 100 * GIB }, memory: { total: Number.NaN, available: 1 }, open: 0 })).toEqual({ ok: true, room: 6 })
  })
  it('a limit of zero turns that reason off', () => {
    const off = { jobWorkers: 6, freeDiskGb: 0, freeMemoryPercent: 0 }
    expect(admit({ limits: off, disk: { free: 0 }, memory: { total: 16 * GIB, available: 0 }, open: 0 })).toEqual({ ok: true, room: 6 })
  })
  it('asked about shortage only, the limit is not counted', () => {
    expect(admit({ limits, ...roomy, open: 99, shortageOnly: true })).toEqual({ ok: true, room: Infinity })
    expect(admit({ limits, ...roomy, disk: { free: 1 * GIB }, open: 99, shortageOnly: true })).toMatchObject({
      ok: false,
      hold: { why: 'disk' }
    })
  })
})

describe('a hold another computer sent', () => {
  const holds: Hold[] = [
    { why: 'disk', free: 3 * GIB, keep: 5 * GIB },
    { why: 'memory', total: 16 * GIB, available: 1, keepPercent: 5 },
    { why: 'limit', limit: 6, open: 6 }
  ]
  it('reads each of the three', () => {
    for (const h of holds) expect(holdOf(JSON.parse(JSON.stringify(h)))).toEqual(h)
  })
  it('drops what it was not sent for', () => {
    expect(holdOf({ why: 'disk', free: 1, keep: 2, extra: 'x' })).toEqual({ why: 'disk', free: 1, keep: 2 })
  })
  it('anything else is not a hold', () => {
    expect(holdOf({ why: 'away', since: 1 })).toEqual({ why: 'away' })
    expect(holdOf(null)).toBeNull()
    expect(holdOf({ why: 'disk', free: '3' })).toBeNull()
    expect(holdOf({ why: 'memory', total: 1, available: 1 })).toBeNull()
    expect(holdOf({ why: 'limit', limit: -1, open: 0 })).toBeNull()
    expect(holdOf({ why: 'network' })).toBeNull()
  })
})

// Final review, Minor 10: the Host reads its settings again when `astera runtime limits` asks it to, and wakes its
// loop only when that read changed what work is held back for
describe('whether a read of the settings changed what a Runtime holds work back for', () => {
  const base = { open: true, limits: { ...LIMIT_DEFAULTS } }

  it('the same limits, applying as before, changed nothing', () => {
    expect(holdRulesChanged(base, { open: true, limits: { ...LIMIT_DEFAULTS } })).toBe(false)
    expect(holdRulesChanged({ ...base, open: false }, { open: false, limits: { ...LIMIT_DEFAULTS } })).toBe(false)
  })

  it('each of the three limits is a change by itself', () => {
    for (const key of LIMIT_KEYS) expect(holdRulesChanged(base, { open: true, limits: { ...LIMIT_DEFAULTS, [key]: LIMIT_DEFAULTS[key] + 1 } }), key).toBe(true)
  })

  it('Remote turned on or off is a change: the limits start or stop applying', () => {
    expect(holdRulesChanged(base, { ...base, open: false })).toBe(true)
    expect(holdRulesChanged({ ...base, open: false }, base)).toBe(true)
  })
})

describe('a change of version holds everything (remote update design §5.4)', () => {
  const roomy: GateFigures = { limits: LIMIT_DEFAULTS, disk: { free: 100 * GIB }, memory: { total: 16 * GIB, available: 8 * GIB } }
  const hold = { why: 'update', version: '1.6.0' }

  it('comes before a short disk, and holds with room for everything', () => {
    expect(admit({ ...roomy, update: '1.6.0', open: 0 })).toEqual({ ok: false, hold })
    expect(admit({ ...roomy, disk: { free: 1 }, update: '1.6.0', open: 99 })).toEqual({ ok: false, hold })
  })

  it('a repair and a reviewer wait for it too, unlike for the limit', () => {
    expect(admit({ ...roomy, update: '1.6.0', open: 0, shortageOnly: true })).toEqual({ ok: false, hold })
  })

  it('is read from another computer with its version, a text of at most 64 characters', () => {
    expect(holdOf({ ...hold, more: 1 })).toEqual(hold)
    for (const version of ['', 7, undefined, 'x'.repeat(65)]) expect(holdOf({ why: 'update', version })).toBeNull()
  })
})
