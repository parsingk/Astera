import { isWaitingOnDialog } from '../../../core/preview/pick/send'
import { untilEnter } from '../../../core/sessions/sessionDriver'

type Listener = (data: string) => void

/** Cap on how much output is held until a listener (TerminalView) attaches.
 *
 *  That this was safe without a cap so far was luck — manager.ts's backpressure waited for the
 *  renderer's ack and permanently stopped the PTY at 100KB (highWater), and that stop acted as the cap.
 *  Attaching an automatic release (RESUME_FAILSAFE_MS) to that stop removed the accidental cap, so a
 *  session with no tab yet that keeps producing output would grow this Map without bound.
 *
 *  It has to be larger than highWater (100KB) so nothing is cut during the normal mount window (spawn →
 *  TerminalView attach). 256KB it is. On overflow it **drops the front and keeps the tail** — what the
 *  terminal wants to replay is the recent output.
 *
 *  **This cap is a pair with manager.ts's failsafe — do not have one without the other.** The trimmed
 *  front is never acked, so with this cap but no failsafe the ack at attach time falls short by exactly
 *  what was trimmed, leaving a positive offset in pendingBytes that can put that session into a
 *  permanent pause. That offset does not actually occur because the failsafe periodically resets the
 *  counter to 0 while there is no consumer. */
const BUFFER_CAP = 256 * 1024
/** The point at which the trim actually happens once the cap is exceeded. Slicing on every chunk means
 *  that past the cap every chunk flattens 256KB (a V8 ConsString flatten), which multiplies the copying
 *  by 64 for 4KB chunks. It is allowed up to 1.5× and trimmed in one go — the maximum held is 384KB,
 *  which is still bounded. */
const BUFFER_TRIM_AT = BUFFER_CAP * 1.5

const buffers = new Map<string, string>()
const listeners = new Map<string, Listener>()
/** Onlookers. `listeners` holds the one consumer that writes into a terminal and acks, which is what
 *  the backpressure above is counted against — there can only ever be one of those. These are the
 *  other way round: any number, told that output happened, acking nothing and consuming nothing. The
 *  conversation view uses one to notice that the CLI has redrawn, instead of asking on a timer
 *  whether it has. */
const observers = new Map<string, Set<Listener>>()
/** A remote session tab's checkpoint (Phase 9b, main/remote/remoteStreams.ts): the view resets and writes `state` then
 *  `pending`. Held when no view has registered for it, as output is, and handed over first when one does. */
export type Checkpoint = { state: string; pending: string; cols: number; rows: number; exitCode?: number }
const resetListeners = new Map<string, (c: Checkpoint) => void>()
const heldCheckpoints = new Map<string, Checkpoint>()
/** How long output for a discarded session is dropped (performance audit, renderer): a closed tab's kill settles after
 *  the discard, and its last output used to make the buffer again, held for the app's life. */
export const DISCARD_SETTLE_MS = 10_000
/** Discarded session id → until when its output is dropped. A view attaching takes the id back at once. */
const discarded = new Map<string, number>()
const droppedNow = (sessionId: string): boolean => {
  const until = discarded.get(sessionId)
  if (until === undefined) return false
  if (Date.now() <= until) return true
  discarded.delete(sessionId)
  return false
}
let initialized = false

export function init(): void {
  if (initialized) return
  initialized = true
  window.api.on('session:data', ({ sessionId, data }) => {
    const listener = listeners.get(sessionId)
    if (listener) listener(data)
    else if (droppedNow(sessionId)) return
    else {
      const next = (buffers.get(sessionId) ?? '') + data
      buffers.set(sessionId, next.length > BUFFER_TRIM_AT ? next.slice(-BUFFER_CAP) : next)
    }
    // After the consumer, and never able to stop it: an onlooker that throws must not cost the
    // terminal its output or its ack.
    const watching = observers.get(sessionId)
    if (!watching) return
    for (const fn of watching) {
      try {
        fn(data)
      } catch {
        // an onlooker's problem is its own
      }
    }
  })
  // A remote tab's checkpoint replaces everything held for it: what came before is in the checkpoint's state.
  window.api.on('session:reset', ({ sessionId, ...c }) => {
    buffers.delete(sessionId)
    if (!resetListeners.has(sessionId) && droppedNow(sessionId)) return
    const fn = resetListeners.get(sessionId)
    if (fn) fn(c)
    else heldCheckpoints.set(sessionId, c)
  })
  // 귀가 열렸다고 메인에 알린다 — **리스너를 건 바로 다음 줄이어야 한다.** 메인은 이 신고를
  // 받고서야 붙잡아 둔 재생 데이터를 흘리고, 그 전에 흘리면 위의 `window.api.on` 이 아직 없어
  // 그대로 사라진다. 그것이 업데이트 뒤 재시작에서 탭만 남고 속은 검은 터미널이 되던 경로다
  // (main/rendererGate.ts 에 그 경로와 측정이 적혀 있다).
  //
  // 위 버퍼가 있으므로 TerminalView 의 마운트까지 기다릴 필요는 없다: 흘러온 출력은 탭이 아직
  // 없으면 `buffers` 에 앉았다가 `attach` 가 그대로 받아 간다. 이 버퍼가 세션 스크롤백이 머무는
  // 유일한 곳이기도 하다 — 터미널과 달리 메인은 세션의 출력을 보관하지 않으므로, 여기서 놓치면
  // 되물을 데가 없다.
  window.api.system.rendererReady()
}

export function attach(sessionId: string, listener: Listener): () => void {
  discarded.delete(sessionId)
  const buffered = buffers.get(sessionId)
  // 넘겨준 재생분은 이 차례가 끝날 때까지 쥐고 있는다. StrictMode(dev)는 마운트 직후 effect 를
  // 걷었다가 다시 거는데, 그 사이에 버려지는 첫 터미널이 재생분을 가져가 버리면 남는 터미널은
  // 빈 화면이 된다. 같은 차례 안의 detach 는 이것을 버퍼 앞에 되돌려 다음 attach 가 받게 한다.
  // ack 가 두 번 세어져도 manager.ts 의 ack 는 0 아래로 내려가지 않는다.
  let handed: string | null = null
  if (buffered) {
    buffers.delete(sessionId)
    handed = buffered
    queueMicrotask(() => {
      handed = null
    })
    listener(buffered)
  }
  listeners.set(sessionId, listener)
  return () => {
    listeners.delete(sessionId)
    buffers.delete(sessionId)
    if (handed !== null) buffers.set(sessionId, handed)
  }
}

/** A remote tab's view registers for its checkpoints **before** it attaches, so a held checkpoint reaches it ahead of
 *  the output held after it. Returns the unregister. */
export function onReset(sessionId: string, fn: (c: Checkpoint) => void): () => void {
  discarded.delete(sessionId)
  const held = heldCheckpoints.get(sessionId)
  if (held) {
    heldCheckpoints.delete(sessionId)
    fn(held)
  }
  resetListeners.set(sessionId, fn)
  return () => {
    if (resetListeners.get(sessionId) === fn) resetListeners.delete(sessionId)
  }
}

/** Be told when a session produces output, without consuming it. Returns an unsubscribe.
 *
 *  Deliberately not `attach`: that one is the terminal's, it is a single slot, and what it hands over
 *  is also what the ack (and so the PTY's backpressure) is counted from. This one is additive and
 *  owes nothing. */
export function observe(sessionId: string, fn: Listener): () => void {
  let set = observers.get(sessionId)
  if (!set) {
    set = new Set()
    observers.set(sessionId, set)
  }
  set.add(fn)
  return () => {
    set.delete(fn)
    if (set.size === 0) observers.delete(sessionId)
  }
}

export function discard(sessionId: string): void {
  // Settled discards are forgotten here, so the map holds only the last few seconds' worth
  const now = Date.now()
  for (const [id, until] of discarded) if (now > until) discarded.delete(id)
  discarded.set(sessionId, now + DISCARD_SETTLE_MS)
  listeners.delete(sessionId)
  buffers.delete(sessionId)
  resetListeners.delete(sessionId)
  heldCheckpoints.delete(sessionId)
  observers.delete(sessionId)
}

// ---- input direction: paste into a session's terminal or chat composer ----
//
// Everything above carries PTY output *to* a terminal. This carries text *into* one, through the
// terminal's own paste — the Ctrl+V path. That matters: a raw `sessions.write` turns the first newline
// into Enter and submits a half-built prompt, while xterm's paste wraps the text in bracketed paste,
// which Claude Code receives as one paste and leaves for the user to send.

/** A registered paste: a terminal's xterm paste (TerminalView) or a chat composer's insert (ConversationPane). `paste`
 *  answers false when the text did not land; `accepts` says beforehand whether this text would (a terminal without
 *  bracketed paste turns each line break into an Enter); `submits` false marks one that never sends (a composer has no
 *  pty for paste-and-Enter to press Enter in). */
type Paster = { paste: (text: string) => boolean | void; accepts?: (text: string) => boolean; submits: boolean }
const pasters = new Map<string, Paster>()
const screens = new Map<string, () => string>()

/** TerminalView registers its xterm's paste when it mounts, and a chat ConversationPane its composer (`submits: false`).
 *  Returns the unregister, which leaves alone a newer registration for the same session. */
export function registerPaste(
  sessionId: string,
  paste: (text: string) => boolean | void,
  opts: { accepts?: (text: string) => boolean; submits?: boolean } = {}
): () => void {
  const entry: Paster = { paste, ...(opts.accepts ? { accepts: opts.accepts } : {}), submits: opts.submits !== false }
  pasters.set(sessionId, entry)
  return () => {
    if (pasters.get(sessionId) === entry) pasters.delete(sessionId)
  }
}

/** Whether that session can take a paste now, and, given a text, that text: something is registered for it and takes
 *  it. Asked before anything is shown for a paste (W4's attach), so a refusal comes first. */
export function canPaste(sessionId: string, text?: string): boolean {
  const entry = pasters.get(sessionId)
  if (!entry) return false
  return text === undefined || entry.accepts?.(text) !== false
}

/** Pastes into that session's terminal or chat composer, never submitting. false when nothing is registered for the id
 *  (the tab is gone, or has not mounted yet), when the paste does not take this text, or when it did not land. */
export function pasteInto(sessionId: string, text: string): boolean {
  const entry = pasters.get(sessionId)
  if (!entry || entry.accepts?.(text) === false) return false
  return entry.paste(text) !== false
}

/** TerminalView registers a reader for its xterm's visible screen when it mounts. Returns the
 *  unregister. What is on screen is the only thing that says whether the agent is at its prompt or
 *  holding a dialog open, and the terminal is the one place that knows it. */
export function registerScreen(sessionId: string, read: () => string): () => void {
  screens.set(sessionId, read)
  return () => {
    if (screens.get(sessionId) === read) screens.delete(sessionId)
  }
}

/** What that session's terminal is showing, or null when no terminal is registered for the id. Null
 *  is "cannot tell", not "nothing there" — a caller guarding a send should treat it as such. */
export function screenOf(sessionId: string): string | null {
  const read = screens.get(sessionId)
  if (!read) return null
  try {
    return read()
  } catch {
    return null
  }
}

/** Presses Enter in that session's terminal, submitting whatever is in its input box. false when no
 *  terminal is registered. Deliberately a raw write rather than a paste: this is one keypress, and
 *  the bracketing that makes `pasteInto` safe is exactly what would stop it being one. */
export function submitInto(sessionId: string): boolean {
  if (pasters.get(sessionId)?.submits !== true) return false
  window.api.sessions.write(sessionId, '\r')
  return true
}

/** Pastes into that session's terminal, then presses Enter once the session has drawn the paste and gone quiet
 *  (untilEnter, core/sessions/sessionDriver.ts), the way every delivery into a pty waits. The paste has to be in the
 *  agent's input box before the Enter lands, or the Enter submits an empty prompt, and Codex swallows an Enter that
 *  comes right after a paste (openai/codex#56982). A question that opened meanwhile keeps the Enter back, which would
 *  answer it: the paste stays in the input. false, with nothing written, when no terminal is registered (a chat
 *  composer registers a paste that does not submit). */
export function pasteAndSubmit(sessionId: string, text: string): boolean {
  // A terminal's paste only, and whatever it accepts: this delivery presses Enter after it anyway
  const entry = pasters.get(sessionId)
  if (entry?.submits !== true || entry.paste(text) === false) return false
  const wroteAt = Date.now()
  let drawnAt: number | null = null
  const stop = observe(sessionId, () => {
    drawnAt = Date.now()
  })
  void untilEnter({ wroteAt, outputAfter: () => drawnAt }).then(() => {
    stop()
    const screen = screenOf(sessionId)
    if (screen === null || !isWaitingOnDialog(screen)) submitInto(sessionId)
  })
  return true
}
