import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createToast } from './toast'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('says one thing at a time, the last, and long enough to be read', () => {
  const toast = createToast()
  const heard = vi.fn()
  toast.on(heard)
  toast.say({ title: 'one', good: true })
  vi.advanceTimersByTime(3_000)
  toast.say({ title: 'two', sub: 'and why', good: false })
  vi.advanceTimersByTime(3_000)
  expect(toast.now()).toMatchObject({ title: 'two' })
  vi.advanceTimersByTime(3_500)
  expect(toast.now()).toBeNull()
  expect(heard).toHaveBeenCalledTimes(3)
  toast.say({ title: 'three', good: true })
  toast.drop()
  expect(toast.now()).toBeNull()
})
