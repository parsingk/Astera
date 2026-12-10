import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { OPENCODE_STATUS_PLUGIN } from './opencodePlugin'

/** `renameSync` refused `times` times with `code`, as Windows refuses a rename over a file the Host is reading, then the
 *  real one. The plugin's own `import { renameSync } from 'node:fs'` sees it: a builtin's named exports follow its
 *  module object once synced. */
function refuseRenames(times: number, code = 'EPERM') {
  const real = fs.renameSync
  let calls = 0
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    calls++
    if (calls <= times) throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code })
    return real(from, to)
  }) as typeof fs.renameSync
  syncBuiltinESMExports()
  const r = {
    calls: () => calls,
    restore: () => {
      fs.renameSync = real
      syncBuiltinESMExports()
    }
  }
  refusals.push(r)
  return r
}
const refusals: Array<{ restore(): void }> = []
afterEach(() => {
  for (const r of refusals.splice(0)) r.restore()
})

type Hooks = { event?: (a: { event: { type: string; properties: unknown } }) => Promise<void> }
const savedEnv = { ...process.env }
let n = 0
let dir = ''
let file = ''

async function load(): Promise<(() => Promise<Hooks>)> {
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-plugin-'))
    file = path.join(dir, 'plugin.mjs')
    fs.writeFileSync(file, OPENCODE_STATUS_PLUGIN)
  }
  const mod = await import(pathToFileURL(file).href + '?v=' + ++n)
  return mod.AsteraStatus
}
const outPath = () => path.join(dir || os.tmpdir(), 'status-' + n + '.json')
const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'))
const ev = (type: string, properties: unknown) => ({ event: { type, properties } })

afterEach(() => {
  process.env = { ...savedEnv }
})

describe('OPENCODE_STATUS_PLUGIN', () => {
  it('follows busy, permission asked, replied, idle', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    await h.event!(ev('session.created', { info: { id: 'root' } }))
    await h.event!(ev('session.status', { sessionID: 'root', status: { type: 'busy' } }))
    expect(read(out)).toMatchObject({ state: 'working', prompt: null, sessionId: 'root' })
    await h.event!(ev('permission.asked', { id: 'p1', sessionID: 'root' }))
    expect(read(out)).toMatchObject({ state: 'waiting', prompt: 'permission' })
    await h.event!(ev('permission.replied', { sessionID: 'root', requestID: 'p1', reply: 'once' }))
    expect(read(out)).toMatchObject({ state: 'working', prompt: null })
    await h.event!(ev('session.status', { sessionID: 'root', status: { type: 'idle' } }))
    expect(read(out)).toMatchObject({ state: 'waiting', prompt: null })
    expect(typeof read(out).at).toBe('number')
  })

  it("ignores a child session's status but reports its question", async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    await h.event!(ev('session.created', { info: { id: 'root' } }))
    await h.event!(ev('session.created', { info: { id: 'kid', parentID: 'root' } }))
    await h.event!(ev('session.status', { sessionID: 'root', status: { type: 'busy' } }))
    await h.event!(ev('session.status', { sessionID: 'kid', status: { type: 'idle' } }))
    expect(read(out)).toMatchObject({ state: 'working', sessionId: 'root' })
    await h.event!(ev('question.asked', { id: 'q1', sessionID: 'kid' }))
    expect(read(out)).toMatchObject({ state: 'waiting', prompt: 'question', sessionId: 'root' })
    await h.event!(ev('question.rejected', { sessionID: 'kid', requestID: 'q1' }))
    expect(read(out)).toMatchObject({ state: 'working', prompt: null })
  })

  it('reports the most recent pending prompt kind', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    await h.event!(ev('session.status', { sessionID: 'r', status: { type: 'busy' } }))
    await h.event!(ev('permission.asked', { id: 'p1', sessionID: 'r' }))
    await h.event!(ev('question.asked', { id: 'q1', sessionID: 'r' }))
    expect(read(out).prompt).toBe('question')
    await h.event!(ev('question.replied', { sessionID: 'r', requestID: 'q1' }))
    expect(read(out)).toMatchObject({ state: 'waiting', prompt: 'permission' })
  })

  it('treats a status from an unknown session as the root', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    await h.event!(ev('session.idle', { sessionID: 'resumed' }))
    expect(read(out)).toMatchObject({ state: 'waiting', sessionId: 'resumed' })
  })

  it('a new root session after /new replaces sessionId', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    await h.event!(ev('session.created', { info: { id: 'a' } }))
    await h.event!(ev('session.status', { sessionID: 'a', status: { type: 'busy' } }))
    await h.event!(ev('session.created', { info: { id: 'b' } }))
    expect(read(out).sessionId).toBe('b')
    await h.event!(ev('session.status', { sessionID: 'b', status: { type: 'busy' } }))
    expect(read(out)).toMatchObject({ state: 'working', sessionId: 'b' })
  })

  it('writes only to the path in its own env', async () => {
    const init = await load()
    const a = path.join(dir, 'a.json')
    const b = path.join(dir, 'b.json')
    process.env.ASTERA_AGENT_STATUS_OUT = a
    const h1 = await init()
    process.env.ASTERA_AGENT_STATUS_OUT = b
    const h2 = await init()
    await h1.event!(ev('session.idle', { sessionID: 'one' }))
    await h2.event!(ev('session.idle', { sessionID: 'two' }))
    expect(read(a).sessionId).toBe('one')
    expect(read(b).sessionId).toBe('two')
  })

  it('returns no hooks without the env', async () => {
    const init = await load()
    delete process.env.ASTERA_AGENT_STATUS_OUT
    expect(await init()).toEqual({})
  })

  it('never throws into OpenCode when the write fails', async () => {
    const init = await load()
    const bad = path.join(dir, 'isdir')
    fs.mkdirSync(bad, { recursive: true })
    process.env.ASTERA_AGENT_STATUS_OUT = bad
    const h = await init()
    await expect(h.event!(ev('session.idle', { sessionID: 'x' }))).resolves.toBeUndefined()
    fs.rmSync(bad, { recursive: true })
    await h.event!(ev('session.idle', { sessionID: 'x' }))
    expect(read(bad)).toMatchObject({ state: 'waiting', sessionId: 'x' })
  })

  // Controller ruling R7: on Windows the Host reading the file refuses a rename over it for a moment
  it("retries a rename the Host's read refuses, then writes", async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    const refused = refuseRenames(2)
    await h.event!(ev('session.idle', { sessionID: 'root' }))
    expect(refused.calls()).toBe(3)
    expect(read(out)).toMatchObject({ state: 'waiting', sessionId: 'root' })
  })

  it('gives up after five refusals, leaves no temp file, and writes the same state at the next event', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    const refused = refuseRenames(Infinity)
    await expect(h.event!(ev('session.idle', { sessionID: 'root' }))).resolves.toBeUndefined()
    expect(refused.calls()).toBe(5)
    expect(fs.existsSync(out)).toBe(false)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(out)) && f.endsWith('.tmp'))).toEqual([])
    refused.restore()
    // Nothing new happened, but the last write did not land: the next event writes it
    await h.event!(ev('session.idle', { sessionID: 'root' }))
    expect(read(out)).toMatchObject({ state: 'waiting', sessionId: 'root' })
  })

  it('does not retry a rename that fails for another reason', async () => {
    const init = await load()
    const out = outPath()
    process.env.ASTERA_AGENT_STATUS_OUT = out
    const h = await init()
    const refused = refuseRenames(Infinity, 'ENOENT')
    await h.event!(ev('session.idle', { sessionID: 'root' }))
    expect(refused.calls()).toBe(1)
  })
})
