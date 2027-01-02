// What a Codex terminal is doing, and whether it asks a person something (Mobile M3b design §4.1). Two sources:
//
// - **The terminal itself.** Codex 0.163 and later say their state in OSC 7501 records (core/terminal/programStatus.ts):
//   working, blocked with what it asks, done, error, idle. A record is true until the next one, so keys pressed in a menu
//   change nothing, and an approved command turns it back to working at once.
// - **The rollout**, for how the last turn ended. A turn that ended with a plan opens "Implement this plan?", and one that
//   failed may open one of three menus, of which the terminal says only that it is done: text sent into such a menu is
//   lost, and the Enter after it picks the first choice (measured on 0.172).
//
// What it says nothing of is read off its screen (core/orchestration/blockedScreen.ts): the questions before its first turn,
// whether it trusts the folder and who is signed in, and every question of an older Codex, whose turn is the rollout's.
import { stat } from 'node:fs/promises'
import type { SessionState } from '../hooks/sessionState'
import { tailLines } from '../rolling/tailLines'
import { agentStateOf, createProgramStatusScanner, type ProgramState } from '../terminal/programStatus'

/** Where a rollout's last turn stands, and when it came to that. */
export interface CodexMark {
  kind: 'started' | 'ended' | 'plan' | 'failed'
  at: number
}

/** What the terminal last said of itself, and when. */
export interface CodexSaid {
  state: Exclude<ProgramState, 'clear'>
  prompt: 'permission' | 'question' | null
  at: number
}

/** What tells which request a terminal that asks has on its screen (codexAsk.ts). */
export interface CodexAsking {
  /** When it last had nothing left to ask: at rest, or as it was first heard. */
  since: number
  /** When each question since then was off the screen. */
  ended: readonly number[]
}

export interface CodexTurn {
  state: SessionState
  prompt: 'permission' | 'question' | null
}

/** What a terminal turned to, as it said so itself. `rests`: its turn is over and it asks nothing; `fails`: over with an error. */
export type CodexMove = { to: 'works' } | { to: 'asks'; prompt: 'permission' | 'question' } | { to: 'rests' } | { to: 'fails' }

/** How long a terminal at rest may be ahead of its rollout's end of the turn. Past it, a turn with no end was cut: its
 *  process died, and the session was opened again. Codex writes no end for such a turn. */
export const CUT_AFTER_MS = 2_000
/** How often its rollout is looked at for that end. */
const END_POLL_MS = 250

interface RolloutLine {
  type?: unknown
  timestamp?: unknown
  payload?: { type?: unknown; turn_id?: unknown; error?: unknown; item?: { type?: unknown } | null } | null
}

/** The last turn's mark in a rollout's lines, or null when they hold none. */
export function codexMarkOf(rollout: readonly string[]): CodexMark | null {
  let end: { at: number; turn: unknown } | null = null
  for (let i = rollout.length - 1; i >= 0; i--) {
    let o: RolloutLine | null
    try {
      o = JSON.parse(rollout[i]) as RolloutLine | null
    } catch {
      continue
    }
    if (o?.type !== 'event_msg') continue
    const p = o.payload
    const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
    if (end !== null) {
      // Back through the turn that ended, for its plan
      if (p?.type === 'item_completed' && p.item?.type === 'Plan' && p.turn_id === end.turn) return { kind: 'plan', at: end.at }
      if (p?.type === 'task_started' || p?.type === 'user_message' || p?.type === 'task_complete' || p?.type === 'turn_aborted') break
      continue
    }
    if (p?.type === 'task_started' || p?.type === 'user_message') return { kind: 'started', at }
    if (p?.type === 'turn_aborted') return { kind: 'ended', at }
    if (p?.type === 'task_complete') {
      if (p.error !== undefined && p.error !== null) return { kind: 'failed', at }
      end = { at, turn: p.turn_id }
    }
  }
  return end && { kind: 'ended', at: end.at }
}

export function codexTurnOf(a: {
  mark: CodexMark | null
  said: CodexSaid | null
  /** The question its screen shows. Read up to a second ago, so what the terminal says comes first. */
  screen: 'permission' | 'question' | null
  lastInputAt: number | null
  /** When the terminal was opened; null when that is not known. */
  openedAt: number | null
  now: number
}): CodexTurn {
  if (a.said?.state === 'blocked') return { state: 'waiting', prompt: a.said.prompt }
  if (a.said?.state === 'working') return { state: 'working', prompt: null }
  // A command is approved during a turn. After one, what the screen asks is a menu Codex opened by itself.
  if (a.screen !== null) return { state: 'waiting', prompt: a.mark === null || a.mark.kind === 'started' ? a.screen : 'question' }
  if (a.mark === null || a.mark.kind === 'failed') return { state: 'unknown', prompt: null }
  // A turn from before the terminal was opened was cut with the process before, and one that says nothing of itself never tells
  if (a.mark.kind === 'started' && a.said === null) return { state: a.openedAt !== null && a.mark.at < a.openedAt ? 'unknown' : 'working', prompt: null }
  if (a.mark.kind === 'started' && a.now - a.said!.at < CUT_AFTER_MS) return { state: 'working', prompt: null }
  // Typed into since: a turn may be about to begin, a menu may have been answered, or a few keys sit in the box
  if (a.lastInputAt !== null && a.lastInputAt > a.mark.at) return { state: 'unknown', prompt: null }
  return { state: 'waiting', prompt: a.mark.kind === 'plan' ? 'question' : null }
}

export interface CodexTurns {
  /** Output of a terminal session's pty, as it came. */
  heard(ptyId: string, data: string): void
  /** The pty's turn; `at` is when the turn it waits after ended, or null when that is not what it was read from. */
  turnOf(ptyId: string, lastInputAt: number | null): Promise<CodexTurn & { at: number | null }>
  /** Null when it does not ask now, or was heard for the first time as it did. */
  asking(ptyId: string): CodexAsking | null
  /** The pty ended. */
  forget(ptyId: string): void
}

export function createCodexTurns(d: {
  /** The rollout a Codex terminal writes; null before it is known. */
  rolloutOf(ptyId: string): string | null
  /** The question the pty's screen shows, or null. */
  onScreen?(ptyId: string): 'permission' | 'question' | null
  openedAt?(ptyId: string): number | null
  readTail?(path: string): Promise<string[] | null>
  onMove?(ptyId: string, move: CodexMove): void
  now?(): number
  wait?(ms: number, then: () => void): void
}): CodexTurns {
  const now = d.now ?? Date.now
  const readTail = d.readTail ?? tailLines
  const wait = d.wait ?? ((ms: number, then: () => void) => void setTimeout(then, ms).unref?.())
  const scanners = new Map<string, ReturnType<typeof createProgramStatusScanner>>()
  const said = new Map<string, CodexSaid>()
  const asked = new Map<string, { since: number; ended: number[] }>()
  /** Of each pty, its rollout's mark as the file was when it was read. */
  const marks = new Map<string, { stamp: string; mark: CodexMark | null }>()

  const markOf = async (ptyId: string): Promise<CodexMark | null> => {
    const path = d.rolloutOf(ptyId)
    const st = path && (await stat(path).catch(() => null))
    if (!path || !st) return null
    const stamp = `${path} ${st.size}:${st.mtimeMs}`
    const was = marks.get(ptyId)
    if (was?.stamp === stamp) return was.mark
    const lines = await readTail(path)
    const mark = lines && codexMarkOf(lines)
    if (lines) marks.set(ptyId, { stamp, mark })
    return mark
  }

  /** A turn is over: with a plan its menu asks, which the terminal does not say, and a rollout has the end a moment later. */
  const ended = async (ptyId: string, s: CodexSaid): Promise<void> => {
    const mark = await markOf(ptyId)
    // It said something since, or is gone
    if (said.get(ptyId) !== s) return
    if (mark?.kind === 'started' && now() - s.at < CUT_AFTER_MS) return wait(END_POLL_MS, () => void ended(ptyId, s))
    d.onMove?.(ptyId, mark?.kind === 'plan' ? { to: 'asks', prompt: 'question' } : { to: mark?.kind === 'failed' ? 'fails' : 'rests' })
  }
  const moved = (ptyId: string, s: CodexSaid): void => {
    if (s.state === 'working') d.onMove?.(ptyId, { to: 'works' })
    else if (s.state === 'blocked') d.onMove?.(ptyId, { to: 'asks', prompt: s.prompt ?? 'question' })
    else if (s.state === 'error') d.onMove?.(ptyId, { to: 'fails' })
    else if (s.state === 'done') void ended(ptyId, s)
  }

  return {
    heard: (ptyId, data) => {
      let scanner = scanners.get(ptyId)
      if (!scanner) scanners.set(ptyId, (scanner = createProgramStatusScanner()))
      for (const r of scanner.push(data)) {
        if (r.state === 'clear') said.delete(ptyId)
        else if (r.id === undefined) {
          const at = now()
          const had = asked.get(ptyId)
          if (r.state === 'working' && had) {
            if (said.get(ptyId)?.state === 'blocked') had.ended.push(at)
          } else if (r.state !== 'blocked') asked.set(ptyId, { since: at, ended: [] })
          const s = { state: r.state, prompt: agentStateOf(r)?.prompt ?? null, at }
          said.set(ptyId, s)
          if (d.onMove) moved(ptyId, s)
        }
      }
    },
    turnOf: async (ptyId, lastInputAt) => {
      const s = said.get(ptyId) ?? null
      const mark = s?.state === 'working' || s?.state === 'blocked' ? null : await markOf(ptyId)
      const turn = codexTurnOf({ mark, said: said.get(ptyId) ?? null, screen: d.onScreen?.(ptyId) ?? null, lastInputAt, openedAt: d.openedAt?.(ptyId) ?? null, now: now() })
      return { ...turn, at: turn.state === 'waiting' && mark !== null ? mark.at : null }
    },
    asking: (ptyId) => (said.get(ptyId)?.state === 'blocked' ? (asked.get(ptyId) ?? null) : null),
    forget: (ptyId) => {
      scanners.delete(ptyId)
      said.delete(ptyId)
      asked.delete(ptyId)
      marks.delete(ptyId)
    }
  }
}
