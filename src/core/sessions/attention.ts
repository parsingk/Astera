import {
  isIdleNotification,
  isNonPromptNotification,
  type NotificationPayload
} from '../hooks/notification'
import { happenedBefore, hookEventAt } from '../hooks/eventTime'
import type { Attention } from '../types'

/** Where a session stands right now, from the app's own point of view rather than the transcript's —
 *  the transcript stays frozen while a permission prompt sits on screen (measured in the countToolUses
 *  comment in core/slack/transcript.ts), so there is nothing there to read this off.
 *
 *  Declared in core/types.ts because it crosses IPC and the renderer has to name it, and re-exported
 *  here so this module's own consumers keep importing it from the module that produces it. One
 *  declaration, not two kept in step by hand.
 *
 *  In core since plugin Phase 3 (events and notifications design N3): the Host builds one too, from
 *  its rolling's hook tap (src/host/sessionEvents.ts), so "waiting for input" is decided by this one
 *  rule in both processes. */
export type { Attention }

export interface AttentionState {
  /** One hook event for one session. The payload is the raw hook payload, exactly as the existing
   *  taps receive it, so this can be added to the same fan-out without reshaping anything:
   *  `HookEventWatcher` in `src/main/index.ts` already calls `slack.onHookEvent(sid, payload)` with
   *  this shape (rolling and the desktop notifier were taps too, once).
   *  Read `hook_event_name` off it yourself; it is `unknown` because the watcher does not validate.
   *  The name matches the other taps on purpose, so the fan-out reads the same for all. */
  onHookEvent(sessionId: string, payload: unknown): void
  /** Writes a session's value outright, with none of `onHookEvent`'s bookkeeping — no `outstanding`
   *  set is touched, because the caller already knows the answer. This is how a chat session's
   *  attention is fed (chat-sessions design §6): its adapter reports a status directly, so there is
   *  no hook stream to infer one from. Fires subscribers only when the value actually changes, the
   *  same rule every other write here follows.
   *
   *  `quiet`: how the session stands, not something that just happened (the Host's word on a session that
   *  waited before this app was there, or on a screen no hook tells of, IDE-04). Subscribers hear it as
   *  quiet, and the desktop notifier passes it by. A wait told quietly is told once more when something
   *  else says it, so the quiet word never costs the notification.
   *
   *  `watched`: the Host reads this question on the session's screen, and says so when it is gone. Until it does, or sets
   *  another value, no hook ends the wait: an agent the session runs beside the question goes on calling its tools, and
   *  neither those calls nor the end of a turn say anything of what is on the screen. */
  set(sessionId: string, value: Attention, o?: { quiet?: boolean; watched?: boolean }): void
  /** The session's screen no longer asks anything (the Host reads it, main/sessionAttention.ts). Ends a
   *  wait and nothing else: an approved command can run for minutes before its PostToolUse, and a question
   *  closed with Esc has none at all. */
  answered(sessionId: string): void
  /** The session ended; forget it. */
  forget(sessionId: string): void
  get(sessionId: string): Attention
  /** Fires when a session's value actually changes, and when a wait told quietly is told aloud. `quiet`: see `set`.
   *  Returns an unsubscribe. */
  subscribe(fn: (sessionId: string, value: Attention, quiet: boolean) => void): () => void
}

/** One session's bookkeeping. `outstanding` holds the `tool_use_id` of every `PreToolUse` call that
 *  has not yet seen its matching `PostToolUse` — a set rather than a count or a flag because Claude
 *  Code issues calls in batches: two `PreToolUse` events can arrive before either call's
 *  `PostToolUse`, and a flag would clear on the first return while the second call is still running. */
interface SessionAttention {
  value: Attention
  outstanding: Set<string>
  /** When the latest UserPromptSubmit seen for this session happened (its capture's stamp), or null
   *  before one with a stamp. A turn end older than this belongs to the turn before it. */
  promptAt: number | null
  /** The wait it is in was told quietly only, or may be another question than the one told aloud. */
  quiet: boolean
  /** The question of the calls in `outstanding` is off the screen: an idle notice says nothing of them. */
  answered: boolean
  /** The Host watches the question on the screen (`set`): the hooks keep `outstanding` and leave the value. */
  watched: boolean
}

export function createAttentionState(): AttentionState {
  const sessions = new Map<string, SessionAttention>()
  const listeners = new Set<(sessionId: string, value: Attention, quiet: boolean) => void>()

  function recordFor(sessionId: string): SessionAttention {
    let record = sessions.get(sessionId)
    if (!record) {
      record = { value: 'idle', outstanding: new Set(), promptAt: null, quiet: false, answered: false, watched: false }
      sessions.set(sessionId, record)
    }
    return record
  }

  function setValue(sessionId: string, record: SessionAttention, next: Attention, quiet = false): void {
    if (record.value === next && (quiet || !record.quiet)) return
    record.value = next
    record.quiet = quiet && next === 'waiting'
    for (const fn of listeners) fn(sessionId, next, quiet)
  }

  /** What a hook says of the session, unless the Host holds its question on the screen. The next question can take that one's
   *  place there with no word between them, so the next hook that says it waits is told aloud, as after any other move. */
  function hookValue(sessionId: string, record: SessionAttention, next: Attention): void {
    if (record.watched) record.quiet = true
    else setValue(sessionId, record, next)
  }

  return {
    onHookEvent(sessionId, payload) {
      if (typeof payload !== 'object' || payload === null) return
      const p = payload as { hook_event_name?: unknown; tool_use_id?: unknown } & NotificationPayload

      if (p.hook_event_name === 'UserPromptSubmit') {
        // A turn starting is no reason to change the value. What is kept is when it happened, so a
        // turn end that lands after it but happened before it is known for the previous turn's.
        const at = hookEventAt(p)
        if (at === null) return
        const record = recordFor(sessionId)
        if (!happenedBefore(at, record.promptAt)) record.promptAt = at
      } else if (p.hook_event_name === 'PreToolUse') {
        const record = recordFor(sessionId)
        if (typeof p.tool_use_id === 'string') record.outstanding.add(p.tool_use_id)
        record.answered = false
        hookValue(sessionId, record, 'working')
      } else if (p.hook_event_name === 'PostToolUse') {
        // A PostToolUse for a session this state never saw a PreToolUse from has nothing to clear —
        // reading idle by default already gives the right answer, so no entry is created for it.
        const record = sessions.get(sessionId)
        if (!record) return
        if (typeof p.tool_use_id === 'string') record.outstanding.delete(p.tool_use_id)
        // This is also how a `waiting` session leaves that value: answering the prompt is what lets
        // the call proceed, and this is the first evidence that happened, so the same branch that
        // resolves an ordinary call also resolves a waiting one.
        hookValue(sessionId, record, record.outstanding.size === 0 ? 'idle' : 'working')
      } else if (p.hook_event_name === 'Notification') {
        // A report of something that already happened is never a waiting screen, regardless of
        // anything else about the session.
        if (isNonPromptNotification(p)) return
        if (isIdleNotification(p)) {
          // The two existing notifiers disagree here, and the disagreement is deliberate on both
          // sides. desktopNotifier drops an idle notice unconditionally — it keeps no per-session
          // capture and needs none. slack.ts also drops it, except when that session has a
          // `pendingTool` captured from PreToolUse still open, because it can afford the extra
          // exception: its sessions carry that capture, so it can tell an idle notice arriving while
          // a call is outstanding apart from one arriving with nothing pending. That is the CLI
          // reporting "waiting for your input" while a tool call sits unanswered — a prompt on
          // screen, not an idle box. This state already tracks outstanding calls by id (see
          // `outstanding` above), so it follows Slack's better-informed rule instead of the simpler
          // one: idle with a call outstanding is `waiting`; idle with none leaves the value as it is.
          const record = sessions.get(sessionId)
          if (!record || record.outstanding.size === 0 || record.answered) return
          setValue(sessionId, record, 'waiting')
          return
        }
        // Everything else — including a notification_type nobody has seen before — is a waiting
        // screen: the same call notification.ts makes for the notifier, because a missed waiting
        // screen strands a session with nobody knowing while a surplus one only costs a glance.
        setValue(sessionId, recordFor(sessionId), 'waiting')
      } else if (p.hook_event_name === 'Stop' || p.hook_event_name === 'StopFailure') {
        // StopFailure is the other way a turn ends: Claude Code fires it *instead of* Stop when an
        // API error (a limit, an auth failure, an overload) ends the turn. The turn is over either
        // way, and leaving the value standing would keep a `waiting` up with nobody waiting, so the
        // next real prompt would be no transition and the desktop notifier would miss it.
        // **StopFailure is captured async (statusline.ts), and so is UserPromptSubmit, so they can
        // land out of order.** A prompt sent right after the failed turn (typed, or queued and sent
        // at once) can have its UserPromptSubmit land first, and the StopFailure after the new
        // turn's first PreToolUse; taken as it lands, it would end the new turn early: idle while it
        // works, and pendingPrompt and Slack would drop its question capture. The capture stamps
        // when it started (core/hooks/eventTime.ts), so a turn end that happened before the latest
        // prompt is the previous turn's and is passed by here. Lines without the stamp, and a tie,
        // keep the order they landed in. Stop is synchronous and cannot land late, but the same
        // rule holds for it. What a late turn end leaves behind is only what the previous turn left:
        // the rare call that never got its PostToolUse (a denied one) stays in `outstanding` until
        // the new turn's own end, as it did before StopFailure was read at all.
        // A stray Stop for a session never seen is already idle by default; only touch an existing
        // record, for the same reason as PostToolUse above.
        const record = sessions.get(sessionId)
        if (!record) return
        if (happenedBefore(hookEventAt(p), record.promptAt)) return
        record.outstanding.clear()
        hookValue(sessionId, record, 'idle')
      }
    },
    set(sessionId, value, o) {
      const record = recordFor(sessionId)
      record.watched = value === 'waiting' && o?.watched === true
      setValue(sessionId, record, value, o?.quiet === true)
    },
    answered(sessionId) {
      const record = sessions.get(sessionId)
      if (record?.value !== 'waiting') return
      record.answered = true
      record.watched = false
      setValue(sessionId, record, record.outstanding.size === 0 ? 'idle' : 'working')
    },
    forget(sessionId) {
      sessions.delete(sessionId)
    },
    get(sessionId) {
      return sessions.get(sessionId)?.value ?? 'idle'
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
}
