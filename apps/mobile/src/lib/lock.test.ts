import { describe, expect, it, vi } from 'vitest'
import { AWAY_MS, createLock, switchLock } from './lock'

const make = (over: { on?: boolean; lockable?: boolean } = {}) => {
  const phone = { on: true, lockable: true, now: 1_000_000, ...over }
  const lock = createLock({ on: () => phone.on, lockable: () => phone.lockable, now: () => phone.now })
  const away = (ms: number): void => {
    lock.left()
    phone.now += ms
    lock.back()
  }
  return { phone, lock, away, yes: () => lock.prove(async () => true) }
}

describe('the lock', () => {
  it('is on the app from its start, where it is on and the phone has one of its own', async () => {
    const { lock, yes } = make()
    lock.start()
    expect(lock.is()).toBe('locked')
    expect(await yes()).toBe(true)
    expect(lock.is()).toBe('open')
    for (const over of [{ on: false }, { lockable: false }]) {
      const none = make(over)
      none.lock.start()
      expect(none.lock.is()).toBe('open')
    }
  })

  it('comes back after more than a minute away, and after no less', async () => {
    const { lock, away, yes } = make()
    lock.start()
    await yes()
    away(59_000)
    expect(lock.is()).toBe('open')
    away(AWAY_MS)
    expect(lock.is()).toBe('open')
    away(61_000)
    expect(lock.is()).toBe('locked')
  })

  it('comes back where the clock was set back meanwhile: nobody knows how long that was', async () => {
    const { lock, away, yes } = make()
    lock.start()
    await yes()
    away(-1)
    expect(lock.is()).toBe('locked')
  })

  it('counts from when the app was left first', async () => {
    const { lock, phone, yes } = make()
    lock.start()
    await yes()
    lock.left()
    phone.now += 40_000
    lock.left()
    phone.now += 40_000
    lock.back()
    expect(lock.is()).toBe('locked')
  })

  it('does not come where it was switched off, and goes where the phone’s own is gone', async () => {
    const { lock, phone, away, yes } = make()
    lock.start()
    await yes()
    phone.on = false
    away(90_000)
    expect(lock.is()).toBe('open')
    phone.on = true
    away(90_000)
    expect(lock.is()).toBe('locked')
    phone.lockable = false
    away(5)
    expect(lock.is()).toBe('open')
  })

  it('takes the phone’s own question for no time away, whichever is heard first: its answer, or that the app is back', async () => {
    for (const first of ['answer', 'back'] as const) {
      const { lock, phone } = make()
      lock.start()
      let answer!: (ok: boolean) => void
      const asked = lock.prove(() => new Promise((r) => (answer = r)))
      lock.left()
      phone.now += 90_000
      if (first === 'back') lock.back()
      answer(true)
      await asked
      if (first === 'answer') lock.back()
      expect([first, lock.is(), lock.times()]).toEqual([first, 'open', 1])
    }
  })

  it('counts the time of a question that was not answered', async () => {
    const { lock, phone, yes } = make()
    lock.start()
    await yes()
    let answer!: (ok: boolean) => void
    // As the switch in the settings asks
    const asked = lock.prove(() => new Promise((r) => (answer = r)))
    lock.left()
    phone.now += 90_000
    lock.back()
    expect(lock.is()).toBe('open')
    answer(false)
    expect(await asked).toBe(false)
    expect(lock.is()).toBe('locked')
  })

  it('stays where the question was given up, broke or is asked already', async () => {
    const { lock } = make()
    lock.start()
    expect(await lock.prove(async () => false)).toBe(false)
    expect(await lock.prove(() => Promise.reject(new Error('no activity')))).toBe(false)
    let answer!: (ok: boolean) => void
    const asked = lock.prove(() => new Promise((r) => (answer = r)))
    const second = vi.fn(async () => true)
    expect(await lock.prove(second)).toBe(false)
    expect(second).not.toHaveBeenCalled()
    expect(lock.is()).toBe('locked')
    answer(true)
    await asked
    expect(lock.is()).toBe('open')
  })

  it('asks by itself once each time it comes, also over one that is still there', async () => {
    const { lock, away } = make()
    const heard = vi.fn()
    lock.on(heard)
    lock.start()
    expect(lock.times()).toBe(1)
    away(5_000)
    expect(lock.times()).toBe(1)
    away(90_000)
    expect(lock.times()).toBe(2)
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('the switch of the lock', () => {
  it('goes on at once, and off only by whoever can open the phone', async () => {
    const { lock } = make()
    const set = vi.fn()
    await switchLock(true, { lock, ask: async () => false, set })
    expect(set.mock.calls).toEqual([[true]])
    await switchLock(false, { lock, ask: async () => false, set })
    expect(set).toHaveBeenCalledTimes(1)
    await switchLock(false, { lock, ask: async () => true, set })
    expect(set.mock.calls).toEqual([[true], [false]])
  })
})
