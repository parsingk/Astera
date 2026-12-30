import { describe, expect, it, vi } from 'vitest'
import { createHeld } from './held'

const world = () => {
  const held = createHeld()
  const puts: ((v: unknown) => void)[] = []
  const stop = vi.fn()
  const start = vi.fn((put: (v: unknown) => void) => {
    puts.push(put)
    return stop
  })
  return { held, puts, start, stop }
}

describe('what two screens show', () => {
  it('is asked for once, and both hear of it', () => {
    const { held, puts, start } = world()
    const [a, b] = [vi.fn(), vi.fn()]
    held.on('k', start, a)
    held.on('k', start, b)
    expect(start).toHaveBeenCalledTimes(1)
    expect(held.of('k')).toBeUndefined()
    puts[0]('v')
    expect(held.of('k')).toBe('v')
    expect([a, b].map((f) => f.mock.calls.length)).toEqual([1, 1])
  })

  it('stays while one of them does, and is gone with the last', () => {
    const { held, puts, start, stop } = world()
    const [offA, offB] = [held.on('k', start, () => {}), held.on('k', start, () => {})]
    puts[0]('v')
    offA()
    offA()
    expect(held.of('k')).toBe('v')
    expect(stop).not.toHaveBeenCalled()
    offB()
    expect(held.of('k')).toBeUndefined()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('is asked for anew by who comes after, and what comes late for those before is not theirs', () => {
    const { held, puts, start } = world()
    held.on('k', start, () => {})()
    const heard = vi.fn()
    held.on('k', start, heard)
    expect(start).toHaveBeenCalledTimes(2)
    puts[0]('late')
    expect(held.of('k')).toBeUndefined()
    expect(heard).not.toHaveBeenCalled()
  })

  it('may be there at once', () => {
    const { held } = world()
    held.on('k', (put) => { put('now'); return () => {} }, () => {})
    expect(held.of('k')).toBe('now')
  })
})
