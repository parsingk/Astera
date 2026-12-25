// `astera runtime start | stop | status | pair | clients | revoke` (and `serve`, in serve.ts, which run.ts dispatches;
// named here as 'runtime-serve' only so the agent-context witness finds every runtime command in one file) (remote runtime design §2.9, plan ruling P1): the
// person's switches for Remote Runtime on this machine. They answer in the CLI process, reading and writing
// remote-runtime.json and the identity, and ask the Host only what only it knows. Everything a command needs from the
// machine comes through `RuntimeCommandDeps`, so each one is tested without a Host or a network.
import type { HostCommandResult } from '../host'
import { codeForStatus, type CliError } from '../../core/orchestration/cliOutput'
import type { RemoteSettings } from '../../core/remote/settings'
import { formatPairing } from '../../core/remote/pairing'
import { statusChecks, type StatusCheck, type ToolLookup } from '../../core/runtime/statusChecks'
import type { LocalProbe } from '../../core/runtime/statusProbe'

export interface RuntimeCommandDeps {
  readSettings(): Promise<RemoteSettings>
  writeSettings(patch: Partial<RemoteSettings>): Promise<RemoteSettings>
  /** Makes the identity on the first start (its certificate names `san`), or answers the one there. */
  ensureIdentity(san: string): Promise<{ runtimeId: string; spkiSha256: string; displayName: string }>
  loadIdentity(): Promise<{ runtimeId: string; spkiSha256: string; displayName: string } | null>
  /** One Host command for this profile. `start`: start a Host first when none answers. `down` when none answers. */
  hostCall(
    cmd: string,
    args: Record<string, unknown>,
    o: { start: boolean }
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
  /** This machine's side of `runtime status`'s checks (headless Host package design §4): never throws. Absent (the
   *  app's Settings screen, which polls status and shows no checks): the answer carries no `install` and `checks`. */
  probe?(): Promise<LocalProbe>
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
  return { install: local.install, checks: statusChecks({ ...facts, tools: { shell: shellTools, host: hostTools, unit: unitTools }, hostVersion, disk, ffprobe }) }
}

/** `runtime start` and `runtime pair` from an agent session (security audit SEC-10). A speed bump, as every role check
 *  in this CLI: an agent that clears ASTERA_SESSION reads as a shell. */
const agentRefusal = (cmd: string): HostCommandResult => ({
  ok: false,
  error: {
    code: 'PERMISSION_DENIED',
    message: `astera ${cmd.replace('-', ' ')} is for a person at their own shell or in the Astera app, not an agent session (an Astera agent session or agent shell)`
  }
})

const START_WAIT_MS = 10_000
const POLL_MS = 250

const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})

const hostDown = (): HostCommandResult =>
  failure('HOST_NOT_RUNNING', 'no Host is running for this profile; run `astera runtime start` first')

/** The Host's answer as a result: 2xx is the body, anything else its error with the exit code its status means. */
const answered = (r: { status: number; body: unknown }): HostCommandResult => {
  if (r.status >= 200 && r.status < 300) return { ok: true, body: (r.body ?? {}) as Record<string, unknown> }
  const b = (r.body ?? {}) as { error?: string }
  return failure(codeForStatus(r.status), b.error ?? `the Host answered ${r.status}`)
}

export async function runRuntimeCommand(cmd: string, args: Record<string, unknown>, d: RuntimeCommandDeps): Promise<HostCommandResult> {
  switch (cmd) {
    case 'runtime-start': {
      // Before anything is written (security audit SEC-10): opening this machine to the network is a person's call.
      if (d.agentSession) return agentRefusal(cmd)
      const patch: Partial<RemoteSettings> = { enabled: true }
      if (args.listen !== undefined) {
        if (typeof args.listen !== 'string' || args.listen === '') return failure('INVALID_ARGUMENTS', '--listen needs an address')
        patch.listen = args.listen
      }
      if (args.port !== undefined) {
        const port = Number(args.port)
        if (!Number.isInteger(port) || port < 1 || port > 65535) return failure('INVALID_ARGUMENTS', '--port needs a whole number from 1 to 65535')
        patch.port = port
      }
      // A profile the app never ran gets ask mode, Job Continuity and the migration marker before its Host reads them
      // (headless runtime design §1). An existing file is the app's, or a person's, and stays as it is.
      const settingsCreated = await d.ensureHeadlessSettings()
      // A start that fails after writing the file still says so: the retry finds it there and would not.
      const started = await (async (): Promise<HostCommandResult> => {
        // The identity first (Phase 3 minor): a start that cannot make one must not leave Remote on with no key to serve.
        const id = await d.ensureIdentity(patch.listen ?? (await d.readSettings()).listen)
        const s = await d.writeSettings(patch)
        const reload = await d.hostCall('runtime-reload', {}, { start: true })
        if ('error' in reload) return { ok: false, error: reload.error }
        if ('down' in reload) return failure('HOST_NOT_RUNNING', 'a Host could not be started for this profile')
        // A Host that was already running read Job Continuity off at its own start, and runtime-reload reloads only the
        // Gateway: the file just written reaches it here (the permission mode and the migration marker are read on use).
        if (settingsCreated) {
          const j = await d.hostCall('journal-reload', {}, { start: false })
          if (!('status' in j) || j.status !== 200)
            return failure('FAILED', 'the settings file was written, but the running Host did not read Job Continuity again: run astera host stop, then astera runtime start')
        }
        let r: { status: number; body: unknown } = reload
        for (let waited = 0; ; waited += POLL_MS) {
          if (r.status !== 200) return answered(r)
          const g = (r.body as { gateway?: { state?: string; code?: string; message?: string } }).gateway
          if (g?.state === 'ready')
            return { ok: true, body: { enabled: true, listen: s.listen, port: s.port, fingerprint: id.spkiSha256, ...(settingsCreated ? { settingsCreated: true } : {}), ...(r.body as object) } }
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
    case 'runtime-stop': {
      const s = await d.writeSettings({ enabled: false })
      const r = await d.hostCall('runtime-reload', {}, { start: false })
      if ('error' in r) return { ok: false, error: r.error }
      if ('down' in r) return { ok: true, body: { enabled: s.enabled, host: 'not running' } }
      const done = answered(r)
      return done.ok ? { ok: true, body: { enabled: s.enabled, host: 'running', ...done.body } } : done
    }
    case 'runtime-status': {
      const s = await d.readSettings()
      const id = await d.loadIdentity().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      const identity = id === null ? {} : 'error' in id ? { identityError: id.error } : { runtimeId: id.runtimeId, displayName: id.displayName, fingerprint: id.spkiSha256 }
      const [r, local] = await Promise.all([d.hostCall('runtime-status', {}, { start: false }), d.probe?.() ?? null])
      if ('error' in r) return { ok: false, error: r.error }
      const base = { enabled: s.enabled, listen: s.listen, port: s.port, ...identity }
      // Exit stays 0 whatever the checks say: status is a report, and a script reads `checks`.
      if ('down' in r) return { ok: true, body: { ...base, host: 'not running', ...(local ? report(local, null) : {}) } }
      const done = answered(r)
      return done.ok ? { ok: true, body: { ...base, host: 'running', ...done.body, ...(local ? report(local, done.body) : {}) } } : done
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
