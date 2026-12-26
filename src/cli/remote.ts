// `astera --runtime <id|name> ...` (remote runtime design §2.8, §3.4, §3.9, X1-14): a command sent to a paired Runtime
// through the controller link instead of this machine's Host. Five refusals come before anything else, in this
// order, and none of them reads a file of this profile:
//
// 1. a command the Runtime does not offer at all (its target is not "yes"): RUNTIME_CAPABILITY_MISSING. This is what
//    keeps every local fallback away from a remote target: the state file, the pending-report queue, `host`,
//    `skills`, `higgsfield`, `mcp`, `projects add` and the rest are local only;
// 2. a `jobs create` with no `--cwd`: the folder is the Runtime's, so this machine's working directory is never
//    filled in for it (D8.3);
// 3. a change asked from a sandboxed session, or one whose sandbox this machine's Host cannot vouch for: PERMISSION_DENIED
//    (remote governance design §7.4). The one that asks this machine's Host, and only from inside an agent session;
// 4. a Runtime nobody paired: RUNTIME_NOT_FOUND;
// 5. a Runtime this computer disconnected from on purpose: RUNTIME_DISCONNECTED (remote status design §7.8).
//
// Arguments go as typed: a path names a folder on the Runtime, so nothing here resolves it against this machine.
import { remoteFileCommand, remoteMutation, remoteTarget } from '../core/remote/targets'
import { sandboxedRemoteFileRefusal, sandboxedRemoteRefusal, sandboxedSshRefusal } from './callerSandboxed'
import { openRemoteLink, targetOf, type RemoteLink, type RemoteTarget } from '../core/remote/link'
import { RemoteError } from '../core/remote/client'
import { bodyCodeOf, codeForStatus, messageFrom, refusalDetailsOf, remoteCodeOf, type CliError } from '../core/orchestration/cliOutput'
import { disconnectedMessage, factsNoter, seenRecorder, type RuntimeRegistry } from '../core/runtimes/registry'
import type { ClientInfo, HelloFrame } from '../core/remote/frames'
import { spelledCommand } from '../core/orchestration/cliUsage'
import { DEFAULT_WAIT_TIMEOUT_MS } from '../core/orchestration/types'
import { controllerRegistry, resolveRuntime } from './runtimes'
import { clientTimeoutMs, followRun, type HostAnswer, type OutputMode } from './follow'

export interface RemoteDeps {
  registry(): Promise<RuntimeRegistry>
  /** `client` is what this CLI says about itself at sign-in; answerRemote always gives it. */
  link(t: RemoteTarget, o?: { onHello?(h: HelloFrame): void; client?: ClientInfo; mayDial?(): Promise<RemoteError | null> }): RemoteLink
  /** Whether the session this CLI runs in is sandboxed (remote governance design §7.4, cli/callerSandboxed.ts), asked
   *  only before a change. Absent, nothing is asked. */
  callerSandboxed?: () => Promise<boolean>
}

type Refused = { error: CliError }

/** A link failure as the CLI says it: its §3.10 code, the Runtime it was, and for a change whose answer was lost the
 *  request id, so `requests show` on that Runtime can be asked once it answers again. */
const refusalOf = (e: RemoteError, runtimeId: string, request: string | undefined): Refused => {
  // Refused before a byte was written (remote files design): the call itself is too large, which is the caller's to change
  if (e.code === 'REMOTE_CALL_TOO_LARGE')
    return { error: { code: 'INVALID_ARGUMENTS', message: e.message, details: { code: e.code, runtime: runtimeId } } }
  const code = remoteCodeOf({ code: e.code }) ?? 'FAILED'
  const lost = code === 'RUNTIME_OUTCOME_UNKNOWN' || code === 'REMOTE_TIMEOUT'
  return {
    error: {
      code,
      message:
        code === 'RUNTIME_OUTCOME_UNKNOWN'
          ? `${e.message}. List the newest Jobs on this runtime before trying again.`
          : e.message,
      details: {
        runtime: runtimeId,
        // The id, and the command that asks that Runtime about it (R3 final review I2)
        ...(lost && request !== undefined ? { requestId: request, queryCommand: `astera --runtime ${runtimeId} requests show --id ${request}` } : {}),
        ...(e.reason !== undefined && { reason: e.reason })
      }
    }
  }
}

/** `--runtime` after the command (review I4). A public command refuses it as a flag it does not take; a session command
 *  takes any flag, so it would land in the arguments and the command would run on this machine. */
export function trailingRuntimeError(args: Record<string, unknown>): string | null {
  return args.runtime === undefined ? null : '--runtime goes before the command: astera --runtime <id|name> <command> ...'
}

/** The commands that make a Job and fill a missing folder with the Runtime Host's own working directory (command.ts):
 *  `jobs create`, and `run-create`, its older name (review I5). */
const MAKES_A_JOB: ReadonlySet<string> = new Set(['jobs-create', 'run-create'])

/** Whether `--runtime` can take this command of the CLI to a Runtime. Every `runtime` command is answered by this process
 *  for this computer (run.ts), though a Runtime's Host offers a controller some by the same names: the app asks those. */
export const cliReachesRuntime = (cmd: string): boolean => remoteTarget(cmd) === 'yes' && !cmd.startsWith('runtime-')

export async function answerRemote(a: {
  cmd: string
  args: Record<string, unknown>
  runtime: string
  request: string
  /** `--retry`: this change resends one whose answer was lost (R3 gap 3). */
  retry?: boolean
  profileDir: string
  mode: OutputMode
  write(text: string): void
  version: string
  /** Whether this CLI runs inside an agent session (remote governance design §7.1): the Runtime reads it as a person
   *  only when this is false. */
  agent: boolean
  deps?: Partial<RemoteDeps>
}): Promise<HostAnswer | Refused> {
  if (!cliReachesRuntime(a.cmd))
    return {
      error: {
        code: 'RUNTIME_CAPABILITY_MISSING',
        message: `${spelledCommand(a.cmd)} works on this machine only; it has no --runtime form`
      }
    }
  if (MAKES_A_JOB.has(a.cmd) && (typeof a.args.cwd !== 'string' || a.args.cwd === ''))
    return {
      error: {
        code: 'INVALID_ARGUMENTS',
        message: `a remote ${spelledCommand(a.cmd)} needs --cwd: the folder on the Runtime, which this machine's folder is not`
      }
    }
  // §7.4: a sandboxed session only reads a Runtime, and reads none of its files (remote files design). Asked before the
  // registry is read, so a refused call opens nothing.
  // Asked once whatever asks it: a change, a file command, and a Runtime paired over SSH
  let askedSandbox: Promise<boolean | undefined> | null = null
  const sandboxed = (): Promise<boolean | undefined> => (askedSandbox ??= a.deps?.callerSandboxed?.() ?? Promise.resolve(undefined))
  if ((remoteMutation(a.cmd) || remoteFileCommand(a.cmd)) && (await sandboxed()) === true)
    return { error: { code: 'PERMISSION_DENIED', message: remoteFileCommand(a.cmd) ? sandboxedRemoteFileRefusal(a.cmd) : sandboxedRemoteRefusal(a.cmd) } }
  const registry = await (a.deps?.registry ?? (() => controllerRegistry(a.profileDir)))()
  const found = resolveRuntime(await registry.list(), a.runtime)
  if ('code' in found) return { error: { code: found.code, message: found.message } }
  // Remote status design §7.8: this computer disconnected from it on purpose, so nothing is dialled, for a read neither
  if (found.disconnected) return { error: { code: 'RUNTIME_DISCONNECTED', message: disconnectedMessage(found), details: { runtime: found.runtimeId } } }
  // Managed SSH design §4a: refused before ssh runs, a read too
  if (found.ssh !== undefined && (await sandboxed()) === true)
    return { error: { code: 'RUNTIME_PERMISSION_DENIED', message: sandboxedSshRefusal(found.name), details: { runtime: found.runtimeId, reason: 'sandboxed' } } }
  const token = await registry.token(found.runtimeId)
  if (token === null)
    return { error: { code: 'RUNTIME_NOT_FOUND', message: `${found.name} has no token on this machine; pair it again with \`astera runtimes add\`` } }
  const target: RemoteTarget = targetOf(found, token, a.profileDir)
  /** The Runtime answered (design §4.5, Phase 3 minor): kept at most once a minute, and never at the cost of the answer. */
  const reached = seenRecorder(registry, found.runtimeId, found.lastSeenAt)
  /** The sign-in hello's facts (remote governance design §4.1), every write waited for before this command returns:
   *  the CLI exits right after it. Facts the profile already holds are not written, so the common command takes no
   *  store lock. */
  const note = factsNoter(registry, found.runtimeId, found.facts)
  let noted: Promise<void> = Promise.resolve()
  const onHello = (h: HelloFrame): void => {
    noted = noted.then(() => note(h))
  }
  const client: ClientInfo = { name: 'astera cli', version: a.version, surface: 'cli', agent: a.agent }
  /** Asked before every dial (remote status design §7.8): a command that was running when the person disconnected
   *  (`jobs wait`, `runs follow`) does not dial again after its connection drops. */
  const mayDial = async (): Promise<RemoteError | null> => {
    const now = (await registry.list()).find((p) => p.runtimeId === found.runtimeId)
    return now?.disconnected ? new RemoteError('RUNTIME_DISCONNECTED', disconnectedMessage(now)) : null
  }
  const link = (
    a.deps?.link ??
    ((t: RemoteTarget, o?: { onHello?(h: HelloFrame): void; client?: ClientInfo; mayDial?(): Promise<RemoteError | null> }) =>
      openRemoteLink({ ...o, target: t, client: o?.client ?? client }))
  )(target, { onHello, client, mayDial })
  try {
    if (a.cmd === 'runs-follow') {
      let lost: RemoteError | null = null
      const followed = await followRun({
        id: a.args.id,
        mode: a.mode,
        timeoutMs: typeof a.args.timeoutMs === 'number' ? a.args.timeoutMs : DEFAULT_WAIT_TIMEOUT_MS,
        write: a.write,
        call: async (callArgs, timeoutMs) => {
          const r = await link.call(a.cmd, callArgs, { timeoutMs })
          if (r instanceof RemoteError) {
            lost = r
            return { unreachable: r.message }
          }
          return r
        }
      })
      if ('ended' in followed) {
        await reached()
        return { status: 200, body: followed.ended }
      }
      if ('refused' in followed) {
        await reached()
        return followed.refused
      }
      return refusalOf(lost ?? new RemoteError('RUNTIME_OFFLINE', 'stuck' in followed ? followed.stuck : followed.unreachable), found.runtimeId, undefined)
    }
    // §3.9: only a change carries the request id, so a resend of it is a retry the Runtime can answer from its receipt.
    const request = remoteMutation(a.cmd) ? a.request : undefined
    const r = await link.call(a.cmd, a.args, {
      ...(request !== undefined ? { request } : {}),
      ...(request !== undefined && a.retry === true ? { retry: true as const } : {}),
      timeoutMs: clientTimeoutMs({ cmd: a.cmd, args: a.args })
    })
    if (r instanceof RemoteError) return refusalOf(r, found.runtimeId, request)
    await reached()
    if (r.status >= 200 && r.status < 300) return r
    // A refusal from the Runtime names that Runtime (review I2), so its next steps point there and not here.
    const code = bodyCodeOf(r.body) ?? codeForStatus(r.status)
    const message = messageFrom(r.body, `the Runtime answered ${r.status}`)
    if (code === 'RUNTIME_OUTCOME_UNKNOWN') return refusalOf(new RemoteError(code, message), found.runtimeId, request)
    return { error: { code, message, details: { ...refusalDetailsOf(r.body), runtime: found.runtimeId } } }
  } finally {
    link.close()
    await noted
  }
}
