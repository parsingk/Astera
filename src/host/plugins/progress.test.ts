// PE-E part 1 (spec §6.1 "실제 backend operation 상태와 error를 표시"): what each install and catalog download is doing now,
// and the cancel a person can give it before it is placed.
import { describe, it, expect } from 'vitest'
import { OperationCancelled, createProgress } from './progress'

describe('createProgress', () => {
  it('a tracker reports its stage and bytes, and goes on end', () => {
    const p = createProgress({ now: () => 10 })
    const t = p.begin('a', 'op-1')
    t.stage('downloading', { total: 100 })
    t.bytes(40)
    expect(p.list()).toEqual([{ id: 'a', operationId: 'op-1', stage: 'downloading', bytes: 40, total: 100, startedAt: 10, cancellable: true }])
    t.stage('copying')
    expect(p.list()).toEqual([{ id: 'a', operationId: 'op-1', stage: 'copying', startedAt: 10, cancellable: true }])
    t.end()
    expect(p.list()).toEqual([])
  })

  it('cancel aborts a cancellable change and refuses one committing', () => {
    const p = createProgress({ now: () => 1 })
    const a = p.begin('a')
    const b = p.begin('b')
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

  it('a tracker ended by an error leaves no record', async () => {
    const p = createProgress({ now: () => 1 })
    const work = async (): Promise<void> => {
      const t = p.begin('a')
      try {
        t.stage('copying')
        throw new Error('disk full')
      } finally {
        t.end()
      }
    }
    await expect(work()).rejects.toThrow('disk full')
    expect(p.list()).toEqual([])
  })
})
