import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { EXAMPLE } from '../example'
import { isOver, leaveExample, realOnes, seeExample, shownOnes } from './example'

const [pc, laptop, example] = ['rt_pc', 'rt_laptop', EXAMPLE].map((runtimeId) => ({ runtimeId }))

it('is no computer of the person', () => {
  expect(realOnes([pc, example, laptop])).toEqual([pc, laptop])
  expect(realOnes([example])).toEqual([])
})
it('is over once there is one', () => {
  expect([[], [example], [pc], [pc, laptop]].map(isOver)).toEqual([false, false, false, false])
  expect([[pc, example], [example, laptop]].map(isOver)).toEqual([true, true])
})

it('is not shown beside a real one, whether it could go or not', () => {
  const all = [pc, example]
  expect(shownOnes(all)).toEqual([pc])
  const one = [example]
  expect(shownOnes(one)).toBe(one)
})
it('has what the person looks at there read, and tells of nothing', () => {
  const news = vi.fn(() => null)
  const there = { ...example, news }
  seeExample([pc, there] as never, { runtimeId: 'rt_pc', subject: 'job:1' })
  seeExample([pc, there] as never, null)
  expect(news).not.toHaveBeenCalled()
  seeExample([there] as never, { runtimeId: EXAMPLE, subject: 'session:s_deploy' })
  expect(news.mock.calls).toEqual([[{ choices: { asks: false, ends: false, replies: false, quiet: null }, minute: 0, seeing: 'session:s_deploy' }]])
})

const clientOf = (remove: () => Promise<unknown>) => {
  let all: { runtimeId: string }[] = []
  let tell = (): void => {}
  const client = { computers: () => all, on: (cb: () => void) => ((tell = cb), () => {}), remove: vi.fn(remove) }
  leaveExample(client)
  return { removed: client.remove, has: (now: typeof all) => ((all = now), tell()) }
}
it('goes with the first real computer, once', async () => {
  const { removed, has } = clientOf(() => Promise.resolve())
  has([example])
  expect(removed).not.toHaveBeenCalled()
  has([example, pc])
  has([example, pc])
  expect(removed.mock.calls).toEqual([[EXAMPLE]])
  await Promise.resolve()
  has([pc])
  expect(removed).toHaveBeenCalledTimes(1)
})
it('is not asked to go again and again where it cannot, and is at the next start', async () => {
  const { removed, has } = clientOf(() => Promise.reject(new Error('no room')))
  has([example, pc])
  await new Promise((r) => setTimeout(r, 0))
  has([example, pc])
  expect(removed).toHaveBeenCalledTimes(1)
  const next = clientOf(() => Promise.resolve())
  next.has([example, pc])
  expect(next.removed).toHaveBeenCalledTimes(1)
})

// Both hold the phone's own modules, so what they do is read here
const source = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
it('alone locks nothing and is told of nowhere', () => {
  expect(source('client.ts')).toContain('prefs.now().lock && realOnes(client.computers()).length > 0')
  expect(source('notices.ts')).toMatch(/computers: \(\) =>\s+realOnes\(client\.computers\(\)\)/)
})
it('has no setting that would do nothing there', () => {
  const settings = source('app/(tabs)/settings.tsx')
  expect(settings).toContain('{!example && <Notices />}')
  expect(settings).toMatch(/\{!example && <Switch icon="phone" title=\{t\('settings\.lock'\)\}/)
})
