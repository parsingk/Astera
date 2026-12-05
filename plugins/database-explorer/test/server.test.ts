// Database Explorer's message server (PE-05): what the panel sends through `window.astera.host.send` and what the Host
// code answers. It never throws: a message it cannot read is an answer saying so.
import { describe, it, expect } from 'vitest'

const { createServer } = await import('../lib/server.mjs')

const deps = () => ({ version: '0.1.0', hostname: 'pc', platform: 'win32', post: async () => {}, now: () => 0 })

/** A server with fake secrets and a log that keeps every line. */
function withSecrets() {
  const kept = new Map<string, string>()
  const lines: string[] = []
  const secrets = {
    get: async (n: string) => kept.get(n),
    set: async (n: string, v: string) => void kept.set(n, v),
    delete: async (n: string) => void kept.delete(n)
  }
  const log = { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: (m: string) => void lines.push(m) }
  const s = createServer({ ...deps(), secrets, log })
  const ask = (m: unknown) => s.handle(m, { panel: 'explorer' }) as Promise<Record<string, unknown>>
  return { kept, lines, ask }
}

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

  it('keeps a password with the plugin’s secrets and never answers it', async () => {
    const { kept, lines, ask } = withSecrets()
    const answers = [
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: 'hunter2' }),
      await ask({ v: 1, type: 'secret.has', profileId: 'abcd1234' }),
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: '' }),
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: 'x'.repeat(1025) })
    ]
    expect(kept.get('pw.abcd1234')).toBe('hunter2')
    expect(answers[0]).toEqual({ v: 1, ok: true })
    expect(answers[1]).toEqual({ v: 1, ok: true, has: true })
    expect(answers[2]).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(answers[3]).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(JSON.stringify(answers)).not.toContain('hunter2')
    expect(lines.join('\n')).not.toContain('hunter2')
    expect(await ask({ v: 1, type: 'secret.delete', profileId: 'abcd1234' })).toEqual({ v: 1, ok: true })
    expect(kept.has('pw.abcd1234')).toBe(false)
    expect(await ask({ v: 1, type: 'secret.has', profileId: 'abcd1234' })).toEqual({ v: 1, ok: true, has: false })
  })

  it('refuses a profile id that is not one', async () => {
    const { kept, ask } = withSecrets()
    for (const profileId of ['ABC', '../x', 'a'.repeat(33), 7, undefined])
      expect(await ask({ v: 1, type: 'secret.set', profileId, password: 'p' }), String(profileId)).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(kept.size).toBe(0)
  })
})
