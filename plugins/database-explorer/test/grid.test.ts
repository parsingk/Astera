// The result grid's words (PE-05): NULL, binary by its size, a cut cell marked, the line above a result, and a TTL.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { grid, text } = loadUi(['lib/text.js', 'lib/grid.js'])
const en = text.translator('en')
const ko = text.translator('ko')

describe('the result grid', () => {
  it('formats a cell', () => {
    expect(grid.formatCell({ text: null })).toEqual({ text: 'NULL', kind: 'null' })
    expect(grid.formatCell({ text: null, binary: 2048 })).toEqual({ text: '2.0 KiB', kind: 'binary' })
    expect(grid.formatCell({ text: 'abc', cut: true })).toEqual({ text: 'abc…', kind: 'cut' })
    expect(grid.formatCell({ text: 'abc' })).toEqual({ text: 'abc', kind: 'text' })
  })

  // The real run: paging said "5000 rows" on every page; a Redis value and a write's rows said "0 ms", never measured
  it('says how many rows, which ones a page shows, and the time only when it was measured', () => {
    expect(grid.resultLine(en, { rowCount: 20, offset: 0, shown: 20, ms: 2 })).toBe('20 rows · 2 ms')
    expect(grid.resultLine(en, { rowCount: 5000, offset: 500, shown: 500, ms: 7 })).toBe('Rows 501 to 1000 of 5000 · 7 ms')
    expect(grid.resultLine(en, { rowCount: 5000, offset: 0, shown: 500, ms: 7 })).toBe('Rows 1 to 500 of 5000 · 7 ms')
    expect(grid.resultLine(en, { rowCount: 3, offset: 0, shown: 3 })).toBe('3 rows')
    expect(grid.resultLine(en, { rowCount: 0, offset: 0, shown: 0, ms: 1 })).toBe('0 rows · 1 ms')
    expect(grid.resultLine(ko, { rowCount: 5000, offset: 500, shown: 500 })).toBe('5000행 중 501~1000행')
  })

  // The real run: "1552초 뒤 만료"
  it('says a TTL in the unit that reads, never more than is left', () => {
    expect(grid.ttlText(en, -1)).toBe('no expiry')
    expect(grid.ttlText(en, 45_000)).toBe('expires in 45 s')
    expect(grid.ttlText(en, 119_000)).toBe('expires in 119 s')
    expect(grid.ttlText(en, 1_552_000)).toBe('expires in 25 min')
    expect(grid.ttlText(en, 5 * 3_600_000 + 59_000)).toBe('expires in 5 h')
    expect(grid.ttlText(en, 3 * 86_400_000)).toBe('expires in 3 days')
    expect(grid.ttlText(ko, 1_552_000)).toBe('25분 뒤 만료')
  })

  // The real run: a 2 MiB string's whole value failed with TOO_MANY_CALLS (Astera allows a panel 20 calls a second, and a
  // 1 MiB value is 27 pieces asked one after another)
  it('reads a whole value piece by piece, never faster than Astera lets a panel call', async () => {
    let clock = 0
    const calls: number[] = []
    const total = 1024 * 1024
    const piece = async (offset: number) => {
      calls.push(clock)
      return { text: 'y'.repeat(Math.min(40_000, total - offset)), total }
    }
    const seen: number[] = []
    const whole = await grid.loadWhole(piece, { max: total, sleep: async (ms: number) => void (clock += ms), progress: (done: number) => seen.push(done) })
    expect(whole.length).toBe(total)
    expect(calls.length).toBe(27)
    for (const at of calls) expect(calls.filter((c) => c >= at && c < at + 1000).length).toBeLessThanOrEqual(15)
    expect(seen.at(-1)).toBe(total)
    await expect(grid.loadWhole(async () => Promise.reject(new Error('no-result')), { max: total, sleep: async () => {} })).rejects.toThrow('no-result')
  })

  it('formats sizes', () => {
    expect(grid.formatBytes(10)).toBe('10 B')
    expect(grid.formatBytes(1536)).toBe('1.5 KiB')
    expect(grid.formatBytes(3 * 1048576)).toBe('3.0 MiB')
  })
})
