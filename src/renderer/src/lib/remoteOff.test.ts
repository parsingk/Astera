import { describe, expect, it } from 'vitest'
import { createOffWatch } from './remoteOff'

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
const rig = (o: { ids: string[]; on?: string[]; paused?: boolean }) => {
  let wake: () => void = () => {}
  const asked: string[] = []
  let back = 0
  const on = new Set(o.on ?? [])
  let paused = o.paused ?? false
  const watch = createOffWatch({
    ids: o.ids,
    ping: async (id) => {
      asked.push(id)
      if (id === 'broken') throw new Error('EPIPE')
      return on.has(id)
    },
    back: () => void back++,
    sleep: () => new Promise((r) => (wake = r)),
    paused: () => paused
  })
  return { watch, asked, back: () => back, on, pause: (p: boolean) => void (paused = p), turn: async () => (wake(), settle()) }
}

// Remote logs and diagnosis, seen in the real check: nothing asked a remote whose row said that its Astera is off, so the
// row and an open log said so until somebody pressed 확인
describe('createOffWatch', () => {
  it('asks each remote that is off every turn, and says once that one is back', async () => {
    const r = rig({ ids: ['a', 'broken', 'b'] })
    await r.turn()
    expect(r.asked).toEqual(['a', 'broken', 'b'])
    expect(r.back()).toBe(0)
    r.on.add('b')
    await r.turn()
    expect(r.back()).toBe(1)
  })
  it('rests while the window is hidden, and ends when it is stopped', async () => {
    const r = rig({ ids: ['a'], on: ['a'], paused: true })
    await r.turn()
    expect(r.asked).toEqual([])
    r.pause(false)
    r.watch.stop()
    await r.turn()
    expect(r.asked).toEqual([])
    expect(r.back()).toBe(0)
  })
})
