import { describe, expect, it } from 'vitest'
import { sayIn } from '../words'
import { ago, at, due, elapsed, took } from './time'

const ko = sayIn('ko')
// Local times, as the person's clock says them
const now = new Date(2026, 11, 30, 14, 41, 10).getTime()
const iso = (...a: [number, number, number, number, number, number?]): string => new Date(...a).toISOString()
const before = (ms: number): string => new Date(now - ms).toISOString()
const [MIN, HOUR, DAY] = [60_000, 3_600_000, 86_400_000]

describe('how long ago', () => {
  it.each([
    [0, '방금'],
    [59_999, '방금'],
    [MIN, '1분'],
    [59 * MIN, '59분'],
    [HOUR, '1시간'],
    [23.9 * HOUR, '23시간']
  ])('%i ms is %s', (ms, want) => expect(ago(before(ms), now, 'ko', ko)).toBe(want))

  it('is a day once it is longer than one', () => {
    expect(ago(before(DAY), now, 'ko', ko)).toBe('어제')
    expect(ago(before(2 * DAY), now, 'ko', ko)).toBe('12월 28일')
  })

  it('is now for a time still to come: one of the two clocks is wrong', () => {
    expect(ago(before(-5 * HOUR), now, 'ko', ko)).toBe('방금')
    expect(elapsed(before(-5 * HOUR), now, ko)).toBe('방금')
  })

  it.each(['', 'soon', '2026-13-45T00:00:00Z'])('is nothing for %j', (s) => {
    expect([ago(s, now, 'ko', ko), at(s, now, 'ko', ko), elapsed(s, now, ko)]).toEqual(['', '', ''])
  })
})

describe('how long something has gone on', () => {
  it.each([[30_000, '방금'], [34 * MIN, '34분'], [HOUR, '1시간'], [25 * HOUR, '1일'], [9 * DAY, '9일']])('%i ms is %s', (ms, want) => expect(elapsed(before(ms), now, ko)).toBe(want))
})

describe('when something ended', () => {
  it('is a time today, and a day before that', () => {
    expect(at(iso(2026, 11, 30, 13, 52), now, 'ko', ko)).toBe('오후 1:52')
    expect(at(iso(2026, 11, 30, 0, 5), now, 'ko', ko)).toBe('오전 12:05')
    expect(at(iso(2026, 11, 29, 23, 59), now, 'ko', ko)).toBe('어제')
    expect(at(iso(2026, 11, 26, 9, 0), now, 'ko', ko)).toBe('12월 26일')
    expect(at(iso(2025, 11, 26, 9, 0), now, 'ko', ko)).toBe('2025년 12월 26일')
  })

  it('is in the language of the app', () => {
    const en = sayIn('en')
    expect(at(iso(2026, 11, 30, 13, 52), now, 'en', en).replace(/\s/g, ' ')).toBe('1:52 PM')
    expect(at(iso(2026, 11, 29, 9, 0), now, 'en', en)).toBe('Yesterday')
    expect(at(iso(2026, 11, 26, 9, 0), now, 'en', en)).toBe('Dec 26')
    const [ja, es] = [sayIn('ja'), sayIn('es')]
    expect([at(iso(2026, 11, 30, 13, 52), now, 'ja', ja), at(iso(2026, 11, 26, 9, 0), now, 'ja', ja), at(iso(2025, 11, 26, 9, 0), now, 'ja', ja)]).toEqual(['13:52', '12月26日', '2025年12月26日'])
    expect([at(iso(2026, 11, 30, 13, 52), now, 'es', es), at(iso(2026, 11, 26, 9, 0), now, 'es', es), at(iso(2025, 11, 26, 9, 0), now, 'es', es)]).toEqual(['13:52', '26 dic', '26 dic 2025'])
  })

  it('is a time today where the computer is ahead', () => expect(at(iso(2026, 11, 31, 1, 0), now, 'ko', ko)).toBe('방금'))
})

describe('how long something took', () => {
  it.each([[18 * MIN, '18분'], [20_000, '1분 미만'], [0, '1분 미만'], [-MIN, ''], [90 * MIN, '1시간']])('%i ms is %s', (ms, want) => expect(took(before(ms), iso(2026, 11, 30, 14, 41, 10), ko)).toBe(want))
  it('is nothing where one of its ends is no time', () => expect([took('', before(0), ko), took(before(0), 'x', ko)]).toEqual(['', '']))
})

describe('when something will be', () => {
  it('is a time today, and else a day', () => {
    expect(due(iso(2026, 11, 30, 16, 0), now, 'ko', ko)).toBe('오후 4:00')
    expect(due(iso(2027, 0, 2, 9, 0), now, 'ko', ko)).toBe('2027년 1월 2일')
    expect(due('soon', now, 'ko', ko)).toBe('')
  })
})
