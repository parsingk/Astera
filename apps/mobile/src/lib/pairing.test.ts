import { describe, expect, it, vi } from 'vitest'
import type { MobileClient, PairFailure, PairStep } from '../../../../packages/mobile-client/src'
import { ko } from '../words/ko'
import { cameraOff, createPairing, failureView, systemName } from './pairing'

const confirm: PairStep = { at: 'confirm', digits: '482190', until: 1, name: 'studio', platform: 'win32' }
const paired = { at: 'paired', computer: { runtimeId: 'rt_1', name: 'studio' } } as PairStep

const setup = () => {
  const runs: Array<{ text: string; name: string; says(s: PairStep): void; cancelled: number }> = []
  const pair: MobileClient['pair'] = (text, name, onStep) => {
    const run = { text, name, says: onStep, cancelled: 0 }
    runs.push(run)
    return { cancel: () => (run.cancelled++, onStep({ at: 'failed', why: 'cancelled' })), done: new Promise(() => {}) }
  }
  const clock = { at: 1_000 }
  const pairing = createPairing(pair, () => 'Pixel', () => clock.at)
  const heard = vi.fn()
  pairing.on(heard)
  return { runs, pairing, heard, clock }
}

describe('pairing, as its screens follow it', () => {
  it('goes step by step, and tells of each', () => {
    const { runs, pairing, heard } = setup()
    expect(pairing.step()).toBeNull()
    expect(pairing.start('code')).toBe(true)
    expect([runs[0].text, runs[0].name]).toEqual(['code', 'Pixel'])
    for (const s of [{ at: 'connecting' } as PairStep, confirm, paired]) {
      runs[0].says(s)
      expect(pairing.step()).toBe(s)
    }
    expect(heard).toHaveBeenCalledTimes(3)
  })

  it('takes no second code while one is on its way, however often the camera sees it', () => {
    const { runs, pairing } = setup()
    pairing.start('code')
    // Before the first step is told too
    expect(pairing.start('code')).toBe(false)
    runs[0].says(confirm)
    expect(pairing.start('other')).toBe(false)
    expect(runs).toHaveLength(1)
    // Nor while the screen says how it ended
    runs[0].says({ at: 'failed', why: 'used' })
    expect(pairing.start('other')).toBe(false)
    pairing.leave()
    expect(pairing.start('other')).toBe(true)
  })

  it('takes a code however it was copied', () => {
    const { runs, pairing } = setup()
    pairing.start('  astera-phone:v1:\n192.0.2.10 :1\r\n')
    expect(runs[0].text).toBe('astera-phone:v1:192.0.2.10:1')
  })

  it('says of a code of something else that it is one, and stays with the camera', () => {
    const { runs, pairing, heard } = setup()
    const seen = pairing.scan('https://example.com')
    runs[0].says({ at: 'failed', why: 'not-a-code' })
    expect(seen).toBe('taken') // told late: the screen of the steps shows it
    pairing.leave()
    heard.mockClear()
    const now = createPairing((_t, _n, onStep) => (onStep({ at: 'failed', why: 'not-a-code' }), { cancel: () => {}, done: new Promise(() => {}) }), () => '')
    expect(now.scan('https://example.com')).toBe('other')
    expect(now.step()).toBeNull()
  })

  it('does not take a code that is used up from a camera still held at it', () => {
    const { runs, pairing, clock } = setup()
    expect(pairing.scan('code')).toBe('taken')
    runs[0].says({ at: 'failed', why: 'used' })
    pairing.leave()
    expect(pairing.scan('code')).toBe('spent')
    expect(pairing.scan('new code')).toBe('taken')
    runs[1].says({ at: 'failed', why: 'unreachable' })
    pairing.leave()
    // Nobody answered to this one: it is as good as before, once the camera was held away from it
    pairing.scan('newcode')
    clock.at += 5_000
    expect(pairing.scan('newcode')).toBe('taken')
    // And a person who pastes one means it
    pairing.leave()
    expect(pairing.start('code')).toBe(true)
  })

  it('does not start again what was called off, for as long as the camera sees that code', () => {
    const { runs, pairing, clock } = setup()
    pairing.scan('code')
    runs[0].says(confirm)
    pairing.leave()
    // However long the screen of its steps was over the camera
    clock.at += 60_000
    for (let i = 0; i < 20; i++) {
      expect(pairing.scan('code')).toBe('spent')
      clock.at += 1_000
    }
    expect(runs).toHaveLength(1)
    // Held at it anew, it is meant
    clock.at += 5_000
    expect(pairing.scan('code')).toBe('taken')
    pairing.leave()
    expect(pairing.scan('another')).toBe('taken')
    pairing.leave()
    // And a person who types it means it
    expect(pairing.start('another')).toBe(true)
  })

  it('is asked again with the same code', () => {
    const { runs, pairing } = setup()
    pairing.start('code')
    runs[0].says({ at: 'failed', why: 'unreachable' })
    pairing.again()
    expect(runs.map((r) => r.text)).toEqual(['code', 'code'])
    expect(pairing.step()).toBeNull()
  })

  it('is left with nothing to show, and what comes after is not heard', () => {
    const { runs, pairing } = setup()
    pairing.start('code')
    runs[0].says(confirm)
    pairing.leave()
    expect(runs[0].cancelled).toBe(1)
    expect(pairing.step()).toBeNull()
    pairing.start('next')
    runs[0].says(paired)
    expect(pairing.step()).toBeNull()
    // One that has ended is not called off
    runs[1].says(paired)
    pairing.leave()
    expect(runs[1].cancelled).toBe(0)
  })

  it('has words for every way it can fail', () => {
    const all: Array<Exclude<PairFailure, 'cancelled'>> = ['not-a-code', 'phone-older', 'computer-older', 'unreachable', 'other-computer', 'off', 'used', 'ended', 'refused', 'failed']
    for (const why of all) {
      const v = failureView(why, 'wifi')
      expect([why, v.title in ko, v.sub === undefined || v.sub in ko]).toEqual([why, true, true])
    }
    expect(new Set(all.map((w) => ko[failureView(w, 'wifi').title])).size).toBe(all.length)
    // The same code can only be asked again where nobody has answered to it
    expect(all.filter((w) => failureView(w, 'wifi').then === 'again')).toEqual(['unreachable'])
    // Kept from the local network by the phone, nobody could have answered
    expect(failureView('unreachable', 'denied')).toEqual({ title: 'failed.denied', sub: 'failed.denied.sub', then: 'settings' })
    expect(failureView('used', 'denied')).toEqual(failureView('used', 'wifi'))
  })
})

describe('the camera', () => {
  it.each([
    ['not known yet', null, false],
    ['never asked for', { status: 'undetermined', granted: false, canAskAgain: true }, false],
    ['allowed', { status: 'granted', granted: true, canAskAgain: true }, false],
    // Android lets an app ask once more after the first no
    ['refused, and may be asked for again', { status: 'denied', granted: false, canAskAgain: true }, true],
    ['refused for good', { status: 'denied', granted: false, canAskAgain: false }, true]
  ])('%s', (_what, permission, off) => expect(cameraOff(permission)).toBe(off))
})

describe('the name of a system', () => {
  it.each([['win32', 'Windows'], ['darwin', 'macOS'], ['linux', 'Linux'], ['freebsd', 'freebsd'], ['constructor', 'constructor']])('%s is %s', (p, want) => expect(systemName(p)).toBe(want))
})
