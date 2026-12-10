import { describe, expect, it } from 'vitest'
import type { GitWriteEvent } from '../../core/git/panelTypes'
import { createWriteQueue } from './writeQueue'

/** A job that runs until its release() is called. */
function gate<T>(value: T): { job: () => Promise<T>; started: () => boolean; release: () => void; fail: (e: Error) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  let started = false
  const p = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return {
    job: () => {
      started = true
      return p
    },
    started: () => started,
    release: () => resolve(value),
    fail: (e) => reject(e),
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('createWriteQueue', () => {
  it('runs one write at a time per repository', async () => {
    const q = createWriteQueue(() => {})
    const a = gate('a')
    const b = gate('b')
    const pa = q.run('/r', 'stage', a.job)
    const pb = q.run('/r', 'commit', b.job)
    await tick()
    expect(a.started()).toBe(true)
    expect(b.started()).toBe(false)
    a.release()
    expect(await pa).toBe('a')
    await tick()
    expect(b.started()).toBe(true)
    b.release()
    expect(await pb).toBe('b')
  })

  it('runs different repositories side by side', async () => {
    const q = createWriteQueue(() => {})
    const a = gate(1)
    const b = gate(2)
    void q.run('/r1', 'stage', a.job)
    void q.run('/r2', 'stage', b.job)
    await tick()
    expect(a.started() && b.started()).toBe(true)
    a.release()
    b.release()
  })

  it('a failing job does not stop the next', async () => {
    const q = createWriteQueue(() => {})
    const a = gate(0)
    const pa = q.run('/r', 'discard', a.job)
    const pb = q.run('/r', 'stage', async () => 'next')
    a.fail(new Error('boom'))
    await expect(pa).rejects.toThrow('boom')
    expect(await pb).toBe('next')
  })

  it('compares roots case-insensitively on win32', async () => {
    const q = createWriteQueue(() => {}, 'win32')
    const a = gate(0)
    const b = gate(0)
    void q.run('C:\\R', 'stage', a.job)
    void q.run('c:\\r', 'stage', b.job)
    await tick()
    expect(b.started()).toBe(false)
    a.release()
    await tick()
    await tick()
    expect(b.started()).toBe(true)
    b.release()
  })

  it('reports start and idle', async () => {
    const events: GitWriteEvent[] = []
    const q = createWriteQueue((e) => events.push(e))
    const a = q.run('/r', 'stage', async () => 1)
    const b = q.run('/r', 'commit', async () => 2)
    await Promise.all([a, b])
    await tick()
    expect(events).toEqual([
      { root: '/r', kind: 'stage' },
      { root: '/r', kind: 'commit' },
      { root: '/r', kind: null },
    ])
  })
})
