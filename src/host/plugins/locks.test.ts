// One change per plugin at a time (PE-D part 1, spec §5.1 "plugin instance별 lock"): a second install, update or rollback
// of an id is refused while one runs, naming the first's operation; other work on that id waits its turn; different ids
// never wait on each other.
import { describe, it, expect } from 'vitest'
import { PluginBusy, createPluginLocks } from './locks'

/** A promise and the function that settles it. */
const gate = (): { done: Promise<void>; open: () => void } => {
  let open = (): void => {}
  const done = new Promise<void>((r) => (open = r))
  return { done, open }
}

describe('createPluginLocks', () => {
  it('refuses a second change to one id while the first runs, with the first operation id', async () => {
    const locks = createPluginLocks()
    const g = gate()
    const first = locks.run('a', 'change', 'op1', () => g.done)
    await expect(locks.run('a', 'change', 'op2', async () => 'never')).rejects.toEqual(expect.objectContaining({ id: 'a', operationId: 'op1' }))
    await expect(locks.run('a', 'change', 'op2', async () => 'never')).rejects.toBeInstanceOf(PluginBusy)
    g.open()
    await first
  })

  it('lets other work on that id wait for the change, then run', async () => {
    const locks = createPluginLocks()
    const g = gate()
    const order: string[] = []
    const change = locks.run('a', 'change', 'op1', async () => {
      await g.done
      order.push('change')
    })
    const other = locks.run('a', 'other', 'op2', async () => void order.push('other'))
    await Promise.resolve()
    expect(order).toEqual([])
    g.open()
    await Promise.all([change, other])
    expect(order).toEqual(['change', 'other'])
  })

  it('runs changes to different ids at once', async () => {
    const locks = createPluginLocks()
    const g = gate()
    const slow = locks.run('a', 'change', 'op1', () => g.done)
    await expect(locks.run('b', 'change', 'op2', async () => 'b done')).resolves.toBe('b done')
    g.open()
    await slow
  })

  it('a refused change does not join the queue, and the lock frees when the first ends', async () => {
    const locks = createPluginLocks()
    const g = gate()
    const first = locks.run('a', 'change', 'op1', () => g.done)
    await locks.run('a', 'change', 'op2', async () => 'x').catch(() => {})
    g.open()
    await first
    await expect(locks.run('a', 'change', 'op3', async () => 'free')).resolves.toBe('free')
  })

  it('a change waits behind other work of that id rather than being refused', async () => {
    const locks = createPluginLocks()
    const g = gate()
    const order: string[] = []
    const other = locks.run('a', 'other', 'op1', async () => {
      await g.done
      order.push('other')
    })
    const change = locks.run('a', 'change', 'op2', async () => void order.push('change'))
    g.open()
    await Promise.all([other, change])
    expect(order).toEqual(['other', 'change'])
  })

  it('a change that throws frees the lock', async () => {
    const locks = createPluginLocks()
    await expect(locks.run('a', 'change', 'op1', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(locks.run('a', 'change', 'op2', async () => 'next')).resolves.toBe('next')
  })
})
