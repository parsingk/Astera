// What a chat coordinator (an `acp_` session) is told of its Run, as one turn (ACP chat coordinator, Task 5). A terminal
// coordinator is typed a line to run `astera check`; a chat has Astera's tools instead, so Astera sends it the news itself:
// the batch `check` would hand out, in words that name the next tool call. Pure: the loop (exec/dispatchLoop.ts) decides
// when, and acks the Delivery only once the chat took the turn.
//
// **What goes in a turn is the Host's own words.** A worker's text is untrusted, so no message's subject or body is
// quoted, except a question's text: the coordinator cannot answer what it cannot read, and the design lets a turn carry it.
import { isAcpSessionId } from '../acpSessions/ids'
import { resultOf, titleLine } from './inbox'
import type { OrchState } from './state'
import type { JobRun, Message, MessageType } from './types'

/** Every message type the news carries: all of them but the heartbeat, which gives the coordinator nothing to do. */
export const CHAT_NEWS_TYPES: readonly MessageType[] = ['status', 'worker_done', 'question', 'escalation', 'decision_gate']

/** The chat that coordinates `run`: the coordinator Astera started, else the chat that drives it from outside. Only an
 *  `acp_` id is a chat. */
export function chatCoordinatorOf(run: JobRun): string | undefined {
  if (isAcpSessionId(run.coordinatorSessionId)) return run.coordinatorSessionId
  if (isAcpSessionId(run.externalCoordinatorSessionId)) return run.externalCoordinatorSessionId
  return undefined
}

/** The Runs a chat coordinator has news waiting on: an open (unacked) Delivery, or an undelivered message of a news
 *  type. A Run stopped at its account's limit waits for the roll and is left out. */
export function chatCoordinatorMail(s: OrchState): { runId: string; sessionId: string }[] {
  const types = new Set<MessageType>(CHAT_NEWS_TYPES)
  const waiting = new Set<string>()
  for (const d of s.deliveries) if (d.ackedAt === undefined) waiting.add(d.runId)
  for (const m of s.messages) if (m.deliveryId === undefined && types.has(m.type)) waiting.add(m.runId)
  const out: { runId: string; sessionId: string }[] = []
  for (const run of s.runs) {
    const sessionId = chatCoordinatorOf(run)
    if (sessionId === undefined || run.coordinatorStop) continue
    if (waiting.has(run.id)) out.push({ runId: run.id, sessionId })
  }
  return out
}

/** The marker a turn carries, so a batch already carried (a restart between the send and its ack) is not sent twice. */
export const deliveryMarker = (deliveryId: string): string => `[${deliveryId}]`

const TITLE_MAX = 80
const QUESTION_MAX = 400

/** One message as a numbered line's text, or null for a heartbeat. */
function lineOf(s: OrchState, runId: string, m: Message): string | null {
  if (m.type === 'heartbeat') return null
  if (m.taskId === undefined) return `Run ${runId} has a ${m.type} message. See list_tasks runId=${runId}.`
  const taskId = m.taskId
  const task = s.tasks.find((t) => t.id === taskId)
  const title = task ? titleLine(task.title, TITLE_MAX) : 'unknown'
  const result = m.type === 'status' && m.dispatchId === undefined ? resultOf(m) : null
  if (result !== null && result.taskId === taskId)
    return `Task ${taskId} (${title}) finished: ${result.outcome}, revision ${result.revision}. Read it: get_task_result taskId=${taskId} revision=${result.revision}.`
  switch (m.type) {
    case 'question': {
      const question = titleLine(m.body !== '' ? m.body : m.subject, QUESTION_MAX)
      const opts = m.options && m.options.length > 0 ? ` Options: ${m.options.map((o) => titleLine(o, QUESTION_MAX)).join(' | ')}.` : ''
      return `The worker on Task ${taskId} (${title}) asks: "${question}"${opts} Answer: reply_to_worker messageId=${m.id}.`
    }
    case 'worker_done':
      return `Task ${taskId} (${title}): its worker ended (${m.outcome ?? 'unknown'}). Read it: get_task_result taskId=${taskId}.`
    case 'escalation':
      return `Task ${taskId} (${title}) needs a decision. See get_task taskId=${taskId}.`
    case 'decision_gate':
      return `A question to the person on Task ${taskId} (${title}) is open. See list_questions runId=${runId} status=open.`
    default:
      return `Task ${taskId} (${title}) has a status update. See get_task taskId=${taskId}.`
  }
}

/** The turn that tells a chat coordinator what `messages` (one Delivery's batch) say, or null when none of them gives a
 *  line (heartbeats only). */
export function chatNewsText(s: OrchState, a: { runId: string; deliveryId: string; messages: Message[] }): string | null {
  const lines = a.messages.map((m) => lineOf(s, a.runId, m)).filter((l): l is string => l !== null)
  if (lines.length === 0) return null
  const run = s.runs.find((r) => r.id === a.runId)
  const objective = titleLine(s.jobs.find((j) => j.id === run?.jobId)?.objective ?? '', TITLE_MAX)
  const n = lines.length
  return [
    `Astera: ${n} new message${n === 1 ? '' : 's'} for Run ${a.runId} (${objective}). ${deliveryMarker(a.deliveryId)}`,
    ...lines.map((l, i) => `${i + 1}. ${l}`)
  ].join('\n')
}
