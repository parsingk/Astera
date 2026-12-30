import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { hostSessionAsks } from './sessionAsks'

const asks = (answer: { status: number; body: unknown } | Error) => {
  const asked: Array<[string, Record<string, unknown>]> = []
  const f = hostSessionAsks(async (cmd, args) => {
    asked.push([cmd, args])
    if (answer instanceof Error) throw answer
    return answer
  })
  return { f, asked }
}

describe('hostSessionAsks', () => {
  it("is the Host's word: a session that waits with a permission or a question asks", async () => {
    const h = asks({ status: 200, body: { status: 'waiting', prompt: 'permission' } })
    expect(await h.f('s1')).toBe(true)
    expect(h.asked).toEqual([['sessions-facts', { id: 's1' }]])
    expect(await asks({ status: 200, body: { status: 'waiting', prompt: 'question' } }).f('s1')).toBe(true)
  })

  it('a session at its prompt, at work or in a state nobody read does not', async () => {
    for (const body of [{ status: 'waiting', prompt: null }, { status: 'working', prompt: null }, { status: 'unknown', prompt: 'unknown' }, { status: 'waiting', prompt: 'unknown' }, null])
      expect(await asks({ status: 200, body }).f('s1')).toBe(false)
  })

  // With no Host, or one that does not hold the session, nobody reads its screen: it is typed into as it always was
  it('no answer from the Host is no question', async () => {
    expect(await asks({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }).f('s1')).toBe(false)
    expect(await asks({ status: 404, body: { error: 'no session' } }).f('s1')).toBe(false)
    expect(await asks(new Error('gone')).f('s1')).toBe(false)
  })
})

// The app's composition, read from its source: a route left out would type into menus, and no other test says so.
describe('every route of the app that types into a terminal asks first', () => {
  const read = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8')
  const within = (src: string, from: string, chars: number): string => {
    const at = src.indexOf(from)
    expect(at, from).toBeGreaterThan(-1)
    return src.slice(at, at + chars)
  }

  it('the schedule, Slack and the Codex rolling', () => {
    const index = read('../index.ts')
    expect(within(index, 'const sessionDriver = routedDriver(', 1200)).toMatch(/\n\s+asks\n/)
    expect(within(index, 'lastOutputAt: (sid) => core!.sessions.lastOutput(sid),', 400)).toMatch(/asks: async \(sid\) => isCodexSession\(sid\) && asks\(sid\)/)
    expect(within(index, 'const codexRolling = new CodexRollingCoordinator({', 6000)).toMatch(/\n\s+asks,\n/)
  })

  it("the worker's prompt and the coordinator's nudge", () => {
    const ipc = read('../ipc.ts')
    expect(within(ipc, 'writeToSession: (id, data) => core.sessions.write(id, data),', 200)).toMatch(/\n\s+asks,\n/)
    expect(within(ipc, 'typeInto: (id, text) => core.sessions.write(id, text),', 200)).toMatch(/\n\s+asks,\n/)
  })
})
