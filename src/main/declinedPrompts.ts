// The end of a question a person closed with Esc (IDE-04). Claude Code runs no hook for it: the tool never ran, and a turn
// that is interrupted has no Stop. What it does at once is write the refused call's result to the transcript, so while a
// session waits at a call this app holds, its transcript is followed for that result; then the two states hear what
// an answer would have told them, and the card, the tab's mark and the list let go of it. (A permission prompt of a call no
// hook captured is the Host's to see, on the screen: host/sessionAttentionPush.ts.)
//
// The call itself is read back for a session the Host kept while no app was there (`takenBack`): its hooks told an earlier
// app, and what they wrote is in the session's hook file (statusline.ts `startupCleanup`).
import { stat } from 'node:fs/promises'
import { happenedBefore, hookEventAt } from '../core/hooks/eventTime'
import { createPendingPromptState, type PendingPromptState } from '../core/sessions/pendingPrompt'
import type { AttentionState } from '../core/sessions/attention'
import { JsonlTail } from '../core/rolling/jsonlTail'
import { tailLines } from '../core/rolling/tailLines'
import type { HookFanOutTap } from './hookFanOut'

const READ_MS = 1_000
/** How far back the first look goes. The session writes nothing more until the person does, but behind the result it writes
 *  what it will send next: lines of 69 KB with nothing set up, and of several hundred KB with instructions and skills. */
const TAIL_BYTES = 1024 * 1024

const everyMs = (fn: () => void): (() => void) => {
  const timer = setInterval(fn, READ_MS)
  return () => clearInterval(timer)
}

/** The lines of a file from `TAIL_BYTES` before its end on, each once; null while it cannot be read. */
const followed = (file: string): (() => Promise<string[] | null>) => {
  let tail: JsonlTail | null = null
  return async () => {
    try {
      tail ??= new JsonlTail(file, { offset: Math.max(0, (await stat(file)).size - TAIL_BYTES) })
    } catch {
      return null
    }
    return (await tail.read())?.lines ?? null
  }
}

export interface DeclinedPrompts extends HookFanOutTap {
  /** A session the Host kept is this app's again: the call it was at, unless its hooks were heard here already. Never
   *  rejects. */
  takenBack(sessionId: string): Promise<void>
  /** The session ended. */
  forget(sessionId: string): void
}

type HookLine = { hook_event_name?: unknown; tool_use_id?: unknown; transcript_path?: unknown }
/** The PreToolUse of the call a session's hook lines leave open, by the rules of pendingPrompt.ts; null for none. */
function openCallIn(lines: readonly string[]): (HookLine & { transcript_path: string }) | null {
  const calls = new Map<unknown, HookLine>()
  let state = createPendingPromptState()
  let last: HookLine | undefined
  for (const line of lines) {
    let p: HookLine | null
    try {
      p = JSON.parse(line) as HookLine | null
    } catch {
      continue
    }
    if (p?.hook_event_name === 'PreToolUse') calls.set(p.tool_use_id, (last = p))
    // No prompt is typed over a question: one sent after the call says the question went, as Esc leaves no other word
    if (p?.hook_event_name === 'UserPromptSubmit' && last !== undefined && !happenedBefore(hookEventAt(p), hookEventAt(last))) state = createPendingPromptState()
    state.onHookEvent('s', p)
  }
  const open = state.get('s')
  const call = open === null ? undefined : calls.get(open.toolUseId)
  return typeof call?.transcript_path === 'string' ? { ...call, transcript_path: call.transcript_path } : null
}

/** The calls whose results stand in these lines of a transcript. */
const resultsIn = (transcript: readonly string[]): string[] => transcript.flatMap((line) => [...line.matchAll(/"tool_use_id":"([^"]+)"/g)].map((m) => m[1]))

export function createDeclinedPrompts(d: {
  attention: Pick<AttentionState, 'get' | 'set' | 'subscribe' | 'onHookEvent'>
  pendingPrompt: Pick<PendingPromptState, 'get' | 'onHookEvent'>
  /** The file a session's hooks write to. */
  hookFile(sessionId: string): string
  tail?(file: string): Promise<string[] | null>
  follow?(file: string): () => Promise<string[] | null>
  every?(fn: () => void): () => void
}): DeclinedPrompts {
  const tail = d.tail ?? ((file) => tailLines(file, TAIL_BYTES))
  const follow = d.follow ?? followed
  const every = d.every ?? everyMs
  /** The sessions whose hooks were heard here. */
  const heard = new Set<string>()
  const transcripts = new Map<string, string>()
  const watches = new Map<string, () => void>()
  const stop = (id: string): void => {
    watches.get(id)?.()
    watches.delete(id)
  }

  /** `results`: what the lines read so far had. A line is read once, and the call it ends may be held only later. */
  const look = async (id: string, read: () => Promise<string[] | null>, results: Set<string>): Promise<void> => {
    // A session that ended while it waited is forgotten, which no subscriber hears
    if (d.attention.get(id) !== 'waiting') return stop(id)
    if (d.pendingPrompt.get(id) === null) return
    // Null is a transcript that could not be read: the question stays up, as it did before anything looked
    for (const r of resultsIn((await read()) ?? [])) results.add(r)
    const call = d.pendingPrompt.get(id)
    if (call === null || !results.has(call.toolUseId) || d.attention.get(id) !== 'waiting') return
    const ended = { hook_event_name: 'PostToolUse', tool_use_id: call.toolUseId }
    d.attention.onHookEvent(id, ended)
    d.pendingPrompt.onHookEvent(id, ended)
  }
  const watch = (id: string): void => {
    const file = transcripts.get(id)
    if (watches.has(id) || d.pendingPrompt.get(id) === null || file === undefined) return
    const read = follow(file)
    const results = new Set<string>()
    watches.set(id, every(() => void look(id, read, results)))
  }

  d.attention.subscribe((id, value) => {
    if (value !== 'waiting') return stop(id)
    watch(id)
  })

  return {
    onHookEvent: (id, payload) => {
      heard.add(id)
      const p = payload as HookLine | null
      if (p?.hook_event_name === 'PreToolUse' && typeof p.transcript_path === 'string') transcripts.set(id, p.transcript_path)
    },
    takenBack: async (id) => {
      if (heard.has(id)) return
      const call = openCallIn((await tail(d.hookFile(id))) ?? [])
      if (call === null) return
      // Answered or refused while no app was there; one that cannot be looked up is not known to stand
      const transcript = await tail(call.transcript_path)
      if (transcript === null || resultsIn(transcript).includes(String(call.tool_use_id)) || heard.has(id)) return
      transcripts.set(id, call.transcript_path)
      d.pendingPrompt.onHookEvent(id, call)
      // Whether leave for another tool is still asked is on the screen alone, which the Host reads
      if (d.pendingPrompt.get(id)?.tool === 'AskUserQuestion') d.attention.set(id, 'waiting', { quiet: true })
      if (d.attention.get(id) === 'waiting') watch(id)
    },
    forget: (id) => {
      heard.delete(id)
      transcripts.delete(id)
      stop(id)
    }
  }
}
