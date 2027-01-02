import { describe, expect, it } from 'vitest'
import { judge, listed, NO_MARKS, readOf, subjectOf, takenIn, unread, wroteTo, type Choices, type Marks } from './notices'
import type { ActivityRow } from './views'

const NOW = Date.parse('2026-12-31T12:00:00.000Z')
const NOON = 12 * 60
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString()
const row = (id: string, what: ActivityRow['what'], on: string, over: Partial<ActivityRow> = {}): ActivityRow => {
  const [kind, of] = on.split(':')
  return { id, at: ago(1), what, stands: 'open', ...(kind === 'job' ? { job: { id: of } as never } : { session: { id: of } as never }), ...over }
}
const ALL: Choices = { asks: true, ends: true, replies: true, quiet: null }

/** A phone: each look is at the rows as they are by then. */
const phone = (choices: Partial<Choices> = {}) => {
  let marks: Marks | null = null
  const of = (rows: ActivityRow[]): Marks => (marks = takenIn(rows, marks))
  return {
    look: (rows: ActivityRow[], o: { minute?: number; seeing?: string; choices?: Partial<Choices> } = {}) => {
      const r = judge({ rows, marks: of(rows), choices: { ...ALL, ...choices, ...o.choices }, now: NOW, minute: o.minute ?? NOON, seeing: o.seeing ?? null })
      marks = r.marks
      return { shown: r.show.map((n) => `${n.kind} ${n.subject}`), stay: [...r.stay], quiet: r.quiet }
    },
    writes: (session: string, rows: ActivityRow[]) => void (marks = wroteTo(of(rows), session, rows.find((r) => subjectOf(r) === `session:${session}`)?.id ?? null)),
    reads: (ids: string[], rows: ActivityRow[] = []) => void (marks = readOf(marks!, ids, rows)),
    marks: () => marks!,
    list: (rows: ActivityRow[]) => [listed(rows, of(rows)).map((r) => r.id), [...unread(rows, of(rows))]]
  }
}

describe('what is new to this phone', () => {
  it('what was there before the first look is not told of, and is read', () => {
    const p = phone()
    const rows = [row('e2', 'asks', 'job:a'), row('e1', 'done', 'job:b')]
    expect(p.look(rows).shown).toEqual([])
    expect(p.list(rows)).toEqual([['e2', 'e1'], []])
    // Nothing yet was a look as well
    const empty = phone()
    empty.look([])
    expect(empty.look(rows).shown).toEqual(['asks job:a', 'ends job:b'])
  })
  it('a row is told of once, and stays up', () => {
    const p = phone()
    p.look([])
    const rows = [row('e1', 'failed', 'job:a')]
    expect(p.look(rows)).toEqual({ shown: ['ends job:a'], stay: ['job:a'], quiet: false })
    expect(p.look(rows)).toEqual({ shown: [], stay: ['job:a'], quiet: false })
  })
  it('one older than a day is not told of', () => {
    const p = phone()
    p.look([])
    expect(p.look([row('e2', 'done', 'job:a', { at: ago(24 * 60 + 1) }), row('e1', 'done', 'job:b', { at: ago(23 * 60) })]).shown).toEqual(['ends job:b'])
    expect(p.look([row('e3', 'done', 'job:c', { at: 'no time' })]).shown).toEqual([])
  })
  it('a question that was answered is taken back, and one that is over by the first look is not told of', () => {
    const p = phone()
    p.look([])
    expect(p.look([row('e1', 'asks', 'job:a')]).stay).toEqual(['job:a'])
    expect(p.look([row('e1', 'asks', 'job:a', { stands: 'answered' })])).toMatchObject({ shown: [], stay: [] })
    expect(p.look([row('e2', 'asks', 'job:a', { stands: 'over' })])).toMatchObject({ shown: [], stay: [] })
  })
  it('a later row of the same Job takes the place of its notice, and one that is told of nowhere takes it down', () => {
    const p = phone()
    p.look([])
    p.look([row('e1', 'asks', 'job:a')])
    expect(p.look([row('e2', 'done', 'job:a')])).toMatchObject({ shown: ['ends job:a'], stay: ['job:a'] })
    expect(p.look([row('e3', 'limit', 'job:a')])).toMatchObject({ shown: [], stay: [] })
  })
  it('one that is gone from the list is not to stay up', () => {
    const p = phone()
    p.look([])
    p.look([row('e1', 'done', 'job:a')])
    expect(p.look([]).stay).toEqual([])
  })
  it('a reply is news only where this phone wrote, and once for each writing', () => {
    const p = phone()
    const before = [row('e1', 'replied', 'session:s')]
    p.look([])
    expect(p.look(before).shown).toEqual([])
    expect(p.list(before)[0]).toEqual([])
    p.writes('s', before)
    // Still what it had said before
    expect(p.look(before).shown).toEqual([])
    expect(p.list(before)[0]).toEqual([])
    const reply = [row('e2', 'replied', 'session:s')]
    expect(p.look(reply).shown).toEqual(['replies session:s'])
    // The person goes on at the computer
    const later = [row('e3', 'replied', 'session:s')]
    expect(p.look(later).shown).toEqual([])
    expect(p.list(later)[0]).toEqual(['e3'])
    p.writes('s', later)
    expect(p.list(later)[0]).toEqual(['e3'])
    expect(p.look([row('e4', 'replied', 'session:s')]).shown).toEqual(['replies session:s'])
  })
  it('a reply that came between two looks at the list is news all the same', () => {
    const p = phone()
    p.look([])
    p.writes('s', [])
    const rows = [row('e1', 'replied', 'session:s')]
    p.list(rows)
    expect(p.look(rows).shown).toEqual(['replies session:s'])
  })
  it('a limit and another account are in the list only', () => {
    const p = phone()
    p.look([])
    const rows = [row('e2', 'limit', 'session:s'), row('e1', 'switched', 'job:a')]
    expect(p.look(rows).shown).toEqual([])
    expect(p.list(rows)).toEqual([['e2', 'e1'], ['e2', 'e1']])
  })
  it('nothing is told of what is on the screen, and it is read', () => {
    const p = phone()
    p.look([])
    const rows = [row('e2', 'done', 'job:a'), row('e1', 'done', 'job:b')]
    expect(p.look(rows, { seeing: 'job:a' })).toMatchObject({ shown: ['ends job:b'], stay: ['job:b'] })
    expect(p.list(rows)[1]).toEqual(['e1'])
    // Its notice goes once its Job is looked at
    expect(p.look(rows, { seeing: 'job:b' }).stay).toEqual([])
  })
  it('one that was read is not told of, and its notice goes', () => {
    const p = phone()
    p.look([])
    const rows = [row('e1', 'done', 'job:a')]
    p.list(rows)
    p.reads(['e1'])
    expect(p.look(rows)).toMatchObject({ shown: [], stay: [] })
    expect(p.list(rows)[1]).toEqual([])
  })
  it('in the quiet hours it says so, over midnight too, and none comes later', () => {
    const quiet = { from: 23 * 60, to: 8 * 60 }
    const p = phone({ quiet })
    p.look([])
    const at = (h: number, m = 0) => p.look([], { minute: h * 60 + m }).quiet
    expect([at(22, 59), at(23), at(0), at(7, 59), at(8)]).toEqual([false, true, true, true, false])
    const day = phone({ quiet: { from: 13 * 60, to: 14 * 60 } })
    day.look([])
    expect([12, 13, 14].map((h) => day.look([], { minute: h * 60 }).quiet)).toEqual([false, true, false])
    // The same hour twice is the whole day
    expect(phone({ quiet: { from: 60, to: 60 } }).look([]).quiet).toBe(true)
    const rows = [row('e1', 'done', 'job:a')]
    expect(p.look(rows, { minute: 0 })).toMatchObject({ shown: ['ends job:a'], quiet: true })
    expect(p.look(rows, { minute: 9 * 60 }).shown).toEqual([])
  })
  it('a kind that is off is not told of, nor once it is turned on', () => {
    const p = phone({ asks: false })
    p.look([])
    const rows = [row('e2', 'asks', 'job:a'), row('e1', 'done', 'job:b')]
    expect(p.look(rows)).toMatchObject({ shown: ['ends job:b'], stay: ['job:b'] })
    expect(p.look(rows, { choices: { asks: true } }).shown).toEqual([])
    expect(p.list(rows)[1]).toEqual(['e2', 'e1'])
  })
  it('a question nobody has to answer any more has no dot', () => {
    const p = phone()
    p.look([])
    expect(p.list([row('e2', 'asks', 'job:a', { stands: 'answered' }), row('e1', 'asks', 'job:b')])).toEqual([['e2', 'e1'], ['e1']])
  })
  it('keeps 200 of each at the most, the newest', () => {
    const p = phone()
    p.look([])
    for (let i = 0; i < 300; i++) {
      p.writes(`s${i}`, [])
      p.look([row(`e${i}`, 'done', `job:${i}`)])
      p.reads([`e${i}`])
    }
    const { told, read, wrote } = p.marks()
    expect([told.length, read.length, Object.keys(wrote).length]).toEqual([200, 200, 200])
    expect([told.includes('e299'), read.includes('e299'), 's299' in wrote, told.includes('e99')]).toEqual([true, true, true, false])
  })
  it('never lets go of one that the list still has', () => {
    const p = phone()
    p.look([])
    const old = row('e_old', 'asks', 'job:old')
    expect(p.look([old]).shown).toEqual(['asks job:old'])
    p.reads(['e_old'])
    for (let i = 0; i < 300; i++) expect(p.look([row(`e${i}`, 'done', 'job:a'), old]).shown, `e${i}`).toEqual(['ends job:a'])
    for (let i = 0; i < 300; i++) p.reads([`e${i}`], [old])
    const { told, read } = p.marks()
    expect([told.length, told.includes('e_old'), read.length, read.includes('e_old')]).toEqual([200, true, 200, true])
  })
  it('of a project it may see from now on, what was there before is not told of, and is read', () => {
    const inside = (id: string, on: string, projectId: string): ActivityRow => {
      const r = row(id, 'done', on)
      return { ...r, ...(r.job ? { job: { ...r.job, projectId } } : { session: { ...r.session!, projectId } }) }
    }
    const rows = [inside('e3', 'job:a', 'p2'), inside('e2', 'session:s', 'p2'), inside('e1', 'job:b', 'p1')]
    const m = takenIn(rows, { ...takenIn([], null) }, new Set(['p2']))
    expect([m.told, m.read]).toEqual([['e3', 'e2'], ['e3', 'e2']])
  })
  it('is the same object while nothing of it changed', () => {
    const rows = [row('e1', 'done', 'job:a')]
    const first = takenIn(rows, null)
    expect(takenIn(rows, first)).toBe(first)
    expect(judge({ rows, marks: first, choices: ALL, now: NOW, minute: NOON, seeing: null }).marks).toBe(first)
    expect(readOf(first, ['e1'], rows)).toBe(first)
    expect(NO_MARKS).toEqual({ told: [], read: [], wrote: {} })
  })
})
