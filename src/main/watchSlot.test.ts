// The live-update watchers' slots (main/watchSlot.ts): main's path guard is awaited before the watcher is asked, and it
// can be slow, so a watch whose check answers after a later unwatch or watch must not land last and undo it.
import { describe, it, expect, vi } from 'vitest'
import { createWatchSlot } from './watchSlot'

/** A promise the test settles by hand, for a path check that answers late. */
type Later = { promise: Promise<void>; resolve: () => void }
const later = (): Later => {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const fakeWatcher = () => ({
  watch: vi.fn(async (_root: string): Promise<void> => {}),
  unwatch: vi.fn(async (): Promise<void> => {})
})

describe('createWatchSlot', () => {
  it('does not watch when an unwatch came while the path check was out', async () => {
    const watcher = fakeWatcher()
    const check = later()
    const onWatch = vi.fn()
    const slot = createWatchSlot(watcher, () => check.promise, onWatch)
    const pending = slot.watch('D:\\proj')
    await slot.unwatch()
    check.resolve()
    await pending
    expect(watcher.unwatch).toHaveBeenCalledTimes(1)
    expect(watcher.watch).not.toHaveBeenCalled()
    expect(onWatch).not.toHaveBeenCalled()
  })

  it('lets a later watch win over an earlier one whose check answers after it', async () => {
    const watcher = fakeWatcher()
    const checks: Record<string, Later> = { 'D:\\a': later(), 'D:\\b': later() }
    const slot = createWatchSlot(watcher, (root) => checks[root].promise)
    const a = slot.watch('D:\\a')
    const b = slot.watch('D:\\b')
    checks['D:\\b'].resolve()
    await b
    checks['D:\\a'].resolve()
    await a
    expect(watcher.watch.mock.calls).toEqual([['D:\\b']])
  })

  it('checks, then calls onWatch, then watches, for the latest request', async () => {
    const order: string[] = []
    const watcher = { watch: vi.fn(async (r: string) => void order.push(`watch ${r}`)), unwatch: vi.fn(async () => {}) }
    const slot = createWatchSlot(
      watcher,
      async (r) => void order.push(`check ${r}`),
      (r) => void order.push(`onWatch ${r}`)
    )
    await slot.watch('/p')
    expect(order).toEqual(['check /p', 'onWatch /p', 'watch /p'])
  })

  // The Git panel's check resolves the root it was asked (and answers it); the path guard answers nothing
  it('watches the root its check answers, and the root as asked when it answers none', async () => {
    const watcher = fakeWatcher()
    const onWatch = vi.fn()
    const resolving = createWatchSlot(watcher, async (r) => r.replace(/[\\/]\.$/, ''), onWatch)
    await resolving.watch('/repo/.')
    expect(watcher.watch.mock.calls).toEqual([['/repo']])
    expect(onWatch).toHaveBeenCalledWith('/repo')
    const plain = createWatchSlot(watcher, async () => {})
    await plain.watch('/p')
    expect(watcher.watch.mock.calls).toEqual([['/repo'], ['/p']])
  })

  it('passes a refused check on and watches nothing', async () => {
    const watcher = fakeWatcher()
    const slot = createWatchSlot(watcher, async () => {
      throw new Error('not allowed')
    })
    await expect(slot.watch('/x')).rejects.toThrow('not allowed')
    expect(watcher.watch).not.toHaveBeenCalled()
  })

  it('watches again after an unwatch', async () => {
    const watcher = fakeWatcher()
    const slot = createWatchSlot(watcher, async () => {})
    await slot.unwatch()
    await slot.watch('/p')
    expect(watcher.watch.mock.calls).toEqual([['/p']])
  })
})
