// The end of a question a person closed with Esc (IDE-04). Claude Code runs no hook for it: the tool never ran, and a turn
// that is interrupted has no Stop. What it does at once is write the refused call's result to the transcript, so while a
// session waits at a call this app holds, the end of its transcript is read for that result; then the two states hear what
// an answer would have told them, and the card, the tab's mark and the list let go of it. (A permission prompt of a call no
// hook captured is the Host's to see, on the screen: host/sessionAttentionPush.ts.)
import type { AttentionState } from '../core/sessions/attention'
import type { PendingPromptState } from '../core/sessions/pendingPrompt'
import { tailLines } from '../core/rolling/tailLines'
import type { HookFanOutTap } from './hookFanOut'

const READ_MS = 1_000
/** The result is a line or two from the end: the session writes nothing more until the person does. */
const TAIL_BYTES = 64 * 1024

const everyMs = (fn: () => void): (() => void) => {
  const timer = setInterval(fn, READ_MS)
  return () => clearInterval(timer)
}

export function createDeclinedPrompts(d: {
  attention: Pick<AttentionState, 'get' | 'subscribe' | 'onHookEvent'>
  pendingPrompt: Pick<PendingPromptState, 'get' | 'onHookEvent'>
  tail?(file: string): Promise<string[] | null>
  every?(fn: () => void): () => void
}): HookFanOutTap {
  const tail = d.tail ?? ((file) => tailLines(file, TAIL_BYTES))
  const every = d.every ?? everyMs
  const transcripts = new Map<string, string>()
  const watches = new Map<string, () => void>()
  const stop = (id: string): void => {
    watches.get(id)?.()
    watches.delete(id)
  }

  const look = async (id: string): Promise<void> => {
    // A session that ended while it waited is forgotten, which no subscriber hears
    if (d.attention.get(id) !== 'waiting') return stop(id)
    const call = d.pendingPrompt.get(id)
    const file = transcripts.get(id)
    if (call === null || file === undefined) return
    const mark = `"tool_use_id":${JSON.stringify(call.toolUseId)}`
    // Null is a transcript that could not be read: the question stays up, as it did before anything looked
    const over = (await tail(file))?.some((line) => line.includes(mark)) === true
    if (!over || d.attention.get(id) !== 'waiting' || d.pendingPrompt.get(id)?.toolUseId !== call.toolUseId) return
    const ended = { hook_event_name: 'PostToolUse', tool_use_id: call.toolUseId }
    d.attention.onHookEvent(id, ended)
    d.pendingPrompt.onHookEvent(id, ended)
  }

  d.attention.subscribe((id, value) => {
    if (value !== 'waiting') return stop(id)
    if (watches.has(id) || d.pendingPrompt.get(id) === null || !transcripts.has(id)) return
    watches.set(id, every(() => void look(id)))
  })

  return {
    onHookEvent: (id, payload) => {
      const p = payload as { hook_event_name?: unknown; transcript_path?: unknown } | null
      if (p?.hook_event_name === 'PreToolUse' && typeof p.transcript_path === 'string') transcripts.set(id, p.transcript_path)
    }
  }
}
