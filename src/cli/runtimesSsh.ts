// `astera runtimes add --ssh <destination>` (managed SSH design §3): the server's own `astera` run over SSH for its
// version, its Remote state and a pairing, then the existing redeem and sign-in through `ssh -W`. The pairing string is
// read from the SSH output only: never printed, logged, put in an argument or in an error here.
import path from 'node:path'
import { RemoteError } from '../core/remote/client'
import { sshKnownHostsFile, type SshTarget } from '../core/remote/link'
import { parsePairing } from '../core/remote/pairing'
import { destinationError, knownHostsLine, type ScannedKey, type SshConfig } from '../core/remote/sshRoute'
import { RECORDS_NEWER } from './runtime/recordsNewer'
import { defaultSshRunner, runOverSsh, scanHostKeys, sshConfigOf, type SshRunner } from '../core/remote/sshTransport'
import { CLI_ERROR_CODES, CLI_PROTOCOL, remoteCodeOf, type CliError } from '../core/orchestration/cliOutput'
import type { SshRoute } from '../core/runtimes/registry'
import { openSecretStore } from '../core/secrets/secretStore'
import { boundedStep, codeOfError, completePairing, failure, messageOf, PAIR_STEP_MS, reasonOf, type Result, type RuntimesDeps } from './runtimes'

type Ran = { code: number; stdout: string; stderr: string }

/** What `add --ssh` does over SSH; a seam for the tests. */
export interface SshPairDeps {
  /** `ssh -G`: what the person's config resolves the destination to. */
  config(destination: string): Promise<SshConfig | RemoteError>
  /** The server's program with these arguments (sshTransport.ts `runOverSsh`). */
  run(t: SshTarget, args: readonly string[], o: { timeoutMs: number }): Promise<Ran | RemoteError>
  /** The server's host keys, read with ssh-keyscan, or with ssh when that reads none (sshTransport.ts `scanHostKeys`). */
  scan(cfg: SshConfig, timeoutMs: number): Promise<ScannedKey[] | RemoteError>
  /** Writes one confirmed key to Astera's own known_hosts, in this profile's `runtimes` store. */
  pin(profileDir: string, hostname: string, port: number, line: string, o: { replace: boolean }): Promise<void>
}

export const sshPairDeps = (r: SshRunner = defaultSshRunner): SshPairDeps => ({
  config: (destination) => sshConfigOf(r, destination),
  run: (t, args, o) => runOverSsh(r, t, args, o),
  scan: (cfg, ms) => scanHostKeys(r, cfg, ms),
  pin: pinHostKey
})

/**
 * Adds a confirmed key to Astera's known_hosts (design §2), never the person's. The file sits in the controller's
 * `runtimes` secret store, the folder the registry keeps tokens in, so it is written through that store: the store makes
 * the folder owner-only itself and refuses one made any other way (found by the real sshd e2e: a folder made here first
 * left every SSH pairing unkept). `replace` first drops the lines for that host, which is how a changed key the person
 * re-confirmed takes the old one's place.
 */
export async function pinHostKey(profileDir: string, hostname: string, port: number, line: string, o: { replace: boolean }): Promise<void> {
  const file = sshKnownHostsFile(profileDir)
  await openSecretStore({ dir: path.dirname(file), profileDir }).withLock(async (tx) => {
    const text = (await tx.read(path.basename(file))) ?? ''
    const host = port === 22 ? hostname : `[${hostname}]:${port}`
    const kept = text.split(/\r?\n/).filter((l) => l.trim() !== '' && !(o.replace && (l.trim().split(/\s+/)[0] ?? '').split(',').includes(host)))
    if (!kept.includes(line)) kept.push(line)
    await tx.write(path.basename(file), `${kept.join('\n')}\n`)
  })
}

/** The flags a pairing string carries, which `--ssh` fetches itself. */
const PAIRING_FLAGS = ['pair', 'address', 'port', 'code', 'fingerprint'] as const

const isLoopback = (a: string): boolean => a === 'localhost' || a === '::1' || /^127\./.test(a)
/** Where `ssh -W` reaches the Gateway from the server: its loopback when it listens on every address. */
const gatewayHost = (listen: string): string => (listen === '0.0.0.0' || listen === 'localhost' ? '127.0.0.1' : listen === '::' ? '::1' : listen)

/** A RemoteError as this command's refusal, with its reason. */
const refusal = (e: RemoteError): Result => failure(remoteCodeOf({ code: e.code }) ?? 'FAILED', e.message, reasonOf(e))

/** The server's JSON answer (`{ ok, data }` or `{ ok: false, error }`), or null. The output is never quoted back: the
 *  pairing step's carries the code. */
function envelopeOf(r: Ran): { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string; details?: unknown } | null {
  const lines = r.stdout.trim().split(/\r?\n/).reverse()
  for (const text of [r.stdout.trim(), ...lines]) {
    if (!text.startsWith('{')) continue
    try {
      const v = JSON.parse(text) as { ok?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown; details?: unknown } }
      if (v.ok === true && typeof v.data === 'object' && v.data !== null) return { ok: true, data: v.data as Record<string, unknown> }
      if (v.ok === false && typeof v.error?.code === 'string') return { ok: false, code: v.error.code, message: typeof v.error.message === 'string' ? v.error.message : '', details: v.error.details }
    } catch {
      // the next line
    }
  }
  return null
}

/** The two versions when the server's older Astera refused a newer one's records (remote update design §5.6): the app words
 *  that itself. */
type RecordsNewer = { installed: string; writtenBy: string }
type Refused = { ok: false; code: string; message: string; recordsNewer?: RecordsNewer }
const recordsNewerOf = (details: unknown): RecordsNewer | undefined => {
  const d = details as { code?: unknown; installed?: unknown; writtenBy?: unknown } | null | undefined
  return d?.code === RECORDS_NEWER && typeof d.installed === 'string' && typeof d.writtenBy === 'string' ? { installed: d.installed, writtenBy: d.writtenBy } : undefined
}

/** The server's own answer to `what`, or its refusal as this command's. */
function answerOf(r: Ran | RemoteError, what: string, destination: string): Record<string, unknown> | Result {
  if (r instanceof RemoteError) return refusal(r)
  const env = envelopeOf(r)
  if (env === null) return failure('FAILED', `astera ${what} on ${destination} gave no answer Astera could read (exit ${r.code})`)
  if (!env.ok) {
    const code = (CLI_ERROR_CODES as readonly string[]).includes(env.code) ? (env.code as CliError['code']) : 'FAILED'
    const newer = recordsNewerOf(env.details)
    return failure(code, `astera ${what} on ${destination}: ${env.message}`, newer === undefined ? undefined : { recordsNewer: newer })
  }
  return env.data
}
const isResult = (v: object): v is Result => 'ok' in v && 'error' in v
/** A step's refusal as the app's buttons answer it, or that it was not one. */
const refusedBy = (r: Result): Refused | { ok: true } => {
  if (!('error' in r)) return { ok: true }
  const newer = r.error.details?.recordsNewer as RecordsNewer | undefined
  return { ok: false, code: r.error.code, message: r.error.message, ...(newer !== undefined ? { recordsNewer: newer } : {}) }
}

/**
 * Turns a paired server's Astera on over its SSH route (R3 gap 2, the app's "켜기"). Only when a person presses it:
 * starting the Host resumes the workers a restart interrupted, which spends their usage.
 *
 * **It opens nothing the person did not open** (final review), as the first connection does (`addOverSsh`): Remote on
 * with its Host stopped is started as it was saved (`--json` alone keeps the address and port); Remote off is turned on
 * on the server's own 127.0.0.1, and refused, running nothing, when the address saved there is a network one.
 */
export async function startRuntimeOverSsh(
  run: SshPairDeps['run'],
  target: SshTarget,
  o: { timeoutMs: number }
): Promise<{ ok: true } | Refused> {
  const destination = target.destination
  const status = answerOf(await run(target, ['runtime', 'status', '--json'], o), 'runtime status', destination)
  if (isResult(status)) return refusedBy(status)
  let line = ['runtime', 'start', '--json']
  if (status.enabled !== true) {
    const saved = typeof status.listen === 'string' && status.listen !== '' ? status.listen : '127.0.0.1'
    if (!isLoopback(saved))
      return {
        ok: false,
        code: 'RUNTIME_OFFLINE',
        message: `Remote is off on ${destination}, and the address saved there is ${saved}: the app does not open it. Run astera runtime start --listen 127.0.0.1 on ${destination} to reach it over SSH only, or astera runtime start --listen ${saved} there to use that address`
      }
    line = [...line, '--listen', '127.0.0.1']
  }
  const r = answerOf(await run(target, line, o), 'runtime start', destination)
  return isResult(r) ? refusedBy(r) : { ok: true }
}

/**
 * Turns a paired Runtime's Astera off over its SSH route (remote status design §7.10, the app's "Astera 끄기"): the
 * Runtime's own `astera runtime shutdown --force`, which marks it shut down and waits for its Host to leave. Only when a
 * person presses it, after the app said what ends. One step: the Runtime itself refuses while its own app is open,
 * `--force` or not, and its refusal comes back as it said it. A Host that did not leave in time there is `TIMEOUT`, an
 * ssh that did not finish here `REMOTE_TIMEOUT`; the caller asks the Runtime what became of it.
 */
export async function shutdownRuntimeOverSsh(
  run: SshPairDeps['run'],
  target: SshTarget,
  o: { timeoutMs: number }
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const r = answerOf(await run(target, ['runtime', 'shutdown', '--force', '--json'], o), 'runtime shutdown', target.destination)
  return isResult(r) ? refusedBy(r) : { ok: true }
}

/** The answer of the Runtime's own `astera <args>` over its SSH route (remote logs and diagnosis design §5.7), for reads the
 *  app makes while the Astera there is off. */
export async function askRuntimeOverSsh(
  run: SshPairDeps['run'],
  target: SshTarget,
  args: readonly string[],
  o: { timeoutMs: number }
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string }> {
  const r = answerOf(await run(target, args, o), args.slice(0, 2).join(' '), target.destination)
  if (!isResult(r)) return { ok: true, data: r }
  const refused = refusedBy(r)
  return refused.ok ? { ok: false, code: 'FAILED', message: 'no answer' } : { ok: false, code: refused.code, message: refused.message }
}

/** The service check says the astera-runtime unit is installed there (statusChecks.ts `service`). */
const unitInstalled = (checks: unknown): boolean =>
  Array.isArray(checks) &&
  checks.some((c: { id?: unknown; status?: unknown; message?: unknown }) => c?.id === 'service' && c.status !== 'skipped' && typeof c.message === 'string' && !/not installed/.test(c.message))

export async function addOverSsh(args: Record<string, unknown>, d: RuntimesDeps): Promise<Result> {
  // Design §4a, constraints: it opens another computer to this one, and --start turns its Remote on.
  if (d.agent !== false)
    return failure('PERMISSION_DENIED', 'adding a Runtime over SSH is for a person: it opens another computer to this one, and --start turns its Remote on; run it in your own terminal')
  if (typeof args.ssh !== 'string' || args.ssh.trim() === '')
    return failure('INVALID_ARGUMENTS', '--ssh needs a destination: an alias from ~/.ssh/config, user@host or ssh://user@host:port')
  const given = PAIRING_FLAGS.find((k) => args[k] !== undefined)
  if (given !== undefined) return failure('INVALID_ARGUMENTS', `--ssh fetches the pairing itself, so --${given} does not go with it`)
  const destination = args.ssh.trim()
  const bad = destinationError(destination)
  if (bad) return failure('INVALID_ARGUMENTS', bad)
  for (const k of ['hostKey', 'remoteCommand'] as const)
    if (args[k] !== undefined && (typeof args[k] !== 'string' || (args[k] as string).trim() === ''))
      return failure('INVALID_ARGUMENTS', `--${k === 'hostKey' ? 'host-key' : 'remote-command'} needs a value`)
  const hostKey = typeof args.hostKey === 'string' ? args.hostKey.trim() : undefined
  if (hostKey !== undefined && !/^SHA256:[A-Za-z0-9+/]{1,64}$/.test(hostKey))
    return failure('INVALID_ARGUMENTS', `--host-key takes the key as ssh-keygen -l shows it: SHA256:…`)
  const remoteCommand = typeof args.remoteCommand === 'string' ? args.remoteCommand.trim() : undefined

  const ssh = d.ssh ?? sshPairDeps()
  const ms = d.timeoutMs ?? PAIR_STEP_MS
  const route: SshRoute = { destination, ...(remoteCommand !== undefined && { remoteCommand }) }
  const target: SshTarget = { ...route, knownHostsFile: sshKnownHostsFile(d.profileDir) }

  // 1. What the person's config resolves the destination to: the host and port a key is pinned under, and a jump host.
  const cfg = await ssh.config(destination)
  if (cfg instanceof RemoteError) return refusal(cfg)

  // 2. The installed Astera and its CLI protocol; this also proves the host key and the login.
  let confirmed: string | undefined
  let version = await ssh.run(target, ['version', '--json'], { timeoutMs: ms })
  if (version instanceof RemoteError && (version.reason === 'ssh-host-key-unknown' || version.reason === 'ssh-host-key-changed')) {
    const key = await confirmHostKey(version, { args, cfg, destination, hostKey, ssh, target, ms, profileDir: d.profileDir })
    if (typeof key !== 'string') return key
    confirmed = key
    version = await ssh.run(target, ['version', '--json'], { timeoutMs: ms })
  }
  // The first answer read nothing back from a program that ran: the astera there is not Astera's command line (the
  // desktop app's deb puts its own on PATH), so the way on is the one for no astera at all.
  if (!(version instanceof RemoteError) && envelopeOf(version) === null) {
    const said = version.stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '')
    // The Host package's own word on a computer it is not for (scripts/host-package-linux.mjs `shimScript`): installing it
    // there once more, as below, is no way on
    if (version.code === 78 && said?.startsWith('astera: this package is for '))
      return failure('RUNTIME_NOT_FOUND', `Astera does not run on ${destination}: ${said.slice('astera: '.length, 200)}`, { reason: 'not-installed' })
    return failure(
      'RUNTIME_NOT_FOUND',
      `The astera on ${destination} is not Astera's command line (exit ${version.code}${said !== undefined ? `: ${said.slice(0, 200)}` : ''}): install the Host package there or, where the app is installed, turn on its command line (Settings › CLI), and name it with --remote-command ~/.local/bin/astera`,
      { reason: 'not-installed' }
    )
  }
  const v = answerOf(version, 'version', destination)
  if (isResult(v)) return v
  if (v.protocol !== CLI_PROTOCOL) {
    const theirs = typeof v.protocol === 'number' ? v.protocol : 0
    return failure(
      'RUNTIME_PROTOCOL_MISMATCH',
      `Astera on ${destination} (${String(v.cli ?? '?')}) speaks CLI protocol ${theirs}, and this computer's (${d.version}) speaks ${CLI_PROTOCOL}: update Astera on ${
        theirs < CLI_PROTOCOL ? destination : 'this computer'
      }`,
      { reason: 'cli-protocol' }
    )
  }

  // 3. Remote on there, or turned on with --start on the server's own loopback only.
  let status = answerOf(await ssh.run(target, ['runtime', 'status', '--json'], { timeoutMs: ms }), 'runtime status', destination)
  if (isResult(status)) return status
  let started = false
  let byService = false
  // Remote on and its Host not running (killed, R3 gap 2): started as it was saved, its address kept
  const hostDown = status.enabled === true && status.host === 'not running'
  if (status.enabled !== true || hostDown) {
    const saved = typeof status.listen === 'string' && status.listen !== '' ? status.listen : '127.0.0.1'
    if (args.start !== true)
      return failure(
        'RUNTIME_OFFLINE',
        hostDown
          ? `Astera's Host is not running on ${destination}; run this again with --start to start it there`
          : `Remote is off on ${destination}; run this again with --start to turn it on there, listening on its own 127.0.0.1 only`,
        { reason: 'remote-off' }
      )
    if (!hostDown && !isLoopback(saved))
      return failure(
        'RUNTIME_OFFLINE',
        `Remote is off on ${destination}, and the address saved there is ${saved}: --start does not open it. To use that address, run astera runtime start --listen ${saved} on ${destination} yourself; to reach it over SSH only, run astera runtime start --listen 127.0.0.1 there`,
        { reason: 'remote-off', listen: saved }
      )
    const start = answerOf(
      await ssh.run(target, hostDown ? ['runtime', 'start', '--json'] : ['runtime', 'start', '--json', '--listen', '127.0.0.1'], { timeoutMs: 2 * ms }),
      'runtime start',
      destination
    )
    if (isResult(start)) return start
    started = true
    byService = start.startedByService === true
    status = answerOf(await ssh.run(target, ['runtime', 'status', '--json'], { timeoutMs: ms }), 'runtime status', destination)
    if (isResult(status)) return status
  }
  const listen = typeof status.listen === 'string' && status.listen !== '' ? status.listen : '127.0.0.1'
  const host = gatewayHost(listen)
  if (typeof status.port !== 'number' || typeof status.fingerprint !== 'string')
    return failure('FAILED', `astera runtime status on ${destination} named no Gateway port or identity; run astera runtime status there`)

  // 5 (before 4). The server allows the forward and its Gateway answers with the key it says it has: refused here, before
  // a code is made, when the administrator turned TCP forwarding off.
  try {
    await boundedStep(d, { host, port: status.port, pin: status.fingerprint, ssh: target }, async () => undefined)
  } catch (e) {
    return failure(codeOfError(e), `the Runtime's Gateway on ${destination} could not be reached through SSH: ${messageOf(e)}`, reasonOf(e))
  }

  // 4. The pairing, read from the SSH output only.
  // Named for this computer by its host name, as completePairing redeems it (design §1.2)
  const name = d.hostname()
  const pair = answerOf(
    await ssh.run(target, ['runtime', 'pair', '--json', '--name', name, ...(args.fullControl === true ? ['--full-control'] : [])], { timeoutMs: ms }),
    'runtime pair',
    destination
  )
  if (isResult(pair)) return pair
  const parts = typeof pair.pairing === 'string' ? parsePairing(pair.pairing) : { error: 'no pairing' }
  if ('error' in parts) return failure('FAILED', `astera runtime pair on ${destination} answered with no pairing Astera could read`)

  // 5-6. The redeem and the sign-in, each through its own ssh -W; the profile keeps the route.
  const done = await completePairing(
    d,
    args,
    { address: host, port: parts.port, code: parts.code, fingerprint: parts.fingerprint },
    { ssh: { ...route, ...(confirmed !== undefined && { hostKey: confirmed }) }, target }
  )
  if (!done.ok) return done
  const checks = Array.isArray(status.checks) ? (status.checks as Array<{ id?: unknown }>).filter((c) => c?.id === 'agents' || c?.id === 'service') : []
  return {
    ok: true,
    body: {
      ...(done.body as Record<string, unknown>),
      listen,
      ...(started && { started: true, server: { checks } }),
      // A Host started by a non-interactive SSH command has its short PATH; the unit's has the person's (design §3 step 3).
      // The service only watches a Host it did not start, so that one ends first; and it ends with the person's last login,
      // the Host and its Jobs with it, unless they linger (release checks design §5.11)
      ...(started && !byService && unitInstalled(status.checks) && { nextSteps: ['astera host stop', 'loginctl enable-linger $USER', 'systemctl --user enable --now astera-runtime'] })
    }
  }
}

/** Design §2: an unknown key confirmed against what ssh-keyscan reads, and a changed one only with --replace or the
 *  app's `replaceHostKey`, which lets the host key change and nothing else: the registry's own --replace (another TLS key
 *  under a paired Runtime's id) stays `replace` only (remote workspace screens design §1.2). Without --host-key either
 *  one lists the keys the server now offers. The confirmed fingerprint, or the refusal. Only the key that matched is
 *  written, to Astera's file. */
async function confirmHostKey(
  failed: RemoteError,
  c: { args: Record<string, unknown>; cfg: SshConfig; destination: string; hostKey: string | undefined; ssh: SshPairDeps; target: SshTarget; ms: number; profileDir: string }
): Promise<string | Result> {
  const { cfg, destination, hostKey } = c
  const changed = failed.reason === 'ssh-host-key-changed'
  if (changed && c.args.replace !== true && c.args.replaceHostKey !== true) return refusal(failed)
  const reason = changed ? 'ssh-host-key-changed' : 'ssh-host-key-unknown'
  const code = changed ? 'RUNTIME_IDENTITY_CHANGED' : 'RUNTIME_AUTH_FAILED'
  // ssh-keyscan cannot pass a jump host or a ProxyCommand (it would dial the address behind it directly, maybe another
  // machine): the person's own terminal can, and its known_hosts then counts
  const via = cfg.proxyJump ?? (cfg.proxyCommand !== null ? 'a ProxyCommand' : null)
  if (via !== null)
    return failure(
      code,
      `${destination}'s SSH host key is not known here, and it is reached through ${via}, past which Astera cannot read its keys: connect once with ssh ${destination} in a terminal and confirm the key there, then run this again`,
      { reason }
    )
  const keys = await c.ssh.scan(cfg, c.ms)
  if (keys instanceof RemoteError)
    return failure(code, `${destination}'s SSH host key is not known here, and reading its keys failed: ${keys.message}`, { reason })
  if (keys.length === 0) return failure(code, `${destination}'s SSH host key is not known here, and neither ssh-keyscan nor ssh read a key from ${cfg.hostname}:${cfg.port}`, { reason })
  const fingerprints = keys.map((k) => ({ type: k.type, fingerprint: k.fingerprint }))
  const offered = fingerprints.map((f) => `${f.type} ${f.fingerprint}`).join(', ')
  if (hostKey === undefined)
    return failure(
      code,
      changed
        ? `${destination}'s SSH host key has changed. It now offers ${offered}. If the server was reinstalled, ask its administrator which is right (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub, on the server), then run this again with --host-key <that SHA256:…> --replace`
        : `${destination}'s SSH host key is not known on this computer. It offers ${offered}. Ask the server's administrator which is right (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub, on the server), then run this again with --host-key <that SHA256:…>`,
      { reason, fingerprints }
    )
  const match = keys.find((k) => k.fingerprint === hostKey)
  if (match === undefined) return failure(code, `none of the keys ${destination} offers is ${hostKey} (it offers ${offered}), so Astera did not connect`, { reason, fingerprints })
  // ssh looks the key up under HostKeyAlias as it is, with no port; else under the host and its port
  const as = cfg.hostKeyAlias !== null ? { name: cfg.hostKeyAlias, port: 22 } : { name: cfg.hostname, port: cfg.port }
  await c.ssh.pin(c.profileDir, as.name, as.port, knownHostsLine(as.name, as.port, match), { replace: changed })
  return hostKey
}
