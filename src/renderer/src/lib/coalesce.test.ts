// Final review (declined to judge, ruled a fix): the server Git view read its status again on every watch answer and every
// window focus, each one a git status on the server however many were already running.
import { describe, expect, it } from 'vitest'
import { coalesce } from './coalesce'

const gate = (): { wait: Promise<void>; open: () => void } => {
  let open = (): void => {}
  const wait = new Promise<void>((res) => (open = res))
  return { wait, open }
}

describe('coalesce', () => {
  it('runs at once when nothing runs', async () => {
    let n = 0
    const run = coalesce(async () => void n++)
    await run()
    await run()
    expect(n).toBe(2)
  })
  it('makes the calls that come while one runs into one more run after it', async () => {
    let n = 0
    const g = gate()
    const run = coalesce(async () => {
      n++
      if (n === 1) await g.wait
    })
    const first = run()
    const later = [run(), run(), run()]
    expect(n).toBe(1)
    g.open()
    await first
    await Promise.all(later)
    expect(n).toBe(2)
  })
  it('a fresh call starts at once and drops the run the old one had waiting', async () => {
    const seen: string[] = []
    const g = gate()
    let label = 'old'
    const run = coalesce(async () => {
      const mine = label
      seen.push(`start ${mine}`)
      if (mine === 'old') await g.wait
    })
    const first = run()
    void run()
    label = 'new'
    await run(true)
    g.open()
    await first
    await new Promise((res) => setTimeout(res, 0))
    expect(seen).toEqual(['start old', 'start new'])
  })
  it('runs again after a run that threw', async () => {
    let n = 0
    const run = coalesce(async () => {
      n++
      if (n === 1) throw new Error('lost')
    })
    await expect(run()).rejects.toThrow('lost')
    await run()
    expect(n).toBe(2)
  })
})
