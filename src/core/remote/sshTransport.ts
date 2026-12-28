// The system OpenSSH as a transport (managed SSH design §1, §3, §4): `ssh -G` for what the person's config resolves to,
// `ssh -W` whose stdio carries the pinned TLS link, a command run on the server for pairing, and `ssh -N -L` that keeps
// one port of the server on this computer's loopback for a preview tab (remote preview design §7.4). Every failure is a
// RemoteError with its §5 reason; nothing here prints or passes a secret.
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { RemoteError } from './client'
import type { SshTarget } from './link'
import { forwardArgs } from './previewForward'
import {
  classifySsh,
  optionWord,
  parseKeyscan,
  parseSshG,
  plainSshLine,
  remoteLine,
  SSH_REASON_CODE,
  sshForwardOptions,
  sshOptions,
  sshProgram,
  type ScannedKey,
  type SshConfig,
  type SshReason
} from './sshRoute'

/** How ssh is found and started; a seam for the tests. */
export interface SshRunner {
  program(name: 'ssh' | 'ssh-keyscan'): string
  spawn: typeof spawn
}

const programs = new Map<string, string>()
export const defaultSshRunner: SshRunner = {
  program: (name) => {
    let p = programs.get(name)
    if (p === undefined) programs.set(name, (p = sshProgram(process.platform, process.env, existsSync, name)))
    return p
  },
  spawn
}

/** ssh's own TCP connect and banner wait, in seconds: within the link's own connect deadline. */
export const SSH_CONNECT_TIMEOUT_S = 10
/** How long `ssh -G` may take: it reads files only. */
const SSH_G_MS = 10_000
/** Kept of a child's stderr: ssh's lines are short, and only the first that matches is read. */
const STDERR_CAP = 8 * 1024
/** Kept of a remote command's stdout: the JSON of a `runtime status` with its checks. */
const STDOUT_CAP = 4 * 1024 * 1024

const sshError = (reason: SshReason, message: string): RemoteError => new RemoteError(SSH_REASON_CODE[reason], message, { reason })

const missing = (program: string): RemoteError =>
  sshError('ssh-missing', `OpenSSH (${program}) was not found on this computer; install the OpenSSH client to reach a Runtime over SSH`)

/** The person's ssh-agent as an app or a CLI that attached named it: a Host that a service started has none of its own
 *  (several-remotes design §11). The app's is taken always. Another client's fills a gap only: an agent's shell runs the CLI
 *  too, with whatever its environment names. */
let offeredAuthSock: string | undefined
export const offerAuthSock = (path: string, byApp = false): void => {
  if (byApp || offeredAuthSock === undefined || !existsSync(offeredAuthSock)) offeredAuthSock = path
}

/** The environment ssh runs in: this process's own. Not a C locale: ssh sends LANG and LC_* to a server that accepts
 *  them, and a Host `--start` starts there keeps them. classifySsh reads ssh's own English words, never the system's. */
export const sshEnv = (own: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  own.SSH_AUTH_SOCK || offeredAuthSock === undefined ? { ...own } : { ...own, SSH_AUTH_SOCK: offeredAuthSock }

type Ran = { code: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException; timedOut?: boolean }

/** Runs one ssh to its end, stdin closed, both outputs kept up to their caps. */
function runToEnd(r: SshRunner, name: 'ssh' | 'ssh-keyscan', argv: string[], timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    const program = r.program(name)
    const child = r.spawn(program, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: sshEnv() })
    let out = ''
    let err = ''
    let done = false
    let timedOut = false
    const finish = (v: Ran): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      finish({ code: null, stdout: out, stderr: err, timedOut: true })
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      if (out.length < STDOUT_CAP) out += d
    })
    // latin1: every byte one character, so a line in another code page (Windows' own messages) cannot break the read
    child.stderr?.setEncoding('latin1')
    child.stderr?.on('data', (d: string) => {
      if (err.length < STDERR_CAP) err += d
    })
    child.once('error', (e: NodeJS.ErrnoException) => finish({ code: null, stdout: out, stderr: err, error: e }))
    child.once('close', (code: number | null) => finish({ code, stdout: out, stderr: err, ...(timedOut && { timedOut }) }))
  })
}

/** What the person's ssh config resolves `destination` to (`ssh -G`), without connecting. */
export async function sshConfigOf(r: SshRunner, destination: string): Promise<SshConfig | RemoteError> {
  const ran = await runToEnd(r, 'ssh', ['-G', destination], SSH_G_MS)
  if (ran.error?.code === 'ENOENT') return missing(r.program('ssh'))
  if (ran.error) return sshError('ssh-network', `ssh could not be started: ${ran.error.message}`)
  if (ran.timedOut) return new RemoteError('REMOTE_TIMEOUT', `ssh -G ${destination} did not finish within ${SSH_G_MS / 1000} s`)
  if (ran.code !== 0) {
    const line = ran.stderr.split(/\r?\n/).find((l) => l.trim() !== '') ?? ''
    return sshError('ssh-network', `ssh could not read its configuration for ${destination}: ${plainSshLine(line)}`)
  }
  return parseSshG(ran.stdout)
}

/** The options for `t`, with the person's known_hosts files and Astera's own: the link's set, or the one `make` names. */
async function optionsFor(r: SshRunner, t: SshTarget, make: typeof sshOptions = sshOptions): Promise<string[] | RemoteError> {
  const cfg = await sshConfigOf(r, t.destination)
  if (cfg instanceof RemoteError) return cfg
  return make({ knownHostsFiles: [...cfg.knownHostsFiles, t.knownHostsFile], connectTimeoutS: SSH_CONNECT_TIMEOUT_S })
}

/** `-W` takes an IPv6 address in brackets. */
const forwardTo = (host: string, port: number): string => `${host.includes(':') ? `[${host}]` : host}:${port}`

/**
 * `ssh -W <host>:<port> <destination>` (design §4): resolves once ssh started, with its stdio as one stream. `ended` says
 * why it ended: null for a clean end or one this side asked for, else the classified failure. `close` ends the child.
 */
export async function openSshForward(
  r: SshRunner,
  t: SshTarget,
  to: { host: string; port: number }
): Promise<{ stream: Duplex; close(): void; ended: Promise<RemoteError | null> }> {
  const opts = await optionsFor(r, t)
  if (opts instanceof RemoteError) throw opts
  const program = r.program('ssh')
  const child = r.spawn(program, [...opts, '-W', forwardTo(to.host, to.port), t.destination], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: sshEnv()
  })
  let stderr = ''
  child.stderr?.setEncoding('latin1')
  child.stderr?.on('data', (d: string) => {
    if (stderr.length < STDERR_CAP) stderr += d
  })
  let asked = false
  let gone = false
  const ended = new Promise<RemoteError | null>((resolve) => {
    child.once('error', (e: NodeJS.ErrnoException) => {
      gone = true
      resolve(e.code === 'ENOENT' ? missing(program) : sshError('ssh-network', `ssh failed: ${e.message}`))
    })
    child.once('close', (code: number | null) => {
      gone = true
      if (asked || code === 0) return resolve(null)
      const c = classifySsh({ exitCode: code ?? 255, stderr, destination: t.destination })
      resolve(c ? sshError(c.reason, c.message) : sshError('ssh-network', `the SSH connection to ${t.destination} ended`))
    })
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve())
    child.once('error', () => void ended.then((e) => reject(e ?? missing(program))))
  })
  // Neither side's error is thrown at the process: a pipe that breaks is the link's end, which `ended` explains
  child.stdin?.on('error', () => {})
  child.stdout?.on('error', () => {})
  // Node takes a { readable, writable } pair here; its types know only the web-stream pair
  const stream = Duplex.from({ readable: child.stdout!, writable: child.stdin! } as unknown as Parameters<typeof Duplex.from>[0])
  stream.on('error', () => {})
  return {
    stream,
    ended,
    close: () => {
      asked = true
      stream.destroy()
      if (!gone) child.kill()
    }
  }
}

/** A port of the server kept on this computer's loopback by one ssh (remote preview design §7.4). */
export interface SshPortForward {
  /** Ends the child. */
  close(): void
  /** Why it ended: null for a clean end or one this side asked for, else the classified failure. Lines about one
   *  channel or one listener are left out of what is classified: they say what happened to a connection of the page's
   *  or to a forward, not why ssh ended. */
  ended: Promise<RemoteError | null>
  /** Every line of its stderr, whole, as it arrives; the lines that came before the call are handed over at once. One
   *  listener. */
  onLine(cb: (line: string) => void): void
}

/** A line about one channel or one listener rather than about the connection: read as the reason ssh ended, a refused
 *  connection would say the server's Astera is off (`gateway-closed`) and a forbidden one that the server allows no
 *  forwarding, when what ended ssh was the network. */
const aboutOneForward = (line: string): boolean =>
  /^channel \d+: |^bind \[|^bind: |cannot listen to port|Could not request local forwarding/.test(line)

/**
 * `ssh -N -L 127.0.0.1:<local>:<target>:<port> [-L [::1]:…] <destination>` (remote preview design §7.4): resolves once ssh
 * started. Its options are sshForwardOptions: the link's own without the clearing of forwards, which would clear this
 * one too. ssh says a failed listener or channel on stderr and keeps running, so the caller reads the lines.
 */
export async function openSshPortForward(
  r: SshRunner,
  t: SshTarget,
  f: { local: number; ipv6: boolean; target: string; port: number }
): Promise<SshPortForward> {
  const opts = await optionsFor(r, t, sshForwardOptions)
  if (opts instanceof RemoteError) throw opts
  const program = r.program('ssh')
  const child = r.spawn(program, [...opts, ...forwardArgs(f), t.destination], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: sshEnv() })
  // What the end is classified from: the first lines and the last, as a forward that ran for a day has said a great deal
  let head = ''
  let tail = ''
  let rest = ''
  let listener: ((line: string) => void) | null = null
  let early: string[] = []
  const take = (line: string): void => {
    if (listener) listener(line)
    else if (early.length < 200) early.push(line)
    if (aboutOneForward(line)) return
    if (head.length < STDERR_CAP) head += line + '\n'
    else tail = (tail + line + '\n').slice(-STDERR_CAP)
  }
  child.stderr?.setEncoding('latin1')
  child.stderr?.on('data', (d: string) => {
    const parts = (rest + d).split(/\r?\n/)
    rest = parts.pop() ?? ''
    for (const line of parts) take(line)
    // A line with no end in sight is handed over as it is rather than kept growing
    if (rest.length > STDERR_CAP) {
      take(rest)
      rest = ''
    }
  })
  // -N prints nothing, but a pipe nobody reads fills
  child.stdout?.resume()
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  let asked = false
  let gone = false
  const ended = new Promise<RemoteError | null>((resolve) => {
    child.once('error', (e: NodeJS.ErrnoException) => {
      gone = true
      resolve(e.code === 'ENOENT' ? missing(program) : sshError('ssh-network', `ssh failed: ${e.message}`))
    })
    child.once('close', (code: number | null) => {
      gone = true
      if (rest !== '') take(rest)
      rest = ''
      if (asked || code === 0) return resolve(null)
      const c = classifySsh({ exitCode: code ?? 255, stderr: head + tail, destination: t.destination })
      resolve(c ? sshError(c.reason, c.message) : sshError('ssh-network', `the SSH connection to ${t.destination} ended`))
    })
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve())
    child.once('error', () => void ended.then((e) => reject(e ?? missing(program))))
  })
  return {
    ended,
    onLine: (cb) => {
      listener = cb
      const kept = early
      early = []
      for (const line of kept) cb(line)
    },
    close: () => {
      asked = true
      if (!gone) child.kill()
    }
  }
}

/**
 * Runs `<program> <args>` on the server (design §1, §3): `t.remoteCommand` or `astera`, every word quoted. Its own exit
 * and output come back as they are; ssh's failure, or a program the server's shell did not find, as a RemoteError.
 */
export async function runOverSsh(
  r: SshRunner,
  t: SshTarget,
  args: readonly string[],
  o: { timeoutMs: number }
): Promise<{ code: number; stdout: string; stderr: string } | RemoteError> {
  const opts = await optionsFor(r, t)
  if (opts instanceof RemoteError) return opts
  const ran = await runToEnd(r, 'ssh', [...opts, t.destination, remoteLine(t.remoteCommand ?? 'astera', args)], o.timeoutMs)
  if (ran.error?.code === 'ENOENT') return missing(r.program('ssh'))
  if (ran.error) return sshError('ssh-network', `ssh failed: ${ran.error.message}`)
  if (ran.timedOut)
    return new RemoteError('REMOTE_TIMEOUT', `${args.slice(0, 2).join(' ')} on ${t.destination} did not finish within ${Math.round(o.timeoutMs / 1000)} s`)
  const code = ran.code ?? 255
  const c = classifySsh({ exitCode: code, stderr: ran.stderr, destination: t.destination })
  if (c) return sshError(c.reason, c.message)
  return { code, stdout: ran.stdout, stderr: ran.stderr }
}

/** `ssh-keyscan -p <port> <hostname>`: the server's host keys as it offers them, stdout only. */
export async function keyscan(r: SshRunner, hostname: string, port: number, timeoutMs: number): Promise<string | RemoteError> {
  const ran = await runToEnd(r, 'ssh-keyscan', ['-T', String(Math.max(1, Math.round(timeoutMs / 1000))), '-p', String(port), '--', hostname], timeoutMs + 2000)
  if (ran.error?.code === 'ENOENT') return missing(r.program('ssh-keyscan'))
  if (ran.error) return sshError('ssh-network', `ssh-keyscan failed: ${ran.error.message}`)
  if (ran.timedOut) return new RemoteError('REMOTE_TIMEOUT', `ssh-keyscan ${hostname} did not finish in time`)
  return ran.stdout
}

/** The host key types the probe asks for, one connection each: what an OpenSSH server offers by default, and RSA. */
const PROBE_KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512'] as const

/**
 * The server's host keys (design §2): ssh-keyscan's, or when it reads none, ssh's own. Windows' OpenSSH 9.5 ssh-keyscan
 * offers a key exchange its build lacks (sntrup761x25519) and reads nothing from a server that picks it, as Ubuntu 22.04's
 * sshd does; ssh offers only what it has (found by the real check, plan Task 9).
 */
export async function scanHostKeys(r: SshRunner, cfg: SshConfig, timeoutMs: number): Promise<ScannedKey[] | RemoteError> {
  const scanned = await keyscan(r, cfg.hostname, cfg.port, timeoutMs)
  const keys = scanned instanceof RemoteError ? [] : parseKeyscan(scanned)
  if (keys.length > 0) return keys
  const probed = await probeHostKeys(r, cfg, timeoutMs)
  if (probed instanceof RemoteError) return scanned instanceof RemoteError ? scanned : probed
  return parseKeyscan(probed)
}

/**
 * One ssh per key type that accepts the server's key into a throwaway known_hosts and then signs in with nothing: no key,
 * password or agent is offered, so nothing is proven to the server and nothing runs there. The lines it wrote, as
 * ssh-keyscan prints them.
 */
async function probeHostKeys(r: SshRunner, cfg: SshConfig, timeoutMs: number): Promise<string | RemoteError> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-hostkeys-'))
  try {
    const none = path.join(dir, 'none')
    await fs.writeFile(none, '')
    const runs = await Promise.all(
      PROBE_KEY_TYPES.map(async (type) => {
        const file = path.join(dir, type)
        const set = [
          'ClearAllForwardings=yes',
          'PermitLocalCommand=no',
          'BatchMode=yes',
          'StrictHostKeyChecking=accept-new',
          `UserKnownHostsFile=${optionWord(file)}`,
          `GlobalKnownHostsFile=${optionWord(none)}`,
          'HashKnownHosts=no',
          'CheckHostIP=no',
          'UpdateHostKeys=no',
          `HostKeyAlgorithms=${type}`,
          'PreferredAuthentications=publickey',
          'PubkeyAuthentication=no',
          'PasswordAuthentication=no',
          'KbdInteractiveAuthentication=no',
          'IdentityAgent=none',
          'RemoteCommand=none',
          'ControlMaster=no',
          'ControlPath=none',
          `ConnectTimeout=${Math.max(1, Math.round(timeoutMs / 1000))}`
        ]
        const argv = ['-T', '-a', '-x', '-N', ...set.flatMap((o) => ['-o', o]), '-p', String(cfg.port), '-l', cfg.user, '--', cfg.hostname]
        return { ran: await runToEnd(r, 'ssh', argv, timeoutMs + 2000), file }
      })
    )
    if (runs.some((x) => x.ran.error?.code === 'ENOENT')) return missing(r.program('ssh'))
    const lines: string[] = []
    for (const { file } of runs) {
      const text = await fs.readFile(file, 'utf8').catch(() => '')
      lines.push(...text.split(/\r?\n/).filter((l) => l.trim() !== ''))
    }
    return lines.join('\n')
  } finally {
    // A probe killed at its deadline can hold its file a moment longer on Windows: what was read stands either way
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
