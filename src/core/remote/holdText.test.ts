// What a record says the Runtime was short of when a work agent ended (remote short resources design §5.7).
import { describe, it, expect } from 'vitest'
import { DISK_FULL_BYTES, shortNote } from './holdText'
import { LIMIT_DEFAULTS } from './limits'
import { GIB } from './overview'

const MIB = 1024 ** 2
const figures = (o: { free?: number | null; available?: number | null; total?: number; keepPercent?: number } = {}) => ({
  limits: { ...LIMIT_DEFAULTS, ...(o.keepPercent !== undefined ? { freeMemoryPercent: o.keepPercent } : {}) },
  disk: o.free === null ? null : { free: o.free ?? 100 * GIB },
  memory: o.available === null ? null : { total: o.total ?? 16 * GIB, available: o.available ?? 8 * GIB }
})

describe('shortNote', () => {
  it('nothing while there is room', () => {
    expect(shortNote(figures())).toBeNull()
  })

  it('a disk under 100 MiB is full, said with what is left in whole MB', () => {
    expect(DISK_FULL_BYTES).toBe(100 * MIB)
    expect(shortNote(figures({ free: 12.9 * MIB }))).toBe("the Runtime's disk was full (12 MB free)")
    expect(shortNote(figures({ free: 0 }))).toBe("the Runtime's disk was full (0 MB free)")
    expect(shortNote(figures({ free: 100 * MIB - 1 }))).toBe("the Runtime's disk was full (99 MB free)")
    expect(shortNote(figures({ free: 100 * MIB }))).toBeNull()
  })

  it('a disk under the kept amount and over 100 MiB is not a full disk: work there can still be written', () => {
    expect(shortNote(figures({ free: 3 * GIB }))).toBeNull()
  })

  it('memory under its kept percent, with the figure the screen shows', () => {
    expect(shortNote(figures({ available: 0.6 * GIB }))).toBe('the Runtime was short of memory (15.4 of 16 GB in use)')
    expect(shortNote(figures({ available: 0.8 * GIB }))).toBeNull()
    expect(shortNote(figures({ available: 0.6 * GIB, keepPercent: 0 }))).toBeNull()
  })

  it('the disk is named first when both are short', () => {
    expect(shortNote(figures({ free: 5 * MIB, available: 0.1 * GIB }))).toBe("the Runtime's disk was full (5 MB free)")
  })

  it('a figure that is not there, or says nothing, is no reason', () => {
    expect(shortNote(figures({ free: null, available: null }))).toBeNull()
    expect(shortNote(figures({ free: Number.NaN }))).toBeNull()
    expect(shortNote(figures({ available: 0, total: 0 }))).toBeNull()
    expect(shortNote(figures({ free: -1 }))).toBeNull()
  })
})
