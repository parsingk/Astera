// What the one-turn ACP client (client.ts) and the multi-turn connection (connection.ts) share (S5 Task 2): the failure
// both reject with, the process wrappers, two constants, and the redaction every agent-supplied text passes before it is
// journaled or shown. Moved out of client.ts, which re-exports them, so the connection imports no client code.
import type { ProcLike } from '../sessions/proc'
import { redactSecrets } from '../remote/redact'

/** One turn's collected message is kept to this many characters, its tail: the verdict is at the end (final fix wave D2). */
export const TURN_TEXT_MAX = 2_000_000
/** How long a `session/cancel` waits for the turn to end before the caller kills the agent (batch C 9). */
export const CANCEL_WAIT_MS = 5_000

export type AcpFailureKind = 'unsupported-version' | 'sign-in' | 'timeout' | 'exited' | 'violation' | 'protocol' | 'unsupported-capability' | 'agent-error'

export class AcpFailure extends Error {
  /** `agentCode`: the JSON-RPC error code of an 'agent-error', as the agent sent it; nothing is inferred from it (spec 3.5). */
  constructor(public kind: AcpFailureKind, message: string, public stderrTail?: string, public agentCode?: number) {
    super(message)
    this.name = 'AcpFailure'
  }
}

/** `p` whose kill acts once, however often it is called (final fix wave D2): the session's close, the runner's stop and a
 *  probe's cleanup all kill, and each kill of a process tree starts a taskkill on Windows. An oversize report (S5) is
 *  passed through when `p` has one. */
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
    },
    ...(p.onOversize ? { onOversize: (cb: (chars: number) => void) => p.onOversize?.(cb) } : {})
  }
}

/** `p` with its exit seen here before the one listener its caller registers (universal agents Task 14): `exited` settles
 *  when the process is reported ended, and never when it is not, so nothing reads an end that was not seen. An end
 *  marked `endNotSeen` (a kill that could not be delivered, nodeProcFactory) is handed on to the listener but does not
 *  settle `exited`: the process may still be running. `hasExited` says the same at once, for a record made with no await
 *  before it (a driver closing its own Dispatch, fix round 2). The listener is registered on `p` at once, before anything
 *  else can take the only place a ProcLike has for it. An oversize report (S5) is passed through when `p` has one. */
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
      kill: () => p.kill(),
      ...(p.onOversize ? { onOversize: (cb: (chars: number) => void) => p.onOversize?.(cb) } : {})
    }
  }
}

/** The keys whose value is a secret, quoted as JSON writes them or bare as a header, an argument or a query writes them,
 *  also at the end of a longer name (`GEMINI_API_KEY`, `x-api-key`, `client_secret`). */
const SECRET_KEYS = 'api[-_]?key|password|secret|access[-_]token|refresh[-_]token'
/** A JSON name that is a secret key, alone or after words each ended by `_` or `-`. Tested on the name alone, so the
 *  pattern that finds names needs no repeated group: a repeated group over a long name overflows V8's regexp stack. */
const SECRET_NAME = new RegExp(`(?:^|[_-])(?:${SECRET_KEYS}|authorization)$`, 'i')

/** The journal's rules beyond redactSecrets (S5 Ruling): bearer credentials and the values of common secret keys. A tool
 *  result can be megabytes, so no pattern repeats a group over plain text (the value loop repeats once per escape only);
 *  shared.test.ts runs them on 8 MiB. */
const AGENT_RULES: Array<[RegExp, string | ((match: string, ...groups: string[]) => string)]> = [
  // A bearer credential: `Bearer <token>`, and `authorization: bearer <token>` in any case
  [/(\bBearer\s+)[A-Za-z0-9\-._~+/]+=*/g, '$1[redacted]'],
  [/(\bauthorization\s*:\s*bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[redacted]'],
  // A JSON field whose name is a secret key, escaped quotes in its value included (the value loop unrolled)
  [/("([A-Za-z0-9_-]*)"\s*:\s*)"[^"\\]*(?:\\.[^"\\]*)*"/g, (m, head, name) => (SECRET_NAME.test(name) ? `${head}"[redacted]"` : m)],
  // A bare key: `password=x`, `api_key: x`, `secret: 'x'`, `GEMINI_API_KEY=x`. A key starts after anything but a letter or a
  // digit, so a prefix ended by `_` or `-` stays in front of it untouched
  [new RegExp(`((?<![A-Za-z0-9])(?:${SECRET_KEYS})\\s*[:=]\\s*)(?:'[^']*'|[^\\s"',;&}]+)`, 'gi'), '$1[redacted]']
]

/** `s` with what redactSecrets hides and the journal's rules hidden, then cut to `max` characters (never in the middle of a
 *  character outside the Basic Multilingual Plane). Every agent-supplied text that is journaled or shown passes it. */
export function redactAgentText(s: string, max: number): string {
  let out = redactSecrets(s)
  for (const [re, to] of AGENT_RULES) out = typeof to === 'string' ? out.replace(re, to) : out.replace(re, to)
  if (out.length <= max) return out
  let end = Math.max(0, max)
  const last = out.charCodeAt(end - 1)
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--
  return out.slice(0, end)
}
