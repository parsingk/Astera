// `astera runtime update [--now | --cancel]` (remote update design §5.9): this computer's Runtime changed to the version
// this command line is. The Host does the waiting; a Host from before it knew how is changed at once, or not at all.
import type { CliError } from '../../core/orchestration/cliOutput'
import { compareVersions } from '../../core/versions'
import { HOST_STOP_WAIT_MS } from '../../core/host/unresponsive'
import type { HostCommandResult } from '../host'
import { recordsNewer } from './recordsNewer'

export interface UpdateDeps {
  agentSession: boolean
  /** The version installed here, or null when this astera is no Host package. */
  installed: string | null
  /** The version that last wrote this profile (versionFile.ts). */
  recordsVersion(): Promise<string | null>
  hostCall(cmd: string, args: Record<string, unknown>, o: { start: boolean }): Promise<{ status: number; body: unknown } | { down: true } | { error: CliError }>
  unitActive(): Promise<boolean>
  /** `systemctl --user <verb> astera-runtime`; false when it failed. */
  unit(verb: 'stop' | 'start'): Promise<boolean>
  retire(o: { timeoutMs: number }): Promise<'stopped' | 'absent' | 'timeout' | { error: CliError }>
  startHost(): Promise<HostCommandResult>
  /** The update hold for this long, or let go of (updateHold.ts): every `astera runtime serve` leaves with 75 at one and
   *  is started again as the version installed. */
  holdServices(ms: number | null): void
  sleep(ms: number): Promise<void>
  now(): number
}

/** How long the new version may take to answer once the old one leaves: its commands in flight (20 s), the spawns it
 *  took (20 s), the service's wait before it starts again, and a first start with its copy. */
export const CHANGE_WAIT_MS = 120_000
const LOOK_MS = 500
/** How long a `serve` from before this command is held off once its Host left: it looks every ten seconds. */
export const OLD_SERVE_MS = 25_000

const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})
const bodyOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const saidBy = (v: unknown): string => {
  const e = bodyOf(v).error
  return typeof e === 'string' ? e : 'the Host refused'
}

export async function runUpdate(args: { now?: boolean; cancel?: boolean }, d: UpdateDeps): Promise<HostCommandResult> {
  if (args.now === true && args.cancel === true) return failure('INVALID_ARGUMENTS', 'give --now or --cancel, not both')
  if (d.agentSession) return failure('PERMISSION_DENIED', 'astera runtime update is for a person at their own shell, not an agent session')
  const installed = d.installed
  if (installed === null) return failure('CONFLICT', 'this astera was not installed from the Host package, so there is no package to change to; the Astera app updates itself')
  if (args.cancel !== true) {
    const writtenBy = await d.recordsVersion()
    if (writtenBy !== null && compareVersions(writtenBy, installed) > 0) return { ok: false, error: recordsNewer(installed, writtenBy) }
  }
  const r = await d.hostCall('runtime-update', { when: args.cancel === true ? 'cancel' : args.now === true ? 'now' : 'idle' }, { start: false })
  if ('error' in r) return { ok: false, error: r.error }
  if ('down' in r) return { ok: true, body: { state: 'none', installed, host: 'not running' } }
  if (r.status === 200) return bodyOf(r.body).state === 'leaving' ? changed(installed, d) : { ok: true, body: bodyOf(r.body) }
  if (r.status !== 501) return failure(r.status === 409 ? 'CONFLICT' : r.status === 403 ? 'PERMISSION_DENIED' : 'FAILED', saidBy(r.body))
  if (args.cancel === true) return { ok: true, body: { state: 'none', installed } }
  return beforeThis(args.now === true, installed, d)
}

/** The Host that runs does not know this command. It cannot wait for its work, so a change ends what runs. */
async function beforeThis(now: boolean, installed: string, d: UpdateDeps): Promise<HostCommandResult> {
  const asked = await d.hostCall('runtime-status', {}, { start: false })
  if ('error' in asked) return { ok: false, error: asked.error }
  const status = 'down' in asked ? {} : bodyOf(asked.body)
  const version = typeof status.hostVersion === 'string' ? status.hostVersion : 'an earlier version'
  if (status.appAttached === true) return failure('CONFLICT', 'the Astera app is open on this computer and would start a Host again; close it there first', { appAttached: true })
  if (!now)
    return failure(
      'CONFLICT',
      `the running Host is ${version}, from before this command, and cannot wait for its work to end. When what it runs may end, \`astera runtime update --now\` changes it at once`,
      { ...(status.running !== undefined ? { running: status.running } : {}) }
    )
  // A service that is active may only watch a Host a shell started: stopping it is not enough, and leaving it on would
  // start the old program again
  const service = await d.unitActive()
  // A supervisor of another kind keeps its old `serve`, which would start the old program at the next crash, on records
  // that program does not know to refuse. A hold is what it does know
  if (service) await d.unit('stop')
  else d.holdServices(HOST_STOP_WAIT_MS + OLD_SERVE_MS)
  const left = await d.retire({ timeoutMs: HOST_STOP_WAIT_MS })
  if (typeof left === 'object' || left === 'timeout') {
    if (service) await d.unit('start')
    else d.holdServices(null)
    return typeof left === 'object'
      ? { ok: false, error: left.error }
      : failure('TIMEOUT', `the running Host (${version}) did not leave within ${HOST_STOP_WAIT_MS / 1000} s, so nothing was changed`)
  }
  if (service) {
    if (!(await d.unit('start'))) return failure('FAILED', 'the old Host left, and the astera-runtime service could not be started: systemctl --user status astera-runtime says why')
  } else {
    d.holdServices(OLD_SERVE_MS)
    const started = await d.startHost()
    if (!started.ok) return started
  }
  return changed(installed, d)
}

/** Waits until the version installed here answers. */
async function changed(installed: string, d: UpdateDeps): Promise<HostCommandResult> {
  const end = d.now() + CHANGE_WAIT_MS
  for (;;) {
    const r = await d.hostCall('runtime-status', {}, { start: false })
    if ('status' in r && bodyOf(r.body).hostVersion === installed) return { ok: true, body: { state: 'changed', installed, running: installed } }
    if (d.now() >= end)
      return failure('TIMEOUT', `the Host left for ${installed}, and ${installed} has not answered after ${CHANGE_WAIT_MS / 1000} s; the profile's host/host.log and host/host-stderr.log say why`)
    await d.sleep(LOOK_MS)
  }
}
