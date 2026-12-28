import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { controllerRegistry, runRuntimesCommand, type RuntimesDeps } from './runtimes'
import { askRuntimeOverSsh, pinHostKey, shutdownRuntimeOverSsh, startRuntimeOverSsh, type SshPairDeps } from './runtimesSsh'
import { RemoteError, type RuntimeLink } from '../core/remote/client'
import { formatPairing } from '../core/remote/pairing'
import { CLI_PROTOCOL } from '../core/orchestration/cliOutput'
import { sshKnownHostsFile, type SshTarget } from '../core/remote/link'
import { classifySsh, SSH_REASON_CODE, type SshConfig } from '../core/remote/sshRoute'

const FP = 'F'.repeat(43)
const CODE = 'GOODCODE01'
const TOKEN = 'tok-secret-value'
const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAINDrlqDOMrLWriT3/Oo3ItU+y25NB4MFwl6BR5+V739M'
const ED_FP = 'SHA256:gUvS73naWf3p4Jty+GiqqrdVJBhG7k2ZkbjUWeSAszY'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-runtimes-ssh-'))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

const ok = (data: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, data }), stderr: '' })
const CHECKS = [
  { id: 'agents', status: 'warn', message: 'claude not found on the running Host\'s PATH' },
  { id: 'service', status: 'warn', message: 'the astera-runtime unit is installed but not enabled', fix: 'systemctl --user enable --now astera-runtime' },
  { id: 'sandbox', status: 'ok', message: 'bwrap, socat and rg found' }
]

/** A server over SSH, scripted: what each remote command answers, and its host key as ssh sees it. */
function server(o: {
  enabled?: boolean
  listen?: string
  key?: 'known' | 'unknown' | 'changed'
  proxyJump?: string
  proxyCommand?: string
  hostKeyAlias?: string
  protocol?: number
  missing?: boolean
  /** Its `astera` is not the command line (the desktop app's, say): it ends with no JSON. */
  notCli?: boolean
  checks?: typeof CHECKS
  /** Remote is on, and its Host is not running (killed, R3 gap 2). */
  hostDown?: boolean
  /** It is an ARM computer with the Host package's tarball on it. */
  notX64?: boolean
  /** ssh itself fails, and prints this. */
  unreachable?: string
  /** Its `runtime start` waited for the service, which started the Host. */
  startedByService?: boolean
} = {}) {
  const lines: string[][] = []
  const targets: SshTarget[] = []
  const pins: Array<{ profile: string; hostname: string; port: number; line: string; replace: boolean }> = []
  let scans = 0
  let key = o.key ?? 'known'
  let enabled = o.enabled ?? true
  let hostDown = o.hostDown ?? false
  const cfg: SshConfig = {
    hostname: 'build-box.lan',
    user: 'u',
    port: 22,
    proxyJump: o.proxyJump ?? null,
    proxyCommand: o.proxyCommand ?? null,
    hostKeyAlias: o.hostKeyAlias ?? null,
    knownHostsFiles: ['/home/u/.ssh/known_hosts']
  }
  const ssh: SshPairDeps = {
    config: async () => cfg,
    run: async (t, args) => {
      targets.push(t)
      lines.push([...args])
      if (key === 'unknown') return new RemoteError('RUNTIME_AUTH_FAILED', "build-box's SSH host key is not known", { reason: 'ssh-host-key-unknown' })
      if (key === 'changed') return new RemoteError('RUNTIME_IDENTITY_CHANGED', "build-box's SSH host key has changed", { reason: 'ssh-host-key-changed' })
      if (o.missing) {
        const c = classifySsh({ exitCode: 127, stderr: 'bash: line 1: astera: command not found\n', destination: t.destination })!
        return new RemoteError(SSH_REASON_CODE[c.reason], c.message, { reason: c.reason })
      }
      if (o.unreachable) {
        const c = classifySsh({ exitCode: 255, stderr: o.unreachable, destination: t.destination })!
        return new RemoteError(SSH_REASON_CODE[c.reason], c.message, { reason: c.reason })
      }
      const a = args.join(' ')
      if (o.notX64) return { code: 78, stdout: '', stderr: 'astera: this package is for x64 computers, and this one is aarch64\n' }
      if (o.notCli) return { code: -1, stdout: '', stderr: 'Missing X server or $DISPLAY\n' }
      if (a === 'version --json') return ok({ cli: '1.5.11', app: null, protocol: o.protocol ?? CLI_PROTOCOL })
      if (a === 'runtime status --json')
        return hostDown
          ? ok({ enabled, host: 'not running' })
          : ok({ enabled, listen: o.listen ?? '127.0.0.1', port: 47831, runtimeId: 'rt_office', fingerprint: FP, host: 'running', checks: o.checks ?? CHECKS })
      if (a.startsWith('runtime start')) {
        enabled = true
        hostDown = false
        return ok({ enabled: true, host: 'running', gateway: { state: 'listening' }, ...(o.startedByService && { startedByService: true }) })
      }
      if (a.startsWith('runtime pair')) {
        if (!enabled) return { code: 6, stdout: JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'Remote Runtime is off' } }), stderr: '' }
        return ok({ pairing: formatPairing({ address: '127.0.0.1', port: 47831, code: CODE, fingerprint: FP }), address: '127.0.0.1', port: 47831, code: CODE, fingerprint: FP, permission: 'full-control' })
      }
      return { code: 2, stdout: JSON.stringify({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: `unknown: ${a}` } }), stderr: '' }
    },
    scan: async () => {
      scans++
      return [{ type: 'ssh-ed25519', key: ED, fingerprint: ED_FP }]
    },
    pin: async (profile, hostname, port, line, p) => {
      pins.push({ profile, hostname, port, line, replace: p.replace })
      key = 'known'
    }
  }
  return { ssh, lines, targets, pins, scans: () => scans }
}

/** This computer: a Runtime at the end of the forward that pairs with CODE and pins FP. */
function deps(s: ReturnType<typeof server>, over: Partial<RuntimesDeps> = {}) {
  const connects: Array<{ host: string; port: number; pin: string; ssh?: SshTarget }> = []
  const d: RuntimesDeps = {
    registry: () => controllerRegistry(dir),
    profileDir: dir,
    connect: async (to) => {
      connects.push(to)
      if (to.pin !== FP) throw Object.assign(new Error('the Runtime presented a different identity'), { code: 'RUNTIME_IDENTITY_CHANGED' })
      const link: RuntimeLink = {
        redeem: async (code) => {
          if (code !== CODE) throw new RemoteError('RUNTIME_AUTH_FAILED', 'that pairing code is not valid')
          return { clientId: 'cl_1', token: TOKEN }
        },
        auth: async () => ({ t: 'hello', runtimeId: 'rt_office', displayName: 'build-box', asteraVersion: '1.5.11', hostProtocol: 4, gatewayProtocol: 1, bootId: 'b', platform: 'linux', pathStyle: 'posix', permission: 'full-control', capabilities: [] }),
        call: async () => ({ status: 200, body: {} }),
        close: () => {},
        closed: new Promise(() => {})
      }
      return link
    },
    hostname: () => 'laptop',
    now: () => '2026-12-21T00:00:00.000Z',
    version: '1.5.11',
    agent: false,
    ssh: s.ssh,
    ...over
  }
  return { d, connects }
}
const add = (args: Record<string, unknown>, d: RuntimesDeps) => runRuntimesCommand('runtimes-add', args, d)
const KNOWN_HOSTS = () => path.join(dir, 'runtimes', 'ssh_known_hosts')

describe('runtimes add --ssh (managed SSH design §3)', () => {
  it('pairs over SSH and keeps the route: no code in any argument or output', async () => {
    const s = server()
    const { d, connects } = deps(s)
    const r = await add({ ssh: 'build-box', fullControl: true }, d)
    expect(r).toMatchObject({ ok: true, body: { runtimeId: 'rt_office', address: '127.0.0.1', port: 47831, ssh: { destination: 'build-box' }, listen: '127.0.0.1' } })
    expect(s.lines).toEqual([['version', '--json'], ['runtime', 'status', '--json'], ['runtime', 'pair', '--json', '--name', 'laptop', '--full-control']])
    // The forward is proved, then the redeem and the sign-in, each over its own ssh -W to the Gateway on the server
    expect(connects).toHaveLength(3)
    for (const c of connects) expect(c).toMatchObject({ host: '127.0.0.1', port: 47831, pin: FP, ssh: { destination: 'build-box', knownHostsFile: KNOWN_HOSTS() } })
    for (const text of [JSON.stringify(s.lines), JSON.stringify(r)]) {
      expect(text).not.toContain(CODE)
      expect(text).not.toContain(TOKEN)
    }
    const [saved] = await (await controllerRegistry(dir)).list()
    expect(saved.ssh).toEqual({ destination: 'build-box' })
  })
  it('keeps --remote-command in the route and runs it', async () => {
    const s = server()
    await add({ ssh: 'build-box', remoteCommand: '/opt/astera/bin/astera' }, deps(s).d)
    expect(s.targets.every((t) => t.remoteCommand === '/opt/astera/bin/astera')).toBe(true)
    expect((await (await controllerRegistry(dir)).list())[0].ssh).toEqual({ destination: 'build-box', remoteCommand: '/opt/astera/bin/astera' })
  })
  it('refused in an agent session', async () => {
    const s = server()
    for (const agent of [true, undefined]) {
      const { d } = deps(s, { agent })
      expect(await add({ ssh: 'build-box' }, d)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    }
    expect(s.lines).toEqual([])
  })
  it('--ssh with --pair is refused, and so is --start without --ssh', async () => {
    const s = server()
    const { d } = deps(s)
    expect(await add({ ssh: 'build-box', pair: 'x' }, d)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await add({ ssh: 'build-box', address: '10.0.0.2' }, d)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    for (const flag of ['start', 'hostKey', 'remoteCommand', 'fullControl'])
      expect(await add({ pair: 'x', [flag]: flag === 'start' || flag === 'fullControl' ? true : 'v' }, d), flag).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await add({ ssh: '-oProxyCommand=x' }, d)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(s.lines).toEqual([])
  })
  it('an unknown host key answers the scanned fingerprints and pins nothing', async () => {
    const s = server({ key: 'unknown' })
    const r = await add({ ssh: 'build-box' }, deps(s).d)
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'RUNTIME_AUTH_FAILED', details: { reason: 'ssh-host-key-unknown', fingerprints: [{ type: 'ssh-ed25519', fingerprint: ED_FP }] } }
    })
    expect((r as { error: { message: string } }).error.message).toContain('--host-key')
    expect(s.pins).toEqual([])
  })
  it('a confirmed host key is pinned and the pairing goes on', async () => {
    const s = server({ key: 'unknown' })
    const r = await add({ ssh: 'build-box', hostKey: ED_FP }, deps(s).d)
    expect(r).toMatchObject({ ok: true, body: { ssh: { destination: 'build-box', hostKey: ED_FP } } })
    expect(s.pins).toEqual([{ profile: dir, hostname: 'build-box.lan', port: 22, line: `build-box.lan ssh-ed25519 ${ED}`, replace: false }])
  })
  it('a --host-key that matches no scanned key is refused', async () => {
    const s = server({ key: 'unknown' })
    expect(await add({ ssh: 'build-box', hostKey: 'SHA256:nope' }, deps(s).d)).toMatchObject({
      ok: false,
      error: { code: 'RUNTIME_AUTH_FAILED', details: { reason: 'ssh-host-key-unknown' } }
    })
    expect(s.pins).toEqual([])
  })
  it('behind a ProxyJump the answer says to connect once in a terminal', async () => {
    const s = server({ key: 'unknown', proxyJump: 'jump@j1' })
    const r = await add({ ssh: 'build-box', hostKey: ED_FP }, deps(s).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_AUTH_FAILED', details: { reason: 'ssh-host-key-unknown' } } })
    expect((r as { error: { message: string } }).error.message).toContain('ssh build-box')
    expect(s.scans()).toBe(0)
    expect(s.pins).toEqual([])
  })
  // Final review I-3: ssh-keyscan and the probe would dial the address past the ProxyCommand directly, and might read
  // another machine's keys at the step where the person is asked to confirm one
  it('behind a ProxyCommand the answer says to connect once in a terminal, and reads no key', async () => {
    const s = server({ key: 'unknown', proxyCommand: 'ssh -W %h:%p bastion' })
    const r = await add({ ssh: 'build-box', hostKey: ED_FP }, deps(s).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_AUTH_FAILED', details: { reason: 'ssh-host-key-unknown' } } })
    expect((r as { error: { message: string } }).error.message).toContain('ssh build-box')
    expect(s.scans()).toBe(0)
    expect(s.pins).toEqual([])
  })
  // Final review M-5, graded up: under any other name ssh never finds the pin, and the person loops on "unknown key"
  it('with a HostKeyAlias the key is pinned under the alias as it is, which is the name ssh looks it up by', async () => {
    const s = server({ key: 'unknown', hostKeyAlias: 'box-alias' })
    expect(await add({ ssh: 'build-box', hostKey: ED_FP }, deps(s).d)).toMatchObject({ ok: true })
    expect(s.pins).toEqual([{ profile: dir, hostname: 'box-alias', port: 22, line: `box-alias ssh-ed25519 ${ED}`, replace: false }])
  })
  it('a changed host key is refused, and re-confirmed only with --host-key and --replace', async () => {
    const s = server({ key: 'changed' })
    expect(await add({ ssh: 'build-box', hostKey: ED_FP }, deps(s).d)).toMatchObject({
      ok: false,
      error: { code: 'RUNTIME_IDENTITY_CHANGED', details: { reason: 'ssh-host-key-changed' } }
    })
    expect(s.pins).toEqual([])
    expect(await add({ ssh: 'build-box', hostKey: ED_FP, replace: true }, deps(s).d)).toMatchObject({ ok: true })
    expect(s.pins).toMatchObject([{ replace: true }])
  })
  it('a changed host key with --replace and no --host-key answers the fingerprints and pins nothing', async () => {
    const s = server({ key: 'changed' })
    expect(await add({ ssh: 'build-box', replace: true }, deps(s).d)).toMatchObject({
      ok: false,
      error: { code: 'RUNTIME_IDENTITY_CHANGED', details: { reason: 'ssh-host-key-changed', fingerprints: [{ type: 'ssh-ed25519', fingerprint: ED_FP }] } }
    })
    expect(s.pins).toEqual([])
  })
  it('replaceHostKey re-confirms a changed host key the way --replace does', async () => {
    const s = server({ key: 'changed' })
    expect(await add({ ssh: 'build-box', replaceHostKey: true }, deps(s).d)).toMatchObject({ ok: false, error: { details: { fingerprints: [{ fingerprint: ED_FP }] } } })
    expect(await add({ ssh: 'build-box', replaceHostKey: true, hostKey: ED_FP }, deps(s).d)).toMatchObject({ ok: true })
    expect(s.pins).toMatchObject([{ replace: true }])
  })
  it('replaceHostKey does not let the registry take another key under the same Runtime id', async () => {
    // rt_office is what deps()'s hello names; the server's pairing carries FP, the saved profile another key
    await (await controllerRegistry(dir)).add(
      { runtimeId: 'rt_office', name: 'old', address: '127.0.0.1', port: 47831, fingerprint: 'B'.repeat(43), permission: 'full-control', createdAt: 'x', lastSeenAt: null },
      'tok-old'
    )
    const s = server({ key: 'changed' })
    expect(await add({ ssh: 'build-box', replaceHostKey: true, hostKey: ED_FP }, deps(s).d)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect((await (await controllerRegistry(dir)).list()).map((p) => p.fingerprint)).toEqual(['B'.repeat(43)])
  })
  it('Remote off: refused without --start; with --start it starts on 127.0.0.1 and says so', async () => {
    const off = server({ enabled: false })
    expect(await add({ ssh: 'build-box' }, deps(off).d)).toMatchObject({ ok: false, error: { code: 'RUNTIME_OFFLINE', details: { reason: 'remote-off' } } })
    expect(off.lines.map((l) => l.slice(0, 2).join(' '))).toEqual(['version --json', 'runtime status'])
    const s = server({ enabled: false })
    const r = await add({ ssh: 'build-box', start: true }, deps(s).d)
    expect(r).toMatchObject({ ok: true, body: { started: true } })
    expect(s.lines).toContainEqual(['runtime', 'start', '--json', '--listen', '127.0.0.1'])
  })
  // R3 gap 2: a killed Host leaves Remote on; first connect still has to offer to start it
  it('offers to start a Host that is not running', async () => {
    const down = server({ hostDown: true })
    expect(await add({ ssh: 'build-box' }, deps(down).d)).toMatchObject({ ok: false, error: { code: 'RUNTIME_OFFLINE', details: { reason: 'remote-off' } } })
    const s = server({ hostDown: true })
    expect(await add({ ssh: 'build-box', start: true }, deps(s).d)).toMatchObject({ ok: true, body: { started: true } })
    // Remote is on with its own address: started as saved, never moved to 127.0.0.1
    expect(s.lines).toContainEqual(['runtime', 'start', '--json'])
  })
  it('--start never opens a saved LAN address', async () => {
    const s = server({ enabled: false, listen: '192.168.1.5' })
    const r = await add({ ssh: 'build-box', start: true }, deps(s).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_OFFLINE', details: { reason: 'remote-off', listen: '192.168.1.5' } } })
    expect((r as { error: { message: string } }).error.message).toContain('192.168.1.5')
    expect(s.lines.some((l) => l[1] === 'start')).toBe(false)
  })
  it('a Remote already on at another address is paired there and the answer names it', async () => {
    const s = server({ listen: '0.0.0.0' })
    const { d, connects } = deps(s)
    expect(await add({ ssh: 'build-box' }, d)).toMatchObject({ ok: true, body: { listen: '0.0.0.0', address: '127.0.0.1' } })
    expect(connects.every((c) => c.host === '127.0.0.1')).toBe(true)
  })
  it('a forward the server refuses stops before a code is made', async () => {
    const s = server()
    const { d } = deps(s, {
      connect: async () => {
        throw new RemoteError('RUNTIME_PERMISSION_DENIED', 'build-box does not allow TCP forwarding', { reason: 'ssh-forwarding-refused' })
      }
    })
    expect(await add({ ssh: 'build-box' }, d)).toMatchObject({ ok: false, error: { code: 'RUNTIME_PERMISSION_DENIED', details: { reason: 'ssh-forwarding-refused' } } })
    expect(s.lines.some((l) => l[1] === 'pair')).toBe(false)
  })
  it('Astera missing there is not-installed with --remote-command as the next step', async () => {
    const r = await add({ ssh: 'build-box' }, deps(server({ missing: true })).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_NOT_FOUND', details: { reason: 'not-installed' } } })
    expect((r as { error: { message: string } }).error.message).toContain('--remote-command')
  })
  // The real check (12-21): a server with the desktop app's deb has its `astera` on PATH, which is no command line.
  it("an astera there that gives no answer at the first step is not-installed, with --remote-command as the next step", async () => {
    const s = server({ notCli: true })
    const r = await add({ ssh: 'build-box' }, deps(s).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_NOT_FOUND', details: { reason: 'not-installed' } } })
    const message = (r as { error: { message: string } }).error.message
    expect(message).toContain('--remote-command')
    // Final review M4: what the server said, and the way on for a server with the app (docs: its own command line)
    expect(message).toContain('Missing X server or $DISPLAY')
    expect(message).toContain('Settings › CLI')
    expect(s.lines).toEqual([['version', '--json']])
  })
  it('another CLI protocol there is refused with the side to update', async () => {
    const r = await add({ ssh: 'build-box' }, deps(server({ protocol: CLI_PROTOCOL + 1 })).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_PROTOCOL_MISMATCH', details: { reason: 'cli-protocol' } } })
    expect((r as { error: { message: string } }).error.message).toMatch(/this computer/)
  })
  it("the server's pairing is named for this computer by its host name, quotes and all, whatever --name says", async () => {
    const s = server()
    await add({ ssh: 'build-box', name: 'Box' }, deps(s, { hostname: () => "Jane's PC" }).d)
    expect(s.lines.find((l) => l[1] === 'pair')).toEqual(['runtime', 'pair', '--json', '--name', "Jane's PC"])
  })
  // Release checks design §5.11: a Host this command started is not the service's, which only watches it; restarting the
  // unit left it as it was, with the short PATH of an SSH command. Lingering before the service: without it the service, and
  // the Host with it, ends at the logout from the very login these are typed in (final review I2)
  // RW-08 (docs/remote-checks.md): a login that fails says so with nothing of what a proxy command printed
  it('a login that fails shows no secret that ssh printed, in no part of the answer', async () => {
    const s = server({ unreachable: 'proxy: token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\nConnection closed by UNKNOWN port 65535\n' })
    const r = await add({ ssh: 'build-box' }, deps(s).d)
    expect(r).toMatchObject({ ok: false, error: { details: { reason: 'ssh-network' } } })
    expect(JSON.stringify(r)).not.toContain('ghp_')
    expect(JSON.stringify(r)).toContain('could not reach build-box over SSH')
  })
  // The package's own word on a computer it is not for (release checks design §5.7): installing it there again is no way out
  it('a server that is not x64 is told as that, and not sent to install the package', async () => {
    const r = await add({ ssh: 'pi' }, deps(server({ notX64: true })).d)
    expect(r).toMatchObject({ ok: false, error: { code: 'RUNTIME_NOT_FOUND', details: { reason: 'not-installed' } } })
    const { message } = (r as { error: { message: string } }).error
    expect(message).toBe('Astera does not run on pi: this package is for x64 computers, and this one is aarch64')
  })
  it("after a start, the server's agents and service checks come back, and the three steps that hand the Host to the service when its unit is installed", async () => {
    const s = server({ enabled: false })
    const r = await add({ ssh: 'build-box', start: true }, deps(s).d)
    expect(r).toMatchObject({
      ok: true,
      body: { started: true, server: { checks: [CHECKS[0], CHECKS[1]] }, nextSteps: ['astera host stop', 'loginctl enable-linger $USER', 'systemctl --user enable --now astera-runtime'] }
    })
    // The service started it: there is nothing left to do
    const active = server({ enabled: false, startedByService: true })
    const r1 = await add({ ssh: 'build-box', start: true, replace: true }, deps(active).d)
    expect(r1).toMatchObject({ ok: true, body: { started: true } })
    expect((r1 as { body: object }).body).not.toHaveProperty('nextSteps')
    const noUnit = server({ enabled: false, checks: [CHECKS[0], { id: 'service', status: 'warn', message: 'the astera-runtime user unit is not installed, so the Runtime does not start on its own' }] })
    const r2 = await add({ ssh: 'build-box', start: true, replace: true }, deps(noUnit).d)
    expect(r2).toMatchObject({ ok: true, body: { started: true } })
    expect((r2 as { body: Record<string, unknown> }).body).not.toHaveProperty('nextSteps')
  })
})

describe('pinHostKey (managed SSH design §2)', () => {
  it("writes Astera's own known_hosts, and a replace drops only that host's lines", async () => {
    await pinHostKey(dir, 'h', 22, `h ssh-ed25519 ${ED}`, { replace: false })
    await pinHostKey(dir, 'other', 2222, `[other]:2222 ssh-ed25519 ${ED}`, { replace: false })
    await pinHostKey(dir, 'h', 22, 'h ssh-ed25519 NEWKEY', { replace: true })
    const file = sshKnownHostsFile(dir)
    expect((await fs.readFile(file, 'utf8')).split('\n').filter((l) => l !== '')).toEqual([`[other]:2222 ssh-ed25519 ${ED}`, 'h ssh-ed25519 NEWKEY'])
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
  })
  // Found by the real sshd e2e (plan Task 7): the file's folder is the registry's secret store, which refuses a folder it
  // did not make itself (mode 755 there): the first pin made it, and the pairing then could not be kept
  it('leaves the runtimes folder one the registry still keeps a pairing in', async () => {
    await pinHostKey(dir, 'h', 22, `h ssh-ed25519 ${ED}`, { replace: false })
    const p = { runtimeId: 'rt_x', name: 'x', address: '127.0.0.1', port: 47831, fingerprint: FP, permission: 'read-only' as const, createdAt: 'x', lastSeenAt: null }
    await (await controllerRegistry(dir)).add(p, 'tok-x')
    expect(await (await controllerRegistry(dir)).token('rt_x')).toBe('tok-x')
  })
})

// R3 gap 2 (2026-12-22 design): the app's "켜기" turns a paired server's Astera on over its SSH route, at the address
// saved there
// Remote logs and diagnosis design §5.7: a read of the server's own command line, while its Astera is off
describe('askRuntimeOverSsh', () => {
  const target = { destination: 'srv' } as SshTarget
  const ARGS = ['runtime', 'logs', '--list', '--json']
  const ask = (ran: Awaited<ReturnType<SshPairDeps['run']>>, seen: unknown[] = []) => askRuntimeOverSsh(async (_t, args, o) => (seen.push([args, o.timeoutMs]), ran), target, ARGS, { timeoutMs: 5 })
  it('gives what the command answered, and its refusal with the code it has', async () => {
    const seen: unknown[] = []
    expect(await ask({ code: 0, stdout: JSON.stringify({ ok: true, data: { logs: [], total: 0 } }), stderr: '' }, seen)).toEqual({ ok: true, data: { logs: [], total: 0 } })
    expect(seen).toEqual([[ARGS, 5]])
    expect(await ask({ code: 4, stdout: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'no log is named "x"' } }), stderr: '' })).toMatchObject({ ok: false, code: 'NOT_FOUND', message: expect.stringContaining('no log is named') })
  })
  it('says why when ssh or the command gave nothing to read', async () => {
    expect(await ask(new RemoteError('RUNTIME_OFFLINE', 'no route'))).toMatchObject({ ok: false, code: 'RUNTIME_OFFLINE', message: 'no route' })
    expect(await ask({ code: 1, stdout: 'Welcome!', stderr: '' })).toMatchObject({ ok: false, code: 'FAILED' })
  })
})

describe('startRuntimeOverSsh', () => {
  // Remote update design §5.6: an older version was installed there over a newer one's records
  it('a start refused over a newer version’s records says both versions apart from the sentence', async () => {
    const target = { destination: 'srv' } as Parameters<typeof startRuntimeOverSsh>[1]
    const run: SshPairDeps['run'] = async (_t, args) =>
      args.includes('status')
        ? { code: 0, stdout: JSON.stringify({ ok: true, data: { enabled: true } }), stderr: '' }
        : { code: 6, stdout: JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'older', details: { code: 'RECORDS_NEWER', installed: '1.5.12', writtenBy: '1.6.0' } } }), stderr: '' }
    expect(await startRuntimeOverSsh(run, target, { timeoutMs: 30_000 })).toMatchObject({ ok: false, code: 'CONFLICT', recordsNewer: { installed: '1.5.12', writtenBy: '1.6.0' } })
    const other: SshPairDeps['run'] = async (_t, args) =>
      args.includes('status')
        ? { code: 0, stdout: JSON.stringify({ ok: true, data: { enabled: true } }), stderr: '' }
        : { code: 6, stdout: JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'x', details: { code: 'RECORDS_NEWER', installed: 7 } } }), stderr: '' }
    expect(await startRuntimeOverSsh(other, target, { timeoutMs: 30_000 })).not.toHaveProperty('recordsNewer')
  })

  const target = { destination: 'build-box' } as SshTarget
  /** Answers `runtime status` with `status`, and every other line with ok. */
  const server = (status: Record<string, unknown>) => {
    const lines: string[][] = []
    const run: SshPairDeps['run'] = async (_t, args) => (lines.push([...args]), args[1] === 'status' ? ok(status) : ok({ enabled: true, host: 'running' }))
    return { lines, run }
  }
  it('starts a Host that stopped as it was saved: Remote was already on, so nothing new is opened', async () => {
    const s = server({ enabled: true, host: 'not running', listen: '192.168.0.5', port: 7878 })
    expect(await startRuntimeOverSsh(s.run, target, { timeoutMs: 30_000 })).toEqual({ ok: true })
    expect(s.lines).toEqual([['runtime', 'status', '--json'], ['runtime', 'start', '--json']])
  })
  // R3 final review: as the first connection (addOverSsh) does, a press never opens a server to its network
  it('turns Remote that was off on on the server’s own loopback only', async () => {
    const s = server({ enabled: false, host: 'not running', listen: '127.0.0.1' })
    expect(await startRuntimeOverSsh(s.run, target, { timeoutMs: 30_000 })).toEqual({ ok: true })
    expect(s.lines).toEqual([['runtime', 'status', '--json'], ['runtime', 'start', '--json', '--listen', '127.0.0.1']])
  })
  it('refuses, running nothing, a Remote that was off with a network address saved', async () => {
    const s = server({ enabled: false, host: 'not running', listen: '0.0.0.0' })
    const r = await startRuntimeOverSsh(s.run, target, { timeoutMs: 30_000 })
    expect(r).toMatchObject({ ok: false, code: 'RUNTIME_OFFLINE' })
    expect((r as { message: string }).message).toContain('astera runtime start --listen 127.0.0.1')
    expect(s.lines).toEqual([['runtime', 'status', '--json']])
  })
  it('says why it could not', async () => {
    const refused = await startRuntimeOverSsh(async () => ({ code: 6, stdout: JSON.stringify({ ok: false, error: { code: 'FAILED', message: 'the Gateway did not listen' } }), stderr: '' }), target, { timeoutMs: 1 })
    expect(refused).toMatchObject({ ok: false, code: 'FAILED' })
    expect((refused as { message: string }).message).toContain('the Gateway did not listen')
    const unreachable = await startRuntimeOverSsh(async () => new RemoteError('RUNTIME_OFFLINE', 'no route', { reason: 'ssh-network' }), target, { timeoutMs: 1 })
    expect(unreachable).toMatchObject({ ok: false, code: 'RUNTIME_OFFLINE' })
  })
})

// Remote status design §7.10: the app's "Astera 끄기" runs the Runtime's own shutdown over the pairing's SSH route
describe('shutdownRuntimeOverSsh', () => {
  const target = { destination: 'build-box' } as SshTarget
  it('runs astera runtime shutdown --force --json there, once, with the time it was given', async () => {
    const ran: Array<{ args: string[]; timeoutMs: number }> = []
    const run: SshPairDeps['run'] = async (_t, args, o) => (ran.push({ args: [...args], timeoutMs: o.timeoutMs }), ok({ shutDown: true, host: 'stopped' }))
    expect(await shutdownRuntimeOverSsh(run, target, { timeoutMs: 60_000 })).toEqual({ ok: true })
    expect(ran).toEqual([{ args: ['runtime', 'shutdown', '--force', '--json'], timeoutMs: 60_000 }])
  })
  it("the Runtime's refusal comes back with its code and sentence", async () => {
    const refusing: SshPairDeps['run'] = async () => ({
      code: 6,
      stdout: JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'the Astera app is open on this computer and would start a Host again; close it there first' } }),
      stderr: ''
    })
    const r = await shutdownRuntimeOverSsh(refusing, target, { timeoutMs: 60_000 })
    expect(r).toMatchObject({ ok: false, code: 'CONFLICT' })
    expect((r as { message: string }).message).toContain('the Astera app is open on this computer')
  })
  it('a Host that did not leave in time there is the timeout it said', async () => {
    const slow: SshPairDeps['run'] = async () => ({
      code: 7,
      stdout: JSON.stringify({ ok: false, error: { code: 'TIMEOUT', message: 'the Runtime is marked shut down, but its Host did not leave within 35 s' } }),
      stderr: ''
    })
    expect(await shutdownRuntimeOverSsh(slow, target, { timeoutMs: 60_000 })).toMatchObject({ ok: false, code: 'TIMEOUT' })
  })
  it('an ssh that did not finish in time, or did not reach it, is that failure', async () => {
    const late = await shutdownRuntimeOverSsh(async () => new RemoteError('REMOTE_TIMEOUT', 'runtime shutdown on build-box did not finish within 60 s'), target, { timeoutMs: 60_000 })
    expect(late).toEqual({ ok: false, code: 'REMOTE_TIMEOUT', message: 'runtime shutdown on build-box did not finish within 60 s' })
    const unreachable = await shutdownRuntimeOverSsh(async () => new RemoteError('RUNTIME_OFFLINE', 'no route', { reason: 'ssh-network' }), target, { timeoutMs: 1 })
    expect(unreachable).toMatchObject({ ok: false, code: 'RUNTIME_OFFLINE' })
  })
  it('output that is no answer is a failure that quotes none of it', async () => {
    const r = await shutdownRuntimeOverSsh(async () => ({ code: 127, stdout: 'bash: astera: command not found', stderr: '' }), target, { timeoutMs: 1 })
    expect(r).toMatchObject({ ok: false, code: 'FAILED' })
    expect((r as { message: string }).message).not.toContain('command not found')
  })
})
