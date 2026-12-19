// The one-turn ACP v1 session of the external worker and reviewer drivers (spec 3.3): initialize, session/new, one
// session/prompt at a time, and the policy that keeps a reviewer from changing anything. Since S5 Task 12 it rides the
// multi-turn connection (./connection.ts), so both paths share one protocol implementation, its limits and its
// redaction; what is here is what a one-turn driver needs on top of it: the turn's text and last message, its usage, the
// reviewer's read-only policy, the switch to the `default` mode and the worker's permission decisions. See
// ./permission.ts for the permission policy.
import type { ProcLike } from '../sessions/proc'
import type { AcpDialect } from './dialect'
import { ERROR_TEXT_MAX, openAcpConnection, type AcpConnection, type AcpPermissionAsk, type AcpPermissionOutcome, type AcpUpdate } from './connection'
import type { HandshakeFacts } from './handshake'
import { JsonRpcError } from './jsonRpc'
import { decidePermission, WRITE_KINDS } from './permission'
import { AcpFailure, redactAgentText, TURN_TEXT_MAX } from './shared'
import { mergeUsage, type AcpUsage } from './usage'
export type { AcpUsage } from './usage'
// Moved to shared.ts (S5 Task 2), where the multi-turn connection takes them from too
export { AcpFailure, CANCEL_WAIT_MS, killOnce, TURN_TEXT_MAX, watchExit } from './shared'
export type { AcpFailureKind } from './shared'

export const ACP_PROTOCOL_VERSION = 1

const INITIALIZE_TIMEOUT_MS = 120_000
const NEW_SESSION_TIMEOUT_MS = 60_000
/** A set_mode that does not answer is logged and the review goes on, as any failure of that call does (final fix wave D2). */
export const SET_MODE_TIMEOUT_MS = 30_000
/** The code an agent's error answer is given back with should it carry none (the connection always keeps the agent's). */
const INTERNAL_ERROR = -32603
/** How often one prompt is carried on after a declined request ended the agent's turn. */
export const DECLINED_TURNS_MAX = 5
/** A request's title, as it is told back to the agent and to a person. */
const DECLINED_TITLE_MAX = 300
/** The connection asks only about its own session's permission requests: the reviewer's policy is given each as one of it. */
const THIS_SESSION = 'this session'

export interface AcpTurn {
  stopReason: string
  /** Everything the agent said in the turn, for a transcript and a reviewer's verdict. */
  text: string
  /** Its last message: what it said after its last tool call (Phase 5 A1). What came before is narration. */
  finalText: string
  /** What the agent reported about its usage in the turn; absent when it reported none. */
  usage?: AcpUsage
  /** The request whose refusal ended the turn, before the agent was done; absent when nothing like it did. */
  declined?: string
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
   *  CANCEL_WAIT_MS, whichever is first. Resolves at once with no turn in flight or once the session is over. Every
   *  permission request still open is answered cancelled at once, as ACP asks (the connection's rule). Never rejects, and
   *  kills nothing: the caller closes after it. */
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

/** The token counts of a prompt response's `usage`; the Host's chat sessions read theirs with it too (model profiles
 *  Task 9). */
export const tokensOf = (v: unknown): AcpUsage['tokens'] => {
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

/** A request's title, with the file it is about when the title does not name it: Copilot asks to `Edit file`. */
function titleOf({ title, paths }: AcpPermissionAsk['toolCall']): string | undefined {
  const file = paths?.[0]
  if (title === undefined || file === undefined || title.includes(file.split(/[\\/]/).pop() ?? '')) return title
  return `${title}: ${file}`
}

/** What this client rejects with, as it always has: the connection's 'agent-error' is turned back into the JsonRpcError
 *  the agent answered, which this client takes, as before it rode the connection, for a 'protocol' failure in the agent's
 *  words (redacted by the connection now); anything else that is no AcpFailure is a 'protocol' failure too. */
function failureOf(e: unknown): AcpFailure {
  const x = e instanceof AcpFailure && e.kind === 'agent-error' ? new JsonRpcError(e.agentCode ?? INTERNAL_ERROR, e.message) : e
  return x instanceof AcpFailure ? x : new AcpFailure('protocol', x instanceof Error ? x.message : String(x))
}

/** The connection's log lines this transcript leaves out: its line for a permission answer it passed on as decided (this
 *  client writes that answer in its own words, as it always has; the connection's lines for one it answered cancelled
 *  itself, on a cancel or at its end, stay) and its line naming a notification other than session/update (this
 *  transcript never held anything of one, not even its method: auth/status_update may come with an account's email). */
const notTranscribed = (line: string): boolean => /^permission .* \(answered\)$/s.test(line) || /^ignored a .* notification$/s.test(line)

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
  /** What to tell an agent whose turn ended because its request (`what`) was declined, so that it goes on without it. Some
   *  agents end the whole turn there, Copilot and Qwen Code as if their work were done (`end_turn`), Grok Build as
   *  cancelled; the others hear of the refusal and go on by themselves. Absent: the turn is handed back, `declined`. */
  carryOn?: (what: string) => string
  /** The agent's own ways (dialect.ts), as a chat's connection takes them: its questions in words, and no work from one that
   *  approves by itself and cannot be set to ask. */
  dialect?: AcpDialect
}): Promise<AcpSession> {
  const { log } = a

  /** Set once this client ends the session itself, when the reviewer's policy sees a write; every pending and later call
   *  rejects with it. Any other end (an exit, a broken protocol line, a close) is the connection's, which rejects with its own. */
  let terminal: AcpFailure | null = null
  /** Whether the connection ended after it opened, for a reason other than a close (its onEnd). */
  let over = false
  /** Counts the times the connection answered every open permission request cancelled (a cancel, a dispose, its end): a
   *  worker's decision that comes after one of them was not its request's answer. */
  let sweeps = 0
  let conn: AcpConnection | undefined
  /** The last usage_update of the turn in flight (ACP reports it cumulatively, so the last one stands for the turn). */
  let turnUsage: Pick<AcpUsage, 'context' | 'cost'> | null = null
  /** What the latest turn reported so far, kept after the turn ends however it ends (a timeout, a crash, a cancel), for
   *  `lastTurnUsage`: the usage of a turn that never answered is the most that turn cost. */
  let lastUsage: AcpUsage | undefined
  /** What the turns before the one in flight reported, of the same `prompt` (a declined request ended them). */
  let usedBefore: AcpUsage | undefined
  /** The message being collected, or null while no prompt is in flight; `size` is the characters held in `parts`. */
  let turnText: { parts: string[]; size: number; last: string[]; lastSize: number } | null = null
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
  /** The request declined last in this turn, and what the agent has said since: when that is nothing, its turn ended there. */
  let declined: { what: string; said: string } | null = null
  /** What the agent itself said went wrong, while that is the last it did in this turn (`AcpDialect.errorIn`). */
  let ownError: string | undefined
  const declinedNow = (): string | undefined => {
    const said = declined?.said.trim() ?? ''
    return declined !== null && (said === '' || said === a.dialect?.declinedNotice) ? declined.what : undefined
  }

  /** The reviewer's policy ends the session: once the connection is open, it is disposed here, which kills the process
   *  tree; a write seen among the updates read with session/new's answer ends it as soon as the connection is handed over. */
  function violation(failure: AcpFailure): void {
    if (terminal) return
    terminal = failure
    sweeps++
    conn?.dispose()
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
      violation(new AcpFailure('violation', title || kind))
    }
  }

  // The connection hands on only this session's updates, each with a sessionUpdate kind; any other notification is not
  // read (auth/status_update may carry an account's email)
  function onUpdate({ update: u }: AcpUpdate): void {
    const kind = u.sessionUpdate
    if (kind === 'agent_message_chunk') {
      const c = obj(u.content)
      if (turnText && c?.type === 'text' && typeof c.text === 'string') {
        collect(turnText, c.text)
        ownError = a.dialect?.errorIn?.(u)
        // A notice is short: what is longer is the agent's own words, however long
        if (declined !== null && declined.said.length < DECLINED_TITLE_MAX) declined.said += c.text
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      // What the agent said before a tool call is its narration: the last message starts after its last tool call
      if (turnText && turnText.lastSize > 0) {
        turnText.last = []
        turnText.lastSize = 0
      }
      ownError = undefined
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
    } else log(`session/update ${kind.slice(0, 60)}`)
  }

  // Asked only about this session's requests
  async function onPermission(ask: AcpPermissionAsk): Promise<AcpPermissionOutcome> {
    const { kind } = ask.toolCall
    const title = titleOf(ask.toolCall)
    const decline = (): void => void (declined = { what: (title || kind || 'unknown').slice(0, DECLINED_TITLE_MAX), said: '' })
    if (a.worker) {
      const req: AcpPermissionRequest = { ...(kind ? { kind } : {}), ...(title ? { title } : {}), options: ask.options }
      const sweep = sweeps
      const picked = await a.worker.decide(req)
      // A cancel or the end of the connection answered it cancelled while it was decided: that was its answer, already
      // logged by the connection, which logs this late decision as dropped
      if (sweeps !== sweep) return { outcome: 'cancelled' }
      // Only an option the agent offered is ever sent back
      const chosen = picked !== null && ask.options.some((o) => o.optionId === picked) ? picked : null
      log(`permission ${req.kind ?? 'unknown'} ${req.title ?? ''}: ${chosen ?? 'cancelled'}`)
      if (!ask.options.some((o) => o.optionId === chosen && o.kind.startsWith('allow'))) decline()
      return chosen !== null ? { outcome: 'selected', optionId: chosen } : { outcome: 'cancelled' }
    }
    const decision = decidePermission(THIS_SESSION, { sessionId: THIS_SESSION, toolCall: ask.toolCall, options: ask.options })
    log(`permission ${kind ?? 'unknown'} ${title ?? ''}: ${decision.allowed ? 'allowed' : 'refused'}`)
    if (!decision.allowed) decline()
    return decision.outcome
  }

  try {
    conn = await openAcpConnection({
      proc: a.proc,
      cwd: a.cwd,
      clientVersion: a.clientVersion,
      open: { kind: 'new' },
      ...(a.dialect !== undefined ? { dialect: a.dialect } : {}),
      log: (line) => {
        if (!notTranscribed(line)) log(line)
      },
      onUpdate,
      onPermission,
      onEnd: () => {
        over = true
        sweeps++
      },
      timeouts: {
        initializeMs: a.timeouts?.initializeMs ?? INITIALIZE_TIMEOUT_MS,
        openMs: a.timeouts?.newSessionMs ?? a.dialect?.openMs ?? NEW_SESSION_TIMEOUT_MS,
        configMs: a.timeouts?.setModeMs ?? SET_MODE_TIMEOUT_MS,
        ...(a.timeouts?.cancelMs !== undefined ? { cancelMs: a.timeouts.cancelMs } : {})
      }
    })
    const c = conn
    if (terminal) throw terminal

    const { modes } = c
    if (modes.currentModeId !== 'default' && modes.availableModeIds.includes('default')) {
      try {
        await c.setMode('default')
      } catch (e) {
        // A failure of this call, a timeout included, is logged and the review goes on; an end of the session is passed on
        if (terminal) throw terminal
        if (over) throw e
        log(`session/set_mode default failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    /** One turn of the agent's. */
    const turnOf = async (text: string): Promise<AcpTurn> => {
      if (terminal) throw terminal
      // Refused before anything is reset: the turn in flight keeps collecting its own message
      if (turnText !== null) throw new AcpFailure('protocol', 'a turn is already running')
      const collected = { parts: [] as string[], size: 0, last: [] as string[], lastSize: 0 }
      turnText = collected
      turnUsage = {}
      lastUsage = undefined
      declined = null
      ownError = undefined
      const sweep = sweeps
      try {
        const r = await c.prompt(text)
        const tokens = tokensOf(r.usage)
        const reported: AcpUsage = { ...(tokens ? { tokens } : {}), ...turnUsage }
        lastUsage = Object.keys(reported).length > 0 ? reported : undefined
        if (ownError !== undefined) throw new AcpFailure('agent-error', redactAgentText(ownError, ERROR_TEXT_MAX))
        // A cancel ends the turn too, and that one is not carried on
        const what = sweeps === sweep ? declinedNow() : undefined
        return {
          stopReason: r.stopReason,
          text: collected.parts.join('').slice(-TURN_TEXT_MAX),
          finalText: collected.last.join('').slice(-TURN_TEXT_MAX),
          ...(Object.keys(reported).length > 0 ? { usage: reported } : {}),
          ...(what !== undefined ? { declined: what } : {})
        }
      } catch (e) {
        throw terminal ?? failureOf(e)
      } finally {
        turnText = null
        turnUsage = null
      }
    }

    const { agent: info } = c.handshake
    return {
      agent: { name: info.name, title: info.title, version: info.version },
      capabilities: { loadSession: c.handshake.loadSession },
      handshake: c.handshake,
      async prompt(text) {
        usedBefore = undefined
        let turn = await turnOf(text)
        for (let n = 0; a.carryOn !== undefined && turn.declined !== undefined && n < DECLINED_TURNS_MAX; n++) {
          log('the turn ended on a declined request; the agent is asked to go on without it')
          usedBefore = turn.usage
          const next = await turnOf(a.carryOn(turn.declined))
          const usage = mergeUsage(usedBefore, next.usage)
          turn = { ...next, text: `${turn.text}\n${next.text}`.slice(-TURN_TEXT_MAX), ...(usage !== undefined ? { usage } : {}) }
        }
        return turn
      },
      lastTurnUsage: () => {
        const usage = mergeUsage(usedBefore, lastUsage)
        return usage === undefined ? undefined : { ...usage }
      },
      async cancel() {
        if (terminal) return
        sweeps++
        await c.cancel().catch(() => {})
      },
      close: () => {
        sweeps++
        c.dispose()
      }
    }
  } catch (e) {
    // The connection ends itself on a failure to open; after it opened, the tree is killed here
    sweeps++
    conn?.dispose()
    throw terminal ?? failureOf(e)
  }
}
