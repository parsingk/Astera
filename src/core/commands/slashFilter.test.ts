import { describe, it, expect } from 'vitest'
import { filterSlashRows, SLASH_ROWS_MAX, type SlashRow } from './slashFilter'

const row = (name: string): SlashRow => ({ name, description: `${name} does a thing` })

describe('filterSlashRows', () => {
  const rows = [row('report'), row('review'), row('compact'), row('pre-release')]

  it('answers only for a leading slash with no space', () => {
    expect(filterSlashRows(rows, '/re')?.map((r) => r.name)).toEqual(['report', 'review', 'pre-release'])
    expect(filterSlashRows(rows, '/re x')).toBeNull()
    expect(filterSlashRows(rows, 'hi /re')).toBeNull()
  })

  it('lists everything for a bare slash', () => {
    expect(filterSlashRows(rows, '/')).toHaveLength(4)
  })

  it('prefix matches come before contains matches, ignoring case', () => {
    expect(filterSlashRows(rows, '/RE')?.map((r) => r.name)).toEqual(['report', 'review', 'pre-release'])
    expect(filterSlashRows([row('compact'), row('act'), row('actor')], '/act')?.map((r) => r.name)).toEqual(['act', 'actor', 'compact'])
  })

  it('caps at 50 rows', () => {
    const many = Array.from({ length: 80 }, (_, i) => row(`cmd${i}`))
    expect(SLASH_ROWS_MAX).toBe(50)
    expect(filterSlashRows(many, '/cmd')).toHaveLength(50)
  })
})
