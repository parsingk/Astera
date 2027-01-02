import { describe, expect, it } from 'vitest'
import type { LinkState } from '../../../../packages/mobile-client/src'
import { diagnosis, verdict } from './diagnose'
import type { Net } from './link'

const live = { at: 'live', ready: {} } as LinkState
const waiting = (why: 'lost' | 'unreachable' | 'off' | 'busy' | 'failed'): LinkState => ({ at: 'waiting', why, until: 0 })
const ended = (why: 'not-paired' | 'phone-older' | 'computer-older' | 'other-computer'): LinkState => ({ at: 'ended', why })
const steps = (s: LinkState, net: Net = 'wifi') => diagnosis(s, net).map((x) => `${x.what} ${x.is}`)
const ALL: LinkState[] = [
  { at: 'off' }, { at: 'connecting' }, { at: 'signing-in' }, live,
  waiting('lost'), waiting('unreachable'), waiting('off'), waiting('busy'), waiting('failed'),
  ended('not-paired'), ended('phone-older'), ended('computer-older'), ended('other-computer')
]

describe('the diagnosis of a connection', () => {
  it('goes from the phone to the sign-in, and stops at what is wrong', () => {
    expect(steps(live)).toEqual(['network ok', 'answer ok', 'computer ok', 'signin ok'])
    expect(steps(waiting('unreachable'))).toEqual(['network ok', 'answer bad', 'computer unknown', 'signin unknown'])
    expect(steps(ended('other-computer'))).toEqual(['network ok', 'answer ok', 'computer bad', 'signin unknown'])
    for (const s of [waiting('off'), waiting('busy'), waiting('failed'), ended('not-paired'), ended('phone-older'), ended('computer-older')])
      expect(steps(s)).toEqual(['network ok', 'answer ok', 'computer ok', 'signin bad'])
  })

  it('says only what is known while the computer is being connected to', () => {
    for (const s of [{ at: 'off' }, { at: 'connecting' }, waiting('lost')] as LinkState[]) expect(steps(s)).toEqual(['network ok', 'answer unknown', 'computer unknown', 'signin unknown'])
    expect(steps({ at: 'signing-in' })).toEqual(['network ok', 'answer ok', 'computer ok', 'signin unknown'])
  })

  it('has nothing right after the first thing that is wrong, whatever the state and the network', () => {
    for (const net of ['wifi', 'mobile', 'vpn', 'other', 'none', 'denied'] as const)
      for (const s of ALL) {
        const all = diagnosis(s, net).map((x) => x.is)
        const bad = all.indexOf('bad')
        expect(all).toHaveLength(4)
        if (bad >= 0) expect(all.slice(bad + 1).every((x) => x === 'unknown')).toBe(true)
        // Nor after what is not known: it was never come to
        const unknown = all.indexOf('unknown')
        if (unknown >= 0) expect(all.slice(unknown).every((x) => x === 'unknown')).toBe(true)
      }
  })

  it('with no network has nothing to say of the computer', () => {
    expect(steps(waiting('unreachable'), 'none')).toEqual(['network bad', 'answer unknown', 'computer unknown', 'signin unknown'])
    expect(verdict(waiting('unreachable'), 'none')).toEqual({ is: 'bad', said: 'note.offline' })
  })

  it('says that the phone keeps the app from the network, where it does', () => {
    expect(steps(waiting('unreachable'), 'denied')).toEqual(['network bad', 'answer unknown', 'computer unknown', 'signin unknown'])
    expect(verdict(waiting('unreachable'), 'denied')).toEqual({ is: 'bad', said: 'note.denied' })
    // It was let in before, or came by another way
    expect(steps(live, 'denied')).toEqual(['network ok', 'answer ok', 'computer ok', 'signin ok'])
    expect(steps({ at: 'connecting' }, 'denied')).toEqual(['network unknown', 'answer unknown', 'computer unknown', 'signin unknown'])
  })

  it('is said in one line: right, what is wrong, or that it is still being looked at', () => {
    expect(verdict(live, 'wifi')).toEqual({ is: 'ok', said: 'diagnose.ok' })
    expect(verdict({ at: 'connecting' }, 'wifi')).toEqual({ is: 'unknown', said: 'diagnose.looking' })
    expect(verdict(waiting('unreachable'), 'wifi')).toEqual({ is: 'bad', said: 'diagnose.unreachable' })
    expect(verdict(waiting('off'), 'wifi')).toEqual({ is: 'bad', said: 'note.off' })
    expect(verdict(ended('other-computer'), 'wifi')).toEqual({ is: 'bad', said: 'note.other-computer' })
    const said = ALL.map((s) => verdict(s, 'wifi').said)
    expect(new Set(said).size).toBe(ALL.length - 3)
  })
})
