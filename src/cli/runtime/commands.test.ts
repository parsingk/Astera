import { describe, it, expect } from 'vitest'
import { SERVICE_WAIT_MS, runRuntimeCommand, type RuntimeCommandDeps } from './commands'
import type { RemoteSettings } from '../../core/remote/settings'
import { limitsOf, limitsSet } from '../../core/remote/limits'
import type { LocalProbe } from '../../core/runtime/statusProbe'

const FP = 'F'.repeat(43)
const GIB = 1024 ** 3

const TOOLS = { claude: '/usr/bin/claude', codex: '/usr/bin/codex', git: '/usr/bin/git' }
/** This machine all well, as statusProbe would read it. */
const wellProbe = (): LocalProbe => ({
  platform: 'linux',
  install: { kind: 'host-package', version: '1.5.11', node: '24.15.0', arch: 'x64' },
  terminal: { ok: true },
  settings: { state: 'ok', summary: { permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' } },
  accounts: { state: 'ok', list: [{ id: 'a1', provider: 'claude', dir: '/home/u/.claude', exists: true, mode: 0o700 }] },
  service: { state: 'ok', installed: true, enabled: true, active: true, linger: true },
  sandbox: { missing: [], usernsRestricted: false },
  shellTools: TOOLS,
  unitTools: TOOLS,
  localDisk: { free: 50 * GIB, total: 100 * GIB },
  shellFfprobe: true
})

/** A fake machine: settings in memory, an identity once made, and a Host that answers what the test says. */
const machine = (
  o: {
    hostUp?: boolean
    gateway?: Array<Record<string, unknown>>
    noPrivate?: boolean
    settingsCreated?: boolean
    journalRefused?: boolean
    probe?: LocalProbe
    hostExtra?: Record<string, unknown>
    /** Whether the astera-runtime unit is active. Absent: the machine has no way to ask (the app's Settings screen). */
    unitActive?: boolean
    /** The service's Host answers from this many `runtime-status` asks on. */
    serviceHostAfter?: number
    /** What the Host does when it is asked to leave for a shutdown. Absent: this caller cannot ask. */
    retire?: 'stopped' | 'absent' | 'timeout'
    settings?: Partial<RemoteSettings>
  } = {}
) => {
  let defaultsAsked = 0
  let settings: RemoteSettings = { enabled: false, listen: '127.0.0.1', port: 47831, ...o.settings }
  let identity: { runtimeId: string; spkiSha256: string; displayName: string } | null = null
  let hostUp = o.hostUp ?? false
  let statusAsks = 0
  let slept = 0
  const order: string[] = []
  const asks: Array<{ cmd: string; args: Record<string, unknown> }> = []
  const gateway = [...(o.gateway ?? [{ state: 'ready', listen: '127.0.0.1', port: 47831, fingerprint: FP }])]
  const deps: RuntimeCommandDeps = {
    readSettings: async () => settings,
    writeSettings: async (p) => {
      order.push(`write:${JSON.stringify(p)}`)
      settings = { ...settings, ...p }
      return settings
    },
    writeLimits: async (p) => {
      order.push(`write-limits:${JSON.stringify(p)}`)
      settings = { ...settings, limits: { ...limitsSet(settings.limits), ...p } }
      return limitsOf(settings.limits)
    },
    ensureIdentity: async (san) => {
      order.push(`identity:${san}`)
      identity ??= { runtimeId: 'rt_1', spkiSha256: FP, displayName: 'desk' }
      return identity
    },
    loadIdentity: async () => identity,
    hostCall: async (cmd, args, co) => {
      order.push(`call:${cmd}${co.start ? ':start' : ''}`)
      asks.push({ cmd, args })
      if (cmd === 'runtime-status' && o.serviceHostAfter !== undefined && ++statusAsks >= o.serviceHostAfter) hostUp = true
      if (!hostUp && co.start) hostUp = true
      if (!hostUp) return { down: true }
      if (cmd === 'runtime-reload' || cmd === 'runtime-status')
        return { status: 200, body: { gateway: gateway.length > 1 ? gateway.shift() : gateway[0], clients: [], ...(cmd === 'runtime-status' ? o.hostExtra : {}) } }
      if (cmd === 'pair-create') return { status: 200, body: { code: 'ABCDE23456', expiresAt: 'T', permission: args.permission, id: 'p1' } }
      if (cmd === 'journal-reload') return o.journalRefused ? { status: 500, body: { error: 'could not read the settings' } } : { status: 200, body: { reloaded: true } }
      if (cmd === 'clients-list') return { status: 200, body: { clients: [{ clientId: 'cli_1' }] } }
      if (cmd === 'clients-revoke') return args.id === 'cli_1' ? { status: 200, body: { revoked: true } } : { status: 404, body: { error: 'unknown client' } }
      return { status: 404, body: { error: 'no' } }
    },
    sleep: async (ms) => void (slept += ms),
    ...(o.unitActive === undefined ? {} : { unitActive: async () => (order.push('unit?'), o.unitActive === true) }),
    ...(o.retire === undefined
      ? {}
      : {
          retire: async (r: { timeoutMs: number }) => {
            order.push(`retire:${r.timeoutMs}`)
            if (o.retire === 'stopped') hostUp = false
            return o.retire as 'stopped' | 'absent' | 'timeout'
          }
        }),
    privateAddress: () => o.noPrivate ? null : '192.168.0.7',
    hostname: () => 'desk.local',
    ensureHeadlessSettings: async () => {
      defaultsAsked++
      return o.settingsCreated ?? true
    },
    probe: async () => o.probe ?? wellProbe()
  }
  return { deps, order, asks, settings: () => settings, hostUp: () => hostUp, defaultsAsked: () => defaultsAsked, slept: () => slept }
}

describe('astera runtime status checks (Host package design §4)', () => {
  type Check = { id: string; status: string; message: string; fix?: string; code?: string; params?: Record<string, unknown> }
  const checkOf = (body: unknown, id: string): Check => ((body as { checks: Check[] }).checks.find((c) => c.id === id) as Check)

  it('with the Host down: install, and checks with the version skipped', async () => {
    const r = await runRuntimeCommand('runtime-status', {}, machine().deps)
    expect(r).toMatchObject({ ok: true, body: { host: 'not running', install: { kind: 'host-package', version: '1.5.11' } } })
    const body = (r as { body: unknown }).body
    expect((body as { checks: Check[] }).checks.map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'login', 'agents', 'service', 'port', 'sandbox', 'version', 'disk', 'memory', 'worktrees', 'media', 'desk'])
    expect(checkOf(body, 'version').status).toBe('skipped')
    // Nobody told the memory or what was left behind with no Host running
    expect(checkOf(body, 'memory').status).toBe('skipped')
    expect(checkOf(body, 'worktrees').status).toBe('ok')
  })

  // Remote logs and diagnosis design §5.9: the Gateway says whether it got the port; with no Host the port is tried here
  it('the port: by the Gateway while a Host runs, by binding it for a moment with none, and not at all with Remote off', async () => {
    const port = async (o: Parameters<typeof machine>[0], tried: string[] = [], taken = true): Promise<Check> => {
      const m = machine(o)
      m.deps.portTaken = async (listen, p) => (tried.push(`${listen}:${p}`), taken)
      return checkOf((await runRuntimeCommand('runtime-status', {}, m.deps) as { body: unknown }).body, 'port')
    }
    const tried: string[] = []
    const on = { settings: { enabled: true, listen: '127.0.0.1', port: 47831 } }
    expect(await port({ ...on }, tried)).toMatchObject({ status: 'warn', code: 'port.inUse', params: { port: 47831 } })
    expect(tried).toEqual(['127.0.0.1:47831'])
    expect(await port({ ...on }, [], false)).toMatchObject({ status: 'ok' })
    expect(await port({}, tried)).toMatchObject({ status: 'skipped' })
    expect(await port({ ...on, hostUp: true, gateway: [{ state: 'failed', code: 'BIND_IN_USE', message: 'in use' }] }, tried)).toMatchObject({ status: 'warn', code: 'port.inUse' })
    expect(await port({ ...on, hostUp: true, gateway: [{ state: 'ready' }] }, tried)).toMatchObject({ status: 'ok' })
    expect(tried).toHaveLength(1)
  })
  // Final review, minor 10: a Host that hangs still has its own Gateway on the port
  it("the port is not called another program's while a Host is there that did not answer", async () => {
    const m = machine({ settings: { enabled: true, listen: '127.0.0.1', port: 47831 } })
    m.deps.portTaken = async () => true
    m.deps.hostHangs = true
    expect(checkOf((await runRuntimeCommand('runtime-status', {}, m.deps) as { body: unknown }).body, 'port')).toMatchObject({ status: 'skipped', message: 'the Host that holds the port did not answer' })
    m.deps.hostHangs = false
    expect(checkOf((await runRuntimeCommand('runtime-status', {}, m.deps) as { body: unknown }).body, 'port').status).toBe('warn')
  })

  // Remote short resources design §5.10: the Host says its limits (only a computer used as a remote has them), its
  // memory and the worktrees it gave up on, and the checks judge by those
  it('with the Host up on a computer used as a remote: the disk and the memory say new Job work waits, and left-behind worktrees are named', async () => {
    const limits = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }
    const m = machine({
      hostUp: true,
      hostExtra: { tools: TOOLS, hostVersion: '1.5.11', disk: { free: 3 * GIB, total: 200 * GIB, where: 'projects' }, ffprobe: true, limits, memory: { total: 32 * GIB, available: 1 * GIB }, leftover: ['/w/a', 7, '/w/b'] }
    })
    const body = ((await runRuntimeCommand('runtime-status', {}, m.deps)) as { body: unknown }).body
    expect(checkOf(body, 'disk')).toMatchObject({ status: 'fail', code: 'disk.holding', params: { free: 3 } })
    expect(checkOf(body, 'disk').message).toMatch(/so new Job work waits/)
    expect(checkOf(body, 'memory')).toMatchObject({ status: 'fail', code: 'memory.holding', params: { used: 31, total: 32 } })
    expect(checkOf(body, 'worktrees')).toMatchObject({ status: 'warn', code: 'worktrees.leftover', params: { n: 2, paths: '/w/a\n/w/b' } })
  })

  it('with the Host up and Remote off, or limits it cannot read: nothing holds, and the memory is only said', async () => {
    for (const limits of [undefined, 'six', { jobWorkers: 'many' }]) {
      const m = machine({
        hostUp: true,
        hostExtra: { tools: TOOLS, hostVersion: '1.5.11', disk: { free: 3 * GIB, total: 200 * GIB, where: 'projects' }, ffprobe: true, ...(limits !== undefined ? { limits } : {}), memory: { total: 32 * GIB, available: 1 * GIB } }
      })
      const body = ((await runRuntimeCommand('runtime-status', {}, m.deps)) as { body: unknown }).body
      expect(checkOf(body, 'disk')).toMatchObject({ status: 'fail', code: 'disk.critical' })
      expect(checkOf(body, 'memory')).toMatchObject({ status: 'ok' })
    }
  })

  it("with the Host up: its PATH and version go into the agents and version checks", async () => {
    const m = machine({
      hostUp: true,
      probe: { ...wellProbe(), unitTools: null },
      hostExtra: { tools: { ...TOOLS, claude: null }, hostVersion: '1.5.10' }
    })
    const r = await runRuntimeCommand('runtime-status', {}, m.deps)
    const body = (r as { body: unknown }).body
    expect(r).toMatchObject({ ok: true, body: { host: 'running' } })
    expect(checkOf(body, 'agents')).toMatchObject({ status: 'warn' })
    expect(checkOf(body, 'agents').message).toContain("running Host's PATH")
    expect(checkOf(body, 'version')).toMatchObject({ status: 'warn' })
  })

  // Remote status design §7.4: the registered projects live in the Host's state, so the Host says which disk is
  // tightest and whether ffprobe is on its PATH; with no Host the CLI reads what it can and says so
  it('with the Host up: its disk and its ffprobe are what the disk and media checks judge', async () => {
    const m = machine({ hostUp: true, hostExtra: { tools: TOOLS, hostVersion: '1.5.11', disk: { free: 3 * GIB, total: 200 * GIB, where: 'projects' }, ffprobe: false } })
    const body = ((await runRuntimeCommand('runtime-status', {}, m.deps)) as { body: unknown }).body
    expect(checkOf(body, 'disk')).toMatchObject({ status: 'fail', code: 'disk.critical', params: { free: 3 } })
    expect(checkOf(body, 'disk').message).not.toMatch(/profile folder/)
    expect(checkOf(body, 'media')).toMatchObject({ status: 'warn', code: 'media.noFfprobe' })
    expect(checkOf(body, 'media').message).not.toMatch(/only the shell/)
  })

  it('with the Host down: the profile folder’s disk and the shell’s PATH are read, and the checks say so', async () => {
    const m = machine({ probe: { ...wellProbe(), localDisk: { free: 12 * GIB, total: 100 * GIB }, shellFfprobe: false } })
    const body = ((await runRuntimeCommand('runtime-status', {}, m.deps)) as { body: unknown }).body
    expect(checkOf(body, 'disk')).toMatchObject({ status: 'warn', code: 'disk.low', params: { free: 12 } })
    expect(checkOf(body, 'disk').message).toMatch(/only the profile folder's disk was read/)
    expect(checkOf(body, 'media')).toMatchObject({ status: 'warn', code: 'media.noFfprobe' })
    expect(checkOf(body, 'media').message).toMatch(/only the shell's PATH was read/)
  })

  it('a Host that says nothing of its disk or ffprobe (an older one, or a disk it could not read) leaves both to this machine', async () => {
    const m = machine({ hostUp: true, hostExtra: { tools: TOOLS, hostVersion: '1.5.11', disk: null }, probe: { ...wellProbe(), localDisk: null } })
    const body = ((await runRuntimeCommand('runtime-status', {}, m.deps)) as { body: unknown }).body
    expect(checkOf(body, 'disk').status).toBe('skipped')
    expect(checkOf(body, 'media')).toMatchObject({ status: 'ok' })
    expect(checkOf(body, 'media').message).toMatch(/only the shell's PATH was read/)
  })

  it("with no probe (the app's Settings screen) the answer carries no install and no checks", async () => {
    const { probe: _probe, ...deps } = machine().deps
    const r = await runRuntimeCommand('runtime-status', {}, deps)
    expect(r).toMatchObject({ ok: true, body: { host: 'not running' } })
    expect((r as { body: Record<string, unknown> }).body).not.toHaveProperty('checks')
    expect((r as { body: Record<string, unknown> }).body).not.toHaveProperty('install')
  })

  it('a damaged accounts.json is a failing check, and status still answers', async () => {
    const m = machine({ probe: { ...wellProbe(), accounts: { state: 'unreadable', error: 'accounts.json is not valid JSON' } } })
    const r = await runRuntimeCommand('runtime-status', {}, m.deps)
    expect(r).toMatchObject({ ok: true })
    expect(checkOf((r as { body: unknown }).body, 'accounts')).toMatchObject({ status: 'fail' })
  })
})

describe('astera runtime (remote runtime design §2.9)', () => {
  it('start writes the setting, makes the identity, starts a Host, reloads, and answers ready', async () => {
    const m = machine()
    const r = await runRuntimeCommand('runtime-start', { listen: '100.64.0.5', port: '50000' }, m.deps)
    // The identity first (Phase 3 minor): a start that cannot make one leaves Remote off.
    expect(m.order.slice(0, 3)).toEqual(['identity:100.64.0.5', 'write:{"enabled":true,"shutDown":false,"listen":"100.64.0.5","port":50000}', 'call:runtime-reload:start'])
    expect(r).toMatchObject({ ok: true, body: { enabled: true, gateway: { state: 'ready' }, fingerprint: FP } })
  })
  it('start waits through starting, and is a failure naming the Gateway’s code when it fails', async () => {
    const m = machine({ gateway: [{ state: 'starting' }, { state: 'failed', code: 'BIND_IN_USE', message: 'in use' }] })
    const r = await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED', details: { gateway: 'BIND_IN_USE' } } })
    expect(r.ok ? '' : r.error.message).toMatch(/BIND_IN_USE/)
  })
  // Security audit SEC-10: the CLI's own runtime commands asked the Host with no session id, so the Host never saw an
  // agent behind them, and `runtime start` wrote Remote on before it asked. Refused here, before anything is written.
  it('start and pair refuse inside an agent session, before they write or ask anything', async () => {
    const m = machine()
    const deps = { ...m.deps, agentSession: true }
    for (const cmd of ['runtime-start', 'runtime-pair'])
      expect(await runRuntimeCommand(cmd, {}, deps)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(m.order).toEqual([])
    expect(m.settings().enabled).toBe(false)
    expect(await runRuntimeCommand('runtime-status', {}, deps)).toMatchObject({ ok: true })
  })
  // Mobile M1 design §5: with only phones let in the Gateway listens all the same, so its port is checked as well
  it('status says phones are let in, and checks the port for them alone', async () => {
    const m = machine({ hostUp: false })
    const tried: string[] = []
    m.deps.portTaken = async (listen, p) => (tried.push(`${listen}:${p}`), false)
    await m.deps.writeSettings({ phones: true, phonesListen: ['192.168.0.10'] })
    expect(await runRuntimeCommand('runtime-status', {}, m.deps)).toMatchObject({ ok: true, body: { enabled: false, phones: true, phonesListen: ['192.168.0.10'], listen: '127.0.0.1' } })
    expect(tried).toEqual(['192.168.0.10:47831'])
    await m.deps.writeSettings({ phones: false })
    const off = await runRuntimeCommand('runtime-status', {}, m.deps)
    expect(off.ok && 'phones' in off.body).toBe(false)
    expect(tried).toHaveLength(1)
  })
  it('start refuses a port that is not a number before it writes anything', async () => {
    const m = machine()
    expect(await runRuntimeCommand('runtime-start', { port: 'x' }, m.deps)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(m.order).toEqual([])
  })
  // Headless runtime design §1: a profile the app never ran gets ask mode, Job Continuity and the migration marker.
  it('start writes headless defaults when the profile has no settings file, and says so', async () => {
    const m = machine()
    const r = await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(m.defaultsAsked()).toBe(1)
    expect(r).toMatchObject({ ok: true, body: { settingsCreated: true } })
  })
  it('start says nothing about settings when the file was already there', async () => {
    const m = machine({ settingsCreated: false })
    const r = await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(m.defaultsAsked()).toBe(1)
    expect(r.ok && 'settingsCreated' in r.body).toBe(false)
  })
  // Final review Important 3: a Host already running (started for `projects add`) read Job Continuity off at its own
  // start, and `runtime-reload` reloads the Gateway only. The new file's Job Continuity reaches it with journal-reload.
  it('start tells a running Host to read Job Continuity again when it wrote the settings file', async () => {
    const m = machine({ hostUp: true })
    expect(await runRuntimeCommand('runtime-start', {}, m.deps)).toMatchObject({ ok: true, body: { settingsCreated: true } })
    expect(m.order).toContain('call:journal-reload')
    expect(m.order.indexOf('call:journal-reload')).toBeGreaterThan(m.order.indexOf('call:runtime-reload:start'))
  })
  // Final review: a start whose Gateway then failed dropped settingsCreated, and the retry finds the file there and says
  // nothing, so the person never learned the settings were written.
  it('a start that fails after writing the settings file still says it wrote it', async () => {
    const m = machine({ gateway: [{ state: 'starting' }, { state: 'failed', code: 'BIND_IN_USE', message: 'in use' }] })
    expect(await runRuntimeCommand('runtime-start', {}, m.deps)).toMatchObject({ ok: false, error: { code: 'FAILED', details: { gateway: 'BIND_IN_USE', settingsCreated: true } } })
    const kept = machine({ settingsCreated: false, gateway: [{ state: 'starting' }, { state: 'failed', code: 'BIND_IN_USE', message: 'in use' }] })
    const r = await runRuntimeCommand('runtime-start', {}, kept.deps)
    expect(r.ok ? {} : r.error.details).not.toHaveProperty('settingsCreated')
  })
  it('start leaves Job Continuity alone when the settings file was already there', async () => {
    const m = machine({ hostUp: true, settingsCreated: false })
    await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(m.order).not.toContain('call:journal-reload')
  })
  it('start says so when the Host would not read Job Continuity again', async () => {
    const m = machine({ hostUp: true, journalRefused: true })
    const r = await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED' } })
    expect(r.ok ? '' : r.error.message).toMatch(/Job Continuity/)
  })
  it('start writes no settings in an agent session or for a bad port', async () => {
    const m = machine()
    await runRuntimeCommand('runtime-start', {}, { ...m.deps, agentSession: true })
    await runRuntimeCommand('runtime-start', { port: 'x' }, m.deps)
    expect(m.defaultsAsked()).toBe(0)
  })
  it('stop writes the setting off and starts no Host', async () => {
    const m = machine()
    const r = await runRuntimeCommand('runtime-stop', {}, m.deps)
    expect(m.settings().enabled).toBe(false)
    expect(m.hostUp()).toBe(false)
    expect(r).toMatchObject({ ok: true, body: { enabled: false, host: 'not running' } })
  })
  it('status answers without a Host, from the setting and the identity', async () => {
    const m = machine()
    await m.deps.ensureIdentity('127.0.0.1')
    expect(await runRuntimeCommand('runtime-status', {}, m.deps)).toMatchObject({ ok: true, body: { enabled: false, host: 'not running', fingerprint: FP } })
  })
  it('pair needs a running Host, and prints the pairing string with a private address when listening on all', async () => {
    const down = machine()
    await down.deps.writeSettings({ enabled: true })
    await down.deps.ensureIdentity('127.0.0.1')
    expect(await runRuntimeCommand('runtime-pair', {}, down.deps)).toMatchObject({ ok: false, error: { code: 'HOST_NOT_RUNNING' } })
    const m = machine({ hostUp: true })
    await m.deps.writeSettings({ enabled: true, listen: '0.0.0.0' })
    await m.deps.ensureIdentity('0.0.0.0')
    const r = await runRuntimeCommand('runtime-pair', { readOnly: true, name: 'laptop' }, m.deps)
    expect(r).toMatchObject({
      ok: true,
      body: { pairing: `astera-pair:v1:192.168.0.7:47831:ABCDE23456:${FP}`, address: '192.168.0.7', port: 47831, code: 'ABCDE23456', fingerprint: FP, permission: 'read-only' }
    })
    // The code's id, so Settings can tell when it has been spent (Host `pendingPairings`).
    expect(r).toMatchObject({ ok: true, body: { pairingId: 'p1' } })
  })
  // A pairing is read-only unless full control is asked for: a code that leaks then gives no one this user's power.
  it('pair is read-only by default, full control only with --full-control, and both flags are refused', async () => {
    const m = machine({ hostUp: true })
    await m.deps.writeSettings({ enabled: true })
    await m.deps.ensureIdentity('127.0.0.1')
    expect(await runRuntimeCommand('runtime-pair', {}, m.deps)).toMatchObject({ ok: true, body: { permission: 'read-only' } })
    expect(await runRuntimeCommand('runtime-pair', { readOnly: true }, m.deps)).toMatchObject({ ok: true, body: { permission: 'read-only' } })
    expect(await runRuntimeCommand('runtime-pair', { fullControl: true }, m.deps)).toMatchObject({ ok: true, body: { permission: 'full-control' } })
    const calls = m.order.filter((x) => x === 'call:pair-create').length
    expect(await runRuntimeCommand('runtime-pair', { fullControl: true, readOnly: true }, m.deps)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(m.order.filter((x) => x === 'call:pair-create').length).toBe(calls)
  })
  // Phase 3 minor: no code is made while Remote is off, since nobody could redeem it.
  it('pair refuses while Remote is off, and makes no code', async () => {
    const m = machine({ hostUp: true })
    await m.deps.ensureIdentity('127.0.0.1')
    const r = await runRuntimeCommand('runtime-pair', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: expect.stringMatching(/runtime start/) } })
    expect(m.order).not.toContain('call:pair-create')
  })
  // Phase 3 minor: listening on every interface with no private address found, the hint is this machine's name, never 0.0.0.0.
  it('pair names this machine when it listens everywhere and has no private address', async () => {
    const m = machine({ hostUp: true, noPrivate: true })
    await m.deps.writeSettings({ enabled: true, listen: '0.0.0.0' })
    await m.deps.ensureIdentity('0.0.0.0')
    const r = await runRuntimeCommand('runtime-pair', {}, m.deps)
    expect(r).toMatchObject({ ok: true, body: { address: 'desk.local' } })
  })
  it('clients and revoke ask the Host; revoke needs --id and answers 4 for an unknown one', async () => {
    const m = machine({ hostUp: true })
    expect(await runRuntimeCommand('runtime-clients', {}, m.deps)).toMatchObject({ ok: true, body: { clients: [{ clientId: 'cli_1' }] } })
    expect(await runRuntimeCommand('runtime-revoke', {}, m.deps)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await runRuntimeCommand('runtime-revoke', { id: 'cli_9' }, m.deps)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
    expect(await runRuntimeCommand('runtime-revoke', { id: 'cli_1' }, m.deps)).toMatchObject({ ok: true, body: { revoked: true } })
  })
})

// Remote status design §7.10: a person turns a Runtime's Astera off from another computer. The mark stays until
// `astera runtime start`; Remote stays enabled and the address and port are untouched.
describe('astera runtime shutdown (remote status design §7.10)', () => {
  const NOTHING = { jobs: 0, sessions: 0, held: 0, runs: 0, terminals: 0 }
  const up = (running: Record<string, unknown> | null = NOTHING, appAttached: boolean | 'unsaid' = false, retire: 'stopped' | 'absent' | 'timeout' = 'stopped') =>
    machine({ hostUp: true, retire, settings: { enabled: true }, hostExtra: { ...(running === null ? {} : { running }), ...(appAttached === 'unsaid' ? {} : { appAttached }) } })
  const wrote = (m: { order: string[] }): string[] => m.order.filter((x) => x.startsWith('write:'))

  it('refuses inside an agent session, before it asks or writes anything', async () => {
    const m = up()
    expect(await runRuntimeCommand('runtime-shutdown', { force: true }, { ...m.deps, agentSession: true })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(m.order).toEqual([])
  })
  it('refuses while Astera is open on that computer, --force or not, and writes nothing', async () => {
    for (const force of [true, false]) {
      const m = up(NOTHING, true)
      const r = await runRuntimeCommand('runtime-shutdown', force ? { force: true } : {}, m.deps)
      expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { appAttached: true } } })
      expect(r.ok ? '' : r.error.message).toBe('the Astera app is open on this computer and would start a Host again; close it there first')
      expect(m.order).toEqual(['call:runtime-status'])
      expect(m.settings().shutDown).toBeUndefined()
    }
  })
  it('refuses without --force while something runs, and says how many of each', async () => {
    const m = up({ jobs: 1, sessions: 2, held: 0, runs: 0, terminals: 3 })
    const r = await runRuntimeCommand('runtime-shutdown', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { running: { jobs: 1, sessions: 2, runs: 0, terminals: 3 } } } })
    expect(r.ok ? '' : r.error.message).toBe('1 job, 2 sessions and 3 terminals are still running; --force ends them and shuts down')
    expect(wrote(m)).toEqual([])
    expect(m.order).not.toContain('retire:35000')
    const one = up({ jobs: 0, sessions: 0, held: 0, runs: 1, terminals: null })
    const single = await runRuntimeCommand('runtime-shutdown', {}, one.deps)
    expect(single.ok ? '' : single.error.message).toBe('1 run is still running; --force ends it and shuts down')
  })
  it('with --force it writes the mark first, then asks the Host to leave', async () => {
    const m = up({ jobs: 1, sessions: 2, held: 0, runs: 0, terminals: 3 })
    expect(await runRuntimeCommand('runtime-shutdown', { force: true }, m.deps)).toEqual({ ok: true, body: { shutDown: true, host: 'stopped' } })
    expect(m.order).toEqual(['call:runtime-status', 'write:{"shutDown":true}', 'retire:35000'])
    expect(m.settings()).toMatchObject({ enabled: true, listen: '127.0.0.1', port: 47831, shutDown: true })
  })
  it('with nothing running it needs no --force', async () => {
    const m = up()
    expect(await runRuntimeCommand('runtime-shutdown', {}, m.deps)).toEqual({ ok: true, body: { shutDown: true, host: 'stopped' } })
  })
  it('with no Host answering it writes the mark and asks nobody to leave', async () => {
    const m = machine({ retire: 'stopped', settings: { enabled: true } })
    expect(await runRuntimeCommand('runtime-shutdown', {}, m.deps)).toEqual({ ok: true, body: { shutDown: true, host: 'not running' } })
    expect(m.order).toEqual(['call:runtime-status', 'write:{"shutDown":true}'])
  })
  it('a Host that left between the question and the retire is not running', async () => {
    const m = up(NOTHING, false, 'absent')
    expect(await runRuntimeCommand('runtime-shutdown', {}, m.deps)).toEqual({ ok: true, body: { shutDown: true, host: 'not running' } })
  })
  it('a Host that does not leave in time is a TIMEOUT, with the mark already written', async () => {
    const m = up(NOTHING, false, 'timeout')
    const r = await runRuntimeCommand('runtime-shutdown', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'TIMEOUT', details: { shutDown: true } } })
    expect(m.settings().shutDown).toBe(true)
  })
  // A Host from before this release says neither. Nothing is shut down on a guess
  it('a Host that does not say whether the app is open is not shut down, --force or not', async () => {
    const m = up(NOTHING, 'unsaid')
    const r = await runRuntimeCommand('runtime-shutdown', { force: true }, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED' } })
    expect(r.ok ? '' : r.error.message).toMatch(/did not say whether the Astera app is open.*astera host stop/)
    expect(wrote(m)).toEqual([])
  })
  it('a Host that does not say what runs needs --force', async () => {
    const m = up(null)
    const r = await runRuntimeCommand('runtime-shutdown', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(r.ok ? '' : r.error.message).toBe('the Host did not say what is running; --force shuts down whatever runs')
    expect(wrote(m)).toEqual([])
    expect(await runRuntimeCommand('runtime-shutdown', { force: true }, up(null).deps)).toMatchObject({ ok: true })
  })
  it('a caller that cannot ask a Host to leave changes nothing', async () => {
    const m = machine({ hostUp: true, settings: { enabled: true }, hostExtra: { running: NOTHING, appAttached: false } })
    expect(await runRuntimeCommand('runtime-shutdown', {}, m.deps)).toMatchObject({ ok: false, error: { code: 'FAILED' } })
    expect(wrote(m)).toEqual([])
  })
  // A Host the computer's own app started on a shut-down Runtime keeps its Gateway closed: a code made there could
  // not be redeemed, as with Remote off
  it('pair makes no code on a shut-down Runtime, and says what turns it on', async () => {
    const m = machine({ hostUp: true, settings: { enabled: true, shutDown: true } })
    await m.deps.ensureIdentity('127.0.0.1')
    const r = await runRuntimeCommand('runtime-pair', {}, m.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(r.ok ? '' : r.error.message).toBe('this Runtime was shut down, so nothing could redeem a code; run `astera runtime start` first')
    expect(m.order).not.toContain('call:pair-create')
  })
  it('status says the Runtime was shut down, with a Host or without, and says nothing otherwise', async () => {
    const down = machine({ settings: { enabled: true, shutDown: true } })
    expect(await runRuntimeCommand('runtime-status', {}, down.deps)).toMatchObject({ ok: true, body: { enabled: true, shutDown: true, host: 'not running' } })
    const running = machine({ hostUp: true, settings: { enabled: true, shutDown: true } })
    expect(await runRuntimeCommand('runtime-status', {}, running.deps)).toMatchObject({ ok: true, body: { shutDown: true, host: 'running' } })
    const open = await runRuntimeCommand('runtime-status', {}, machine({ settings: { enabled: true } }).deps)
    expect(open.ok && 'shutDown' in open.body).toBe(false)
  })
})

describe('astera runtime start after a shutdown, and beside the service (remote status design §7.10)', () => {
  it('clears the mark', async () => {
    const m = machine({ settings: { enabled: true, shutDown: true } })
    expect(await runRuntimeCommand('runtime-start', {}, m.deps)).toMatchObject({ ok: true })
    expect(m.settings().shutDown).toBe(false)
  })
  it('with no way to ask about the service it starts a Host at once, as before', async () => {
    const m = machine()
    await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(m.order.slice(1, 3)).toEqual(['write:{"enabled":true,"shutDown":false}', 'call:runtime-reload:start'])
  })
  it('with the service not active it starts a Host at once', async () => {
    const m = machine({ unitActive: false })
    expect(((await runRuntimeCommand('runtime-start', {}, m.deps)) as { body: object }).body).not.toHaveProperty('startedByService')
    expect(m.order.slice(1, 4)).toEqual(['write:{"enabled":true,"shutDown":false}', 'unit?', 'call:runtime-reload:start'])
    expect(m.slept()).toBe(0)
  })
  // The Host then runs inside the unit, with the unit's PATH, and the service does not race a second one
  it('with the service active it waits for the service’s Host and starts none itself', async () => {
    const m = machine({ unitActive: true, serviceHostAfter: 3 })
    // It says so: `runtimes add --ssh --start` gives next steps only for a Host the service did not start
    expect(await runRuntimeCommand('runtime-start', {}, m.deps)).toMatchObject({ ok: true, body: { gateway: { state: 'ready' }, startedByService: true } })
    expect(m.order).not.toContain('call:runtime-reload:start')
    expect(m.order.slice(1)).toEqual(['write:{"enabled":true,"shutDown":false}', 'unit?', 'call:runtime-status', 'call:runtime-status', 'call:runtime-status', 'call:runtime-reload', 'call:journal-reload'])
    expect(m.slept()).toBe(500)
  })
  it('with the service active and a Host already answering it reloads that one without waiting', async () => {
    const m = machine({ unitActive: true, hostUp: true, settingsCreated: false })
    // Whose that Host is, this command did not see: a shell may have started it before the service was turned on
    expect(((await runRuntimeCommand('runtime-start', {}, m.deps)) as { body: object }).body).not.toHaveProperty('startedByService')
    expect(m.order.slice(1)).toEqual(['write:{"enabled":true,"shutDown":false}', 'unit?', 'call:runtime-status', 'call:runtime-reload'])
    expect(m.slept()).toBe(0)
  })
  it('with the service active and no Host for 20 s it starts one itself', async () => {
    const m = machine({ unitActive: true })
    expect(SERVICE_WAIT_MS).toBe(20_000)
    const r = await runRuntimeCommand('runtime-start', {}, m.deps)
    expect(r).toMatchObject({ ok: true })
    expect((r as { body: object }).body).not.toHaveProperty('startedByService')
    expect(m.slept()).toBe(SERVICE_WAIT_MS)
    expect(m.order.at(-2)).toBe('call:runtime-reload:start')
    expect(m.order.filter((x) => x === 'call:runtime-status')).toHaveLength(SERVICE_WAIT_MS / 250 + 1)
  })
})

// Remote short resources design §5.5: the remote's own command line shows and changes what the Runtime keeps
describe('astera runtime limits', () => {
  const GIB = 1024 ** 3
  const DISK = { why: 'disk', free: 3 * GIB, keep: 5 * GIB }

  it('with no flag: the three limits as they are, nothing written, and no Host started', async () => {
    const m = machine()
    const r = await runRuntimeCommand('runtime-limits', {}, m.deps)
    expect(r).toEqual({ ok: true, body: { limits: { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }, enabled: false } })
    expect(m.order).toEqual(['call:runtime-status'])
    expect(m.hostUp()).toBe(false)
  })

  it('with no flag and a Host running: what waits now and why is passed through', async () => {
    const m = machine({ hostUp: true, settings: { enabled: true, limits: { jobWorkers: 4 } }, hostExtra: { waiting: { n: 3, hold: DISK } } })
    const r = await runRuntimeCommand('runtime-limits', {}, m.deps)
    expect(r).toEqual({ ok: true, body: { limits: { jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 }, enabled: true, waiting: { n: 3, hold: DISK } } })
    // An older Host, or one that could not tell, says nothing of what waits, and neither does this
    const old = await runRuntimeCommand('runtime-limits', {}, machine({ hostUp: true, hostExtra: { waiting: 'three' } }).deps)
    expect((old as { body: Record<string, unknown> }).body).not.toHaveProperty('waiting')
  })

  it('a stored value that does not read is shown as its default', async () => {
    const m = machine({ settings: { limits: { jobWorkers: 99, freeDiskGb: 9 } as never } })
    expect(await runRuntimeCommand('runtime-limits', {}, m.deps)).toMatchObject({ body: { limits: { jobWorkers: 6, freeDiskGb: 9, freeMemoryPercent: 5 } } })
  })

  it('with a flag: what was named is written beside what was set before, a running Host is told, and none is started', async () => {
    const m = machine({ hostUp: true, settings: { limits: { freeDiskGb: 9 } } })
    const r = await runRuntimeCommand('runtime-limits', { jobWorkers: 4, freeMemory: 0 }, m.deps)
    expect(r).toEqual({ ok: true, body: { limits: { jobWorkers: 4, freeDiskGb: 9, freeMemoryPercent: 0 }, enabled: false, host: 'running' } })
    // Only what was named is sent: the merge with what was set before is the one locked step that also writes (final
    // review, two writers), so a limit another computer changed in the same moment is not written over
    expect(m.order).toEqual(['write-limits:{"jobWorkers":4,"freeMemoryPercent":0}', 'call:runtime-reload'])
    const down = machine()
    expect(await runRuntimeCommand('runtime-limits', { freeDisk: 10 }, down.deps)).toEqual({
      ok: true,
      body: { limits: { jobWorkers: 6, freeDiskGb: 10, freeMemoryPercent: 5 }, enabled: false, host: 'not running' }
    })
    expect(down.order).toEqual(['write-limits:{"freeDiskGb":10}', 'call:runtime-reload'])
    expect(down.hostUp()).toBe(false)
  })

  it('a value out of range, or no whole number, is refused by the flag’s name before anything is written', async () => {
    const m = machine()
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ jobWorkers: 0 }, /--job-workers needs a whole number from 1 to 32/],
      [{ jobWorkers: 33 }, /--job-workers needs a whole number from 1 to 32/],
      [{ freeDisk: 1001 }, /--free-disk needs a whole number from 0 to 1000/],
      [{ freeMemory: 2.5 }, /--free-memory needs a whole number from 0 to 50/],
      [{ freeMemory: true }, /--free-memory needs a whole number from 0 to 50/],
      [{ jobWorkers: 4, freeDisk: -1 }, /--free-disk needs a whole number from 0 to 1000/]
    ]
    for (const [args, said] of cases) {
      const r = await runRuntimeCommand('runtime-limits', args, m.deps)
      expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
      expect(r.ok ? '' : r.error.message).toMatch(said)
    }
    expect(m.order).toEqual([])
  })

  it('an agent session may read the limits and may not change them', async () => {
    const m = machine()
    const deps = { ...m.deps, agentSession: true }
    expect(await runRuntimeCommand('runtime-limits', {}, deps)).toMatchObject({ ok: true, body: { limits: { jobWorkers: 6 } } })
    const r = await runRuntimeCommand('runtime-limits', { jobWorkers: 4 }, deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(r.ok ? '' : r.error.message).toMatch(/^astera runtime limits is for a person/)
    expect(m.order.filter((o) => o.startsWith('write'))).toEqual([])
  })

  // Final review, Minor 7: the file is written before the Host is asked. A change that then cannot reach the Host is
  // still an error (the Host goes on with its earlier limits), and the error says the limits were saved
  it('a Host that cannot be asked is an error for a change that says the limits were saved, and costs a read nothing', async () => {
    const m = machine()
    const broken = { ...m.deps, hostCall: async () => ({ error: { code: 'FAILED' as const, message: 'the pipe broke' } }) }
    expect(await runRuntimeCommand('runtime-limits', {}, broken)).toMatchObject({ ok: true, body: { limits: { jobWorkers: 6 } } })
    const r = await runRuntimeCommand('runtime-limits', { jobWorkers: 4 }, broken)
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'FAILED', details: { saved: true, limits: { jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 } } }
    })
    expect(r.ok ? '' : r.error.message).toBe(
      'the limits were saved, and the running Host could not be told (the pipe broke); it goes on with its earlier limits until `astera runtime limits` is run again or it restarts'
    )
    expect(m.order.filter((o) => o.startsWith('write'))).toHaveLength(1)
  })

  it('a Host that refuses the reload is told the same way', async () => {
    const m = machine({ hostUp: true })
    const refusing = { ...m.deps, hostCall: async () => ({ status: 500, body: { error: 'could not read the settings' } }) }
    const r = await runRuntimeCommand('runtime-limits', { freeDisk: 9 }, refusing)
    expect(r).toMatchObject({ ok: false, error: { details: { saved: true, limits: { freeDiskGb: 9 } } } })
    expect(r.ok ? '' : r.error.message).toMatch(/^the limits were saved, and the running Host could not be told \(could not read the settings\); it goes on with/)
  })
})

// Final review, Minor 3: `astera runtime status` is a person asking for the checks, so it alone asks the Host to try
// the worktrees it gave up on once more; the other callers of the same Host command do not
describe('who asks the Host to try its given-up worktrees again', () => {
  it('`astera runtime status` does', async () => {
    const m = machine({ hostUp: true })
    await runRuntimeCommand('runtime-status', {}, m.deps)
    expect(m.asks.filter((a) => a.cmd === 'runtime-status')).toEqual([{ cmd: 'runtime-status', args: { retryLeftover: true } }])
  })

  it('reading the limits, and a start’s wait for the Host, do not', async () => {
    const m = machine({ hostUp: true, settings: { enabled: true } })
    await runRuntimeCommand('runtime-limits', {}, m.deps)
    await runRuntimeCommand('runtime-start', {}, m.deps)
    const status = m.asks.filter((a) => a.cmd === 'runtime-status')
    expect(status.length).toBeGreaterThan(0)
    for (const a of status) expect(a.args).not.toHaveProperty('retryLeftover')
  })
})
