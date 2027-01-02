// What the state remembers of work on another computer (several-remotes design §7, §12): here, the remotes that are still to be
// told that an attempt is over; on the remote, the work orders it was handed. Pure, like every rule of this folder.
import { appDriven } from './schedule'
import { pausedForTask, type OrchState } from './state'
import { newId, type Dispatch, type Gate, type Job, type JobRun, type Message, type PlacementEvidence, type PlacementState, type Task } from './types'

const isOpen = (d: Dispatch | undefined): boolean => d !== undefined && !d.outcome && !d.endedAt

/** One work order this computer was handed by a paired one. It outlives the Job that carries it out, so the same order is
 *  never carried out twice and a stop that came before its start is remembered. */
export type PlacementEntry = NonNullable<OrchState['placements']>[number]

/** Whether a person let Tasks of `job` run on that computer, `null` being this one: a Job that names none runs here only. */
export const jobHasComputer = (job: Job, runtimeId: string | null): boolean =>
  runtimeId === null ? job.computers?.here !== false : job.computers?.remotes.some((c) => c.runtimeId === runtimeId) === true

export const placementOf = (s: OrchState, key: string): PlacementEntry | undefined => s.placements?.find((p) => p.key === key)

/** Whether a Task waits to start on that computer, in a Run nobody stopped. */
export const waitsFor = (s: OrchState, runtimeId: string): boolean =>
  s.tasks.some((t) => t.status === 'ready' && t.placement?.runtimeId === runtimeId && s.runs.some((r) => r.id === t.runId) && !pausedForTask(s, t))

/** What only the Host writes. */
const HOST_RECORDS = ['owedStops', 'placements', 'silentRemotes'] as const satisfies readonly (keyof OrchState)[]

/** `next` with a stop owed to its remote for each attempt this commit closed or deleted, whoever closed it: the remote may
 *  still be working on it, or holds its worktree and its result until it is told. Every commit goes through here, so no way of
 *  closing an attempt can forget it. The driver (exec/remoteWork.ts) tells the remote and takes the entry away.
 *
 *  `fromApp`: the state came whole from the app, whose copy may be older than these records or not know them at all. They are
 *  the Host's, so the ones before are kept. The same state back when nothing moved. */
export function stampRemoteWork(prev: OrchState, next: OrchState, now: string, o: { fromApp?: boolean } = {}): OrchState {
  let s = next
  if (o.fromApp && HOST_RECORDS.some((k) => next[k] !== prev[k])) {
    s = { ...next }
    for (const k of HOST_RECORDS) {
      delete s[k]
      if (prev[k]) Object.assign(s, { [k]: prev[k] })
    }
  }
  if (prev.dispatches === next.dispatches) return s
  const over = prev.dispatches.filter((d) => d.remote !== undefined && isOpen(d) && !isOpen(next.dispatches.find((x) => x.id === d.id)))
  if (over.length === 0) return s
  const owed = over.filter((d) => !s.owedStops?.some((o2) => o2.key === d.remote?.key))
  const asked = new Set(over.flatMap((d) => (d.remote?.state?.at === 'question' ? [d.remote.state.questionId] : [])))
  return {
    ...s,
    gates: withoutAsk(s.gates, (g) => asked.has(g.id), now),
    ...(owed.length > 0 ? { owedStops: [...(s.owedStops ?? []), ...owed.map((d) => ({ runtimeId: d.remote!.runtimeId, key: d.remote!.key, at: now }))] } : {})
  }
}

/** The questions `which` names, closed with no answer: nobody waits for one any more. */
const withoutAsk = (gates: Gate[], which: (g: Gate) => boolean, now: string): Gate[] =>
  gates.some((g) => g.status === 'open' && which(g))
    ? gates.map((g) => (g.status === 'open' && which(g) ? { ...g, status: 'resolved' as const, resolution: 'superseded', resolvedAt: now } : g))
    : gates

/** The open attempt whose remote waits for the answer to `questionId`. */
export const askedBy = (s: Pick<OrchState, 'dispatches'>, questionId: string): Dispatch | undefined =>
  s.dispatches.find((d) => isOpen(d) && d.remote?.state?.at === 'question' && d.remote.state.questionId === questionId)

/** `s` with what the remote of the open attempt `d` asks now among this computer's own questions, under the id it has there,
 *  so that whoever answers those answers it: its worker's question is a message to the coordinator, one for a person a Gate.
 *  The Task goes on as it was, since its work there is not over. What it asked before and asks no more was answered there. */
export function withAsk(s: OrchState, d: Dispatch, state: PlacementState, now: string): OrchState {
  const ask = state.at === 'question' ? state : undefined
  const task = s.tasks.find((t) => t.id === d.taskId)
  if (task?.runId === undefined) return s
  // A Task with an open attempt has no Gate of its own (state.ts createGate)
  const gates = withoutAsk(s.gates, (g) => g.taskId === d.taskId && g.id !== ask?.questionId, now)
  const stale = (m: Message): boolean => m.type === 'question' && m.dispatchId === d.id && !m.answered && m.id !== ask?.questionId
  const messages = s.messages.some(stale) ? s.messages.map((m) => (stale(m) ? { ...m, answered: true, answerBody: '' } : m)) : s.messages
  if (!ask || gates.some((g) => g.id === ask.questionId) || messages.some((m) => m.id === ask.questionId)) return { ...s, gates, messages }
  const { questionId: id, text, options, kind } = ask
  const said = (type: 'question' | 'decision_gate', messageId: string): Message => ({
    id: messageId,
    runId: task.runId!,
    type,
    taskId: d.taskId,
    dispatchId: d.id,
    subject: text.split('\n')[0].slice(0, 120),
    body: text,
    ...(options ? { options } : {}),
    answered: false,
    createdAt: now
  })
  if (ask.who === 'coordinator') return { ...s, gates, messages: [...messages, said('question', id)] }
  const gate: Gate = { id, runId: task.runId, taskId: d.taskId, question: text, ...(options ? { options } : {}), ...(kind ? { kind } : {}), status: 'open', createdAt: now }
  return { ...s, gates: [...gates, gate], messages: [...messages, said('decision_gate', newId('msg'))] }
}

/** An answer given here that the remote of the open attempt `d` still waits for. */
export function answerFor(s: Pick<OrchState, 'gates' | 'messages'>, d: Dispatch): { questionId: string; answer: string; person: boolean } | undefined {
  const ask = d.remote?.state
  if (!isOpen(d) || ask?.at !== 'question') return undefined
  const { questionId } = ask
  const person = ask.who === 'person'
  const answer = person ? s.gates.find((g) => g.id === questionId && g.status === 'resolved')?.resolution : s.messages.find((m) => m.id === questionId && m.answered)?.answerBody
  return answer === undefined || answer === '' ? undefined : { questionId, answer, person }
}

/** `s` with the answer to `questionId` taken back: the remote did not take it, and the question stands. */
export const askedAgain = (s: OrchState, questionId: string): OrchState => ({
  ...s,
  gates: s.gates.map((g) => {
    if (g.id !== questionId) return g
    const { resolution: _said, resolvedAt: _at, resolvedBy: _by, ...open } = g
    return { ...open, status: 'open' }
  }),
  messages: s.messages.map((m) => {
    if (m.id !== questionId) return m
    const { answerBody: _said, ...open } = m
    return { ...open, answered: false }
  })
})

/** What the last attempt of a Task that ran on another computer came back with; undefined until one did. */
export const evidenceFor = (s: Pick<OrchState, 'dispatches'>, taskId: string): PlacementEvidence | undefined =>
  s.dispatches.filter((d) => d.taskId === taskId && d.remote?.result !== undefined && !d.superseded).at(-1)?.remote?.result

/** `task` once its result came: it was checked and reviewed there, and what they said is written where a Task checked here has
 *  it, for everything that reads a Task's checks and findings. */
export function withEvidence(task: Task, e: PlacementEvidence): Task {
  const { checks: _checks, checked: _at, reviewIssues: _issues, ...rest } = task
  return {
    ...rest,
    ...(e.checks.length > 0 ? { checks: e.checks.map((c) => ({ ...c, endedAt: e.finishedAt })) } : {}),
    ...(e.review?.issues ? { reviewIssues: e.review.issues } : {})
  }
}

const HOUR_MS = 3_600_000
/** The computer that handed work over asks for it all the time (`placements-wait`). When it last did is written this rarely,
 *  since each write is one of the whole state, and more often while a worker of it waits for an answer. */
export const ASKED_SAVED_MS = HOUR_MS
export const ASKED_SAVED_QUESTION_MS = 5 * 60_000
/** A day without being asked for, past what may not be written yet: no work agent is started for that work any more, until it
 *  is asked for again (design §12). Whatever runs goes on to its end. */
export const LEASE_MS = 24 * HOUR_MS + ASKED_SAVED_MS

/** Whether something goes on by itself here once another computer answers: a Task that starts there, in a Run this Host drives,
 *  or a stop it was not told yet. A Host with nothing else to do stays for it: with no app there is nobody else to go on. No
 *  work in flight, which `running.ts` counts, so it stops no person from stopping the Host. After LEASE_MS the other computer
 *  has ended by itself what it was to be told to stop. */
export const waitsOnRemotes = (s: OrchState, nowMs: number): boolean =>
  s.tasks.some((t) => t.status === 'ready' && t.placement !== undefined && s.runs.some((r) => r.id === t.runId && appDriven(s, r))) ||
  s.owedStops?.some((o) => nowMs - Date.parse(o.at) < LEASE_MS) === true
/** Ten minutes, in the same way: its worker's question is answered here then, as one nobody will answer (§13). */
export const UNHEARD_MS = 10 * 60_000 + ASKED_SAVED_QUESTION_MS

const lastAsked = (p: PlacementEntry): number => Date.parse(p.askedAt ?? p.at)
const entryOf = (s: OrchState, run: JobRun): PlacementEntry | undefined => {
  const mark = s.jobs.find((j) => j.id === run.jobId)?.placed
  return mark && placementOf(s, mark.key)
}

/** `s` with `now` written where the work `keys` name was asked for, as often as it is. The same state back otherwise. */
export function askedFor(s: OrchState, keys: readonly string[], now: string): OrchState {
  const at = Date.parse(now)
  const due = (p: PlacementEntry): boolean => {
    if (!keys.includes(p.key) || p.stoppedAt !== undefined || p.releasedAt !== undefined) return false
    const asks = s.messages.some((m) => m.type === 'question' && !m.answered && s.runs.some((r) => r.id === m.runId && r.jobId === p.jobId))
    return at - lastAsked(p) >= (asks ? ASKED_SAVED_QUESTION_MS : ASKED_SAVED_MS)
  }
  return s.placements?.some(due) ? { ...s, placements: s.placements.map((p) => (due(p) ? { ...p, askedAt: now } : p)) } : s
}

/** The Tasks another computer handed over and has not asked for in a day (LEASE_MS). */
export function awayTasks(s: OrchState, nowMs: number): Set<string> {
  if (!s.placements || s.placements.length === 0) return new Set()
  const isAway = (r: JobRun): boolean => {
    const entry = entryOf(s, r)
    return entry !== undefined && nowMs - lastAsked(entry) > LEASE_MS
  }
  const away = new Set(s.runs.filter(isAway).map((r) => r.id))
  return new Set(s.tasks.filter((t) => t.runId !== undefined && away.has(t.runId)).map((t) => t.id))
}

/** Whether nobody on another computer will answer what a worker of `run` asked at `askedAt`: always for a Run of this
 *  computer's own. */
export function unheard(s: OrchState, run: JobRun, askedAt: string, nowMs: number): boolean {
  if (s.jobs.find((j) => j.id === run.jobId)?.placed === undefined) return true
  const entry = entryOf(s, run)
  return nowMs - Math.max(Date.parse(askedAt), entry ? lastAsked(entry) : 0) > UNHEARD_MS
}

/** When the clean-up may start counting for a finished Run: null while it is another computer's work whose result was not
 *  taken yet, else when it was taken or the work was stopped. `undefined` for every other Run, whose own times decide. */
export function placedRunSettledAt(s: OrchState, run: JobRun): string | null | undefined {
  const entry = entryOf(s, run)
  if (!entry) return undefined
  return entry.releasedAt ?? entry.stoppedAt ?? null
}

/** `s` without the work orders that are settled longer ago than `cutoffMs` and whose Job is gone. */
export function pruneOrders(s: OrchState, cutoffMs: number): OrchState {
  if (!s.placements || s.placements.length === 0) return s
  const kept = s.placements.filter((p) => {
    const settled = p.releasedAt ?? p.stoppedAt
    return settled === undefined || Date.parse(settled) > cutoffMs || s.jobs.some((j) => j.id === p.jobId)
  })
  return kept.length === s.placements.length ? s : { ...s, placements: kept }
}
