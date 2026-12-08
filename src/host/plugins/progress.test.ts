// PE-E part 1 (spec §6.1 "실제 backend operation 상태와 error를 표시"): what each install and catalog download is doing now,
// and the cancel a person can give it before it is placed.
import { describe, it, expect } from 'vitest'
import { OperationCancelled, createProgress, track } from './progress'

describe('createProgress', () => {
  it('a tracker reports its stage and bytes, and goes on end', () => {
    const p = createProgress({ now: () => 10 })
    const t = p.begin('a', 'downloading', 'op-1')
    t.stage('downloading', { total: 100 })
    t.bytes(40)
    expect(p.list()).toEqual([{ id: 'a', operationId: 'op-1', stage: 'downloading', bytes: 40, total: 100, startedAt: 10, cancellable: true }])
    t.stage('copying')
    expect(p.list()).toEqual([{ id: 'a', operationId: 'op-1', stage: 'copying', startedAt: 10, cancellable: true }])
    t.end()
    expect(p.list()).toEqual([])
  })

  // Final review minor 1: a folder install read as downloading until its copy began
  it('a record starts at the stage it is given', () => {
    const p = createProgress({ now: () => 1 })
    p.begin('a', 'copying')
    expect(p.list()).toEqual([{ id: 'a', stage: 'copying', startedAt: 1, cancellable: true }])
  })

  it('cancel aborts a cancellable change and refuses one committing', () => {
    const p = createProgress({ now: () => 1 })
    const a = p.begin('a', 'downloading')
    const b = p.begin('b', 'copying')
    expect(p.cancel('a')).toBe('cancelled')
    expect(a.signal.aborted).toBe(true)
    expect(a.signal.reason).toBeInstanceOf(OperationCancelled)
    expect((a.signal.reason as Error).message).toBe('a: cancelled')
    b.stage('committing')
    expect(p.list().find((r) => r.id === 'b')?.cancellable).toBe(false)
    expect(p.cancel('b')).toBe('committing')
    expect(b.signal.aborted).toBe(false)
    expect(p.cancel('nobody')).toBe('none')
  })

  // Final review minor 2: a cancel taken stayed cancellable until the work unwound, and each click audited it again
  it('a cancel taken is cancelling: no longer offered, and a second one is told so', () => {
    const p = createProgress({ now: () => 1 })
    p.begin('a', 'installing-dependencies')
    expect(p.cancel('a')).toBe('cancelled')
    expect(p.list()).toEqual([{ id: 'a', stage: 'installing-dependencies', startedAt: 1, cancellable: false, cancelling: true }])
    expect(p.cancel('a')).toBe('cancelling')
  })

  // Final review minor 6: an auto-update placing while an inspect of the same plugin downloads was answered "cancelled"
  it('a cancel while a change of the same plugin is placing cancels nothing', () => {
    const p = createProgress({ now: () => 1 })
    const placing = p.begin('a', 'copying')
    placing.stage('committing')
    const inspect = p.begin('a', 'downloading')
    expect(p.cancel('a')).toBe('committing')
    expect(inspect.signal.aborted).toBe(false)
    expect(placing.signal.aborted).toBe(false)
  })

  it('a tracker ended by an error leaves no record', async () => {
    const p = createProgress({ now: () => 1 })
    const work = async (): Promise<void> => {
      const t = p.begin('a', 'copying')
      try {
        throw new Error('disk full')
      } finally {
        t.end()
      }
    }
    await expect(work()).rejects.toThrow('disk full')
    expect(p.list()).toEqual([])
  })
})

describe('track', () => {
  // Final review I1: a cancel taken after the download's last read (its file still being written) was answered
  // "cancelled" while the inspect went on to answer 200
  it('a cancel taken after the work’s last check still ends it cancelled', async () => {
    const p = createProgress({ now: () => 1 })
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    const run = track(p, 'a', 'downloading', undefined, async () => {
      await gate
      return 'done'
    })
    expect(p.cancel('a')).toBe('cancelled')
    release()
    await expect(run).rejects.toBeInstanceOf(OperationCancelled)
    expect(p.list()).toEqual([])
  })

  it('work that placed its copy keeps its result', async () => {
    const p = createProgress({ now: () => 1 })
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    const run = track(p, 'a', 'copying', 'op', async (t) => {
      t.stage('committing')
      await gate
      return 'placed'
    })
    expect(p.cancel('a')).toBe('committing')
    release()
    await expect(run).resolves.toBe('placed')
    expect(p.list()).toEqual([])
  })
})
