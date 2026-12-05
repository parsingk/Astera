// Results (PE-05 limits): at most 5,000 rows and 32 MiB of cells kept, pages within one message with each cell cut at
// 1,000 characters, a whole cell (up to 1 MiB) in pieces, binary shown as its size, and only the last results kept.
import { describe, it, expect } from 'vitest'

const { cellOf, createResults, PAGE_BYTES, CELL_SHOWN, CELL_MAX, PIECE, RESULT_BYTES } = await import('../lib/results.mjs')

let n = 0
const results = () => createResults({ newId: () => `res-${++n}` })
const sql = (rows: unknown[][], o: { cut?: boolean } = {}) => ({ columns: rows[0]?.map((_, i) => `c${i}`) ?? ['c0'], rows, affectedRows: null, cut: o.cut ?? false })

describe('results', () => {
  it('reads each value as a cell', () => {
    expect(cellOf(null)).toEqual({ text: null })
    expect(cellOf(undefined)).toEqual({ text: null })
    // Plugin panel theme design: bytes are kept as hex for a copy, and their size shown
    expect(cellOf(Buffer.from([1, 2, 3]))).toEqual({ text: null, binary: 3, hex: '010203' })
    expect(cellOf(new Uint8Array(7))).toEqual({ text: null, binary: 7, hex: '00000000000000' })
    expect(cellOf(new Date('2026-12-05T01:02:03Z'))).toEqual({ text: '2026-12-05T01:02:03.000Z' })
    expect(cellOf({ a: [1] })).toEqual({ text: '{"a":[1]}' })
    expect(cellOf(12n)).toEqual({ text: '12' })
    expect(cellOf(1.5)).toEqual({ text: '1.5' })
  })

  it('keeps at most 32 MiB of cells and 1 MiB a cell, and says what it cut', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([[1]], { cut: true }))
    expect(kept).toMatchObject({ columns: ['c0'], rowCount: 1, cut: true, truncatedBytes: false })
    const mib = 'x'.repeat(1024 * 1024)
    const big = r.keep('viewAAAA1', sql(Array.from({ length: 40 }, () => [mib])))
    expect(RESULT_BYTES).toBe(32 * 1024 * 1024)
    expect(big.truncatedBytes).toBe(true)
    expect(big.rowCount).toBeLessThanOrEqual(32)
    const huge = r.keep('viewAAAA1', sql([['y'.repeat(CELL_MAX + 10)]]))
    expect(r.cell(huge.id, 0, 0, 0)?.total).toBe(CELL_MAX)
  })

  it('pages within 60,000 bytes and cuts a cell at 1,000 characters', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql(Array.from({ length: 2000 }, (_, i) => [i, 'z'.repeat(1500), null])))
    let offset: number | null = 0
    let seen = 0
    while (offset !== null) {
      const page = r.page(kept.id, offset)
      expect(page).not.toBeNull()
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(PAGE_BYTES + 2000)
      expect(page!.rows.length).toBeLessThanOrEqual(500)
      expect(page!.rows[0][1]).toEqual({ text: 'z'.repeat(CELL_SHOWN), cut: true })
      expect(page!.rows[0][2]).toEqual({ text: null })
      seen += page!.rows.length
      offset = page!.next
    }
    expect(seen).toBe(2000)
    expect(PAGE_BYTES).toBe(48_000)
    expect(r.page('nope', 0)).toBeNull()
  })

  it('hands a whole cell back in pieces', () => {
    const r = results()
    const text = Array.from({ length: 100_000 }, (_, i) => String(i % 10)).join('')
    const kept = r.keep('viewAAAA1', sql([[text]]))
    let got = ''
    for (let offset = 0; offset < text.length; ) {
      const piece = r.cell(kept.id, 0, 0, offset)!
      expect(piece.text.length).toBeLessThanOrEqual(PIECE)
      expect(piece.total).toBe(100_000)
      got += piece.text
      offset += piece.text.length
    }
    expect(got).toBe(text)
    expect(r.cell(kept.id, 5, 0, 0)).toBeNull()
  })

  // Final review I5: a piece counted characters, and 40,000 Korean ones are 120,000 bytes, past Astera's 64 KiB answer
  it('cuts each piece of a whole value to fit one answer, whatever its characters', () => {
    const r = results()
    const text = '가'.repeat(30_000) + '😀'.repeat(20_000) + 'a\u0001'.repeat(10_000)
    const kept = r.keep('viewAAAA1', sql([[text]]))
    let got = ''
    for (let i = 0; i < 100 && got.length < text.length; i++) {
      const piece = r.cell(kept.id, 0, 0, got.length)!
      expect(Buffer.byteLength(JSON.stringify(piece))).toBeLessThanOrEqual(PAGE_BYTES)
      expect(piece.text.length).toBeGreaterThan(0)
      // Never half of a surrogate pair at a piece's end
      expect(/[\uD800-\uDBFF]$/.test(piece.text)).toBe(false)
      got += piece.text
    }
    expect(got).toBe(text)
  })

  // Final review I5: a page always carried its first row, and 22 long Korean cells made it 66,546 bytes
  it('cuts the cells of a row that alone would not fit a page', () => {
    const r = results()
    const wide = Array.from({ length: 22 }, () => '가'.repeat(1000))
    const kept = r.keep('viewAAAA1', sql([wide, wide]))
    const page = r.page(kept.id, 0)!
    expect(page.rows.length).toBe(1)
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(PAGE_BYTES)
    expect(page.rows[0][0].cut).toBe(true)
    expect(page.next).toBe(1)
    expect(r.cell(kept.id, 0, 0, 0)!.total).toBe(1000)
  })

  it('shows binary as its size', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([[Buffer.alloc(5000)]]))
    expect(r.page(kept.id, 0)!.rows[0][0]).toEqual({ text: null, binary: 5000 })
    expect(r.cell(kept.id, 0, 0, 0)).toEqual({ text: '00'.repeat(5000), total: 10000, hex: true })
  })

  // Plugin panel theme design: what a copy needs, kept whole or marked as not
  it('binary past half of CELL_MAX is clipped', () => {
    const c = cellOf(Buffer.alloc(CELL_MAX / 2 + 1, 0xab))
    expect(c.binary).toBe(CELL_MAX / 2 + 1)
    expect(c.hex).toHaveLength(CELL_MAX)
    expect(c.hex!.slice(0, 4)).toBe('abab')
    expect(c.clipped).toBe(true)
    expect(cellOf(Buffer.alloc(CELL_MAX / 2)).clipped).toBeUndefined()
  })

  it('text past CELL_MAX is marked clipped', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([['y'.repeat(CELL_MAX + 10), 'short']]))
    const row = r.page(kept.id, 0)!.rows[0]
    expect(row[0]).toMatchObject({ clipped: true, cut: true })
    expect(row[1]).toEqual({ text: 'short' })
    expect(r.cell(kept.id, 0, 0, 0)).toMatchObject({ total: CELL_MAX, clipped: true })
    expect(r.cell(kept.id, 0, 1, 0)).toEqual({ text: 'short', total: 5 })
  })

  it('hex counts toward RESULT_BYTES', () => {
    const r = results()
    const half = Buffer.alloc(CELL_MAX / 2)
    const big = r.keep('viewAAAA1', sql(Array.from({ length: 40 }, () => [half])))
    expect(big.truncatedBytes).toBe(true)
    expect(big.rowCount).toBeLessThanOrEqual(32)
  })

  it('a page says clipped and binary but sends no hex for a long value', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([[Buffer.alloc(CELL_MAX / 2 + 1)]]))
    expect(r.page(kept.id, 0)!.rows[0][0]).toEqual({ text: null, binary: CELL_MAX / 2 + 1, clipped: true })
  })

  // A copy of many rows with a short binary column (an id, a hash) then asks the Host code for nothing more
  it('a page carries the hex of bytes that fit what a cell shows', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([[Buffer.from([1, 2, 3]), Buffer.alloc(CELL_SHOWN / 2), Buffer.alloc(CELL_SHOWN / 2 + 1)]]))
    const row = r.page(kept.id, 0)!.rows[0]
    expect(row[0]).toEqual({ text: null, binary: 3, hex: '010203' })
    expect(row[1]).toEqual({ text: null, binary: CELL_SHOWN / 2, hex: '00'.repeat(CELL_SHOWN / 2) })
    expect(row[2]).toEqual({ text: null, binary: CELL_SHOWN / 2 + 1 })
  })

  it('cell answers hex in pieces, and null only for NULL', () => {
    const r = results()
    const kept = r.keep('viewAAAA1', sql([[Buffer.alloc(30000, 0xcd), null]]))
    const first = r.cell(kept.id, 0, 0, 0)!
    expect(first).toMatchObject({ total: 60000, hex: true })
    expect(first.text.length).toBeLessThanOrEqual(PIECE)
    const rest = r.cell(kept.id, 0, 0, first.text.length)!
    expect(first.text + rest.text).toBe('cd'.repeat(30000))
    expect(r.cell(kept.id, 0, 1, 0)).toBeNull()
  })

  it('keeps the last 5 results of a view, and 10 in all', () => {
    const r = results()
    const a = Array.from({ length: 6 }, () => r.keep('viewAAAA1', sql([[1]])).id)
    expect(r.page(a[0], 0)).toBeNull()
    expect(r.page(a[5], 0)).not.toBeNull()
    const b = Array.from({ length: 10 }, (_, i) => r.keep(`view${i}xxxxx`, sql([[1]])).id)
    expect(r.page(a[5], 0)).toBeNull()
    expect(r.page(b[9], 0)).not.toBeNull()
  })
})
