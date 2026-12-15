import { describe, expect, it } from 'vitest'
import { answerSyncWhenSettled } from './syncAnswer'

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('answerSyncWhenSettled', () => {
  it('answers with what the work resolves to', async () => {
    const e: { returnValue?: unknown } = {}
    answerSyncWhenSettled(e, async () => 'copied text', '')
    await settle()
    expect(e.returnValue).toBe('copied text')
  })

  it('answers the fallback when the work rejects, so the sender is never left frozen', async () => {
    const e: { returnValue?: unknown } = {}
    answerSyncWhenSettled(e, async () => Promise.reject(new Error('clipboard busy')), '')
    await settle()
    expect(e.returnValue).toBe('')
  })

  it('answers the fallback when the work throws before it returns a promise', async () => {
    const e: { returnValue?: unknown } = {}
    answerSyncWhenSettled(e, () => { throw new Error('no clipboard') }, false)
    await settle()
    expect(e.returnValue).toBe(false)
  })

  it('answers exactly once', async () => {
    let answers = 0
    const e = { set returnValue(_v: unknown) { answers++ } }
    answerSyncWhenSettled(e, async () => true, false)
    await settle()
    expect(answers).toBe(1)
  })
})
