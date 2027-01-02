import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { chatModels, setChatModel } from './chatModels'

const SAID = { model: 'opus', effort: 'high', models: [{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high'] }] }
const chat = (over: Partial<Parameters<typeof chatModels>[0] & Parameters<typeof setChatModel>[0]> = {}) => ({ has: () => true, modelsOf: vi.fn(async () => SAID), pickModel: vi.fn(async () => SAID), ...over })

// Mobile model design: a phone reads and picks the model of a chat this app writes; the Host asks the app for it.
describe('the model of a chat the app writes', () => {
  it('is read and picked through the manager', async () => {
    const c = chat()
    expect(await chatModels(c, ['c1'])).toEqual(SAID)
    expect(await setChatModel(c, ['c1', 'opus', null])).toEqual(SAID)
    expect(c.pickModel).toHaveBeenCalledWith('c1', 'opus', null)
  })
  it('gives the reason of a chat it does not hold, a malformed ask, and a refusal', async () => {
    const c = chat({ has: () => false })
    expect(await chatModels(c, ['c1'])).toEqual({ reason: 'not-held' })
    expect(await setChatModel(c, ['c1', 'opus', null])).toEqual({ reason: 'not-held' })
    const held = chat()
    for (const bad of [null, [], [7]]) expect(await chatModels(held, bad)).toEqual({ reason: 'bad-args' })
    for (const bad of [null, ['c1'], ['c1', 7, null], ['c1', 'opus', 7]]) expect(await setChatModel(held, bad)).toEqual({ reason: 'bad-args' })
    expect(held.pickModel).not.toHaveBeenCalled()
    expect(await chatModels(chat({ modelsOf: async () => Promise.reject(new Error('timeout')) }), ['c1'])).toEqual({ reason: 'timeout' })
    expect(await setChatModel(chat({ pickModel: async () => Promise.reject(new Error('no access')) }), ['c1', 'opus', 'low'])).toEqual({ reason: 'no access' })
  })
  it('says apart that a model is not on the list, which is the asker’s to fix', async () => {
    expect(await setChatModel(chat({ pickModel: async () => Promise.reject(new RangeError('not on its list')) }), ['c1', 'x', null])).toEqual({ reason: 'not on its list', unlisted: true })
  })
})

describe('ipc.ts', () => {
  const src = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')
  it('answers both itself, before the orch table', () => {
    const start = src.indexOf("if (m.t !== 'orch-act') return")
    const table = src.indexOf('answerOrchAct(', start)
    for (const [act, run] of [['HOST_ACT_CHAT_MODELS', 'chatModels(core.chat, m.args)'], ['HOST_ACT_CHAT_SET_MODEL', 'setChatModel(core.chat, m.args)']]) {
      const at = src.indexOf(`m.act === ${act}`, start)
      expect(at).toBeGreaterThan(start)
      expect(at).toBeLessThan(table)
      expect(src.slice(at, table)).toContain(run)
    }
  })
})
