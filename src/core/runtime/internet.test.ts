import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import { buildCertificate, certificatePem } from '../remote/cert'
import { internetChecks, lookupWith, projectOnGitHub, shareTry, tryAddress } from './internet'

const open: Array<{ close(): void }> = []
const sockets = new Set<net.Socket>()
afterEach(() => {
  for (const s of sockets) s.destroy()
  sockets.clear()
  for (const s of open.splice(0)) s.close()
})
const listen = async (server: net.Server): Promise<number> => {
  open.push(server)
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('error', () => {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return (server.address() as net.AddressInfo).port
}
/** A TLS server with a certificate nobody signed, and what it was told: the name asked for, and any byte after that. */
const tlsServer = async (): Promise<{ port: number; names: string[]; bytes: Buffer[] }> => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 'x', now: new Date(), san: 'localhost' }))
  const names: string[] = []
  const bytes: Buffer[] = []
  const server = tls.createServer({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert, SNICallback: (name, cb) => (names.push(name), cb(null)) }, (s) => {
    s.on('data', (d: Buffer) => bytes.push(d))
    s.on('error', () => {})
  })
  server.on('tlsClientError', () => {})
  return { port: await listen(server), names, bytes }
}

describe('tryAddress (remote logs and diagnosis design §5.9)', () => {
  it('reaches a server whatever its certificate, with its name and not one byte more', async () => {
    const s = await tlsServer()
    expect(await tryAddress('localhost', { env: {}, port: s.port })).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(s.names).toEqual(['localhost'])
    expect(Buffer.concat(s.bytes).length).toBe(0)
  })
  it('a port that takes the connection and never speaks is not reached, in the time given', async () => {
    const port = await listen(net.createServer(() => {}))
    const started = Date.now()
    expect(await tryAddress('localhost', { env: {}, port, timeoutMs: 300 })).toBe(false)
    expect(Date.now() - started).toBeLessThan(3_000)
  })
  it('a closed port, a server that is not TLS and a name that is none are not reached', async () => {
    const closed = await listen(net.createServer())
    open.splice(0).forEach((s) => s.close())
    expect(await tryAddress('localhost', { env: {}, port: closed, timeoutMs: 2_000 })).toBe(false)
    const plain = await listen(http.createServer((_q, r) => r.end('x')))
    expect(await tryAddress('localhost', { env: {}, port: plain, timeoutMs: 2_000 })).toBe(false)
    expect(await tryAddress('no-such-host.invalid', { env: {}, timeoutMs: 2_000 })).toBe(false)
  })
  // Final review, minor 12: the system's own lookup cannot be called off. A name server that says nothing held a thread of
  // the pool for each address, which a Host reads its files with, and kept a command from ending
  it('a name server that never answers is given up on, and the system is not asked after it', async () => {
    const silent = dgram.createSocket('udp4')
    open.push({ close: () => silent.close() })
    let asked = 0
    silent.on('message', () => asked++)
    await new Promise<void>((r) => silent.bind(0, '127.0.0.1', r))
    const system = vi.fn()
    const look = lookupWith({ servers: [`127.0.0.1:${silent.address().port}`], hosts: async () => null, system: system as never })
    const started = Date.now()
    expect(await tryAddress('api.anthropic.com', { env: {}, timeoutMs: 600, lookup: look })).toBe(false)
    expect(Date.now() - started).toBeLessThan(3_000)
    expect(asked).toBeGreaterThan(0)
    await new Promise((r) => setTimeout(r, 300))
    expect(system).not.toHaveBeenCalled()
  })
  it("the hosts file comes first, and a name server that refuses leaves it to the system", async () => {
    const s = await tlsServer()
    const none = dgram.createSocket('udp4')
    await new Promise<void>((r) => none.bind(0, '127.0.0.1', r))
    const dead = `127.0.0.1:${none.address().port}`
    await new Promise<void>((r) => none.close(() => r()))
    const system = vi.fn((_h: string, _o: unknown, cb: (e: null, a: Array<{ address: string; family: number }>) => void) => cb(null, [{ address: '127.0.0.1', family: 4 }]))
    const fromFile = lookupWith({ servers: [dead], hosts: async () => '# mine\n127.0.0.1  other api.example.test # here\n', system: system as never })
    expect(await tryAddress('api.example.test', { env: {}, port: s.port, lookup: fromFile })).toBe(true)
    expect(system).not.toHaveBeenCalled()
    const look = lookupWith({ servers: [dead], hosts: async () => null, system: system as never })
    expect(await tryAddress('api.example.test', { env: {}, port: s.port, timeoutMs: 10_000, lookup: look })).toBe(true)
    expect(system).toHaveBeenCalled()
  }, 20_000)
  it('goes through the proxy the environment names, and not for a name in NO_PROXY', async () => {
    const s = await tlsServer()
    const asked: string[] = []
    const proxy = http.createServer()
    proxy.on('connect', (req, client: net.Socket) => {
      asked.push(String(req.url))
      const up = net.connect(s.port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n')
        up.pipe(client).pipe(up)
      })
      up.on('error', () => client.destroy())
      client.on('error', () => up.destroy())
      sockets.add(up)
    })
    const env = { HTTPS_PROXY: `http://127.0.0.1:${await listen(proxy)}` }
    expect(await tryAddress('api.example.test', { env, port: s.port })).toBe(true)
    expect(asked).toEqual([`api.example.test:${s.port}`])
    expect(s.names).toEqual(['api.example.test'])
    expect(await tryAddress('localhost', { env: { ...env, NO_PROXY: 'localhost' }, port: s.port })).toBe(true)
    expect(asked).toHaveLength(1)
  })
  it('a proxy that refuses is not reached', async () => {
    const proxy = http.createServer()
    proxy.on('connect', (_req, client: net.Socket) => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'))
    expect(await tryAddress('api.example.test', { env: { HTTPS_PROXY: `http://127.0.0.1:${await listen(proxy)}` }, timeoutMs: 2_000 })).toBe(false)
  })
})

describe('internetChecks', () => {
  const run = async (o: { claude?: boolean; codex?: boolean; github?: boolean; down?: string[] }) => {
    const asked: string[] = []
    const checks = await internetChecks({
      providers: { claude: o.claude ?? false, codex: o.codex ?? false },
      github: o.github ?? false,
      tryAddress: async (h) => {
        asked.push(h)
        return !(o.down ?? []).includes(h)
      }
    })
    return { asked, checks: checks.map((c) => ({ status: c.status, ...(c.code ? { code: c.code, params: c.params } : {}) })), said: checks.map((c) => `${c.id}: ${c.message}`) }
  }
  it('asks only for what this computer uses, and says one ok when all answer', async () => {
    expect(await run({ claude: true, codex: true, github: true })).toMatchObject({ asked: ['api.anthropic.com', 'api.openai.com', 'chatgpt.com', 'github.com'], checks: [{ status: 'ok' }] })
    expect((await run({ claude: true })).asked).toEqual(['api.anthropic.com'])
  })
  it('with nothing to ask for it is skipped', async () => {
    expect(await run({})).toMatchObject({ asked: [], checks: [{ status: 'skipped' }] })
  })
  it('each address that does not answer is a check of its own', async () => {
    const r = await run({ claude: true, github: true, down: ['api.anthropic.com', 'github.com'] })
    expect(r.checks).toEqual([
      { status: 'fail', code: 'network.agent', params: { host: 'api.anthropic.com', agent: 'Claude' } },
      { status: 'warn', code: 'network.github', params: { host: 'github.com' } }
    ])
    expect(r.said[0]).toMatch(/^network: api\.anthropic\.com could not be reached/)
  })
  it('one of the two addresses Codex may use is a warning, both a failure', async () => {
    expect((await run({ codex: true, down: ['chatgpt.com'] })).checks).toEqual([{ status: 'warn', code: 'network.agentSome', params: { host: 'chatgpt.com', agent: 'Codex' } }])
    expect((await run({ codex: true, down: ['chatgpt.com', 'api.openai.com'] })).checks).toEqual([{ status: 'fail', code: 'network.agent', params: { host: 'api.openai.com, chatgpt.com', agent: 'Codex' } }])
  })
})

describe('projectOnGitHub', () => {
  const at = (files: Record<string, string>) => (p: string) => Promise.resolve(files[p.replace(/\\/g, '/')] ?? null)
  it('finds a remote on github.com in any project, in either form', async () => {
    expect(await projectOnGitHub(['/a', '/b'], at({ '/a/.git/config': '[remote "o"]\n\turl = git@gitlab.com:x/y.git\n', '/b/.git/config': '[remote "origin"]\n\turl = https://github.com/o/r.git\n' }))).toBe(true)
    expect(await projectOnGitHub(['/a'], at({ '/a/.git/config': '[remote "origin"]\n\turl = git@github.com:o/r.git\n' }))).toBe(true)
  })
  it('another host, a comment, no repository and no project are none', async () => {
    expect(await projectOnGitHub(['/a', '/b'], at({ '/a/.git/config': '# url = https://github.com/o/r\n[remote "o"]\n\turl = https://git.example.com/github.com/x.git\n' }))).toBe(false)
    expect(await projectOnGitHub([], at({}))).toBe(false)
  })
})

describe('shareTry', () => {
  it('two that ask at once share one try, and the next one tries again', async () => {
    let n = 0
    const shared = shareTry(async () => {
      await new Promise((r) => setTimeout(r, 10))
      return ++n
    })
    expect(await Promise.all([shared(), shared()])).toEqual([1, 1])
    expect(await shared()).toBe(2)
  })
  it('one that fails is not kept', async () => {
    let n = 0
    const shared = shareTry(async () => {
      if (++n === 1) throw new Error('x')
      return n
    })
    await expect(shared()).rejects.toThrow('x')
    expect(await shared()).toBe(2)
  })
})
