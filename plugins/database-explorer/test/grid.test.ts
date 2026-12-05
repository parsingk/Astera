// The result grid's words (PE-05): NULL, binary by its size, a cut cell marked, and a page copied as tab-separated text.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { grid } = loadUi(['lib/grid.js'])

describe('the result grid', () => {
  it('formats a cell', () => {
    expect(grid.formatCell({ text: null })).toEqual({ text: 'NULL', kind: 'null' })
    expect(grid.formatCell({ text: null, binary: 2048 })).toEqual({ text: '2.0 KiB', kind: 'binary' })
    expect(grid.formatCell({ text: 'abc', cut: true })).toEqual({ text: 'abc…', kind: 'cut' })
    expect(grid.formatCell({ text: 'abc' })).toEqual({ text: 'abc', kind: 'text' })
  })

  it('copies a page as tab-separated text', () => {
    const tsv = grid.toTsv(['id', 'note'], [[{ text: '1' }, { text: 'a\tb\nc' }], [{ text: null }, { text: null, binary: 3 }]])
    expect(tsv).toBe('id\tnote\n1\ta\\tb\\nc\nNULL\t\n')
  })

  it('formats sizes', () => {
    expect(grid.formatBytes(10)).toBe('10 B')
    expect(grid.formatBytes(1536)).toBe('1.5 KiB')
    expect(grid.formatBytes(3 * 1048576)).toBe('3.0 MiB')
  })
})
