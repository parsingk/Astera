// What Astera says to the system OpenSSH and what it reads back (managed SSH design §1, §2, §5): pure, so every rule is
// tested without a server. The child process and the TLS over it are sshTransport.ts.
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { RemoteErrorCode } from '../orchestration/cliOutput'
import { redactSecrets } from './redact'

/** Which case a failure is, in `details.reason` (managed SSH design §5). The code is SSH_REASON_CODE's. */
export type SshReason =
  | 'ssh-missing'
  | 'ssh-dns'
  | 'ssh-network'
  | 'ssh-host-key-unknown'
  | 'ssh-host-key-changed'
  | 'ssh-auth'
  | 'ssh-forwarding-refused'
  | 'gateway-closed'
  | 'not-installed'
  | 'remote-off'
  | 'cli-protocol'
  | 'sandboxed'

/** No new code (design, constraints): each case takes the existing one whose exit fits. A failure the network may undo
 *  is RUNTIME_OFFLINE, which the link retries; a key or a login is never retried. */
export const SSH_REASON_CODE: Readonly<Record<SshReason, RemoteErrorCode>> = Object.freeze({
  'ssh-missing': 'RUNTIME_OFFLINE',
  'ssh-dns': 'RUNTIME_OFFLINE',
  'ssh-network': 'RUNTIME_OFFLINE',
  'ssh-host-key-unknown': 'RUNTIME_AUTH_FAILED',
  'ssh-host-key-changed': 'RUNTIME_IDENTITY_CHANGED',
  'ssh-auth': 'RUNTIME_AUTH_FAILED',
  'ssh-forwarding-refused': 'RUNTIME_PERMISSION_DENIED',
  'gateway-closed': 'RUNTIME_OFFLINE',
  'not-installed': 'RUNTIME_NOT_FOUND',
  'remote-off': 'RUNTIME_OFFLINE',
  'cli-protocol': 'RUNTIME_PROTOCOL_MISMATCH',
  sandboxed: 'RUNTIME_PERMISSION_DENIED'
})

/** The system OpenSSH (design, constraints): on Windows its own `System32\OpenSSH` first, since Git's `ssh` reads another
 *  home and other known_hosts files; elsewhere, and when that one is absent, the name on PATH. */
export function sshProgram(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (p: string) => boolean, name: 'ssh' | 'ssh-keyscan'): string {
  if (platform !== 'win32') return name
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
  const own = path.win32.join(root, 'System32', 'OpenSSH', `${name}.exe`)
  return exists(own) ? own : name
}

/** The destination rules live where the renderer can read them too. */
export { destinationError } from './sshDestination'

/** What the person's ssh config resolves a destination to (`ssh -G`), without connecting. */
export interface SshConfig {
  hostname: string
  user: string
  port: number
  /** Null when there is no jump host (`proxyjump none`, or no line). */
  proxyJump: string | null
  /** Null when no command carries the connection (`proxycommand none`, or no line). */
  proxyCommand: string | null
  /** The name ssh looks the host key up by, as it is (no port), or null. */
  hostKeyAlias: string | null
  knownHostsFiles: string[]
}

/** Where a known_hosts path begins: ssh -G prints every path expanded, so each one is absolute. */
const PATH_START = /^(\/|~|%|[A-Za-z]:|__PROGRAMDATA__|\\\\)/

/** `ssh -G` output. It prints a list of files unquoted, so a path with a space in it (C:/Users/Jane Doe/…) is joined
 *  back: a word that does not begin a path belongs to the one before it. */
export function parseSshG(stdout: string): SshConfig {
  const got = new Map<string, string>()
  for (const raw of stdout.split(/\r?\n/)) {
    const i = raw.indexOf(' ')
    if (i <= 0) continue
    const key = raw.slice(0, i).toLowerCase()
    if (!got.has(key)) got.set(key, raw.slice(i + 1).trim())
  }
  const files: string[] = []
  const userFiles = got.get('userknownhostsfile') ?? ''
  for (const word of (userFiles.toLowerCase() === 'none' ? '' : userFiles).split(' ').filter((w) => w !== '')) {
    if (files.length > 0 && !PATH_START.test(word)) files[files.length - 1] += ` ${word}`
    else files.push(word)
  }
  const set = (key: string): string | null => {
    const v = got.get(key)
    return v === undefined || v === '' || v.toLowerCase() === 'none' ? null : v
  }
  const port = Number(got.get('port') ?? '22')
  return {
    hostname: got.get('hostname') ?? '',
    user: got.get('user') ?? '',
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
    proxyJump: set('proxyjump'),
    proxyCommand: set('proxycommand'),
    hostKeyAlias: set('hostkeyalias'),
    knownHostsFiles: files
  }
}

/** One file in an ssh option's value, as ssh's own parser (argv_split) reads it back: in double quotes, with a backslash
 *  and a quote escaped. */
export const optionWord = (f: string): string => `"${f.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The options every ssh call carries (design §1): no terminal, no forwarding of any kind, no prompt, no key trusted or
 *  written behind the person's back, a dead link noticed, and the person's known_hosts files plus Astera's own. */
export function sshOptions(o: { knownHostsFiles: string[]; connectTimeoutS: number }): string[] {
  const set = [
    'ClearAllForwardings=yes',
    'PermitLocalCommand=no',
    'BatchMode=yes',
    'StrictHostKeyChecking=yes',
    // On by default before OpenSSH 8.5 (Windows 10's own ssh): it would write the server's address into the first
    // known_hosts file, the person's own
    'CheckHostIP=no',
    `UserKnownHostsFile=${o.knownHostsFiles.map(optionWord).join(' ')}`,
    'UpdateHostKeys=no',
    'RemoteCommand=none',
    'ControlMaster=no',
    'ControlPath=none',
    'ServerAliveInterval=15',
    'ServerAliveCountMax=3',
    `ConnectTimeout=${Math.max(1, Math.round(o.connectTimeoutS))}`
  ]
  return ['-T', '-a', '-x', ...set.flatMap((s) => ['-o', s])]
}

/** The options of a preview's connection (remote preview design §7.4): the link's own, except that forwards are not
 *  cleared, since that option also clears the one this connection is for, and that every listener stays on this
 *  computer's loopback. Made from sshOptions, so the two never drift; the link's own set is not touched. The forwards
 *  the person's config has for the host therefore open with it, as they do when the person runs ssh there; one of
 *  theirs that cannot bind (their own session holds it) does not end this connection whatever their config says, and
 *  what ssh says of a listener or a channel is said whatever log level their config sets, since the registry reads it. */
export function sshForwardOptions(o: { knownHostsFiles: string[]; connectTimeoutS: number }): string[] {
  const base = sshOptions(o)
  const kept: string[] = []
  for (let i = 0; i < base.length; i++) {
    if (base[i] === '-o' && base[i + 1] === 'ClearAllForwardings=yes') i++
    else kept.push(base[i])
  }
  return [...kept, '-o', 'GatewayPorts=no', '-o', 'ExitOnForwardFailure=no', '-o', 'LogLevel=INFO']
}

/** One word for a POSIX shell: single-quoted, so nothing in it ($(…), `…`, ;, |, a space) is read as shell. */
export const quoteSh = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`

/** The program as one word: a leading `~/` is the home folder (quoted, a `~` is a name), the rest stays inert. */
const programWord = (program: string): string => (program.startsWith('~/') ? `"$HOME"/${quoteSh(program.slice(2))}` : quoteSh(program))

/** The line ssh hands the server's shell (design §1): the program and every argument quoted, never pasted. */
export const remoteLine = (program: string, args: readonly string[]): string => [programWord(program), ...args.map(quoteSh)].join(' ')

/** A line of ssh's stderr as it is shown: plain text only, since Windows says the rest of some lines in the system's
 *  language, and without the secrets known by their shape, since a ProxyCommand of the person's own prints there too
 *  (remote verification design F7). */
export const plainSshLine = (line: string): string => redactSecrets(line.replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim())

const RULES: ReadonlyArray<{ reason: SshReason; test: RegExp; message(dest: string, line: string): string }> = [
  {
    reason: 'ssh-host-key-changed',
    test: /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for .* has changed|POSSIBLE DNS SPOOFING/i,
    message: (d) =>
      `${d}'s SSH host key has changed, so Astera did not connect. If the server was reinstalled, confirm its new key with ` +
      `astera runtimes add --ssh ${d} --host-key SHA256:<new key> --replace; a key in your own known_hosts is yours to fix (ssh-keygen -R)`
  },
  {
    reason: 'ssh-host-key-unknown',
    test: /host key is known for|Host key verification failed/i,
    message: (d) =>
      `${d}'s SSH host key is not known on this computer: confirm it with astera runtimes add --ssh ${d} --host-key SHA256:<key>, ` +
      `or connect once with ssh ${d} in a terminal`
  },
  {
    reason: 'ssh-dns',
    test: /Could not resolve hostname|Name or service not known|Temporary failure in name resolution|nodename nor servname/i,
    message: (d) => `${d} does not resolve: check the name, or its Host entry in your ~/.ssh/config`
  },
  {
    reason: 'ssh-forwarding-refused',
    test: /administratively prohibited/i,
    message: (d) => `${d} does not allow TCP forwarding (AllowTcpForwarding), which Astera's SSH connection needs; that is its administrator's to decide`
  },
  {
    reason: 'gateway-closed',
    test: /open failed: connect failed|stdio forwarding failed/i,
    message: (d) => `nothing listens on the Runtime's Gateway on ${d}: Remote may be off there (astera runtime status, on the server)`
  },
  {
    reason: 'ssh-auth',
    test: /Permission denied \(|Too many authentication failures|no more authentication methods|Authentication failed/i,
    message: (d) =>
      `${d} refused the SSH login. Astera signs in with keys and ssh-agent only, never a password or a one-time code: ` +
      `add your key to ssh-agent, or name it with IdentityFile in your ~/.ssh/config`
  }
]

/**
 * Which case an ssh run that failed is (design §5), from its exit and stderr (C locale where the platform has one), or
 * null when there is nothing of ssh's to say: it succeeded, or the program on the server failed on its own (its answer
 * is the caller's to read). Exit 255 is ssh's own; 126 and 127 are the server's shell not finding or running the program.
 */
export function classifySsh(o: { exitCode: number; stderr: string; destination?: string }): { reason: SshReason; message: string } | null {
  const dest = o.destination ?? 'the server'
  if (o.exitCode === 127 || o.exitCode === 126)
    return {
      reason: 'not-installed',
      message: `Astera was not found on ${dest}: install it there, or name the program with --remote-command <path> (a non-interactive SSH command does not read ~/.profile)`
    }
  if (o.exitCode !== 255) return null
  const lines = o.stderr.split(/\r?\n/)
  for (const r of RULES) {
    const line = lines.find((l) => r.test.test(l))
    if (line !== undefined) return { reason: r.reason, message: r.message(dest, plainSshLine(line)) }
  }
  const first = plainSshLine(lines.find((l) => plainSshLine(l) !== '') ?? '')
  return { reason: 'ssh-network', message: `could not reach ${dest} over SSH${first === '' ? '' : `: ${first}`}` }
}

/** A server's host key, as ssh-keyscan reads it, with the fingerprint ssh-keygen -l shows for it. */
export interface ScannedKey {
  type: string
  key: string
  fingerprint: string
}

/** `ssh-keyscan` output: one key a line, comment lines skipped, anything that is not a key dropped. */
export function parseKeyscan(stdout: string): ScannedKey[] {
  const keys: ScannedKey[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('#')) continue
    const [, type, key] = line.trim().split(/\s+/)
    if (!type || !key || !/^(ssh-|ecdsa-|sk-)[a-z0-9@.-]+$/i.test(type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) continue
    const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('base64').replace(/=+$/, '')
    keys.push({ type, key, fingerprint: `SHA256:${digest}` })
  }
  return keys
}

/** A known_hosts line for one key, under the name ssh looks the host up by: `[host]:port` off port 22. */
export const knownHostsLine = (hostname: string, port: number, k: Pick<ScannedKey, 'type' | 'key'>): string =>
  `${port === 22 ? hostname : `[${hostname}]:${port}`} ${k.type} ${k.key}`
