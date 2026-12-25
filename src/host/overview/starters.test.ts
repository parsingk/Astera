import { describe, expect, it } from 'vitest'
import { STARTERS_MAX, createSessionStarters } from './starters'

describe('where each session was asked from, kept by the Host', () => {
  it('answers what was noted, and nothing for a session nobody noted', () => {
    const s = createSessionStarters()
    s.note('s1', 'pairing-A')
    s.note('s2', 'here')
    s.note('s3', '')
    expect([s.of('s1'), s.of('s2'), s.of('s3'), s.of('s4')]).toEqual(['pairing-A', 'here', '', undefined])
  })

  it('forgets a session that is no longer live', () => {
    const s = createSessionStarters()
    s.note('s1', 'pairing-A')
    s.note('s2', 'here')
    s.settle([{ id: 's2' }])
    expect([s.of('s1'), s.of('s2')]).toEqual([undefined, 'here'])
  })

  it('a session that replaced another in an account roll takes its note, roll after roll', () => {
    const s = createSessionStarters()
    s.note('s1', 'pairing-A')
    s.settle([{ id: 's2', rolledFrom: 's1' }])
    expect([s.of('s1'), s.of('s2')]).toEqual([undefined, 'pairing-A'])
    s.settle([{ id: 's3', rolledFrom: 's2' }])
    expect(s.of('s3')).toBe('pairing-A')
  })

  it('a note of its own is not replaced by the one it rolled from', () => {
    const s = createSessionStarters()
    s.note('s1', 'pairing-A')
    s.note('s2', 'here')
    s.settle([{ id: 's2', rolledFrom: 's1' }])
    expect(s.of('s2')).toBe('here')
  })

  it('keeps no more than its limit when nobody ever settles, dropping the oldest', () => {
    const s = createSessionStarters()
    for (let n = 0; n < STARTERS_MAX + 2; n++) s.note(`s${n}`, 'here')
    expect([s.of('s0'), s.of('s1'), s.of('s2'), s.of(`s${STARTERS_MAX + 1}`)]).toEqual([undefined, undefined, 'here', 'here'])
  })
})
