// Playwright Testing's message server (PE-06): what the panel sends through `window.astera.host.send` and what the Host
// code answers. It never throws: a message it cannot read is an answer saying so, and no answer passes 60,000 bytes.
import { describe, it, expect } from 'vitest'

const { createServer } = await import('../lib/server.mjs')

function rig() {
  const posted: unknown[] = []
  const server = createServer({
    version: '0.1.0',
    hostname: 'pc',
    platform: process.platform,
    post: async (m: unknown) => void posted.push(m),
    now: () => 0
  })
  const ask = (m: unknown) => server.handle(m, { panel: 'tests' }) as Promise<Record<string, any>>
  return { server, ask, posted }
}

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const { ask, posted } = rig()
    expect(await ask({ v: 1, type: 'hello' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: process.platform })
    expect(posted).toEqual([])
  })

  it('refuses what is not a message, and never throws', async () => {
    const { ask } = rig()
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, { v: 1, type: '' }, [1]]) expect(await ask(m), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await ask({ v: 1, type: 'nope' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
    expect(await ask({ v: 1, type: 'toString' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })
})
