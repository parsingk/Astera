// `astera runtime start | stop | shutdown | status | pair | clients | revoke` (and `serve`, in serve.ts, which run.ts dispatches;
// named here as 'runtime-serve' only so the agent-context witness finds every runtime command in one file) (remote runtime design §2.9, plan ruling P1): the
// person's switches for Remote Runtime on this machine. They answer in the CLI process, reading and writing
// remote-runtime.json and the identity, and ask the Host only what only it knows. Everything a command needs from the
// machine comes through `RuntimeCommandDeps`, so each one is tested without a Host or a network.
import type { HostCommandResult } from '../host'
import { codeForStatus, type CliError } from '../../core/orchestration/cliOutput'
import { computersOpen, remoteOpen, type RemoteSettings } from '../../core/remote/settings'
import type { GatewayState } from '../../core/remote/gatewayState'
import { formatPairing } from '../../core/remote/pairing'
import { limitsRead } from '../../core/remote/overview'
import { LIMIT_KEYS, LIMIT_RANGES, holdOf, limitsOf, limitsProblem, type RuntimeLimits } from '../../core/remote/limits'
import { statusChecks, type StatusCheck, type ToolLookup } from '../../core/runtime/statusChecks'
import type { LocalProbe } from '../../core/runtime/statusProbe'
import { HOST_STOP_WAIT_MS } from '../../core/host/unresponsive'

export interface RuntimeCommandDeps {
  readSettings(): Promise<RemoteSettings>
  writeSettings(patch: Partial<RemoteSettings>): Promise<RemoteSettings>
  /** Changes some of the limits and answers all three: the merge with what was set and the write are one step under
   *  the file's lock (`writeLimits`), so a limit another computer changed in the same moment is kept. */
  writeLimits(patch: Partial<RuntimeLimits>): Promise<RuntimeLimits>
  /** Makes the identity on the first start (its certificate names `san`), or answers the one there. */
  ensureIdentity(san: string): Promise<{ runtimeId: string; spkiSha256: string; displayName: string }>
  loadIdentity(): Promise<{ runtimeId: string; spkiSha256: string; displayName: string } | null>
  /** One Host command for this profile. `start`: start a Host first when none answers. `down` when none answers. */
  hostCall(
    cmd: string,
    args: Record<string, unknown>,
    o: { start: boolean; timeoutMs?: number }
  ): Promise<{ status: number; body: unknown } | { down: true } | { error: CliError }>
  sleep(ms: number): Promise<void>
  /** A private address of this machine, for a pairing string while listening on every interface. */
  privateAddress(): string | null
  /** This machine's name: the pairing string's hint when it listens everywhere and has no private address. */
  hostname(): string
  /** Run inside an agent session Astera started (`ASTERA_SESSION` is set; security audit SEC-10). */
  agentSession?: boolean
  /** Creates the profile's app-settings.json with the headless defaults when it is missing (headless runtime design §1),
   *  answering whether it did. Never replaces a file. */
  ensureHeadlessSettings(): Promise<boolean>
  /** Whether another program holds the Gateway's port, tried by binding it for a moment (remote logs and diagnosis design
   *  §5.9). Asked only with no Host to say. Absent: the port check is skipped then. */
  portTaken?(listen: string, port: number): Promise<boolean>
  /** A Host is there and did not answer a moment ago: its Gateway holds the port, and `hostCall` is not to say so. */
  hostHangs?: boolean
  /** This machine's side of `runtime status`'s checks (headless Host package design §4): never throws. Absent (the
   *  app's Settings screen, which polls status and shows no checks): the answer carries no `install` and `checks`. */
  probe?(): Promise<LocalProbe>
  /** Asks this profile's Host to leave for a shutdown (remote status design §7.10), which it never refuses, and waits
   *  for it to. Absent (the app's Settings screen, which does not shut this machine down): `runtime shutdown` is refused. */
  retire?(o: { timeoutMs: number }): Promise<'stopped' | 'absent' | 'timeout' | { error: CliError }>
  /** Whether the `astera-runtime` unit is installed and active, so that a start leaves the Host to it. Never throws.
   *  Absent: a start starts the Host itself, as it always has. */
  unitActive?(): Promise<boolean>
}

const isToolLookup = (v: unknown): v is ToolLookup => {
  const o = v as Record<string, unknown> | null
  return typeof o === 'object' && o !== null && ['claude', 'codex', 'git'].every((k) => o[k] === null || typeof o[k] === 'string')
}

const diskOf = (v: unknown): { free: number; total: number } | null => {
  const o = v as { free?: unknown; total?: unknown } | null
  const sized = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  return typeof o === 'object' && o !== null && sized(o.free) && sized(o.total) ? { free: o.free, total: o.total } : null
}

const memoryOf = (v: unknown): { total: number; available: number } | null => {
  const o = v as { total?: unknown; available?: unknown } | null
  const sized = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  return typeof o === 'object' && o !== null && sized(o.total) && sized(o.available) ? { total: o.total, available: o.available } : null
}

/** `install` and `checks` for `runtime status`: this machine's facts, with the Host's PATH and version when it answered. */
const report = (local: LocalProbe, host: Record<string, unknown> | null): { install: LocalProbe['install']; checks: StatusCheck[] } => {
  const { shellTools, unitTools, localDisk, shellFfprobe, ...facts } = local
  const hostTools = host && isToolLookup(host.tools) ? host.tools : null
  const hostVersion = host && typeof host.hostVersion === 'string' ? host.hostVersion : null
  // The registered projects live in the Host's state, so only it knows which disk is tightest; and its PATH is the one
  // ffprobe is run from. A Host that says neither (an older one, or a disk it could not read) leaves both to this side.
  const hostDisk = host ? diskOf(host.disk) : null
  const disk = hostDisk ? { ...hostDisk, scope: 'host' as const } : localDisk ? { ...localDisk, scope: 'profile-only' as const } : null
  const ffprobe = host && typeof host.ffprobe === 'boolean' ? { found: host.ffprobe, scope: 'host' as const } : { found: shellFfprobe, scope: 'shell' as const }
  // What only a running Host knows (remote short resources design §5.10): its limits, which it says only while other
  // computers may connect to this one, its memory, and the Job worktrees it gave up removing
  const limits = host ? limitsRead(host.limits) : null
  const memory = host ? memoryOf(host.memory) : null
  const leftover = host && Array.isArray(host.leftover) ? host.leftover.filter((p): p is string => typeof p === 'string') : []
  return {
    install: local.install,
    checks: statusChecks({ ...facts, tools: { shell: shellTools, host: hostTools, unit: unitTools }, hostVersion, disk, ffprobe, remote: limits ? { limits } : null, memory, leftover })
  }
}

/** `runtime start` and `runtime pair` from an agent session (security audit SEC-10). A speed bump, as every role check
 *  in this CLI: an agent that clears ASTERA_SESSION reads as a shell. */
export const agentRefusal = (cmd: string): HostCommandResult => ({
  ok: false,
  error: {
    code: 'PERMISSION_DENIED',
    message: `astera ${cmd.replace('-', ' ')} is for a person at their own shell or in the Astera app, not an agent session (an Astera agent session or agent shell)`
  }
})

const START_WAIT_MS = 10_000

/** `runtime limits`' flags (as the parser names them) and the limit each one sets. */
const LIMIT_FLAGS: ReadonlyArray<[arg: string, flag: string, key: keyof RuntimeLimits]> = [
  ['jobWorkers', '--job-workers', 'jobWorkers'],
  ['freeDisk', '--free-disk', 'freeDiskGb'],
  ['freeMemory', '--free-memory', 'freeMemoryPercent']
]

/** What a running Host says waits now (`runtime-status`), or null when it did not say it in a shape this reads. */
const waitingOf = (v: unknown): { n: number; hold: ReturnType<typeof holdOf> } | null => {
  const o = v as { n?: unknown; hold?: unknown } | null
  return typeof o === 'object' && o !== null && typeof o.n === 'number' && Number.isInteger(o.n) && o.n >= 0 ? { n: o.n, hold: holdOf(o.hold) } : null
}
const POLL_MS = 250
/** How long `runtime start` waits for an active service to start the Host before it starts one itself (remote status
 *  design §7.10). The service looks every 2 s while the Runtime is shut down, and a Host takes a few seconds to answer. */
export const SERVICE_WAIT_MS = 20_000

/** What `runtime shutdown` counts before it asks for `--force`: the kinds the Host says are running. */
const RUNNING_KINDS = [
  ['jobs', 'job'],
  ['sessions', 'session'],
  ['runs', 'run'],
  ['terminals', 'terminal']
] as const

/** The Host's `running` as counts, or null when it did not say (a Host from before this release, or a read that failed). */
const runningOf = (v: unknown): Record<(typeof RUNNING_KINDS)[number][0], number> | null => {
  const o = v as Record<string, unknown> | null
  if (typeof o !== 'object' || o === null) return null
  const n = (k: string): number => (typeof o[k] === 'number' && Number.isFinite(o[k]) && (o[k] as number) > 0 ? (o[k] as number) : 0)
  return { jobs: n('jobs'), sessions: n('sessions'), runs: n('runs'), terminals: n('terminals') }
}

/** `1 job, 2 sessions and 3 terminals`. */
const listed = (parts: string[]): string => (parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

export const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})

const hostDown = (): HostCommandResult =>
  failure('HOST_NOT_RUNNING', 'no Host is running for this profile; run `astera runtime start` first')

/** The Host's answer as a result: 2xx is the body, anything else its error with the exit code its status means. */
export const answered = (r: { status: number; body: unknown }): HostCommandResult => {
  if (r.status >= 200 && r.status < 300) return { ok: true, body: (r.body ?? {}) as Record<string, unknown> }
  const b = (r.body ?? {}) as { error?: string }
  return failure(codeForStatus(r.status), b.error ?? `the Host answered ${r.status}`)
}

/** Writes the switches and waits until the Gateway listens for those it was turned on for: `runtime start`, and `phones on`
 *  (Mobile M1 design §5). Answers where it listens for them. */
export async function bringUp(d: RuntimeCommandDeps, patch: Partial<RemoteSettings>, who: 'computers' | 'phones' = 'computers'): Promise<HostCommandResult> {
  const at = (s: Partial<RemoteSettings>): string | string[] | undefined => (who === 'phones' ? s.phonesListen : s.listen)
  // A profile the app never ran gets ask mode, Job Continuity and the migration marker before its Host reads them
  // (headless runtime design §1). An existing file is the app's, or a person's, and stays as it is.
  const settingsCreated = await d.ensureHeadlessSettings()
  // A start that fails after writing the file still says so: the retry finds it there and would not.
  const started = await (async (): Promise<HostCommandResult> => {
    // The identity first (Phase 3 minor): a start that cannot make one must not leave Remote on with no key to serve.
    const id = await d.ensureIdentity([at(patch) ?? []].flat()[0] ?? (await d.readSettings()).listen)
    const s = await d.writeSettings(patch)
    // **An active service starts the Host, not this command** (design §7.10): then it runs inside the unit, with the
    // unit's PATH, and the two do not race a start. The service reads the settings just written within seconds;
    // with no Host after the wait, this starts one as it always has.
    let viaService = false
    let startedByService = false
    if ((await d.unitActive?.().catch(() => false)) === true) {
      for (let waited = 0; ; waited += POLL_MS) {
        const seen = await d.hostCall('runtime-status', {}, { start: false })
        if ('error' in seen) return { ok: false, error: seen.error }
        if (!('down' in seen)) {
          viaService = true
          // One that answered at the first look ran before this: whose it is, nobody here saw
          startedByService = waited > 0
          break
        }
        if (waited >= SERVICE_WAIT_MS) break
        await d.sleep(POLL_MS)
      }
    }
    const reload = await d.hostCall('runtime-reload', {}, { start: !viaService })
    if ('error' in reload) return { ok: false, error: reload.error }
    if ('down' in reload) return failure('HOST_NOT_RUNNING', 'a Host could not be started for this profile')
    // A Host that was already running read Job Continuity off at its own start, and runtime-reload reloads only the
    // Gateway: the file just written reaches it here (the permission mode and the migration marker are read on use).
    if (settingsCreated) {
      const j = await d.hostCall('journal-reload', {}, { start: false })
      if (!('status' in j) || j.status !== 200)
        return failure('FAILED', 'the settings file was written, but the running Host did not read Job Continuity again: run astera host stop, then this command again')
    }
    let r: { status: number; body: unknown } = reload
    for (let waited = 0; ; waited += POLL_MS) {
      if (r.status !== 200) return answered(r)
      const body = r.body as Partial<Record<'gateway' | 'phonesGateway', { state?: string; code?: string; message?: string }>>
      const g = who === 'phones' ? body.phonesGateway : body.gateway
      if (g?.state === 'ready')
        return { ok: true, body: { listen: at(s), port: s.port, fingerprint: id.spkiSha256, ...(settingsCreated ? { settingsCreated: true } : {}), ...(startedByService ? { startedByService: true } : {}), ...(r.body as object) } }
      if (g?.state === 'failed')
        return failure('FAILED', `the Gateway failed: ${g.code ?? '?'}: ${g.message ?? ''}`, { gateway: g.code ?? 'FAILED' })
      if (waited >= START_WAIT_MS) return failure('TIMEOUT', `the Gateway was not ready after ${START_WAIT_MS / 1000} s`)
      await d.sleep(POLL_MS)
      const next = await d.hostCall('runtime-status', {}, { start: false })
      if ('error' in next) return { ok: false, error: next.error }
      if ('down' in next) return failure('HOST_NOT_RUNNING', 'the Host went away while the Gateway was starting')
      r = next
    }
  })()
  if (!settingsCreated || started.ok) return started
  return { ok: false, error: { ...started.error, details: { ...(started.error.details ?? {}), settingsCreated: true } } }
}

export async function runRuntimeCommand(cmd: string, args: Record<string, unknown>, d: RuntimeCommandDeps): Promise<HostCommandResult> {
  switch (cmd) {
    case 'runtime-start': {
      // Before anything is written (security audit SEC-10): opening this machine to the network is a person's call.
      if (d.agentSession) return agentRefusal(cmd)
      // A start is also what brings back a Runtime that was shut down (remote status design §7.10): nothing else clears the mark
      const patch: Partial<RemoteSettings> = { enabled: true, shutDown: false }
      if (args.listen !== undefined) {
        if (typeof args.listen !== 'string' || args.listen === '') return failure('INVALID_ARGUMENTS', '--listen needs an address')
        patch.listen = args.listen
      }
      if (args.port !== undefined) {
        const port = Number(args.port)
        if (!Number.isInteger(port) || port < 1 || port > 65535) return failure('INVALID_ARGUMENTS', '--port needs a whole number from 1 to 65535')
        patch.port = port
      }
      const r = await bringUp(d, patch)
      return r.ok ? { ok: true, body: { enabled: true, ...r.body } } : r
    }
    // Remote short resources design §5.5: what this Runtime keeps free, shown and changed on the computer itself
    case 'runtime-limits': {
      const given: Partial<RuntimeLimits> = {}
      for (const [arg, flag, key] of LIMIT_FLAGS) {
        if (args[arg] === undefined) continue
        if (limitsProblem({ [key]: args[arg] }) !== null)
          return failure('INVALID_ARGUMENTS', `${flag} needs a whole number from ${LIMIT_RANGES[key][0]} to ${LIMIT_RANGES[key][1]}`)
        given[key] = args[arg] as number
      }
      if (Object.keys(given).length === 0) {
        const s = await d.readSettings()
        // What waits is a running Host's to say. One that is down, older, or cannot be asked costs the read nothing
        const r = await d.hostCall('runtime-status', {}, { start: false })
        const waiting = 'status' in r && r.status === 200 ? waitingOf((r.body as { waiting?: unknown } | null)?.waiting) : null
        return { ok: true, body: { limits: limitsOf(s.limits), enabled: s.enabled, ...(waiting ? { waiting } : {}) } }
      }
      // Before anything is written: how much of this computer Jobs may use is a person's call, as opening it is
      if (d.agentSession) return agentRefusal(cmd)
      // Read first, so a file that cannot be read is refused and not replaced: a replacement starts from Remote off
      const current = await d.readSettings()
      const limits = await d.writeLimits(given)
      // A running Host reads the file again now (and wakes its loop); none is started for a change of limits
      const r = await d.hostCall('runtime-reload', {}, { start: false })
      const body = { limits, enabled: current.enabled }
      // The file is written by now. A Host that could not be told goes on with its earlier limits, which is an error
      // for a change, and the error says what did happen
      const untold = (e: CliError): HostCommandResult => ({
        ok: false,
        error: {
          code: e.code,
          message: `the limits were saved, and the running Host could not be told (${e.message}); it goes on with its earlier limits until \`astera runtime limits\` is run again or it restarts`,
          details: { ...e.details, saved: true, limits: body.limits }
        }
      })
      if ('error' in r) return untold(r.error)
      if ('down' in r) return { ok: true, body: { ...body, host: 'not running' } }
      const done = answered(r)
      return done.ok ? { ok: true, body: { ...body, host: 'running' } } : untold(done.error)
    }
    case 'runtime-stop': {
      const s = await d.writeSettings({ enabled: false })
      const r = await d.hostCall('runtime-reload', {}, { start: false })
      if ('error' in r) return { ok: false, error: r.error }
      if ('down' in r) return { ok: true, body: { enabled: s.enabled, host: 'not running' } }
      const done = answered(r)
      return done.ok ? { ok: true, body: { enabled: s.enabled, host: 'running', ...done.body } } : done
    }
    case 'runtime-shutdown': {
      // Before anything is asked or written: turning a Runtime off is a person's call, as turning it on is.
      if (d.agentSession) return agentRefusal(cmd)
      if (!d.retire) return failure('FAILED', 'astera runtime shutdown is run from a shell on the computer to shut down')
      const asked = await d.hostCall('runtime-status', {}, { start: false })
      if ('error' in asked) return { ok: false, error: asked.error }
      if (!('down' in asked)) {
        const status = answered(asked)
        if (!status.ok) return status
        // **Not while that computer's own app is open**, --force or not (design §7.10): the app would start a Host again
        // within seconds, and the person sitting there would lose their sessions to a command run elsewhere.
        if (status.body.appAttached === true)
          return failure('CONFLICT', 'the Astera app is open on this computer and would start a Host again; close it there first', { appAttached: true })
        if (status.body.appAttached !== false)
          return failure('FAILED', 'the Host did not say whether the Astera app is open on this computer, so nothing was changed; run `astera host stop` first, then `astera runtime shutdown`')
        if (args.force !== true) {
          const running = runningOf(status.body.running)
          if (!running) return failure('CONFLICT', 'the Host did not say what is running; --force shuts down whatever runs')
          const parts = RUNNING_KINDS.filter(([k]) => running[k] > 0).map(([k, word]) => `${running[k]} ${word}${running[k] === 1 ? '' : 's'}`)
          const total = RUNNING_KINDS.reduce((sum, [k]) => sum + running[k], 0)
          if (total > 0)
            return failure('CONFLICT', `${listed(parts)} ${total === 1 ? 'is' : 'are'} still running; --force ends ${total === 1 ? 'it' : 'them'} and shuts down`, { running })
        }
      }
      // The mark before the retire: the service must find it when its Host leaves, or it starts another.
      await d.writeSettings({ shutDown: true })
      if ('down' in asked) return { ok: true, body: { shutDown: true, host: 'not running' } }
      const left = await d.retire({ timeoutMs: HOST_STOP_WAIT_MS })
      if (typeof left === 'object') return { ok: false, error: left.error }
      if (left === 'timeout')
        return failure(
          'TIMEOUT',
          `the Runtime is marked shut down, but its Host did not leave within ${HOST_STOP_WAIT_MS / 1000} s; it may still be running (and possibly stuck)`,
          { shutDown: true, waitedMs: HOST_STOP_WAIT_MS }
        )
      return { ok: true, body: { shutDown: true, host: left === 'stopped' ? 'stopped' : 'not running' } }
    }
    case 'runtime-status': {
      const s = await d.readSettings()
      const id = await d.loadIdentity().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      const identity = id === null ? {} : 'error' in id ? { identityError: id.error } : { runtimeId: id.runtimeId, displayName: id.displayName, fingerprint: id.spkiSha256 }
      // A person asked for the checks: the Host tries the worktrees it gave up removing once more (design §5.8)
      const [r, local] = await Promise.all([d.hostCall('runtime-status', { retryLeftover: true }, { start: false }), d.probe?.() ?? null])
      if ('error' in r) return { ok: false, error: r.error }
      const base = { enabled: s.enabled, ...(s.phones === true ? { phones: true, phonesListen: s.phonesListen } : {}), ...(s.shutDown === true ? { shutDown: true } : {}), listen: s.listen, port: s.port, ...identity }
      // The Gateway that runs says whether it got its port; with no Host the port is tried here
      const gateway = async (g: GatewayState | undefined): Promise<{ port: number; inUse: boolean } | 'no answer' | null> => {
        if (!local || !remoteOpen(s)) return null
        if (g !== undefined) return g.state === 'disabled' ? null : { port: s.port, inUse: g.state === 'failed' && g.code === 'BIND_IN_USE' }
        if (d.hostHangs) return 'no answer'
        const { portTaken } = d
        if (!portTaken) return null
        const taken = await Promise.all((computersOpen(s) ? [s.listen] : (s.phonesListen ?? [s.listen])).map((a) => portTaken(a, s.port).catch(() => false)))
        return { port: s.port, inUse: taken.includes(true) }
      }
      // Exit stays 0 whatever the checks say: status is a report, and a script reads `checks`.
      if ('down' in r) return { ok: true, body: { ...base, host: 'not running', ...(local ? report({ ...local, gateway: await gateway(undefined) }, null) : {}) } }
      const done = answered(r)
      if (!done.ok) return done
      const held = await gateway(done.body[computersOpen(s) ? 'gateway' : 'phonesGateway'] as GatewayState | undefined ?? { state: 'disabled' })
      return { ok: true, body: { ...base, host: 'running', ...done.body, ...(local ? report({ ...local, gateway: held }, done.body) : {}) } }
    }
    case 'runtime-pair': {
      if (d.agentSession) return agentRefusal(cmd)
      // Read-only unless full control is asked for: a code that leaks then gives nobody this user's power (R6).
      // `--read-only` stays accepted for the scripts that passed it; with `--full-control` it is a contradiction.
      if (args.fullControl === true && args.readOnly === true) return failure('INVALID_ARGUMENTS', 'give --full-control or --read-only, not both')
      const permission = args.fullControl === true ? 'full-control' : 'read-only'
      // Everything a pairing string needs is checked before a code is made (Phase 3 minor): a code nobody can redeem,
      // while Remote is off, is not handed out.
      const s = await d.readSettings()
      if (!s.enabled) return failure('CONFLICT', 'Remote Runtime is off, so nothing could redeem a code; run `astera runtime start` first')
      // Shut down from another computer (remote status design §7.10): its Gateway is closed whoever started the Host
      if (s.shutDown === true) return failure('CONFLICT', 'this Runtime was shut down, so nothing could redeem a code; run `astera runtime start` first')
      const id = await d.loadIdentity()
      if (!id) return failure('FAILED', 'this machine has no Runtime identity yet; run `astera runtime start` first')
      const r = await d.hostCall('pair-create', { permission, ...(typeof args.name === 'string' ? { name: args.name } : {}) }, { start: false })
      if ('error' in r) return { ok: false, error: r.error }
      if ('down' in r) return hostDown()
      const done = answered(r)
      if (!done.ok) return done
      const everywhere = s.listen === '0.0.0.0' || s.listen === '::'
      // Never 0.0.0.0 in the string: with no private address found, this machine's name is the hint (`runtimes add
      // --address` overrides it on the other side).
      const address = everywhere ? (d.privateAddress() ?? d.hostname()) : s.listen
      const code = String(done.body.code)
      return {
        ok: true,
        body: {
          pairing: formatPairing({ address, port: s.port, code, fingerprint: id.spkiSha256 }),
          address,
          port: s.port,
          code,
          fingerprint: id.spkiSha256,
          expiresAt: done.body.expiresAt,
          permission,
          // The code's id (Host `pendingPairings`), for Settings to tell when it has been spent. Never the code's hash.
          ...(typeof done.body.id === 'string' ? { pairingId: done.body.id } : {})
        }
      }
    }
    case 'runtime-clients':
    case 'runtime-revoke': {
      if (cmd === 'runtime-revoke' && (typeof args.id !== 'string' || args.id === '')) return failure('INVALID_ARGUMENTS', 'revoke needs --id <clientId> (from `astera runtime clients`)')
      const r = await d.hostCall(cmd === 'runtime-clients' ? 'clients-list' : 'clients-revoke', cmd === 'runtime-revoke' ? { id: args.id } : {}, { start: false })
      if ('error' in r) return { ok: false, error: r.error }
      if ('down' in r) return hostDown()
      return answered(r)
    }
    case 'runtime-serve':
      return failure('FAILED', 'runtime serve runs in the foreground from run.ts, not here')
    default:
      return failure('FAILED', `${cmd} is not a runtime command`)
  }
}
