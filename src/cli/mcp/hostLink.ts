// One connection to the Host for the life of `astera mcp serve` (MCP design §4). The CLI's own
// `callHost` fixes its call id to 'cli_1' and lives for one command; this link numbers its calls,
// reconnects when the Host goes, and starts one when none answers (M4). It never reads stdin or writes
// stdout.
import type { ConnectFailure, HostConnection } from '../../core/host/connect'
import { HOST_FEATURE_MCP, HOST_FEATURE_ORCH } from '../../core/host/protocol'
import type { HostAnswer } from '../run'
import { isAcpSessionId } from '../../core/acpSessions/ids'
import type { CliErrorCode } from '../../core/orchestration/cliOutput'

/** A call that got no answer. The local link names the four codes below; a paired Runtime's link (remoteLink.ts) names
 *  the remote ones (remote runtime design §3.10). */
/** `details.reason`: which case of the code (managed SSH design §5), as the CLI's envelope says it. */
export type LinkFailure = { code: CliErrorCode; message: string; details?: { reason: string } | { runtime: string } }

export interface HostLink {
  /** `opts.tool`: the call is made for an MCP `tools/call`, which the Host counts as the session using an Astera tool (the first-turn
   *  warning). The reads a resources listing or a prompt makes do not say so. */
  call(cmd: string, args: Record<string, unknown>, request?: string, opts?: { tool?: true }): Promise<HostAnswer | LinkFailure>
  close(): void
}

const isFailure = (c: HostConnection | ConnectFailure): c is ConnectFailure => 'error' in c

/** The commands sent with the session the server serves (plugin agent tools design §2): a plugin tool call, which asks
 *  whose call it is, and `tasks-delegate`, `tasks-revise`, `tasks-review` and `tasks-cancel` (universal agents Tasks 10,
 *  12, 13 and 14), which an agent may send only for a Run its session coordinates. */
const SESSION_COMMANDS: ReadonlySet<string> = new Set([
  'plugins-call',
  'tasks-delegate',
  'tasks-revise',
  'tasks-review',
  'tasks-cancel',
  // the four a chat sends as its Run's coordinator (ACP chat coordinator Task 3)
  'run-create',
  'reply',
  'gate-create',
  'worker-start'
])

export function openHostLink(a: {
  connect(): Promise<HostConnection | ConnectFailure>
  /** Starts a Host when none answers (MCP design M4). Resolves true when one now answers. */
  startHost(): Promise<boolean>
  log(m: string): void
  /** Per-call deadline. Only wait_for_run holds on the Host, for at most MCP_LIMITS.waitSeconds
   *  (40 s), so the default leaves it 10 s for the Host's answer. */
  timeoutMs?: number
  /** The agent session this server serves, as its client passed it (`ASTERA_SESSION`, `ASTERA_GATEWAY_TOKEN`): sent with
   *  the plugin tool commands, `tasks-delegate` and the rest (SESSION_COMMANDS), which ask whose call it is (plugin agent
   *  tools design §2), and with every call when it is a chat's (`acp_`). Any other call stays sessionless, as an MCP call always was. */
  identity?: { session: string; token?: string }
}): HostLink {
  // 50 s: Cursor cuts a tool call at 60 s and Codex documents 60 s as its default, so answering
  // TIMEOUT first lets the agent see why the call ended instead of a bare client-side cut.
  const timeoutMs = a.timeoutMs ?? 50_000
  // A connection and the calls sent on it: its close flushes only these.
  type Live = { c: HostConnection; pending: Map<string, (r: HostAnswer | LinkFailure) => void> }
  let conn: Promise<Live | LinkFailure> | null = null
  let current: Live | null = null
  let closed = false
  let next = 1

  const failureOf = (f: ConnectFailure): LinkFailure =>
    f.error === 'impostor'
      ? { code: 'PERMISSION_DENIED', message: "something answered at the Host's address but could not prove it is this account's Host" }
      : f.error === 'protocol'
        ? { code: 'VERSION_MISMATCH', message: 'the Host speaks another protocol; update Astera so the app and the CLI match' }
        : { code: 'HOST_NOT_RUNNING', message: 'Astera Host is not running and could not be started. Start it with `astera host start`.' }

  const open = async (): Promise<Live | LinkFailure> => {
    let c = await a.connect()
    if (isFailure(c) && c.error === 'unreachable' && (await a.startHost())) c = await a.connect()
    if (isFailure(c)) return failureOf(c)
    if (!c.hello.features.includes(HOST_FEATURE_ORCH) || !c.hello.features.includes(HOST_FEATURE_MCP)) {
      c.close()
      return { code: 'VERSION_MISMATCH', message: `the Host (${c.hello.host}) is too old for MCP clients; update Astera` }
    }
    const live: Live = { c, pending: new Map() }
    const { pending } = live
    c.onMessage((m) => {
      if (m.t !== 'orch-result') return
      const done = pending.get(m.call)
      if (!done) return
      pending.delete(m.call)
      done({
        status: m.status,
        body: m.body,
        ...(m.replayed === true ? { replayed: true as const } : {}),
        ...(m.observed === true ? { observed: true as const } : {})
      })
    })
    c.onClose(() => {
      if (current === live) {
        current = null
        conn = null
      }
      a.log('the Host connection closed')
      for (const [id, done] of pending) {
        pending.delete(id)
        done({ code: 'HOST_NOT_RUNNING', message: 'the Host went away during the call; retry with the same requestId' })
      }
    })
    current = live
    return live
  }

  return {
    async call(cmd, args, request, opts) {
      if (closed) return { code: 'HOST_NOT_RUNNING', message: 'the MCP server is shutting down' }
      if (conn === null) conn = open()
      const mine = conn
      const l = await mine
      if ('code' in l) {
        if (conn === mine) conn = null
        return l
      }
      // The connection can close between its open resolving and this call resuming; its close has
      // flushed `pending` already, so a call registered on it now would wait out the whole deadline.
      if (current !== l) return { code: 'HOST_NOT_RUNNING', message: 'the Host went away during the call; retry with the same requestId' }
      const call = `mcp_${next++}`
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          l.pending.delete(call)
          resolve({
            code: 'TIMEOUT',
            message: `the Host did not answer ${cmd} within ${Math.round(timeoutMs / 1000)} s; ${
              cmd === 'jobs-run'
                ? 'the Run may still be starting, check with get_job'
                : 'the command may still finish, re-read with a get_ tool'
            }`
          })
        }, timeoutMs)
        l.pending.set(call, (r) => {
          clearTimeout(timer)
          resolve(r)
        })
        const who = a.identity !== undefined && (SESSION_COMMANDS.has(cmd) || isAcpSessionId(a.identity.session)) ? a.identity : { session: '' }
        l.c.call({ t: 'orch-call', call, cmd, args, session: who.session, ...(who.token !== undefined ? { token: who.token } : {}), ...(request !== undefined ? { request } : {}), ...(who.token !== undefined && opts?.tool === true ? { tool: true } : {}) })
      })
    },
    close() {
      closed = true
      void conn?.then((l) => ('code' in l ? undefined : l.c.close()))
      conn = null
    }
  }
}
