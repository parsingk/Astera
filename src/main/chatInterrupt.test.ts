import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { interruptChat } from './chatInterrupt'

// Mobile M3b design §4.2: a phone stops the turn of a chat this app writes; the Host asks the app for it.
describe('interruptChat', () => {
  it('stops the turn of a chat it holds, or says that none runs', async () => {
    for (const outcome of ['confirmed', 'not-running'] as const) {
      const chat = { has: () => true, stopTurn: vi.fn(async () => ({ outcome })) }
      expect(await interruptChat(chat, ['c1'])).toEqual({ outcome })
      expect(chat.stopTurn).toHaveBeenCalledWith('c1')
    }
  })
  it('gives the reason of a chat it does not hold, a malformed ask, and a stop that failed', async () => {
    const stopTurn = vi.fn(async () => ({ outcome: 'confirmed' as const }))
    expect(await interruptChat({ has: () => false, stopTurn }, ['c1'])).toEqual({ reason: 'not-held' })
    for (const bad of [null, [], [7]]) expect(await interruptChat({ has: () => true, stopTurn }, bad)).toEqual({ reason: 'bad-args' })
    expect(stopTurn).not.toHaveBeenCalled()
    const failing = { has: () => true, stopTurn: async () => Promise.reject(new Error('the pipe is gone')) }
    expect(await interruptChat(failing, ['c1'])).toEqual({ reason: 'the pipe is gone' })
  })
})

describe('ipc.ts', () => {
  const src = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')
  it('answers chatInterrupt itself, before the orch table', () => {
    const start = src.indexOf("if (m.t !== 'orch-act') return")
    const table = src.indexOf('answerOrchAct(', start)
    const branch = src.indexOf('if (m.act === HOST_ACT_CHAT_INTERRUPT)', start)
    expect(branch).toBeGreaterThan(start)
    expect(branch).toBeLessThan(table)
    expect(src.slice(branch, table)).toMatch(/interruptChat\(core\.chat, m\.args\)/)
  })
})
