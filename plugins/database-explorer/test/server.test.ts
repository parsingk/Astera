// Database Explorer's message server (PE-05): what the panel sends through `window.astera.host.send` and what the Host
// code answers. It never throws: a message it cannot read is an answer saying so.
import { describe, it, expect } from 'vitest'

const { createServer } = await import('../lib/server.mjs')

const deps = () => ({ version: '0.1.0', hostname: 'pc', platform: 'win32', post: async () => {}, now: () => 0 })

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const s = createServer(deps())
    expect(await s.handle({ v: 1, type: 'hello' }, { panel: 'explorer' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: 'win32' })
  })

  it('refuses what is not a message, and never throws', async () => {
    const s = createServer(deps())
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, [1]])
      expect(await s.handle(m, { panel: 'explorer' }), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await s.handle({ v: 1, type: 'nope' }, { panel: 'explorer' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
    expect(await s.handle({ v: 1, type: 'toString' }, { panel: 'explorer' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })
})
