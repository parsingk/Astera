import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPanelBroker } from './panelBroker'
import { pluginsCommand } from './commands'
import { pluginsRoot, writeRegistry, type PluginRecord } from './registry'
import { pluginSecrets, pluginStorage, readPanelBindings, writePanelBindings } from './pluginData'
import type { PanelNetRequest, PanelNetResult, PanelSecret } from './panelNet'
import { PanelNetRefused } from './panelNet'
import type { OriginGrant } from '../../core/plugins/broker'
import type { PluginAuditRecord } from '../../core/plugins/pluginAudit'
import type { PluginManager } from './manager'
import { PluginRequestFailed } from './runtime'

let dir: string
let profile: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-panel-broker-'))
  profile = path.join(dir, 'profile')
  await fs.mkdir(profile)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const API = 'https://api.example.com'
const record = (over: Partial<PluginRecord> = {}): PluginRecord => ({
  id: 'http-client',
  version: '1.0.0',
  folder: 'http-client',
  enabled: true,
  granted: ['panels.register', 'network.request'],
  installedAt: 1,
  source: { kind: 'folder', path: dir },
  origins: [{ origin: API, access: 'send', private: false, at: 1, by: 'prompt' }],
  ...over
})

/** A fetcher that records what it was handed and answers 200, or what `answer` says. */
function fakeNet(answer?: (req: PanelNetRequest) => PanelNetResult | Promise<PanelNetResult>) {
  const seen: { plugin: string; key: string; grants: readonly OriginGrant[]; secrets: readonly PanelSecret[]; redact: readonly string[]; req: PanelNetRequest; only?: readonly string[] }[] = []
  const cancelled: (string | undefined)[] = []
  return {
    seen,
    cancelled,
    check: async () => ({ ok: true as const }),
    request: async (a: (typeof seen)[number]) => {
      seen.push(a)
      return answer ? answer(a.req) : { status: 200, headers: {}, body: 'ok', bodyEncoding: 'text' as const, ms: 3 }
    },
    cancel: () => true,
    cancelAll: (plugin?: string) => {
      cancelled.push(plugin)
      return 0
    }
  }
}

async function setUp(over: Partial<PluginRecord> = {}) {
  await writeRegistry(pluginsRoot(profile), [record(over)])
  const net = fakeNet()
  const audit: PluginAuditRecord[] = []
  const calls: string[] = []
  const broker = createPanelBroker({
    profileDir: profile,
    records: async () => [record(over)],
    net,
    audit: { record: (e) => void audit.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} },
    calls: { count: (plugin, method, ok) => void calls.push(`${plugin} ${method} ${ok ? 'ok' : 'refused'}`) }
  })
  return { broker, net, audit, calls }
}

const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>

describe('the Host answering a panel', () => {
  it('refuses a panel call for a plugin that is off or not installed', async () => {
    const { broker } = await setUp({ enabled: false })
    const off = await broker.command({ op: 'storage', plugin: 'http-client', action: 'keys' })
    expect(off.status).toBe(409)
    expect(body(off).code).toBe('PLUGIN_OFF')
    expect((await broker.command({ op: 'storage', plugin: 'nope', action: 'keys' })).status).toBe(404)
  })

  it('refuses network for a plugin without network.request', async () => {
    const { broker, net } = await setUp({ granted: ['panels.register'] })
    for (const op of ['net-check', 'net', 'secrets-list', 'secret-set', 'origins-held']) {
      const r = await broker.command({ op, plugin: 'http-client', url: `${API}/`, method: 'GET', key: 'k', request: { method: 'GET', url: `${API}/` } })
      expect(r.status, op).toBe(403)
      expect(body(r).code).toBe('NO_PERMISSION')
    }
    expect(net.seen).toEqual([])
  })

  it('refuses an op it does not know', async () => {
    const { broker } = await setUp()
    expect((await broker.command({ op: 'nope', plugin: 'http-client' })).status).toBe(400)
  })

  it('stores a panel secret only for origins the plugin holds', async () => {
    const { broker, audit } = await setUp()
    const refused = await broker.command({ op: 'secret-set', plugin: 'http-client', name: 'Token', value: 'abcd-1234', origins: ['https://evil.example.com'] })
    expect(refused.status).toBe(409)
    expect(body(refused).code).toBe('NOT_GRANTED')
    expect((await broker.command({ op: 'secret-set', plugin: 'http-client', name: 'Token', value: 'abcd-1234', origins: [] })).status).toBe(400)
    const ok = await broker.command({ op: 'secret-set', plugin: 'http-client', name: 'Token', value: 'abcd-1234', origins: [`${API}/`] })
    expect(ok.status).toBe(200)
    expect(body(ok).secrets).toEqual([{ name: 'token', origins: [API] }])
    expect(await readPanelBindings(profile, 'http-client')).toEqual({ token: { origins: [API] } })
    expect(audit.map((a) => `${a.event} ${a.detail}`)).toContain(`access-granted secret token for ${API}`)
  })

  it('never answers a secret value', async () => {
    const { broker } = await setUp()
    const set = await broker.command({ op: 'secret-set', plugin: 'http-client', name: 'token', value: 'very-secret-value', origins: [API] })
    const list = await broker.command({ op: 'secrets-list', plugin: 'http-client' })
    expect(JSON.stringify(set)).not.toContain('very-secret-value')
    expect(JSON.stringify(list)).not.toContain('very-secret-value')
    expect(body(list).secrets).toEqual([{ name: 'token', origins: [API] }])
    const del = await broker.command({ op: 'secret-delete', plugin: 'http-client', name: 'token' })
    expect(body(del).secrets).toEqual([])
    expect(await pluginSecrets(profile, 'http-client').panel.get('token')).toBeUndefined()
  })

  it('hands the fetcher panel secrets with their origins and every secret value to redact', async () => {
    const { broker, net } = await setUp()
    const store = pluginSecrets(profile, 'http-client')
    await store.panel.set('token', 'panel-value-1')
    await writePanelBindings(profile, 'http-client', { token: { origins: [API] } })
    await store.setting.set('apiKey', 'setting-value-2')
    await store.secret.set('own', 'host-value-3')
    await store.secret.set('tiny', 'abc')
    const r = await broker.command({ op: 'net', plugin: 'http-client', key: '7:a', request: { method: 'GET', url: `${API}/v1` } })
    expect(r.status).toBe(200)
    expect(net.seen[0].secrets).toEqual([{ name: 'token', value: 'panel-value-1', origins: [API] }])
    expect([...net.seen[0].redact].sort()).toEqual(['host-value-3', 'panel-value-1', 'setting-value-2'])
    expect(net.seen[0].grants).toEqual(record().origins)
    expect(net.seen[0].key).toBe('7:a')
  })

  it('a settings secret or a Host-code secret cannot be named from a panel', async () => {
    const { broker, net } = await setUp()
    const store = pluginSecrets(profile, 'http-client')
    await store.setting.set('apikey', 'setting-value-2')
    await store.secret.set('own', 'host-value-3')
    await broker.command({ op: 'net', plugin: 'http-client', key: 'k', request: { method: 'GET', url: `${API}/`, headers: { a: '{{secret:apikey}}' } } })
    expect(net.seen[0].secrets.map((s) => s.name)).toEqual([])
  })

  it('audits a request without its path or query', async () => {
    const { broker, audit, calls } = await setUp()
    await broker.command({ op: 'net', plugin: 'http-client', key: 'k', request: { method: 'POST', url: `${API}/v1/users?token=abc`, body: 'x' } })
    const line = audit.find((a) => a.event === 'network')
    expect(line?.detail).toMatch(new RegExp(`^POST ${API.replace(/\./g, '\\.')} 200 2B \\d+ms$`))
    expect(JSON.stringify(audit)).not.toContain('/v1/users')
    expect(JSON.stringify(audit)).not.toContain('token=abc')
    expect(calls).toEqual(['http-client panel:net ok'])
  })

  it('answers a refused request with its code and audits it by origin only', async () => {
    await writeRegistry(pluginsRoot(profile), [record()])
    const audit: PluginAuditRecord[] = []
    const broker = createPanelBroker({
      profileDir: profile,
      records: async () => [record()],
      net: {
        ...fakeNet(),
        request: async () => {
          throw new PanelNetRefused('NOT_GRANTED', 'nope')
        }
      },
      audit: { record: (e) => void audit.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    })
    const r = await broker.command({ op: 'net', plugin: 'http-client', key: 'k', request: { method: 'GET', url: `${API}/private/path?q=1` } })
    expect(r.status).toBe(403)
    expect(body(r)).toMatchObject({ code: 'NOT_GRANTED', error: 'nope' })
    expect(audit).toEqual([expect.objectContaining({ event: 'network-refused', detail: `NOT_GRANTED ${API}` })])
  })

  it('disabling a plugin cancels its requests in flight', async () => {
    const { broker, net } = await setUp()
    const manager = {
      setEnabled: async () => ({ status: 200, body: { id: 'http-client', changed: true } }),
      remove: async () => ({ status: 200, body: { id: 'http-client', removed: true } }),
      safeMode: async () => ({ status: 200, body: { safeMode: true, changed: true } })
    } as unknown as PluginManager
    await pluginsCommand({ manager, cmd: 'plugins-disable', args: { id: 'http-client' }, role: 'app', marks: { effects: 0 }, broker })
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'http-client' }, role: 'cli', marks: { effects: 0 }, broker })
    await pluginsCommand({ manager, cmd: 'plugins-safe-mode', args: { on: true }, role: 'cli', marks: { effects: 0 }, broker })
    expect(net.cancelled).toEqual(['http-client', 'http-client', undefined])
  })

  // Plugin agent tools design §5: a panel reads what agents asked of its own plugin, in its project
  it('answers a panel its own plugin’s agent calls for its project', async () => {
    const reads: Array<[string, string | null]> = []
    await writeRegistry(pluginsRoot(profile), [record()])
    const broker = createPanelBroker({
      profileDir: profile,
      records: async () => [record()],
      net: fakeNet(),
      agentCalls: {
        append: async () => {},
        read: async (folder, project) => {
          reads.push([folder, project])
          return [{ at: 1, project, session: 's', agent: 'fix', vendor: 'claude', tool: 'query', effect: 'read', summary: 'one', outcome: 'done' }]
        }
      }
    })
    const r = await broker.command({ op: 'agent-calls', plugin: 'http-client', project: '/work/proj' })
    expect(r.status).toBe(200)
    expect(body(r)).toEqual({ calls: [{ at: 1, session: 's', agent: 'fix', vendor: 'claude', tool: 'query', effect: 'read', summary: 'one', outcome: 'done' }] })
    expect(reads).toEqual([[record().folder, '/work/proj']])
    expect(body(await broker.command({ op: 'agent-calls', plugin: 'http-client' }))).toMatchObject({ calls: [] })
  })

  it('storage keeps a value and lists keys', async () => {
    const { broker } = await setUp()
    expect((await broker.command({ op: 'storage', plugin: 'http-client', action: 'set', key: 'env', value: { base: 'x' } })).status).toBe(200)
    expect(body(await broker.command({ op: 'storage', plugin: 'http-client', action: 'get', key: 'env' }))).toEqual({ value: { base: 'x' }, found: true })
    expect(body(await broker.command({ op: 'storage', plugin: 'http-client', action: 'get', key: 'none' }))).toEqual({ value: null, found: false })
    expect(body(await broker.command({ op: 'storage', plugin: 'http-client', action: 'keys' }))).toEqual({ keys: ['env'] })
    await broker.command({ op: 'storage', plugin: 'http-client', action: 'delete', key: 'env' })
    expect(await pluginStorage(profile, 'http-client').keys()).toEqual([])
    const full = await broker.command({ op: 'storage', plugin: 'http-client', action: 'set', key: 'big', value: 'x'.repeat(5 * 1024 * 1024) })
    expect(full.status).toBe(413)
    expect(body(full).code).toBe('STORAGE_FULL')
  })

  it('says which origins the plugin holds', async () => {
    const { broker } = await setUp()
    expect(body(await broker.command({ op: 'origins-held', plugin: 'http-client', origins: [`${API}/`, 'https://other.com', 7] }))).toEqual({ held: [API] })
  })

  // HTTP Client agent tools design §1, §3: what Host code's ctx.net reaches the broker with
  it('passes a net request’s origins on to the broker', async () => {
    const { broker, net } = await setUp()
    const r = await broker.command({ op: 'net', plugin: 'http-client', key: 'h', origins: [`${API}/`, 'https://Other.Example.com'], request: { method: 'GET', url: `${API}/v1` } })
    expect(r.status).toBe(200)
    expect(net.seen[0].only).toEqual([API, 'https://other.example.com'])
    await broker.command({ op: 'net', plugin: 'http-client', key: 'h2', request: { method: 'GET', url: `${API}/v1` } })
    expect(net.seen[1].only).toBeUndefined()
  })

  it('refuses origins that are not origins', async () => {
    const { broker, net } = await setUp()
    for (const origins of [['nope'], 'https://api.example.com', [7]]) {
      const r = await broker.command({ op: 'net', plugin: 'http-client', key: 'h', origins, request: { method: 'GET', url: `${API}/v1` } })
      expect(r.status).toBe(400)
      expect(body(r).code).toBe('BAD_REQUEST')
    }
    expect(net.seen).toEqual([])
  })

  it('lists the origins the plugin holds with their access and when they were granted', async () => {
    const { broker } = await setUp({ origins: [{ origin: API, access: 'send', private: false, at: 5, by: 'prompt' }, { origin: 'http://localhost:3000', access: 'read', private: true, at: 9, by: 'install' }] })
    expect(body(await broker.command({ op: 'origins-list', plugin: 'http-client' }))).toEqual({
      origins: [
        { origin: API, access: 'send', private: false, grantedAt: 5 },
        { origin: 'http://localhost:3000', access: 'read', private: true, grantedAt: 9 }
      ]
    })
  })

  it('refuses origins-list to a plugin without network.request', async () => {
    const { broker } = await setUp({ granted: ['panels.register'] })
    const r = await broker.command({ op: 'origins-list', plugin: 'http-client' })
    expect(r.status).toBe(403)
    expect(body(r).code).toBe('NO_PERMISSION')
  })

  // Final review m2: a list of origins is checked at a bounded size, duplicates folded
  it('refuses more than 100 origins and folds duplicates', async () => {
    const { broker, net } = await setUp()
    const many = Array.from({ length: 101 }, (_, i) => `https://h${i}.example.com`)
    const r = await broker.command({ op: 'net', plugin: 'http-client', key: 'h', origins: many, request: { method: 'GET', url: `${API}/v1` } })
    expect(r.status).toBe(400)
    expect(body(r)).toMatchObject({ code: 'BAD_REQUEST', error: 'origins names at most 100 origins' })
    expect(net.seen).toEqual([])
    await broker.command({ op: 'net', plugin: 'http-client', key: 'h2', origins: Array.from({ length: 100 }, () => `${API}/`), request: { method: 'GET', url: `${API}/v1` } })
    expect(net.seen[0].only).toEqual([API])
  })

  // Final review m3, and Declined to judge (audit): ORIGIN_NOT_LISTED is a 403, and Host code's request says so in the audit
  it('answers ORIGIN_NOT_LISTED as 403 and audits a Host code request as one', async () => {
    await writeRegistry(pluginsRoot(profile), [record()])
    const audit: PluginAuditRecord[] = []
    let refuse = true
    const broker = createPanelBroker({
      profileDir: profile,
      records: async () => [record()],
      net: {
        ...fakeNet(),
        request: async () => {
          if (refuse) throw new PanelNetRefused('ORIGIN_NOT_LISTED', 'not listed')
          return { status: 200, headers: {}, body: 'ok', bodyEncoding: 'text' as const, ms: 3 }
        }
      },
      audit: { record: (e) => void audit.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    })
    const r = await broker.command({ op: 'net', plugin: 'http-client', key: 'k', from: 'host', request: { method: 'GET', url: `${API}/x` } })
    expect(r.status).toBe(403)
    expect(audit[0]).toMatchObject({ event: 'network-refused', detail: `ORIGIN_NOT_LISTED ${API} from Host code` })
    refuse = false
    await broker.command({ op: 'net', plugin: 'http-client', key: 'k2', from: 'host', request: { method: 'GET', url: `${API}/x` } })
    expect(audit[1].detail).toMatch(/ from Host code$/)
    await broker.command({ op: 'net', plugin: 'http-client', key: 'k3', request: { method: 'GET', url: `${API}/x` } })
    expect(audit[2].detail).not.toMatch(/Host code/)
  })

  it('counts a call from Host code apart from a panel’s', async () => {
    const { broker, calls } = await setUp()
    await broker.command({ op: 'origins-list', plugin: 'http-client', from: 'host' })
    await broker.command({ op: 'secrets-list', plugin: 'http-client' })
    expect(calls).toEqual(['http-client host:origins-list ok', 'http-client panel:secrets-list ok'])
  })

  it('cancels one request by its key', async () => {
    const { broker } = await setUp()
    expect(body(await broker.command({ op: 'net-cancel', plugin: 'http-client', key: 'k' }))).toEqual({ cancelled: true })
  })
})

// PE-B part 1: a panel's messages to its plugin's Host code
describe('the Host relaying a panel to its Host code', () => {
  async function installed(entry: boolean): Promise<void> {
    const at = path.join(pluginsRoot(profile), 'installed', 'http-client')
    await fs.mkdir(at, { recursive: true })
    await fs.writeFile(
      path.join(at, 'package.json'),
      JSON.stringify({
        name: 'http-client',
        version: '1.0.0',
        astera: { apiVersion: '2', ui: 'ui/index.html', ...(entry ? { entry: 'main.js' } : {}), permissions: ['panels.register', 'network.request'] }
      })
    )
  }
  const brokerWith = (request: (id: string, method: string, params: unknown, timeoutMs: number) => Promise<unknown>) =>
    createPanelBroker({ profileDir: profile, records: async () => [record()], net: fakeNet(), runtime: { request } })

  it("host-send answers the plugin's reply", async () => {
    await installed(true)
    const asked: unknown[] = []
    const broker = brokerWith(async (id, method, params, timeoutMs) => {
      asked.push({ id, method, params, timeoutMs })
      return { pong: true }
    })
    const r = await broker.command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: { ping: 1 } })
    expect(r).toEqual({ status: 200, body: { reply: { pong: true } } })
    expect(asked).toEqual([{ id: 'http-client', method: 'panel.message', params: { panel: 'main', message: { ping: 1 } }, timeoutMs: 15_000 }])
  })

  it('host-send refuses a plugin with no Host code', async () => {
    await installed(false)
    const r = await brokerWith(async () => ({}))
      .command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: 1 })
    expect(r.status).toBe(409)
    expect(body(r).code).toBe('NO_HOST_CODE')
  })

  it('a plugin turned off rejects a pending host-send', async () => {
    await installed(true)
    const r = await brokerWith(async () => {
      throw new PluginRequestFailed(503, 'http-client exited while it answered')
    }).command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: 1 })
    expect(r.status).toBe(503)
    expect(body(r).code).toBe('PLUGIN_NOT_RUNNING')
  })

  it('host-send refuses a message or a reply past 64 KiB', async () => {
    await installed(true)
    const big = 'x'.repeat(70 * 1024)
    expect((await brokerWith(async () => ({})).command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: big })).status).toBe(413)
    const r = await brokerWith(async () => big).command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: 1 })
    expect(r.status).toBe(502)
    expect(body(r).code).toBe('REPLY_TOO_LARGE')
  })

  it('host-send says a plugin that timed out or threw', async () => {
    await installed(true)
    const late = await brokerWith(async () => {
      throw new PluginRequestFailed(504, 'no answer')
    }).command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: 1 })
    expect(body(late).code).toBe('TIMEOUT')
    const threw = await brokerWith(async () => {
      throw new PluginRequestFailed(502, 'onPanelMessage threw: boom')
    }).command({ op: 'host-send', plugin: 'http-client', panel: 'main', message: 1 })
    expect(threw.status).toBe(502)
    expect(body(threw)).toMatchObject({ code: 'PLUGIN_FAILED', error: 'onPanelMessage threw: boom' })
  })
})

// Final review: refusals counted as refusals, Safe Mode, and a burst of the same request as one audit line and a count
describe('the Host broker after the final review', () => {
  it('counts a net-check that refuses as refused', async () => {
    await writeRegistry(pluginsRoot(profile), [record()])
    const calls: string[] = []
    const broker = createPanelBroker({
      profileDir: profile,
      records: async () => [record()],
      net: { ...fakeNet(), check: async () => ({ ok: false as const, code: 'BLOCKED_ADDRESS' as const, message: 'no' }) },
      calls: { count: (plugin, method, ok) => void calls.push(`${plugin} ${method} ${ok ? 'ok' : 'refused'}`) }
    })
    await broker.command({ op: 'net-check', plugin: 'http-client', request: { method: 'GET', url: 'http://169.254.169.254/' } })
    expect(calls).toEqual(['http-client panel:net-check refused'])
  })

  it('answers no panel call while Safe Mode is on', async () => {
    const { broker } = await setUp()
    await fs.writeFile(path.join(pluginsRoot(profile), 'safe-mode'), '')
    const r = await broker.command({ op: 'storage', plugin: 'http-client', action: 'keys' })
    expect(r.status).toBe(409)
    expect(body(r).code).toBe('SAFE_MODE')
  })

  it('records a burst of the same request under one key', async () => {
    await writeRegistry(pluginsRoot(profile), [record()])
    const recs: [PluginAuditRecord, string | undefined][] = []
    const broker = createPanelBroker({
      profileDir: profile,
      records: async () => [record()],
      net: fakeNet(),
      audit: { record: (e, k) => void recs.push([e, k]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    })
    await broker.command({ op: 'net', plugin: 'http-client', key: 'a', request: { method: 'GET', url: `${API}/x` } })
    await broker.command({ op: 'net', plugin: 'http-client', key: 'b', request: { method: 'GET', url: `${API}/y` } })
    expect(recs.map(([, k]) => k)).toEqual([`http-client network GET ${API} 200`, `http-client network GET ${API} 200`])
  })
})
