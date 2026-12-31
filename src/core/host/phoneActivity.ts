// What happened to a phone's Jobs and sessions (Mobile M4 design §3.1): one row for each, from the public events the Host
// keeps, with the row its own list has for it. What a phone notifies its person of is chosen from the same rows.
import type { AsteraEvent, EventType, SessionInputNeeded } from '../publicContract'
import type { Dispatch, Gate } from '../orchestration/types'
import type { JobGlance, SessionGlance } from './phoneGlance'

/** `replied`: a session's turn ended and asks nothing. */
export type ActivityWhat = 'asks' | 'done' | 'failed' | 'replied' | 'limit' | 'switched'
/** Whether it is so still. `answered` is a question's; `over` is what ended without that, and what something later took the
 *  place of. */
export type ActivityStands = 'open' | 'answered' | 'over'
export interface ActivityRow {
  /** The event's own, by which a phone knows that it told of it. */
  id: string
  at: string
  what: ActivityWhat
  stands: ActivityStands
  /** The row `jobs-list` or `sessions-list` has. */
  job?: object
  session?: object
}

const WHAT: Partial<Record<EventType, ActivityWhat>> = {
  'question.created': 'asks',
  'run.completed': 'done',
  'run.failed': 'failed',
  'session.input_needed': 'asks',
  'session.turn_ended': 'replied',
  'session.limit_waiting': 'limit',
  'session.account_switched': 'switched'
}
export const ACTIVITY_TYPES: ReadonlySet<string> = new Set(Object.keys(WHAT))
export const ACTIVITY_LIMIT_MAX = 100
export const ACTIVITY_LIMIT = 50

/** What is looked at of those rows. */
export type ActivityJob = Pick<JobGlance, 'runId' | 'limit'>
export type ActivitySession = SessionGlance & { alive: boolean }
export interface ActivityFrom {
  /** The oldest first, as the log reads. */
  events: readonly AsteraEvent[]
  jobs: ReadonlyMap<string, ActivityJob>
  sessions: ReadonlyMap<string, ActivitySession>
  /** The attempt at a Task a session was started for. */
  attemptOf(sessionId: string): ({ jobId: string } & Pick<Dispatch, 'outcome' | 'endedAt' | 'closedBy'>) | undefined
  /** Whether the agent of a session waits for a permission on its Task. */
  asking(sessionId: string): boolean
  gate(id: string): Pick<Gate, 'status' | 'resolution'> | undefined
  limit: number
}

const gateStands = (gate: Pick<Gate, 'status' | 'resolution'> | undefined): ActivityStands =>
  gate?.status === 'open' ? 'open' : gate?.resolution && gate.resolution !== 'superseded' ? 'answered' : 'over'

export function activityRows(o: ActivityFrom): ActivityRow[] {
  const promptStands = (id: string): ActivityStands => {
    const session = o.sessions.get(id)
    if (session?.needs || o.asking(id)) return 'open'
    const attempt = o.attemptOf(id)
    // What was asked in an attempt that came to its own end was answered on the way
    if (attempt) return attempt.closedBy || (attempt.endedAt && !attempt.outcome) ? 'over' : 'answered'
    return session?.alive ? 'answered' : 'over'
  }
  const rows = new Map<string, ActivityRow>()
  for (const e of [...o.events].reverse()) {
    const session = e.sessionId
    const attempt = session === undefined ? undefined : o.attemptOf(session)
    const jobId = e.jobId ?? attempt?.jobId
    const job = jobId === undefined ? undefined : o.jobs.get(jobId)
    const own = jobId === undefined && session !== undefined ? o.sessions.get(session) : undefined
    const what = WHAT[e.type]
    if (!what || !(job ?? own)) continue
    // Waiting for something nobody can name: there is nothing to answer
    if (e.type === 'session.input_needed' && !(e.payload as SessionInputNeeded).prompt) continue
    // The end of a worker's turn is the coordinator's business
    if (what === 'replied' && job) continue
    const key = jobId === undefined ? `session:${session}` : `job:${jobId}`
    const had = rows.get(key)
    // One that waits for the person stays in front of whatever happened since
    if (had && (what !== 'asks' || (had.what === 'asks' && had.stands === 'open'))) continue
    const stands =
      what === 'asks'
        ? e.type === 'question.created' ? gateStands(o.gate((e.payload as { id: string }).id)) : promptStands(session!)
        : what === 'limit'
          ? (session !== undefined && o.sessions.get(session)?.limit) || job?.limit ? 'open' : 'over'
          : (what === 'done' || what === 'failed') && job?.runId !== undefined && job.runId !== e.runId ? 'over' : 'open'
    if (had && stands !== 'open') continue
    rows.set(key, { id: e.id, at: e.occurredAt, what, stands, ...(job ? { job } : { session: own }) })
  }
  const order = new Map(o.events.map((e, i) => [e.id, i]))
  const all = [...rows.values()].sort((a, b) => order.get(b.id)! - order.get(a.id)!)
  // One that waits for the person is not left out for what happened after it
  const kept = new Set([...new Set([...all.filter((r) => r.what === 'asks' && r.stands === 'open'), ...all])].slice(0, o.limit))
  return all.filter((r) => kept.has(r))
}
