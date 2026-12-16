import type { ConvTurn } from './convTypes'

/** A message this app has put on the pty and not yet seen come back in the transcript. */
export interface PendingSend {
  id: string
  text: string
  /** When it was sent, so one the CLI never records does not sit there for the rest of the session. */
  at: number
  /** How many user turns already said exactly this when it was sent. What settles it is the count
   *  going **above** this, not a match — otherwise saying the same thing twice would settle the second
   *  one against the first one's turn and the bubble would blink out and back. */
  seen: number
}

/** The two built-ins a Codex chat runs through their own methods (`CODEX_CHAT_COMMANDS` in
 *  core/chat/codexAdapter.ts, which a test keeps in step with this list). */
const CODEX_TURNLESS = ['/compact', '/review']

/**
 * Whether a send is one that Codex runs without writing a user turn for it, so no transcript record
 * will ever settle its echo. The send's own success is the signal to drop it. Exactly the trimmed
 * command, as the adapter reads it; any other text goes as a turn.
 */
export function leavesNoUserTurn(provider: string | null, text: string): boolean {
  return provider === 'codex' && CODEX_TURNLESS.includes(text.trim())
}

// Trailing whitespace is ignored on both sides: a command picked from the `/` list is sent as
// `/compact ` while the transcript draws the typed command without the space.
function userTextCount(turns: readonly ConvTurn[], text: string): number {
  let n = 0
  for (const turn of turns) {
    if (turn.role !== 'user') continue
    const first = turn.parts[0]
    if (first && first.kind === 'text' && first.text.trimEnd() === text.trimEnd()) n++
  }
  return n
}

/**
 * A message just sent, recorded so it can be shown before the CLI writes it down.
 *
 * The transcript is the only place a turn really exists, and it is written by the CLI at its own
 * pace: Claude flushes within a moment, codex not until the turn it starts produces something. Until
 * then the person's own words were nowhere on screen, which reads as a message that did not send.
 */
export function sendPending(
  pending: readonly PendingSend[],
  turns: readonly ConvTurn[],
  text: string,
  id: string,
  at: number
): PendingSend[] {
  const sameAlreadyWaiting = pending.filter((p) => p.text.trimEnd() === text.trimEnd()).length
  return [...pending, { id, text, at, seen: userTextCount(turns, text) + sameAlreadyWaiting }]
}

/**
 * Which of these the transcript still has not shown.
 *
 * Two ways one leaves. The transcript grew a user turn saying exactly this, which is the message
 * arriving where it belongs — and the local copy has to go in the same breath, or it is on screen
 * twice. Or it got old: a message can be swallowed by a dialog the CLI had open and never recorded at
 * all, and a bubble that stays forever would be a worse lie than the delay this exists to hide.
 */
export function unsettledSends(
  pending: readonly PendingSend[],
  turns: readonly ConvTurn[],
  now: number,
  maxAgeMs: number
): PendingSend[] {
  return pending.filter(
    (p) => now - p.at < maxAgeMs && userTextCount(turns, p.text) <= p.seen
  )
}

/**
 * Takes one copy back, by id.
 *
 * For the send that was refused rather than delayed. `unsettledSends` above lets a copy go on two
 * grounds only — the transcript grew the turn, or it got old — and neither fits a send the CLI
 * answered with a refusal: the turn will never be written, and the copy would sit there claiming the
 * message went through for the whole minute it takes to age out, next to a toast saying it did not.
 *
 * The same list back when the id is not among them.
 */
export function dropPending<T extends { id: string }>(pending: readonly T[], id: string): T[] {
  const next = pending.filter((p) => p.id !== id)
  return next.length === pending.length ? (pending as T[]) : next
}

/** A copy of a send in a chat the Host writes down itself: an agent's (ACP), or one on a paired Runtime. */
export interface SentEcho {
  id: string
  text: string
  at: number
  /** The last turn held when it was sent; null in an empty chat. */
  after: string | null
  /** How many user turns have to come after that one: its own, and those of the sends still waiting before it. */
  needs: number
}

const userTurnsAfter = (turns: readonly ConvTurn[], after: string | null): number =>
  turns.slice(turns.findIndex((t) => t.id === after) + 1).filter((t) => t.role === 'user').length

/**
 * A send to such a chat, as `sendPending` above is one to a local Claude or Codex chat.
 *
 * Settled by its place and not by its words: the Host redacts and cuts the person's turn, and writes a line into it for
 * each attached file, so a copy matched by its text would stay beside the turn it stands in for.
 */
export function echoSend(echoes: readonly SentEcho[], turns: readonly ConvTurn[], text: string, id: string, at: number): SentEcho[] {
  return [...echoes, { id, text, at, after: turns.at(-1)?.id ?? null, needs: echoes.length + 1 }]
}

/** The copies still to be shown, as `unsettledSends` is for the others. */
export function openEchoes(echoes: readonly SentEcho[], turns: readonly ConvTurn[], now: number, maxAgeMs: number): SentEcho[] {
  return echoes.filter((e) => now - e.at < maxAgeMs && userTurnsAfter(turns, e.after) < e.needs)
}

/** Whether the conversation ends in a tool that has no result yet: what the mark at the end of the output then says is
 *  going on. A tool left without one in an earlier turn was stopped, and says nothing about now. */
export function isToolRunning(turns: readonly ConvTurn[]): boolean {
  const last = turns.at(-1)
  return last?.role === 'assistant' && last.parts.some((p) => p.kind === 'tool' && p.outcome === null)
}

/**
 * Whether the CLI is doing something right now, for the mark that says so.
 *
 * Deliberately broader than `isAwaitingReply` below, and separate from it because the two answer
 * different questions. That one asks whether the person's own last word is still unanswered, and the
 * composer's stop button hangs off it — widening it would take away the ability to type a message
 * while the CLI works, which both CLIs accept and queue.
 *
 * This one asks only "is anything happening", which is what someone watching the conversation needs
 * to know and could not tell: picking a choice and sending it leaves the transcript's last turn the
 * assistant's, so the shape isAwaitingReply reads says "answered" while the CLI is busy acting on the
 * answer just given. Nothing moved on screen for the whole of it.
 *
 * Two grounds, either of them enough. A copy of a send the transcript has not caught up with covers
 * the gap before the CLI has started at all; `cliBusy` — the CLI's own word about itself, read off
 * its screen or its status — covers everything after.
 */
export function isWorkingNow(pendingCount: number, cliBusy: boolean): boolean {
  return pendingCount > 0 || cliBusy
}

/**
 * Whether the person's last word is still unanswered.
 *
 * True from the moment something is sent until an assistant turn follows it. What it is for is a
 * sign that the CLI is thinking — without one, a message sits there with nothing after it and the
 * only honest reading is "this did not work", which is what someone watching a codex session
 * actually concluded.
 *
 * Two readings, and both have to agree. The transcript says whether the person's last word has been
 * answered; the CLI's own screen says whether it is still working on it. Neither alone is enough: the
 * transcript cannot see a command answered on the CLI's own screen, and the screen cannot tell a turn
 * meant for this pane from one someone typed in the terminal beside it.
 *
 * A streaming answer ends it as soon as its first words are written down — by then the answer itself
 * is what says something is happening.
 */
export function isAwaitingReply(
  turns: readonly ConvTurn[],
  pendingCount: number,
  cliBusy: boolean
): boolean {
  if (pendingCount > 0) return true
  const last = turns[turns.length - 1]
  if (last === undefined || last.role !== 'user') return false
  // The transcript says a turn went unanswered; only the CLI says whether it is still answering it.
  // Those two came apart every time a CLI answered somewhere other than the transcript — `/model`,
  // `/effort`, `/clear` leave a user turn with nothing after it for good — and this view sat saying
  // the CLI was thinking while it was idle at its prompt, with the composer shut behind the same
  // reading. cliBusyOf (./cliBusy.ts) reads what the CLI prints about itself, and it is the authority.
  return cliBusy
}
