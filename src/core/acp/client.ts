// A minimal ACP v1 client over a line process (spec 3.3): initialize, session/new, one session/prompt
// at a time, and the policy that keeps a reviewer from changing anything. Hand-written, no SDK; it
// speaks only the methods it needs. See ./permission.ts for the permission policy and ./jsonRpc.ts for
// the framing.
import type { ProcLike } from '../sessions/proc'
import { parseInitialize, type HandshakeFacts } from './handshake'
import { createJsonRpcPeer, JsonRpcError, JsonRpcTimeout } from './jsonRpc'
import { decidePermission, WRITE_KINDS } from './permission'
import type { AcpUsage } from './usage'
export type { AcpUsage } from './usage'

export const ACP_PROTOCOL_VERSION = 1

const INITIALIZE_TIMEOUT_MS = 120_000
const NEW_SESSION_TIMEOUT_MS = 60_000
/** A set_mode that does not answer is logged and the review goes on, as any failure of that call does (final fix wave D2). */
export const SET_MODE_TIMEOUT_MS = 30_000
/** One turn's collected message is kept to this many characters, its tail: the verdict is at the end (final fix wave D2). */
export const TURN_TEXT_MAX = 2_000_000
/** How long a `session/cancel` waits for the turn to end before the caller kills the agent (batch C 9). */
export const CANCEL_WAIT_MS = 5_000
const SIGN_IN_CODE = -32000
const METHOD_NOT_FOUND = -32601

export type AcpFailureKind = 'unsupported-version' | 'sign-in' | 'timeout' | 'exited' | 'violation' | 'protocol'

export class AcpFailure extends Error {
  constructor(public kind: AcpFailureKind, message: string, public stderrTail?: string) {
    super(message)
    this.name = 'AcpFailure'
  }
}

export interface AcpTurn {
  stopReason: string
  /** Everything the agent said in the turn, for a transcript and a reviewer's verdict. */
  text: string
  /** Its last message: what it said after its last tool call (Phase 5 A1). What came before is narration. */
  finalText: string
  /** What the agent reported about its usage in the turn; absent when it reported none. */
  usage?: AcpUsage
}

/** A permission request as a worker's caller decides it (Phase 5 A1). */
export interface AcpPermissionRequest {
  kind?: string
  title?: string
  options: { optionId: string; kind: string; name?: string }[]
}

export interface AcpSession {
  agent: { name?: string; title?: string; version?: string }
  /** What the agent said it can do in `initialize` (Phase 5 A1): `loadSession` is resuming a session. */
  capabilities: { loadSession: boolean }
  /** Everything else the agent declared in `initialize`: session capabilities, MCP transports, prompt content, sign-in methods. */
  handshake: HandshakeFacts
  prompt(text: string): Promise<AcpTurn>
  /** What the latest turn reported about its usage so far, kept whether that turn answered or not (a timeout, a crash or a cancel
   *  rejects `prompt`): the usage of the turn that last ran, undefined when it reported none. */
  lastTurnUsage(): AcpUsage | undefined
  /** Asks the agent to end the turn in flight (`session/cancel`, a notification) and resolves when that turn ends or after
   *  CANCEL_WAIT_MS, whichever is first. Resolves at once with no turn in flight or once the session is over. Never
   *  rejects, and kills nothing: the caller closes after it. */
  cancel(): Promise<void>
  /** Marks the end intentional, then kills the process tree. Idempotent. After it, nothing rejects with 'exited'. */
  close(): void
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined
}
/** A count the agent reported: a whole number from zero up, else nothing. */
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)

/** The cost of a `usage_update`: a non-negative amount and the currency the agent named. */
const costOf = (v: unknown): AcpUsage['cost'] => {
  const c = obj(v)
  const amount = c?.amount
  const currency = str(c?.currency)
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && currency !== undefined && currency !== '' ? { amount, currency: currency.slice(0, 16) } : undefined
}

/** The token counts of a prompt response's `usage`. */
const tokensOf = (v: unknown): AcpUsage['tokens'] => {
  const u = obj(v)
  if (!u) return undefined
  const out: NonNullable<AcpUsage['tokens']> = {}
  const set = (key: keyof typeof out, n: number | undefined): void => {
    if (n !== undefined) out[key] = n
  }
  set('input', count(u.inputTokens))
  set('output', count(u.outputTokens))
  set('total', count(u.totalTokens))
  set('thought', count(u.thoughtTokens))
  set('cachedRead', count(u.cachedReadTokens))
  set('cachedWrite', count(u.cachedWriteTokens))
  return Object.keys(out).length > 0 ? out : undefined
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** `p` whose kill acts once, however often it is called (final fix wave D2): the session's close, the runner's stop and a
 *  probe's cleanup all kill, and each kill of a process tree starts a taskkill on Windows. */
export function killOnce(p: ProcLike): ProcLike {
  let killed = false
  return {
    get pid() {
      return p.pid
    },
    onLine: (cb) => p.onLine(cb),
    onExit: (cb) => p.onExit(cb),
    write: (line, by) => p.write(line, by),
    kill: () => {
      if (killed) return
      killed = true
      p.kill()
    }
  }
}

/** `p` with its exit seen here before the one listener its caller registers (universal agents Task 14): `exited` settles
 *  when the process is reported ended, and never when it is not, so nothing reads an end that was not seen. An end
 *  marked `endNotSeen` (a kill that could not be delivered, nodeProcFactory) is handed on to the listener but does not
 *  settle `exited`: the process may still be running. `hasExited` says the same at once, for a record made with no await
 *  before it (a driver closing its own Dispatch, fix round 2). The listener is registered on `p` at once, before anything
 *  else can take the only place a ProcLike has for it. */
export function watchExit(p: ProcLike): { proc: ProcLike; exited: Promise<void>; hasExited: () => boolean } {
  let seen: () => void = () => {}
  const exited = new Promise<void>((r) => (seen = r))
  let ended = false
  let listener: ((e: { exitCode: number; stderrTail?: string; endNotSeen?: true }) => void) | undefined
  p.onExit((e) => {
    if (e.endNotSeen !== true) {
      ended = true
      seen()
    }
    listener?.(e)
  })
  return {
    exited,
    hasExited: () => ended,
    proc: {
      get pid() {
        return p.pid
      },
      onLine: (cb) => p.onLine(cb),
      onExit: (cb) => {
        listener = cb
      },
      write: (line, by) => p.write(line, by),
      kill: () => p.kill()
    }
  }
}

export async function openAcpSession(a: {
  proc: ProcLike
  cwd: string
  clientVersion: string
  /** The transcript sink: one line per call, no payloads of unknown notifications. */
  log(line: string): void
  timeouts?: { initializeMs?: number; newSessionMs?: number; setModeMs?: number; cancelMs?: number }
  /** A worker (Phase 5 A1): the caller answers each permission request with the option id it picks (null cancels), and a
   *  write is the agent doing its work, not a violation. Absent: the reviewer's policy (reads only, a write ends it). */
  worker?: { decide(req: AcpPermissionRequest): Promise<string | null> }
}): Promise<AcpSession> {
  const { proc, log } = a
  const peer = createJsonRpcPeer({ write: (l) => proc.write(l), onLine: (cb) => void proc.onLine(cb) }, { log })

  /** Set once the session is over, for whatever reason; every pending and later call rejects with it. */
  let terminal: AcpFailure | null = null
  let ended = false
  let sessionId = ''
  /** The message being collected, or null while no prompt is in flight; `size` is the characters held in `parts`. */
  /** The last usage_update of the turn in flight (ACP reports it cumulatively, so the last one stands for the turn). */
  let turnUsage: Pick<AcpUsage, 'context' | 'cost'> | null = null
  /** What the latest turn reported so far, kept after the turn ends however it ends (a timeout, a crash, a cancel), for
   *  `lastTurnUsage`: the usage of a turn that never answered is the most that turn cost. */
  let lastUsage: AcpUsage | undefined
  let turnText: { parts: string[]; size: number; last: string[]; lastSize: number } | null = null
  /** Settles when the prompt in flight ends, however it ends; null while none is. */
  let turnEnd: Promise<void> | null = null
  /** Adds a chunk; past twice the cap the parts are joined and cut to the cap's tail, so an agent that never stops talking
   *  costs at most that much (final fix wave D2). */
  const collect = (t: { parts: string[]; size: number; last: string[]; lastSize: number }, chunk: string): void => {
    t.parts.push(chunk)
    t.size += chunk.length
    if (t.size > 2 * TURN_TEXT_MAX) {
      const kept = t.parts.join('').slice(-TURN_TEXT_MAX)
      t.parts = [kept]
      t.size = kept.length
    }
    t.last.push(chunk)
    t.lastSize += chunk.length
    if (t.lastSize > 2 * TURN_TEXT_MAX) {
      const kept = t.last.join('').slice(-TURN_TEXT_MAX)
      t.last = [kept]
      t.lastSize = kept.length
    }
  }
  const calls = new Map<string, { kind?: string; title?: string }>()

  function end(failure: AcpFailure | null, kill: boolean): void {
    if (ended) return
    ended = true
    terminal = failure ?? new AcpFailure('protocol', 'closed')
    peer.close(terminal.message)
    if (kill) proc.kill()
  }

  proc.onExit(({ exitCode, stderrTail }) => {
    if (ended) return
    end(new AcpFailure('exited', `the agent process exited with code ${exitCode}${stderrTail ? `: ${stderrTail}` : ''}`, stderrTail), false)
  })

  async function call<T>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    try {
      return await peer.request<T>(method, params, { timeoutMs })
    } catch (e) {
      if (terminal) throw terminal
      if (e instanceof JsonRpcTimeout) {
        end(new AcpFailure('timeout', e.message), true)
        throw terminal
      }
      throw e
    }
  }

  function onToolCall(u: Record<string, unknown>): void {
    const id = str(u.toolCallId)
    const known = id === undefined ? undefined : calls.get(id)
    const kind = str(u.kind) ?? known?.kind
    const title = str(u.title) ?? known?.title
    if (id !== undefined) calls.set(id, { kind, title })
    const status = str(u.status)
    log(`${kind ?? 'unknown'} ${status ?? 'unknown'} ${title ?? ''}`.trimEnd())
    if (!a.worker && kind !== undefined && WRITE_KINDS.includes(kind) && (status === 'in_progress' || status === 'completed')) {
      end(new AcpFailure('violation', title || kind), true)
    }
  }

  peer.onNotification((method, params) => {
    // Any other notification may carry an account's email (auth/status_update): its payload is not read.
    if (method !== 'session/update') return
    const p = obj(params)
    const u = obj(p?.update)
    if (!p || !u || (sessionId !== '' && p.sessionId !== sessionId)) return
    const kind = str(u.sessionUpdate)
    if (kind === 'agent_message_chunk') {
      const c = obj(u.content)
      if (turnText && c?.type === 'text' && typeof c.text === 'string') collect(turnText, c.text)
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      // What the agent said before a tool call is its narration: the last message starts after its last tool call
      if (turnText && turnText.lastSize > 0) {
        turnText.last = []
        turnText.lastSize = 0
      }
      onToolCall(u)
    }
    else if (kind === 'usage_update') {
      if (turnUsage) {
        const used = count(u.used)
        const size = count(u.size)
        const cost = costOf(u.cost)
        const next: Pick<AcpUsage, 'context' | 'cost'> = {}
        if (used !== undefined && size !== undefined && size > 0) next.context = { used, size }
        if (cost) next.cost = cost
        if (next.context || next.cost) {
          turnUsage = { ...turnUsage, ...next }
          lastUsage = { ...lastUsage, ...next }
        }
      }
      log('session/update usage_update')
    } else log(`session/update ${(kind ?? 'unknown').slice(0, 60)}`)
  })

  peer.onRequest(async (method, params) => {
    if (method !== 'session/request_permission') throw new JsonRpcError(METHOD_NOT_FOUND, `method not found: ${method}`)
    if (a.worker) {
      const p = obj(params)
      const tc = obj(p?.toolCall)
      const options = (Array.isArray(p?.options) ? p.options : [])
        .map((o) => obj(o))
        .filter((o): o is Record<string, unknown> => o !== undefined && typeof o.optionId === 'string' && typeof o.kind === 'string')
        .map((o) => ({ optionId: o.optionId as string, kind: o.kind as string, ...(typeof o.name === 'string' ? { name: o.name } : {}) }))
      const req: AcpPermissionRequest = { ...(str(tc?.kind) ? { kind: str(tc?.kind) } : {}), ...(str(tc?.title) ? { title: str(tc?.title) } : {}), options }
      // Only an option the agent offered is ever sent back
      const picked = p?.sessionId === sessionId ? await a.worker.decide(req) : null
      const chosen = picked !== null && options.some((o) => o.optionId === picked) ? picked : null
      log(`permission ${req.kind ?? 'unknown'} ${req.title ?? ''}: ${chosen ?? 'cancelled'}`)
      return { outcome: chosen !== null ? { outcome: 'selected', optionId: chosen } : { outcome: 'cancelled' } }
    }
    const decision = decidePermission(sessionId, params)
    const tc = obj(obj(params)?.toolCall)
    log(`permission ${str(tc?.kind) ?? 'unknown'} ${str(tc?.title) ?? ''}: ${decision.allowed ? 'allowed' : 'refused'}`)
    return { outcome: decision.outcome }
  })

  try {
    const init = obj(
      await call('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'Astera', version: a.clientVersion }
      }, a.timeouts?.initializeMs ?? INITIALIZE_TIMEOUT_MS)
    )
    if (init?.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new AcpFailure('unsupported-version', `unsupported ACP protocol version ${String(init?.protocolVersion)}`)
    }
    const info = obj(init.agentInfo)
    const agent = { name: str(info?.name), title: str(info?.title), version: str(info?.version) }
    const handshake = parseInitialize(init)
    const capabilities = { loadSession: handshake.loadSession }

    let created: Record<string, unknown> | undefined
    try {
      created = obj(await call('session/new', { cwd: a.cwd, mcpServers: [] }, a.timeouts?.newSessionMs ?? NEW_SESSION_TIMEOUT_MS))
    } catch (e) {
      if (e instanceof JsonRpcError && e.code === SIGN_IN_CODE) throw new AcpFailure('sign-in', e.message)
      throw e
    }
    const id = str(created?.sessionId)
    if (id === undefined) throw new AcpFailure('protocol', 'session/new answered without a sessionId')
    sessionId = id

    const modes = obj(created?.modes)
    const available = Array.isArray(modes?.availableModes) ? modes.availableModes : []
    if (modes?.currentModeId !== 'default' && available.some((m) => obj(m)?.id === 'default')) {
      try {
        // Not through `call`: a timeout there ends the session, and this call's failures, a timeout included, only log
        await peer.request('session/set_mode', { sessionId, modeId: 'default' }, { timeoutMs: a.timeouts?.setModeMs ?? SET_MODE_TIMEOUT_MS })
      } catch (e) {
        if (terminal) throw terminal
        log(`session/set_mode default failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    return {
      agent,
      capabilities,
      handshake,
      async prompt(text) {
        const collected = { parts: [] as string[], size: 0, last: [] as string[], lastSize: 0 }
        turnText = collected
        turnUsage = {}
        lastUsage = undefined
        let settle: () => void = () => {}
        turnEnd = new Promise<void>((r) => (settle = r))
        try {
          const r = obj(await call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }))
          const tokens = tokensOf(r?.usage)
          const reported: AcpUsage = { ...(tokens ? { tokens } : {}), ...turnUsage }
          lastUsage = Object.keys(reported).length > 0 ? reported : undefined
          return {
            stopReason: str(r?.stopReason) ?? 'unknown',
            text: collected.parts.join('').slice(-TURN_TEXT_MAX),
            finalText: collected.last.join('').slice(-TURN_TEXT_MAX),
            ...(Object.keys(reported).length > 0 ? { usage: reported } : {})
          }
        } catch (e) {
          if (e instanceof AcpFailure) throw e
          throw new AcpFailure('protocol', e instanceof Error ? e.message : String(e))
        } finally {
          turnText = null
          turnUsage = null
          turnEnd = null
          settle()
        }
      },
      lastTurnUsage: () => (lastUsage === undefined ? undefined : { ...lastUsage }),
      async cancel() {
        const inFlight = turnEnd
        if (ended || inFlight === null) return
        log('session/cancel')
        peer.notify('session/cancel', { sessionId })
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([inFlight, new Promise<void>((r) => (timer = setTimeout(r, a.timeouts?.cancelMs ?? CANCEL_WAIT_MS)))])
        clearTimeout(timer)
      },
      close: () => end(null, true)
    }
  } catch (e) {
    const failure = e instanceof AcpFailure ? e : new AcpFailure('protocol', e instanceof Error ? e.message : String(e))
    end(failure, true)
    throw failure
  }
}
