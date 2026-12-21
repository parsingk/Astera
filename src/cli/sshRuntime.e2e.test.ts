// Pairing with and reaching a Runtime through a real sshd (managed SSH design §5, plan Task 7). The unit tests drive
// every step with a scripted ssh; this one runs OpenSSH: a user-level sshd on 127.0.0.1, an ssh-agent holding the
// client key, and on the "server" side this build's CLI behind a wrapper given as --remote-command, in profiles of the
// test's own. Gated on ASTERA_SSH_E2E=1 and Linux, so `npm test` collects and skips it; CI runs it after the build and
// fails unless all five passed (.github/workflows/ci.yml, "SSH Runtime e2e (Linux)"). Locally, in a Linux clone:
// `npx electron-vite build`, then `ASTERA_SSH_E2E=1 npx vitest run src/cli/sshRuntime.e2e.test.ts`.
//
// The CLI runs on Electron as node where Electron is installed (CI: node-pty there is built for Electron, and the Host
// loads it at start), else on this node (a clone installed without Electron, whose node-pty is built for node).
//
// HOME is a folder of the test's for every Astera process, so nothing it starts writes into the real home. ssh reads
// the account's ~/.ssh from the password database, not $HOME, as it does for a person; the destination's port is one
// no known_hosts has seen.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const gate = process.env.ASTERA_SSH_E2E === '1' && process.platform === 'linux'
const cliBundle = fileURLToPath(new URL('../../out/main/cli.js', import.meta.url))
const SSHD = '/usr/sbin/sshd'
const STEP_MS = 120_000

type Ran = { code: number | null; stdout: string; stderr: string }
type Answer = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } }

const run = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 90_000): Promise<Ran> =>
  new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
  })

const answer = (r: Ran): Answer => {
  try {
    return JSON.parse(r.stdout) as Answer
  } catch {
    throw new Error(`not a JSON answer (exit ${r.code}):\n${r.stdout}\n${r.stderr}`)
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

const until = async (ok: () => boolean, what: string, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The shell's environment without anything that would make a child an agent session or point it at another Host. */
const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ASTERA_|CLAUDE|CODEX_|ELECTRON_)/.test(k)) env[k] = v
  return { ...env, ...extra }
}

/** Electron's binary when it is installed here, else this node. Its index.js downloads Electron when path.txt is
 *  missing, so that file is looked for first: the test never downloads anything. */
const executable = (): string => {
  const req = createRequire(import.meta.url)
  let dir: string
  try {
    dir = path.dirname(req.resolve('electron'))
  } catch {
    return process.execPath
  }
  if (!existsSync(path.join(dir, 'path.txt'))) return process.execPath
  const e = req('electron') as unknown
  return typeof e === 'string' && existsSync(e) ? e : process.execPath
}

const stop = async (c: ChildProcess | undefined): Promise<void> => {
  if (!c || c.exitCode !== null || c.signalCode !== null) return
  const gone = new Promise<void>((r) => c.once('exit', () => r()))
  c.kill('SIGTERM')
  await gone
}

describe.runIf(gate)('runtimes add --ssh against a real sshd (managed SSH design §5)', () => {
  let tmp = ''
  let exec = ''
  let user = ''
  let hostFp = ''
  let sshPort = 0
  let dest = ''
  let agentSock = ''
  let controllerEnv: NodeJS.ProcessEnv = {}
  const children: ChildProcess[] = []
  const servers: Array<{ wrapper: string; port: number }> = []
  let mainSshd: ChildProcess | undefined

  const startSshd = async (name: string, port: number, hostKey: string, forwarding: boolean): Promise<ChildProcess> => {
    const cfg = path.join(tmp, `sshd-${name}.conf`)
    await fs.writeFile(
      cfg,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${hostKey}`,
        `PidFile ${path.join(tmp, `sshd-${name}.pid`)}`,
        `AuthorizedKeysFile ${path.join(tmp, 'authorized_keys')}`,
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        // The temp folder's parents are world-writable (/tmp), which StrictModes refuses for an authorized_keys there
        'StrictModes no',
        'AllowAgentForwarding no',
        'X11Forwarding no',
        `AllowTcpForwarding ${forwarding ? 'yes' : 'no'}`,
        ''
      ].join('\n')
    )
    const child = spawn(SSHD, ['-D', '-e', '-f', cfg], { stdio: ['ignore', 'ignore', 'pipe'] })
    children.push(child)
    let log = ''
    let exited: string | null = null
    child.stderr?.on('data', (d: Buffer) => (log += d.toString()))
    child.once('exit', (c, s) => (exited = `exit ${c ?? s}`))
    await until(() => /Server listening on/.test(log) || exited !== null, `sshd ${name}`)
    if (exited !== null) throw new Error(`sshd ${name} did not start (${exited}):\n${log}`)
    return child
  }

  const makeServer = async (name: string): Promise<{ wrapper: string; port: number }> => {
    const dir = path.join(tmp, name)
    const home = path.join(dir, 'home')
    const config = path.join(dir, 'config')
    await fs.mkdir(home, { recursive: true })
    await fs.mkdir(config, { recursive: true })
    const wrapper = path.join(dir, 'astera')
    const lines = ['#!/bin/sh', `export HOME=${sh(home)}`, `export XDG_CONFIG_HOME=${sh(config)}`]
    if (exec !== process.execPath) lines.push('export ELECTRON_RUN_AS_NODE=1')
    lines.push(`exec ${sh(exec)} ${sh(cliBundle)} "$@"`, '')
    await fs.writeFile(wrapper, lines.join('\n'), { mode: 0o755 })
    return { wrapper, port: await freePort() }
  }

  /** The server's own CLI, run here directly as a person on the server would. */
  const onServer = (s: { wrapper: string }, args: string[]): Promise<Ran> => run(s.wrapper, args, cleanEnv())
  const controller = (args: string[]): Promise<Ran> => run(exec, [cliBundle, ...args], controllerEnv)
  const listening = async (): Promise<string[]> =>
    (await run('ss', ['-Hltn'], cleanEnv())).stdout
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[3])
      .filter((a): a is string => typeof a === 'string' && a !== '')

  beforeAll(async () => {
    if (!existsSync(cliBundle)) throw new Error(`${cliBundle} is missing: run npx electron-vite build first`)
    exec = executable()
    user = os.userInfo().username
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-ssh-e2e-'))
    for (const k of ['host', 'host2', 'client'])
      expect((await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `e2e-${k}`, '-f', path.join(tmp, k)], cleanEnv())).code).toBe(0)
    await fs.copyFile(path.join(tmp, 'client.pub'), path.join(tmp, 'authorized_keys'))
    hostFp = (await run('ssh-keygen', ['-l', '-E', 'sha256', '-f', path.join(tmp, 'host.pub')], cleanEnv())).stdout.split(/\s+/)[1] ?? ''
    expect(hostFp).toMatch(/^SHA256:/)

    sshPort = await freePort()
    mainSshd = await startSshd('main', sshPort, path.join(tmp, 'host'), true)
    dest = `ssh://${user}@127.0.0.1:${sshPort}`

    // An agent holding the client key, as a person's would; ssh finds it through SSH_AUTH_SOCK
    agentSock = path.join(tmp, 'agent.sock')
    children.push(spawn('ssh-agent', ['-D', '-a', agentSock], { stdio: 'ignore' }))
    await until(() => existsSync(agentSock), 'ssh-agent')
    expect((await run('ssh-add', ['-q', path.join(tmp, 'client')], cleanEnv({ SSH_AUTH_SOCK: agentSock }))).code).toBe(0)

    // Server 1 has Remote on; server 2 had it on once (so its port is saved) and is off now
    servers.push(await makeServer('server1'), await makeServer('server2'))
    for (const s of servers) {
      const started = answer(await onServer(s, ['runtime', 'start', '--listen', '127.0.0.1', '--port', String(s.port), '--json']))
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true })
    }
    expect(answer(await onServer(servers[1], ['runtime', 'stop', '--json']))).toMatchObject({ ok: true })

    const home = path.join(tmp, 'controller', 'home')
    const config = path.join(tmp, 'controller', 'config')
    await fs.mkdir(home, { recursive: true })
    await fs.mkdir(config, { recursive: true })
    controllerEnv = cleanEnv({
      HOME: home,
      XDG_CONFIG_HOME: config,
      SSH_AUTH_SOCK: agentSock,
      ...(exec !== process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {})
    })
  }, 240_000)

  afterAll(async () => {
    for (const s of servers) await onServer(s, ['host', 'stop', '--json'])
    if (controllerEnv.XDG_CONFIG_HOME) await controller(['host', 'stop', '--json'])
    for (const c of children) await stop(c)
    if (tmp) await fs.rm(tmp, { recursive: true, force: true })
  }, 120_000)

  it(
    'an unknown host key is refused with its fingerprint, then confirmed and paired',
    async () => {
      const add = ['runtimes', 'add', '--ssh', dest, '--remote-command', servers[0].wrapper, '--name', 'box', '--json']
      const refused = await controller(add)
      const r = answer(refused)
      expect(r, refused.stderr).toMatchObject({ ok: false, error: { code: 'RUNTIME_AUTH_FAILED', details: { reason: 'ssh-host-key-unknown' } } })
      expect(JSON.stringify(r.error?.details)).toContain(hostFp)
      expect(refused.code).toBe(5)

      const paired = await controller([...add, '--host-key', hostFp])
      expect(answer(paired), paired.stdout + paired.stderr).toMatchObject({ ok: true })
      // The code went from one ssh to the next inside this process: it is never printed
      expect(paired.stdout + paired.stderr).not.toMatch(/astera-pair:/)
      const list = answer(await controller(['runtimes', 'list', '--json']))
      expect(list.data?.items, JSON.stringify(list.data)).toEqual([
        expect.objectContaining({ name: 'box', address: '127.0.0.1', port: servers[0].port, ssh: expect.objectContaining({ destination: dest, hostKey: hostFp }) })
      ])
    },
    STEP_MS
  )

  it(
    'a command reaches the Runtime through ssh',
    async () => {
      const before = await listening()
      const r = await controller(['--runtime', 'box', 'projects', 'list', '--json'])
      expect(answer(r), r.stdout + r.stderr).toMatchObject({ ok: true })
      // Both ends share this machine, so this catches a port left open after the command (a -L forward, a master
      // connection), not one held only while it ran; the argv is pinned in sshTransport.test.ts
      expect((await listening()).filter((a) => !before.includes(a))).toEqual([])
    },
    STEP_MS
  )

  it(
    'Remote off is refused without --start and paired with it',
    async () => {
      const add = ['runtimes', 'add', '--ssh', dest, '--remote-command', servers[1].wrapper, '--name', 'box2', '--json']
      const off = await controller(add)
      expect(answer(off), off.stdout + off.stderr).toMatchObject({ ok: false, error: { details: { reason: 'remote-off' } } })

      const on = await controller([...add, '--start'])
      expect(answer(on), on.stdout + on.stderr).toMatchObject({ ok: true, data: { started: true } })
      expect(answer(await onServer(servers[1], ['runtime', 'status', '--json'])).data).toMatchObject({ enabled: true, listen: '127.0.0.1', port: servers[1].port })
      const r = await controller(['--runtime', 'box2', 'projects', 'list', '--json'])
      expect(answer(r), r.stdout + r.stderr).toMatchObject({ ok: true })
    },
    STEP_MS
  )

  it(
    'a changed host key is refused',
    async () => {
      await stop(mainSshd)
      mainSshd = await startSshd('main', sshPort, path.join(tmp, 'host2'), true)
      const r = await controller(['--runtime', 'box', 'projects', 'list', '--json'])
      expect(answer(r), r.stdout + r.stderr).toMatchObject({ ok: false, error: { code: 'RUNTIME_IDENTITY_CHANGED', details: { reason: 'ssh-host-key-changed' } } })
    },
    STEP_MS
  )

  it(
    'a server that forbids forwarding is refused before a code is made',
    async () => {
      const port = await freePort()
      await startSshd('noforward', port, path.join(tmp, 'host'), false)
      const pairings = async (): Promise<unknown> => answer(await onServer(servers[0], ['runtime', 'status', '--json'])).data?.pairings
      expect(await pairings()).toEqual([])
      const r = await controller([
        'runtimes', 'add', '--ssh', `ssh://${user}@127.0.0.1:${port}`, '--remote-command', servers[0].wrapper, '--host-key', hostFp, '--name', 'box3', '--json'
      ])
      expect(answer(r), r.stdout + r.stderr).toMatchObject({ ok: false, error: { code: 'RUNTIME_PERMISSION_DENIED', details: { reason: 'ssh-forwarding-refused' } } })
      expect(await pairings()).toEqual([])
    },
    STEP_MS
  )
})
