// Docker Explorer's message server (PE-04): what the panel sends through `window.astera.host.send` and what the Host code
// answers. It never throws: a message it cannot read is an answer saying so.
import { describe, it, expect } from 'vitest'

const { createServer } = await import('../lib/server.mjs')

const deps = () => ({ version: '0.1.0', hostname: 'pc', platform: 'win32', post: async () => {}, now: () => 0 })

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const posted: unknown[] = []
    const s = createServer({ ...deps(), post: async (m: unknown) => void posted.push(m) })
    expect(await s.handle({ v: 1, type: 'hello' }, { panel: 'explorer' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: 'win32' })
    // The round trip's other half, for Task 2's check on the scratch Host (removed in Task 6)
    expect(posted).toEqual([{ v: 1, type: 'hello.posted' }])
  })

  it('refuses what is not a message, and never throws', async () => {
    const s = createServer(deps())
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, [1]])
      expect(await s.handle(m, { panel: 'explorer' }), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await s.handle({ v: 1, type: 'nope' }, { panel: 'explorer' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })
})
