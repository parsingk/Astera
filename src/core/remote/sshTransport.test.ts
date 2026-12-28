import { describe, it, expect, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import tls from 'node:tls'
import { generateKeyPairSync } from 'node:crypto'
import { buildCertificate, certificatePem, spkiSha256 } from './cert'
import { connectRuntime, RemoteError } from './client'
import { offerAuthSock, openSshForward, openSshPortForward, runOverSsh, scanHostKeys, sshConfigOf, sshEnv, SSH_CONNECT_TIMEOUT_S, type SshRunner } from './sshTransport'
import { sshForwardOptions, type SshConfig } from './sshRoute'
import { existsSync, promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SshTarget } from './link'

const identity = (() => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 'rt_ssh', san: '127.0.0.1', now: new Date() })),
    pin: spkiSha256(publicKey)
  }
})()
const HELLO = {
  t: 'hello', runtimeId: 'rt_ssh', displayName: 'build-box', asteraVersion: '1.5.11', hostProtocol: 4, gatewayProtocol: 1, bootId: 'b',
  platform: 'linux', pathStyle: 'posix', permission: 'full-control', capabilities: []
}
const servers: tls.Server[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r))
})
/** The Gateway as the server's loopback has it: a TLS server that answers the sign-in with a hello. */
async function gateway(): Promise<number> {
  const server = tls.createServer({ key: identity.key, cert: identity.cert, minVersion: 'TLSv1.3' }, (s) => {
    s.on('error', () => {})
    s.once('data', () => s.write(`${JSON.stringify(HELLO)}\n`))
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return (server.address() as { port: number }).port
}

/** A child process as spawn gives one: stdio streams, `spawn`, `close` and `kill`. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  exitCode: number | null = null
  private done = false
  kill(): boolean {
    this.killed = true
    this.finish(null)
    return true
  }
  finish(code: number | null, stderr = ''): void {
    if (this.done) return
    this.done = true
    if (stderr !== '') this.stderr.write(stderr)
    this.exitCode = code
    for (const s of [this.stdout, this.stderr]) if (!s.writableEnded) s.end()
    setImmediate(() => {
      // As node does when a child exits (child_process onexit): its stdin is destroyed, a writer's pipe gone
      this.stdin.destroy()
      this.emit('exit', code, code === null ? 'SIGTERM' : null)
      this.emit('close', code, code === null ? 'SIGTERM' : null)
    })
  }
}

const G = 'user u\nhostname build-box\nport 22\nproxyjump none\nuserknownhostsfile /home/u/.ssh/known_hosts\n'
const ssh: SshTarget = { destination: 'build-box', knownHostsFile: '/p/runtimes/ssh_known_hosts' }

/** A runner whose `ssh -G` answers G and whose every other ssh is `run(child, argv)`. ENOENT when `missing`; a
 *  configuration ssh cannot read, which it says as `configSays`. */
function runner(run: (c: FakeChild, argv: string[]) => void, o: { missing?: boolean; configSays?: string } = {}) {
  const calls: Array<{ cmd: string; argv: string[] }> = []
  const children: FakeChild[] = []
  const r: SshRunner = {
    program: (name) => `/usr/bin/${name}`,
    spawn: ((cmd: string, argv: string[]) => {
      const c = new FakeChild()
      calls.push({ cmd, argv })
      children.push(c)
      setImmediate(() => {
        if (o.missing) return void c.emit('error', Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' }))
        c.emit('spawn')
        if (argv.includes('-G')) {
          if (o.configSays !== undefined) return void c.finish(255, o.configSays)
          c.stdout.write(G)
          c.finish(0)
        } else run(c, argv)
      })
      return c
    }) as unknown as SshRunner['spawn']
  }
  return { r, calls, children }
}
/** Pipes a forward to the real Gateway, as `ssh -W` does. */
const forwardTo = (port: number) => (c: FakeChild) => {
  const sock = net.connect(port, '127.0.0.1')
  sock.on('error', () => {})
  sock.pipe(c.stdout)
  c.stdin.pipe(sock)
  sock.on('close', () => c.finish(0))
  c.on('close', () => sock.destroy())
}

describe('ssh -W (managed SSH design §4)', () => {
  it('the forward runs ssh with the options, -W and the destination last', async () => {
    const h = runner((c) => c.finish(0))
    const f = await openSshForward(h.r, ssh, { host: '127.0.0.1', port: 47831 })
    f.close()
    expect(h.calls[0]).toEqual({ cmd: '/usr/bin/ssh', argv: ['-G', 'build-box'] })
    const argv = h.calls[1].argv
    expect(argv.slice(-3)).toEqual(['-W', '127.0.0.1:47831', 'build-box'])
    expect(argv).toContain('UserKnownHostsFile="/home/u/.ssh/known_hosts" "/p/runtimes/ssh_known_hosts"')
    expect(argv).toContain('StrictHostKeyChecking=yes')
    expect(argv).toContain('BatchMode=yes')
  })
  it('an IPv6 Gateway address is bracketed for -W', async () => {
    const h = runner((c) => c.finish(0))
    ;(await openSshForward(h.r, ssh, { host: '::1', port: 47831 })).close()
    expect(h.calls[1].argv.slice(-3)).toEqual(['-W', '[::1]:47831', 'build-box'])
  })
  it("TLS runs over the child's stdio, pinned as a direct link is", async () => {
    const port = await gateway()
    const h = runner(forwardTo(port))
    const link = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h.r })
    await expect(link.auth('t', {})).resolves.toMatchObject({ runtimeId: 'rt_ssh' })
    link.close()
  })
  it('a different key at the end of the forward is still refused by the pin', async () => {
    const port = await gateway()
    const h = runner(forwardTo(port))
    await expect(connectRuntime({ host: '127.0.0.1', port: 47831, pin: 'X'.repeat(43), ssh, sshRunner: h.r })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CHANGED' })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.children[1].killed || h.children[1].exitCode !== null).toBe(true)
  })
  it('an ssh that exits before TLS is the classified failure', async () => {
    const h = runner((c) => c.finish(255, 'No ED25519 host key is known for build-box and you have requested strict checking.\r\nHost key verification failed.\r\n'))
    const e = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h.r }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(RemoteError)
    expect(e).toMatchObject({ code: 'RUNTIME_AUTH_FAILED', reason: 'ssh-host-key-unknown' })
    expect((e as Error).message).toContain('build-box')
  })
  // As a real sshd answers (plan Task 7): the TLS hello is already in ssh's stdin when the server refuses the forward.
  // The second TLS error that ended the CLI there needs real pipes to appear: pin.test.ts reproduces it.
  it('a forward the server refuses after the TLS hello was sent is the classified failure, and nothing is thrown at the process', async () => {
    const h = runner((c) => {
      c.stdin.once('data', () =>
        setTimeout(() => c.finish(255, 'channel 0: open failed: administratively prohibited: open failed\r\nstdio forwarding failed\r\n'), 20)
      )
    })
    const thrown: unknown[] = []
    const catchIt = (e: unknown): void => void thrown.push(e)
    process.on('uncaughtException', catchIt)
    try {
      const e = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h.r }).catch((x: unknown) => x)
      expect(e).toMatchObject({ code: 'RUNTIME_PERMISSION_DENIED', reason: 'ssh-forwarding-refused' })
      await new Promise((r) => setTimeout(r, 100))
      expect(thrown).toEqual([])
    } finally {
      process.off('uncaughtException', catchIt)
    }
  })
  it('no ssh on this computer is ssh-missing', async () => {
    const h = runner(() => {}, { missing: true })
    const e = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h.r }).catch((x: unknown) => x)
    expect(e).toMatchObject({ code: 'RUNTIME_OFFLINE', reason: 'ssh-missing' })
    expect((e as Error).message).toMatch(/OpenSSH/)
  })
  it('closing the link ends the ssh child, and a child that dies ends the link', async () => {
    const port = await gateway()
    const h = runner(forwardTo(port))
    const link = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h.r })
    link.close()
    await new Promise((r) => setTimeout(r, 20))
    expect(h.children[1].killed || h.children[1].exitCode !== null).toBe(true)

    const h2 = runner(forwardTo(port))
    const link2 = await connectRuntime({ host: '127.0.0.1', port: 47831, pin: identity.pin, ssh, sshRunner: h2.r })
    h2.children[1].finish(255, 'Timeout, server build-box not responding.\n')
    await expect(link2.closed).resolves.toBeDefined()
  })
})

// Remote preview design §7.4: one ssh that keeps a port of the server on this computer's loopback for as long as it is asked to
describe('ssh -N -L (remote preview design §7.4)', () => {
  const port = { local: 5174, ipv6: true, target: 'localhost', port: 5173 }
  const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))
  it('runs ssh with the forward options, no command, one listener per loopback family and the destination last', async () => {
    const h = runner(() => {})
    const f = await openSshPortForward(h.r, ssh, port)
    expect(h.calls[0]).toEqual({ cmd: '/usr/bin/ssh', argv: ['-G', 'build-box'] })
    expect(h.calls[1].argv).toEqual([
      ...sshForwardOptions({ knownHostsFiles: ['/home/u/.ssh/known_hosts', '/p/runtimes/ssh_known_hosts'], connectTimeoutS: SSH_CONNECT_TIMEOUT_S }),
      '-N',
      '-L',
      '127.0.0.1:5174:localhost:5173',
      '-L',
      '[::1]:5174:localhost:5173',
      'build-box'
    ])
    expect(h.calls[1].argv.some((a) => a.startsWith('ClearAllForwardings'))).toBe(false)
    expect(h.calls[1].argv).toContain('GatewayPorts=no')
    f.close()
  })
  it('gives ssh no stdin to read', async () => {
    const seen: unknown[] = []
    const h = runner(() => {})
    const spawn = h.r.spawn as unknown as (cmd: string, argv: string[], o: unknown) => unknown
    h.r.spawn = ((cmd: string, argv: string[], o: unknown) => {
      seen.push(o)
      return spawn(cmd, argv, o)
    }) as unknown as SshRunner['spawn']
    ;(await openSshPortForward(h.r, ssh, port)).close()
    expect(seen[1]).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  })
  // Review Focus 1: stderr arrives in pieces
  it('hands over whole lines, however the chunks fall', async () => {
    const h = runner((c) => {
      c.stderr.write('bind [127.0.0.1]:51')
      setTimeout(() => c.stderr.write('74: Address already in use\r\nchannel 3: open failed: connect failed: Connection refused\n'), 5)
      setTimeout(() => c.stderr.write('channel 4: open failed: administratively prohibited: open failed\nhalf'), 10)
    })
    const f = await openSshPortForward(h.r, ssh, port)
    const lines: string[] = []
    f.onLine((l) => lines.push(l))
    await tick(30)
    expect(lines).toEqual([
      'bind [127.0.0.1]:5174: Address already in use',
      'channel 3: open failed: connect failed: Connection refused',
      'channel 4: open failed: administratively prohibited: open failed'
    ])
    h.children[1].finish(255)
    await f.ended
    expect(lines[3]).toBe('half')
  })
  it('keeps the lines that came before anyone listened', async () => {
    const h = runner((c) => c.stderr.write('bind [127.0.0.1]:5174: Address already in use\n'))
    const f = await openSshPortForward(h.r, ssh, port)
    await tick(10)
    const lines: string[] = []
    f.onLine((l) => lines.push(l))
    expect(lines).toEqual(['bind [127.0.0.1]:5174: Address already in use'])
    f.close()
  })
  it('an ssh that could not sign in ends with that reason', async () => {
    const h = runner((c) => c.finish(255, 'u@build-box: Permission denied (publickey).\r\n'))
    const f = await openSshPortForward(h.r, ssh, port)
    await expect(f.ended).resolves.toMatchObject({ code: 'RUNTIME_AUTH_FAILED', reason: 'ssh-auth' })
  })
  it('an unknown or changed host key ends with its own reason', async () => {
    const h = runner((c) => c.finish(255, 'No ED25519 host key is known for build-box and you have requested strict checking.\r\nHost key verification failed.\r\n'))
    await expect((await openSshPortForward(h.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-host-key-unknown' })
    const h2 = runner((c) => c.finish(255, '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\n'))
    await expect((await openSshPortForward(h2.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-host-key-changed' })
  })
  // A refused or forbidden channel is about one connection of the page's, not about why ssh ended: read as the end's
  // reason it would say the server's Astera is off, or that the server forbids forwarding
  it('a connection that drops after channel and bind lines is a lost connection, not what those lines said', async () => {
    const h = runner((c) => {
      c.stderr.write('bind [127.0.0.1]:5432: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 5432\nCould not request local forwarding.\n')
      c.stderr.write('channel 3: open failed: connect failed: Connection refused\nchannel 4: open failed: administratively prohibited: open failed\n')
      setTimeout(() => c.finish(255, 'Timeout, server build-box not responding.\r\n'), 5)
    })
    const e = await (await openSshPortForward(h.r, ssh, port)).ended
    expect(e).toMatchObject({ code: 'RUNTIME_OFFLINE', reason: 'ssh-network' })
    expect(e?.message).toContain('Timeout, server build-box not responding.')
  })
  it('an end with nothing said is a lost connection too', async () => {
    const h = runner((c) => c.finish(255, 'channel 3: open failed: connect failed: Connection refused\n'))
    await expect((await openSshPortForward(h.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-network' })
    const h2 = runner((c) => c.finish(null))
    await expect((await openSshPortForward(h2.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-network' })
  })
  it('keeps the head and the tail of a long stderr, so the reason is found at either end', async () => {
    const noise = 'debug1: channel 9: free: direct-tcpip\n'.repeat(1200)
    const h = runner((c) => {
      c.stderr.write(noise)
      c.finish(255, 'u@build-box: Permission denied (publickey).\n')
    })
    await expect((await openSshPortForward(h.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-auth' })
    const h2 = runner((c) => {
      c.stderr.write('Host key verification failed.\n' + noise)
      c.finish(255)
    })
    await expect((await openSshPortForward(h2.r, ssh, port)).ended).resolves.toMatchObject({ reason: 'ssh-host-key-unknown' })
  })
  it('close ends the child, and that end has no reason', async () => {
    const h = runner(() => {})
    const f = await openSshPortForward(h.r, ssh, port)
    f.close()
    await expect(f.ended).resolves.toBeNull()
    expect(h.children[1].killed).toBe(true)
    f.close()
  })
  it('a clean exit has no reason', async () => {
    const h = runner((c) => c.finish(0))
    await expect((await openSshPortForward(h.r, ssh, port)).ended).resolves.toBeNull()
  })
  it('no ssh on this computer is ssh-missing', async () => {
    const h = runner(() => {}, { missing: true })
    await expect(openSshPortForward(h.r, ssh, port)).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE', reason: 'ssh-missing' })
  })
})

describe('runOverSsh (managed SSH design §3)', () => {
  it('runs the quoted line on the server and returns its output and exit', async () => {
    const h = runner((c) => {
      c.stdout.write('{"version":"1.5.11"}')
      c.finish(0)
    })
    const r = await runOverSsh(h.r, { ...ssh, remoteCommand: '/opt/my tools/astera' }, ['version', '--json'], { timeoutMs: 5000 })
    expect(r).toEqual({ code: 0, stdout: '{"version":"1.5.11"}', stderr: '' })
    expect(h.calls[1].argv.slice(-2)).toEqual(['build-box', `'/opt/my tools/astera' 'version' '--json'`])
    expect(h.calls[1].argv).not.toContain('-W')
  })
  it("the program's own failure comes back as its exit, and ssh's as a RemoteError", async () => {
    const own = runner((c) => {
      c.stdout.write('{"error":{"code":"FAILED"}}')
      c.finish(1)
    })
    expect(await runOverSsh(own.r, ssh, ['runtime', 'status', '--json'], { timeoutMs: 5000 })).toMatchObject({ code: 1 })
    const missing = runner((c) => c.finish(127, 'bash: line 1: astera: command not found\n'))
    expect(await runOverSsh(missing.r, ssh, ['version'], { timeoutMs: 5000 })).toMatchObject({ code: 'RUNTIME_NOT_FOUND', reason: 'not-installed' })
    const auth = runner((c) => c.finish(255, 'u@build-box: Permission denied (publickey).\n'))
    expect(await runOverSsh(auth.r, ssh, ['version'], { timeoutMs: 5000 })).toMatchObject({ code: 'RUNTIME_AUTH_FAILED', reason: 'ssh-auth' })
  })
  it('a run past its time is killed and answers REMOTE_TIMEOUT', async () => {
    const h = runner(() => {})
    const r = await runOverSsh(h.r, ssh, ['version'], { timeoutMs: 30 })
    expect(r).toMatchObject({ code: 'REMOTE_TIMEOUT' })
    expect(h.children[1].killed).toBe(true)
  })
  it('sshConfigOf reads ssh -G, and no ssh is ssh-missing', async () => {
    expect(await sshConfigOf(runner(() => {}).r, 'build-box')).toMatchObject({ hostname: 'build-box', port: 22, proxyJump: null })
    expect(await sshConfigOf(runner(() => {}, { missing: true }).r, 'build-box')).toMatchObject({ code: 'RUNTIME_OFFLINE', reason: 'ssh-missing' })
  })
  // Remote verification design F7
  it('sshConfigOf shows what ssh said of a configuration it cannot read, without a secret in it', async () => {
    const r = await sshConfigOf(runner(() => {}, { configSays: '/home/u/.ssh/config line 3: Bad option token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n' }).r, 'build-box')
    expect(r).toMatchObject({ reason: 'ssh-network' })
    expect((r as Error).message).toContain('ssh could not read its configuration for build-box: /home/u/.ssh/config line 3: Bad option')
    expect((r as Error).message).not.toContain('ghp_')
  })
})

describe('scanHostKeys (managed SSH design §2)', () => {
  const cfg: SshConfig = { hostname: '127.0.0.1', user: 'u', port: 47822, proxyJump: null, proxyCommand: null, hostKeyAlias: null, knownHostsFiles: [] }
  const KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAINDrlqDOMrLWriT3/Oo3ItU+y25NB4MFwl6BR5+V739M'
  const FPR = 'SHA256:gUvS73naWf3p4Jty+GiqqrdVJBhG7k2ZkbjUWeSAszY'
  const optionValue = (argv: string[], name: string): string | undefined => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1)
  it("uses ssh-keyscan's keys when it reads some", async () => {
    const h = runner((c) => {
      c.stdout.write(`[127.0.0.1]:47822 ssh-ed25519 ${KEY}\n`)
      c.finish(0)
    })
    expect(await scanHostKeys(h.r, cfg, 5000)).toEqual([{ type: 'ssh-ed25519', key: KEY, fingerprint: FPR }])
    expect(h.calls.map((c) => c.cmd)).toEqual(['/usr/bin/ssh-keyscan'])
  })
  // Found by the real check (plan Task 9): Windows' OpenSSH 9.5 ssh-keyscan offers sntrup761x25519, which its build lacks,
  // and Ubuntu 22.04's sshd picks it: "choose_kex: unsupported KEX method", and no key. ssh itself offers what it has.
  it('reads the keys with ssh itself when ssh-keyscan reads none, offering no key, password or agent', async () => {
    const h = runner((c, argv) => {
      if (!argv.includes('-N')) {
        c.stdout.write('# 127.0.0.1:47822 SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.16\n')
        c.finish(1, 'choose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com\r\n')
        return
      }
      if (optionValue(argv, 'HostKeyAlgorithms') !== 'ssh-ed25519')
        return c.finish(255, 'Unable to negotiate with 127.0.0.1 port 47822: no matching host key type found.\r\n')
      const file = JSON.parse(optionValue(argv, 'UserKnownHostsFile') ?? '""') as string
      void fsp.writeFile(file, `[127.0.0.1]:47822 ssh-ed25519 ${KEY}\n`).then(() => c.finish(255, 'u@127.0.0.1: Permission denied (publickey).\r\n'))
    })
    expect(await scanHostKeys(h.r, cfg, 5000)).toEqual([{ type: 'ssh-ed25519', key: KEY, fingerprint: FPR }])
    const probes = h.calls.filter((c) => c.cmd === '/usr/bin/ssh')
    expect(probes.map((p) => optionValue(p.argv, 'HostKeyAlgorithms'))).toEqual(['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512'])
    for (const p of probes) {
      for (const o of ['BatchMode=yes', 'StrictHostKeyChecking=accept-new', 'PubkeyAuthentication=no', 'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no', 'IdentityAgent=none', 'PreferredAuthentications=publickey', 'ControlMaster=no'])
        expect(p.argv, o).toContain(o)
      expect(p.argv.slice(-6)).toEqual(['-p', '47822', '-l', 'u', '--', '127.0.0.1'])
    }
    // The throwaway known_hosts goes with the scan
    expect(existsSync(path.dirname(JSON.parse(optionValue(probes[0].argv, 'UserKnownHostsFile') ?? '""') as string))).toBe(false)
  })
  // Final review M-6, graded up: on Windows a probe killed at its deadline can still hold its file for a moment
  it('a throwaway folder that cannot be removed does not replace the keys read', async () => {
    const rm = vi.spyOn(fsp, 'rm').mockRejectedValue(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }))
    try {
      const h = runner((c, argv) => {
        if (!argv.includes('-N')) return c.finish(1, 'choose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com\r\n')
        if (optionValue(argv, 'HostKeyAlgorithms') !== 'ssh-ed25519') return c.finish(255, 'no matching host key type found\r\n')
        const file = JSON.parse(optionValue(argv, 'UserKnownHostsFile') ?? '""') as string
        void fsp.writeFile(file, `[127.0.0.1]:47822 ssh-ed25519 ${KEY}\n`).then(() => c.finish(255, 'Permission denied (publickey).\r\n'))
      })
      expect(await scanHostKeys(h.r, cfg, 5000)).toEqual([{ type: 'ssh-ed25519', key: KEY, fingerprint: FPR }])
    } finally {
      rm.mockRestore()
    }
  })
})

// Final review I-2: ssh sends LANG and LC_* to a server that accepts them (Debian's and macOS's ssh_config, Ubuntu's
// sshd_config), and a Host started with --start keeps them: a forced C locale garbled every terminal there
describe('the environment ssh runs in', () => {
  // A Host a service started has no ssh-agent of its own: the person's, named by the app or CLI that attached (several-remotes §11)
  it('has the ssh-agent it was offered, unless it has one', () => {
    expect(sshEnv({ A: '1' })).toEqual({ A: '1' })
    offerAuthSock('/run/user/1000/agent')
    expect(sshEnv({ A: '1' })).toEqual({ A: '1', SSH_AUTH_SOCK: '/run/user/1000/agent' })
    expect(sshEnv({ SSH_AUTH_SOCK: '/own' })).toEqual({ SSH_AUTH_SOCK: '/own' })
  })
  // An agent's own shell runs the CLI too, with whatever its environment names: it fills a gap and replaces nothing that works
  it('keeps the one the app named, or that still is there, when another client names one', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'astera-agent-'))
    try {
      const [first, other] = [path.join(dir, 'first'), path.join(dir, 'other')]
      await fsp.writeFile(first, '')
      const now = (): string | undefined => sshEnv({}).SSH_AUTH_SOCK
      offerAuthSock(first, true)
      offerAuthSock(other)
      expect(now()).toBe(first)
      await fsp.rm(first)
      offerAuthSock(other)
      expect(now()).toBe(other)
      await fsp.writeFile(other, '')
      offerAuthSock(first, true)
      expect(now()).toBe(first)
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })
  it("is this process's own, its locale untouched", async () => {
    const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL }
    process.env.LANG = 'ko_KR.UTF-8'
    delete process.env.LC_ALL
    try {
      const envs: NodeJS.ProcessEnv[] = []
      const r: SshRunner = {
        program: (name) => `/usr/bin/${name}`,
        spawn: ((cmd: string, argv: string[], opts: { env?: NodeJS.ProcessEnv }) => {
          envs.push(opts.env ?? process.env)
          const c = new FakeChild()
          setImmediate(() => {
            c.emit('spawn')
            c.stdout.write(G)
            c.finish(0)
          })
          return c
        }) as unknown as SshRunner['spawn']
      }
      await sshConfigOf(r, 'build-box')
      expect(envs).toHaveLength(1)
      expect(envs[0].LANG).toBe('ko_KR.UTF-8')
      expect(envs[0].LC_ALL).toBeUndefined()
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })
})
