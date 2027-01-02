// How a coordinator hands one message to a session without knowing what kind of session it is — the
// chat-sessions slice 4 design's seam ① (§3, §5.4). A terminal session takes the text and then an Enter
// once it has drawn the text and gone quiet (untilEnter; it was a fixed 150 ms until Codex was seen to
// swallow that Enter, openai/codex#56982); a chat session takes one `chat.send`. Slice 4a uses this from the scheduler; 4b (Slack) and 4c (rolling)
// route their sends through it too.
//
// In core rather than main because the Host types into sessions too (`astera sessions send`, answered
// by the command layer inside the Host bundle), and it must use this same paste-then-Enter convention
// rather than a second copy of the wait.

/** The gap between the command text and Enter on a pty — time for the TUI to digest the paste. */
export const ENTER_DELAY_MS = 150
/** With the session's output to go by, Enter waits until the TUI has shown the text and been quiet this long. Codex
 *  takes a fast run of keys as a paste and swallows an Enter that comes within 120 ms of it, and through ConPTY a long
 *  text reaches it well after it was written, so a fixed 150 ms left a long message in its input unsent (found on the
 *  dev app, 2026-10-26; openai/codex#56982 reports it with a 200 ms gap). Its last key comes before the output it draws. */
export const ENTER_QUIET_MS = 200
/** How long Enter waits for that quiet at most: a session that keeps drawing (a spinner) never goes quiet. */
export const ENTER_MAX_WAIT_MS = 5000

/** A delivery made for a person (a Slack reply): carried down to the write, where the Host tells a person's prompt by it
 *  (observe deferred fix round 2, Important a). A schedule's or a roll's delivery carries none. */
export type ForPerson = { person: true } | undefined

export interface SessionDriver {
  /** One message to the session. Resolves once it has been handed to the CLI (for a pty: after the
   *  Enter went out); rejects when the CLI refused it or the session is gone. */
  deliver(sessionId: string, text: string, by?: ForPerson): Promise<void>
}

/** Whether the session shows a person something to answer now: a permission, a question, a menu its CLI opened by itself.
 *  A text typed then is lost in the menu, and the Enter after it picks the menu's first choice (measured on Codex 0.172). */
export type Asks = (sessionId: string) => Promise<boolean>

/** A text held back from a session that asks a person something. `typed`: it is in the session's input already, and only
 *  its Enter was held; sent again, it would stand there twice. */
export class SessionAsks extends Error {
  constructor(
    sessionId: string,
    readonly typed: boolean
  ) {
    super(
      `session ${sessionId} asks a person something on its screen, which has to be answered there first` +
        (typed ? '; the text is in its input, not sent' : '')
    )
    this.name = 'SessionAsks'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Waits from a text written into a pty until its Enter may go: ENTER_DELAY_MS, then, given the session's output,
 *  until the session has printed something after the text and been quiet ENTER_QUIET_MS, at most ENTER_MAX_WAIT_MS
 *  after the write. `outputAfter` answers the last output that came after the text, null while none has: output from
 *  before does not count, as the text may not have reached the TUI yet. Left out, Enter goes after ENTER_DELAY_MS.
 *  ptyDriver's deliver, the Slack inbox's reply and the codex roll's in-place resume all wait by this. */
export async function untilEnter(o: {
  wroteAt: number
  outputAfter?: () => number | null
  now?: () => number
  wait?: (ms: number) => Promise<void>
}): Promise<void> {
  const wait = o.wait ?? sleep
  const now = o.now ?? Date.now
  await wait(ENTER_DELAY_MS)
  while (o.outputAfter) {
    const at = now()
    const since = o.outputAfter()
    const left = ENTER_MAX_WAIT_MS - (at - o.wroteAt)
    if (left <= 0 || (since !== null && at - since >= ENTER_QUIET_MS)) return
    await wait(Math.min(left, since !== null ? since + ENTER_QUIET_MS - at : ENTER_QUIET_MS))
  }
}

export function ptyDriver(deps: {
  write(sessionId: string, data: string, by?: ForPerson): void
  wait?: (ms: number) => Promise<void>
  /** When the session's pty last printed anything (epoch ms), null for never. Given, Enter waits for the quiet after
   *  the text (ENTER_QUIET_MS); left out, it goes ENTER_DELAY_MS after the text as it always did. */
  lastOutputAt?: (sessionId: string) => number | null
  /** Asked once the text is drawn, right before Enter: false leaves the text in the session's input without one. */
  mayEnter?: () => Promise<boolean>
  /** Asked before the text, and again before its Enter: a session that asks a person something gets neither, and the
   *  delivery rejects with SessionAsks. */
  asks?: Asks
}): SessionDriver {
  const lastOutputAt = deps.lastOutputAt
  return {
    async deliver(sessionId, text, by) {
      if (deps.asks && (await deps.asks(sessionId))) throw new SessionAsks(sessionId, false)
      const wroteAt = Date.now()
      deps.write(sessionId, text, by) // a throw here is the rejection — no Enter follows a failed paste
      await untilEnter({
        wroteAt,
        wait: deps.wait,
        ...(lastOutputAt
          ? {
              outputAfter: () => {
                const last = lastOutputAt(sessionId)
                return last !== null && last >= wroteAt ? last : null
              }
            }
          : {})
      })
      if (deps.mayEnter && !(await deps.mayEnter())) return
      if (deps.asks && (await deps.asks(sessionId))) throw new SessionAsks(sessionId, true)
      deps.write(sessionId, '\r', by)
    }
  }
}

export function chatDriver(deps: { send(sessionId: string, text: string, by?: ForPerson): Promise<void> }): SessionDriver {
  return {
    deliver: (sessionId, text, by) => deps.send(sessionId, text, by)
  }
}

/** Picks the driver by asking the kind on every call — never cached per id, because rolling re-keys
 *  an entry to a new session id and the new one is judged on its own. */
export function routedDriver(
  isChat: (sessionId: string) => boolean,
  pty: SessionDriver,
  chat: SessionDriver
): SessionDriver {
  return {
    deliver: (sessionId, text, by) => (isChat(sessionId) ? chat : pty).deliver(sessionId, text, by)
  }
}

/** An agent session (an `agt_` terminal or an `acp_` chat, from `isAgent`) goes to `agent`, whose own input path
 *  decides when it is safe to type; everything else goes to `rest`. Asked on every call, as routedDriver's kind is. */
export function agentRoutedDriver(isAgent: (sessionId: string) => boolean, agent: SessionDriver, rest: SessionDriver): SessionDriver {
  return {
    deliver: (sessionId, text, by) => (isAgent(sessionId) ? agent : rest).deliver(sessionId, text, by)
  }
}
