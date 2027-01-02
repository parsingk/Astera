// Agent Control Plane release 2 (Gateway design §4.1, §4.4): the Gateway answers only live session tokens on loopback,
// only for the servers a token was given, passes calls to the shared upstream, passes its notifications to every
// session on it, and ends a session's calls when its token goes.
import { describe, it, expect, afterEach } from 'vitest'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client, StreamableHTTPClientTransport, type StandardSchemaV1 } from '@modelcontextprotocol/client'
import { removeFixture } from '../../core/testFixtures'
import { createTokenTable } from './tokens'
import { createUpstreamPool } from './upstream'
import { createGateway, type Gateway } from './server'
import type { ExtensionRegistry, McpExtension } from '../../core/extensions/types'

const FIXTURE = path.join(__dirname, '__fixtures__', 'echoServer.cjs')
const TOKEN = 'T'.repeat(43)
const OTHER = 'O'.repeat(43)
const dirs: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c().catch(() => {})
  for (const d of dirs.splice(0)) await removeFixture(d)
})

async function rig(o: { mode?: string; options?: McpExtension['options']; pool?: Partial<Parameters<typeof createUpstreamPool>[0]>; hide?: (s: string) => Promise<string>; onToolCall?: Parameters<typeof createGateway>[0]['onToolCall'] } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-gateway-'))
  dirs.push(root)
  const pidFile = path.join(root, 'pids.txt')
  const folder = path.join(root, 'repo')
  await fs.mkdir(folder)
  const echo: McpExtension = {
    id: 'mcp-echo', kind: 'mcp', name: 'echo', transport: 'stdio', command: process.execPath, args: [FIXTURE, pidFile, ...(o.mode ? [o.mode] : [])],
    env: {}, providers: ['claude', 'codex'], importedFrom: 'acc_1', enabled: true, ...(o.options ? { options: o.options } : {})
  }
  const other: McpExtension = { ...echo, id: 'mcp-other', name: 'other' }
  const registry: ExtensionRegistry = { version: 1, entries: [echo, other] }
  const tokens = createTokenTable(() => undefined)
  tokens.register(TOKEN, { ownerId: 'p1', folder, grant: new Set(['mcp-echo']) })
  tokens.register(OTHER, { ownerId: 'p2', folder, grant: new Set(['mcp-echo']) })
  const pool = createUpstreamPool({ profileDir: path.join(root, 'profile'), baseEnv: process.env, log: () => {}, ...o.pool })
  const gateway: Gateway = createGateway({ tokens, pool, readRegistry: async () => registry, log: () => {}, ...(o.hide ? { hide: o.hide } : {}), ...(o.onToolCall ? { onToolCall: o.onToolCall } : {}) })
  const port = await gateway.listen()
  closers.push(() => pool.close(), () => gateway.close())
  const session = async (token = TOKEN, serverId = 'mcp-echo') => {
    const client = new Client({ name: 'test-session', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/${serverId}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })
    )
    closers.push(() => client.close())
    return client
  }
  const raw = (headers: Record<string, string>, p = '/mcp/mcp-echo') =>
    new Promise<number>((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })
      const req = http.request(
        { host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', host: `127.0.0.1:${port}`, ...headers } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.end(body)
    })
  const pids = async () => (await fs.readFile(pidFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  return { gateway, port, session, raw, pids, tokens, registry, pidFile, pool, folder }
}
const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0].text)

describe('the MCP Gateway', () => {
  it('serves a granted session the upstream’s tools under the upstream’s name', async () => {
    const h = await rig()
    const c = await h.session()
    expect(c.getServerVersion()?.name).toBe('echo-fixture')
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('echo')
    expect(text(await c.callTool({ name: 'echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
  })

  // The Credentials list's records (credentials design §6): which session used which shared server, from the token's owner
  it('reports a tool call with the owner of the token that made it', async () => {
    const calls: unknown[] = []
    const r = await rig({ onToolCall: (c) => void calls.push(c) })
    const c = await r.session()
    await c.callTool({ name: 'echo', arguments: { text: 'hi' } })
    await c.callTool({ name: 'crash', arguments: {} }).catch(() => {})
    expect(calls).toEqual([
      { ownerId: 'p1', serverId: 'mcp-echo', serverName: 'echo', tool: 'echo', outcome: 'ok' },
      { ownerId: 'p1', serverId: 'mcp-echo', serverName: 'echo', tool: 'crash', outcome: 'unknown' }
    ])
  })

  it('refuses no token, a wrong token, a token only in the query, an Origin, a foreign Host and an ungranted server', async () => {
    const h = await rig()
    const bearer = { authorization: `Bearer ${TOKEN}` }
    expect(await h.raw({})).toBe(401)
    expect(await h.raw({ authorization: `Bearer ${'x'.repeat(43)}` })).toBe(401)
    expect(await h.raw({}, `/mcp/mcp-echo?token=${TOKEN}`)).toBe(401)
    expect(await h.raw({ ...bearer, origin: 'https://example.com' })).toBe(403)
    expect(await h.raw({ ...bearer, host: `[::1]:${h.port}` })).toBe(421)
    expect(await h.raw({ ...bearer, host: `evil:${h.port}` })).toBe(421)
    expect(await h.raw(bearer, '/mcp/mcp-other')).toBe(403)
    expect(await h.raw(bearer, '/mcp/mcp-missing')).toBe(403)
    expect(await h.raw(bearer, '/elsewhere')).toBe(404)
  })

  it('the Gateway still refuses a token whose grant lacks the server', async () => {
    const h = await rig()
    h.tokens.register('E'.repeat(43), { ownerId: 'p3', folder: h.folder, grant: new Set() })
    expect(await h.raw({ authorization: `Bearer ${'E'.repeat(43)}` })).toBe(403)
  })

  it('shares one upstream between two sessions of one folder, and passes its notifications to both', async () => {
    const h = await rig()
    const a = await h.session(TOKEN)
    const b = await h.session(OTHER)
    const heard: string[] = []
    a.setNotificationHandler('notifications/tools/list_changed', async () => void heard.push('a'))
    b.setNotificationHandler('notifications/tools/list_changed', async () => void heard.push('b'))
    await a.callTool({ name: 'changed', arguments: {} })
    await new Promise((r) => setTimeout(r, 300))
    expect(await h.pids()).toHaveLength(1)
    expect(heard.sort()).toEqual(['a', 'b'])
  })

  // The session's process is gone by then; what matters is that its call does not stay on the shared upstream
  it('stops answering a session whose token went, and cancels its call in flight on the upstream', async () => {
    const h = await rig()
    const c = await h.session()
    void c.callTool({ name: 'hang', arguments: {} }).catch(() => {})
    await new Promise((r) => setTimeout(r, 300))
    h.gateway.forgetTokens([TOKEN])
    h.tokens.forgetOwner('p1')
    await expect.poll(() => fs.readFile(`${h.pidFile}.events`, 'utf8').catch(() => ''), { timeout: 3000 }).toMatch(/cancelled/)
    expect(await h.raw({ authorization: `Bearer ${TOKEN}` })).toBe(401)
    // The other session on the same upstream keeps working
    const other = await h.session(OTHER)
    expect(text(await other.callTool({ name: 'echo', arguments: { text: 'still' } }))).toBe('echo: still')
  })

  it('answers an upstream that died with an error, and keeps the session’s connection for the next call', async () => {
    const h = await rig()
    const c = await h.session()
    await c.callTool({ name: 'crash', arguments: {} }).catch(() => {})
    const r = await c.callTool({ name: 'echo', arguments: { text: 'x' } }).then(text, (e: Error) => e.message)
    expect(r).toMatch(/restarting|echo: x/)
  })
})

// Final review of release 2
describe('the MCP Gateway, after the final review', () => {
  it('ends a session whose token went while its initialize waited for the upstream, so the process idles out (I1)', async () => {
    const h = await rig({ mode: 'slow', pool: { idleMs: 200 } })
    const opening = h.session().catch(() => null)
    await new Promise((r) => setTimeout(r, 300))
    h.gateway.forgetTokens([TOKEN])
    h.tokens.forgetOwner('p1')
    await opening
    await expect.poll(() => h.pool.states(), { timeout: 3000 }).toEqual([])
  })

  it('lets a call run as long as the server’s own tool timeout, and marks the server failed when a call hangs past it (I3, M4)', async () => {
    const h = await rig({ options: { toolTimeoutSec: 1 } })
    const c = await h.session()
    const started = Date.now()
    const r = await c.callTool({ name: 'hang', arguments: {} }).then(() => 'answered', (e: Error) => e.message)
    expect(r).toContain('No answer came from echo within 1 s. The call was sent and may have taken effect: check before calling it again.')
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(h.pool.states()).toEqual([expect.objectContaining({ serverId: 'mcp-echo', state: 'failed', lastError: expect.stringMatching(/timed out/i) })])
    expect(text(await c.callTool({ name: 'echo', arguments: { text: 'ok' } }))).toBe('echo: ok')
    expect(h.pool.states()[0].state).toBe('running')
  })

  it('redacts what it answers when an upstream cannot start (M2)', async () => {
    const h = await rig({ mode: 'silent', pool: { startTimeoutMs: 200 }, hide: async (s) => s.replace(/echo/g, '[redacted]') })
    const r = await h.session().then(() => 'opened', (e: Error) => e.message)
    expect(r).toContain('[redacted]')
    expect(r).not.toMatch(/\becho\b/)
  })

  it('ends a session’s earlier MCP session when it initializes again (M9)', async () => {
    const h = await rig()
    const first = await h.session()
    await h.session()
    const r = await first.callTool({ name: 'echo', arguments: { text: 'x' } }).then(() => 'answered', () => 'ended')
    expect(r).toBe('ended')
  })

  it('closes promptly with a session still connected (M7)', async () => {
    const h = await rig()
    await h.session()
    const started = Date.now()
    await h.gateway.close()
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

/** What a call ended as for the session: its text, or its error's message. */
const ending = (p: Promise<unknown>): Promise<unknown> => p.then(text, (e: { message: string }) => ({ message: e.message }))
/** Reads a result with every field it came with. */
const raw: StandardSchemaV1<unknown, Record<string, unknown>> = { '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value: value as Record<string, unknown> }) } }

// MCP 2026-07-28 design §4.3: the session is served the older revision whichever one the server speaks
describe.each([['an older revision', undefined], ['2026-07-28 only', 'modern']])('the MCP Gateway before a server of %s', (_name, mode) => {
  it('serves its tools, its instructions, its changes and the folder it works in', async () => {
    const h = await rig({ mode })
    const c = await h.session()
    const heard: string[] = []
    c.setNotificationHandler('notifications/tools/list_changed', async () => void heard.push('tools'))
    expect(c.getServerVersion()?.name).toBe('echo-fixture')
    expect(c.getInstructions()).toBe('fixture')
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('echo')
    expect(text(await c.callTool({ name: 'echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
    expect(text(await c.callTool({ name: 'roots', arguments: {} }))).toContain('repo')
    await c.callTool({ name: 'changed', arguments: {} })
    await expect.poll(() => heard).toEqual(['tools'])
  })

  it('passes what the specification does not define both ways (M-06)', async () => {
    const h = await rig({ mode })
    const c = await h.session()
    const r = (await c.request({ method: 'tools/call', params: { name: 'params', arguments: {}, 'x-mine': 5 } }, raw)) as Record<string, unknown>
    expect(JSON.parse(text(r))).toMatchObject({ name: 'params', 'x-mine': 5 })
    expect(r['x-extra']).toBe('kept')
    expect((await c.request({ method: 'tools/list', params: {} }, raw))['x-extra']).toBe('kept')
  })

  it('refuses a request no capability covers, without passing it on', async () => {
    const h = await rig({ mode })
    const c = await h.session()
    await expect(c.request({ method: 'x/other', params: {} }, raw)).rejects.toMatchObject({ code: -32601 })
  })

  it('passes on the progress of a call', async () => {
    const h = await rig({ mode })
    const c = await h.session()
    const seen: unknown[] = []
    await c.callTool({ name: 'progress', arguments: {} }, { onprogress: (p) => void seen.push(p) })
    expect(seen).toEqual([{ progress: 1, total: 2, message: 'halfway' }])
  })

  it('passes on the server’s own error, and says what a request for input means here (M-08)', async () => {
    const h = await rig({ mode })
    const c = await h.session()
    await expect(c.callTool({ name: 'refuse', arguments: {} })).rejects.toMatchObject({ code: -32050, message: 'not today', data: { why: 'rest' } })
    await expect(c.callTool({ name: 'ask', arguments: {} })).rejects.toMatchObject({ message: 'echo asked for input from the person, which shared servers cannot do in Astera.' })
  })

  it('records how each call ended: answered, failed, or with no answer (M-07)', async () => {
    const calls: string[] = []
    const h = await rig({ mode, options: { toolTimeoutSec: 1 }, onToolCall: (c) => void calls.push(`${c.tool} ${c.outcome}`) })
    const c = await h.session()
    await c.callTool({ name: 'echo', arguments: {} })
    await c.callTool({ name: 'fail', arguments: {} })
    await ending(c.callTool({ name: 'refuse', arguments: {} }))
    await ending(c.callTool({ name: 'ask', arguments: {} }))
    await ending(c.callTool({ name: 'hang', arguments: {} }))
    expect(await ending(c.callTool({ name: 'crash', arguments: {} }))).toMatchObject({ message: 'echo stopped before it answered. The call was sent and may have taken effect: check before calling it again.' })
    expect(calls).toEqual(['echo ok', 'fail failed', 'refuse failed', 'ask failed', 'hang unknown', 'crash unknown'])
  })

  it('records a cancelled call as one with no answer, and does not show the server as failed for it (M-07)', async () => {
    const calls: string[] = []
    const h = await rig({ mode, onToolCall: (c) => void calls.push(`${c.tool} ${c.outcome}`) })
    const c = await h.session()
    const stop = new AbortController()
    const hanging = ending(c.callTool({ name: 'hang', arguments: {} }, { signal: stop.signal }))
    await new Promise((r) => setTimeout(r, 200))
    stop.abort()
    await hanging
    await expect.poll(() => calls).toEqual(['hang unknown'])
    expect(h.pool.states()).toEqual([{ serverId: 'mcp-echo', processes: 1, state: 'running' }])
  })
})

describe('the MCP Gateway before a server of 2026-07-28 only', () => {
  it('does not offer what that revision has no request for', async () => {
    const h = await rig({ mode: 'modern' })
    const caps = (await h.session()).getServerCapabilities()
    expect(caps?.tools).toEqual({ listChanged: true })
    expect(caps?.logging).toBeUndefined()
    expect(caps?.resources?.subscribe).toBeUndefined()
  })

  it('gives an output that is not an object in the older revision’s shape, as its tool list says', async () => {
    const h = await rig({ mode: 'modern' })
    const c = await h.session()
    const list = (await c.listTools()).tools.find((t) => t.name === 'list')
    expect(list?.outputSchema).toMatchObject({ type: 'object', properties: { result: { type: 'array' } } })
    // The client checks the result against the schema it was given
    expect(await c.callTool({ name: 'list', arguments: {} })).toMatchObject({ structuredContent: { result: [1, 2] }, content: [{ type: 'text', text: '[1,2]' }] })
    // A schema that is a union may still give an object: it is listed in the same shape, so the object is put in it too
    expect(await c.callTool({ name: 'either', arguments: {} })).toMatchObject({ structuredContent: { result: { n: 1 } }, content: [{ type: 'text', text: 'n is 1' }] })
  })

  it('answers a server that asks the person without looking whether it can (M-08)', async () => {
    const h = await rig({ mode: 'modern' })
    const c = await h.session()
    await expect(c.callTool({ name: 'ask', arguments: { quietly: true } })).rejects.toMatchObject({ message: 'echo asked for input from the person, which shared servers cannot do in Astera.' })
  })
})

describe('the MCP Gateway before a server of an older revision', () => {
  // Branch review 6: the older SDK filled it in, and a client may refuse a result without it
  it('gives a result without content an empty one', async () => {
    const h = await rig()
    const c = await h.session()
    expect(await c.request({ method: 'tools/call', params: { name: 'bare', arguments: {} } }, raw)).toMatchObject({ content: [], structuredContent: { n: 1 } })
  })

  // §4.4: what was never sent had no effect, so it is no use of the server (branch review 4)
  it('records nothing for a call cancelled while its server was starting again', async () => {
    const calls: string[] = []
    const h = await rig({ mode: 'slow', pool: { backoffMs: [0] }, onToolCall: (c) => void calls.push(`${c.tool} ${c.outcome}`) })
    const c = await h.session()
    await ending(c.callTool({ name: 'crash', arguments: {} }))
    const stop = new AbortController()
    const waiting = ending(c.callTool({ name: 'echo', arguments: {} }, { signal: stop.signal }))
    await expect.poll(async () => (await h.pids()).length).toBe(2)
    stop.abort()
    await waiting
    await expect.poll(() => h.pool.states()).toEqual([{ serverId: 'mcp-echo', processes: 1, state: 'running' }])
    await new Promise((r) => setTimeout(r, 100))
    expect(calls).toEqual(['crash unknown'])
  })

  it('passes the log level and a resource’s subscription to the server', async () => {
    const h = await rig()
    const c = await h.session()
    await c.setLoggingLevel('warning')
    await c.subscribeResource({ uri: 'fixture://one' })
    const events = await fs.readFile(`${h.pidFile}.events`, 'utf8')
    expect(events).toContain('logging/setLevel')
    expect(events).toContain('resources/subscribe')
  })
})
