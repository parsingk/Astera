// What a phone's lists say each Job and session is at (Mobile M3a design §4): a Job's from the fold its desktop card is drawn
// from (orchestration/view.ts), a session's from the end of its conversation. A list is read at every event, so these are the
// few values a row shows and not the records they come from. The Tasks of one Job, on its own screen, are said the same way.
import { askedFor } from '../orchestration/exec/permissionText'
import type { Dispatch, JobRun, TaskPlacement } from '../orchestration/types'
import type { SessionBlock } from '../orchestration/blockedScreen'
import type { JobRow, JobTask, RollStateEvent } from '../types'

/** What an answer goes to: a question by its id (`questions-answer`), or the session whose prompt waits. */
export type Asks = { question: string } | { session: string }
interface Glance {
  /** What works on it now, or did last: `claude`, `codex`, or the name an agent was given. */
  agent?: string
  /** Which agent one of a given name is, for its mark. */
  mark?: string
  /** What it waits for a person for, the most pressing first. */
  needs?: 'permission' | 'answer' | 'input'
  /** The thing that waits. */
  asks?: Asks
  /** The words of that, where the computer has them. A text, not a name. */
  ask?: string
  /** Since when, where that is known. */
  askedAt?: string
  /** How many answers it offers. */
  choices?: number
  checks?: { passed: number; total: number }
  /** It is over, and the code is not what the checks ran on any more. */
  stale?: true
  /** A usage limit stops its agent, until then where that is known. */
  limit?: { resetsAt?: string }
  startedAt?: string
  endedAt?: string
}
export interface JobGlance extends Glance {
  /** The Task being worked on. */
  now?: string
  /** The Run this is of. */
  runId?: string
  /** When it was paused, where something was at work then: a Run does not keep it. */
  pausedAt?: string
}
export interface TaskGlance extends Pick<JobTask, 'id' | 'title' | 'status'>, Glance {
  /** `agent` works on it now, and is not only who did. */
  working?: true
  sessionId?: string
  /** How often it was begun, where that is more than once. */
  attempts?: number
  /** Astera added it, for GitHub: its title is nobody's. */
  added?: true
}

/** Who did a Task and when, and who reviewed what it came to. */
export interface ResultGlance extends Pick<Glance, 'agent' | 'mark' | 'startedAt' | 'endedAt'> {
  /** Absent where the review was another computer's, whose word comes with the result itself. */
  reviewedBy?: Pick<Glance, 'agent' | 'mark'>
}

/** What the rows do not say themselves. */
export interface GlanceFrom {
  namesOnly: boolean
  /** The agent of a registration, as its mark is called. */
  markOf(registrationId: string): string | undefined
  /** When a question, a request or the prompt of a session began to wait. */
  askedAt(id: string): string | undefined
  /** Every time a Task was begun, the oldest first. */
  attemptsOf(taskId: string): readonly Dispatch[]
  /** Whether the code of a finished Run's Task changed after its checks (host/sinceChecks.ts). */
  staleOf(taskId: string): boolean
}

const ASK_MAX = 500
const LINE_MAX = 120

/** The first `max` units of a text, without half of a letter written in two. */
const cut = (text: string, max: number): string => {
  if (text.length <= max) return text
  const high = text.charCodeAt(max - 1)
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max)
}

/** What works on a Task now: `provider` is there while something does, and stands for another where that has a name. */
const agentOf = (t: JobTask): { name: string; id?: string } | undefined => (t.provider ? (t.externalReviewer ?? t.externalAgent ?? { name: t.computer?.provider ?? t.provider }) : undefined)
/** The attempts at the work itself: not a review of it, nor one another took the place of. */
const workOf = (attempts: readonly Dispatch[]): Dispatch[] => attempts.filter((d) => !d.review && !d.superseded)
const ofRevision = (attempts: readonly Dispatch[], n: number): Dispatch[] => attempts.filter((d) => (d.revision ?? 1) === n)
/** Those since it was sent back last: the days between are no part of how long it took. */
const triesOf = (t: JobTask, o: GlanceFrom): Dispatch[] => {
  const tries = workOf(o.attemptsOf(t.id))
  return ofRevision(tries, tries.at(-1)?.revision ?? 1)
}
/** `there`: what runs on the other computer the Task is on, for which the attempt's own provider stands. */
const didOf = (there: string | undefined, last: Dispatch | undefined): { name: string; id?: string } | undefined => last && (last.externalAgent ?? { name: there ?? last.provider })
const agentSaid = (agent: { name: string; id?: string } | undefined, o: Pick<GlanceFrom, 'markOf'>): Pick<Glance, 'agent' | 'mark'> => {
  const mark = agent?.id === undefined ? undefined : o.markOf(agent.id)
  return { ...(agent ? { agent: agent.name } : {}), ...(mark ? { mark } : {}) }
}

/** What each screen a terminal stops at wants of a person. */
const SCREEN_NEEDS: Readonly<Record<SessionBlock['reason'], 'permission' | 'input'>> = {
  'permission-question': 'permission',
  approval: 'permission',
  consent: 'input',
  'folder-trust': 'input',
  'sign-in': 'input'
}

const NEEDS = ['permission', 'answer', 'input'] as const
/** What a Task waits for a person for. A terminal's prompt is known by its kind alone. */
const needsOf = (t: JobTask): { kind: (typeof NEEDS)[number]; asks?: Asks; ask?: string; choices?: number }[] => {
  const kind = t.needsPerson?.kind
  return [
    ...(t.permissionAsk ? [{ kind: 'permission' as const, asks: { question: t.permissionAsk.id }, ask: askedFor(t.permissionAsk.question) }] : []),
    ...(t.gate ? [{ kind: 'answer' as const, asks: { question: t.gate.id }, ask: t.gate.question, choices: t.gate.options?.length }] : []),
    ...(kind ? [{ kind: kind === 'question' ? ('answer' as const) : kind, ...(t.sessionId ? { asks: { session: t.sessionId } } : {}) }] : [])
  ]
}

const waitsOf = (tasks: readonly JobTask[], o: GlanceFrom): Pick<Glance, 'needs' | 'asks' | 'ask' | 'askedAt' | 'choices'> => {
  const waits = tasks.flatMap(needsOf)
  const needs = NEEDS.find((k) => waits.some((w) => w.kind === k))
  const its = waits.filter((w) => w.kind === needs)
  const one = its.find((w) => w.ask) ?? its[0]
  if (!one) return {}
  const askedAt = one.asks && o.askedAt('question' in one.asks ? one.asks.question : one.asks.session)
  return { needs, ...(one.asks ? { asks: one.asks } : {}), ...(askedAt ? { askedAt } : {}), ...(one.ask && !o.namesOnly ? { ask: cut(one.ask, ASK_MAX), ...(one.choices ? { choices: one.choices } : {}) } : {}) }
}
const checksOf = (tasks: readonly JobTask[]): Pick<Glance, 'checks'> => {
  const checks = tasks.flatMap((t) => t.checks ?? []).filter((c) => !c.skipped)
  return checks.length > 0 ? { checks: { passed: checks.filter((c) => c.status === 'passed').length, total: checks.length } } : {}
}

/** One that goes on with another account does so in a moment. */
const limitOf = (t: JobTask): Pick<Glance, 'limit'> => (t.waiting?.reason === 'waiting' ? { limit: t.waiting.resetsAt ? { resetsAt: t.waiting.resetsAt } : {} } : {})

/** `run` is the Run the row shows: its newest. */
export function jobGlance(row: JobRow, run: Pick<JobRun, 'id' | 'createdAt' | 'endedAt' | 'paused'> | undefined, o: GlanceFrom): JobGlance {
  const tasks = (row.children?.[0] ?? row).tasks
  const busy = tasks.filter((t) => agentOf(t) !== undefined)
  // One that works before one that a limit stops
  const working = busy.find((t) => !limitOf(t).limit) ?? busy[0]
  // The Task Astera adds for GitHub has a title nobody wrote
  const at = [...(working ? [working] : []), ...tasks].find((t) => t.lifecycle === undefined && (agentOf(t) !== undefined || t.status === 'validating'))
  const stops = run?.paused ? tasks.flatMap((t) => o.attemptsOf(t.id).flatMap((d) => ((d.closedBy === 'stop' || d.closedBy === 'pause') && d.endedAt ? [d.endedAt] : []))).sort() : []
  const last = working ? [] : tasks.flatMap((t) => triesOf(t, o).slice(-1).map((d) => ({ t, d }))).sort((a, b) => b.d.startedAt.localeCompare(a.d.startedAt))
  return {
    ...agentSaid(working ? agentOf(working) : last[0] && didOf(last[0].t.computer?.provider, last[0].d), o),
    ...(at ? { now: at.title } : {}),
    ...waitsOf(tasks, o),
    ...(working ? limitOf(working) : {}),
    ...checksOf(tasks),
    ...(run ? { runId: run.id, startedAt: run.createdAt } : {}),
    ...(run?.endedAt ? { endedAt: run.endedAt, ...(tasks.some((t) => o.staleOf(t.id)) ? { stale: true as const } : {}) } : {}),
    ...(stops.length > 0 ? { pausedAt: stops.at(-1) } : {})
  }
}

/** The Tasks of a Job. A Task began with its first attempt, and is over once its state says so: its agent stops before its checks
 *  run. */
export function taskGlances(tasks: readonly JobTask[], o: GlanceFrom): TaskGlance[] {
  return tasks.map((t) => {
    const tries = triesOf(t, o)
    const last = tries.at(-1)
    const now = agentOf(t)
    const agent = now ?? didOf(t.computer?.provider, last)
    const over = t.status === 'completed' || t.status === 'failed'
    return {
      id: t.id,
      title: t.title,
      status: t.status,
      ...agentSaid(agent, o),
      ...(now ? { working: true as const } : {}),
      ...(t.sessionId ? { sessionId: t.sessionId } : {}),
      ...(tries.length > 1 ? { attempts: tries.length } : {}),
      ...waitsOf([t], o),
      ...checksOf([t]),
      ...(o.staleOf(t.id) ? { stale: true as const } : {}),
      ...(tries[0] ? { startedAt: tries[0].startedAt } : {}),
      ...(over && last?.endedAt ? { endedAt: last.endedAt } : {}),
      ...limitOf(t),
      ...(t.lifecycle ? { added: true as const } : {})
    }
  })
}

/** `attempts`: all of the Task's, the oldest first. `revision`: the one whose result is told. */
export function resultGlance(task: { placement?: Pick<TaskPlacement, 'provider'> }, attempts: readonly Dispatch[], revision: number, o: Pick<GlanceFrom, 'markOf'>): ResultGlance {
  const its = ofRevision(attempts, revision)
  const tries = workOf(its)
  const last = tries.at(-1)
  const review = its.filter((d) => d.review).at(-1)
  return {
    ...agentSaid(didOf(task.placement?.provider, last), o),
    ...(tries[0] ? { startedAt: tries[0].startedAt } : {}),
    ...(last?.endedAt ? { endedAt: last.endedAt } : {}),
    ...(review ? { reviewedBy: agentSaid(review.externalReviewer ?? { name: review.provider }, o) } : {})
  }
}

/** A session's status and prompt as its facts say them (host/sessionFacts.ts). */
export interface TurnSaid {
  status: 'working' | 'waiting' | 'idle' | 'unknown'
  prompt: 'permission' | 'question' | 'unknown' | null
}
export interface SessionGlance extends Pick<Glance, 'needs' | 'askedAt' | 'limit'> {
  state: 'working' | 'waiting' | 'unknown'
}

/** `block` is what its screen waits on (blockedSessions.ts), which a Codex terminal says nowhere else; `roll` is where its
 *  account stands (rolling.ts). */
export function sessionGlance(s: { turn: TurnSaid; block?: SessionBlock; roll?: RollStateEvent | null; lastAt?: string }): SessionGlance {
  const { status, prompt } = s.turn
  const asked = prompt === 'permission' ? { needs: 'permission' as const, at: s.lastAt } : prompt === 'question' ? { needs: 'answer' as const, at: s.lastAt } : s.block && { needs: SCREEN_NEEDS[s.block.reason], at: s.block.since }
  return {
    state: asked || status === 'idle' ? 'waiting' : status,
    ...(asked ? { needs: asked.needs, ...(asked.at ? { askedAt: asked.at } : {}) } : {}),
    ...(s.roll?.state === 'waiting' ? { limit: s.roll.nextRetryAt && !s.roll.retryOnly ? { resetsAt: s.roll.nextRetryAt } : {} } : {})
  }
}

/** What was said, as one line: its marks of Markdown taken out, and no more of it than a row shows. */
export function lastLine(text: string): string | undefined {
  // The start is all a row has room for; the marks taken out are never most of it
  const line = cut(text, LINE_MAX * 20)
    .replace(/^\s*```.*$/gm, '')
    .replace(/^(?:\s*>)*\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
  if (line === '') return undefined
  return line.length <= LINE_MAX ? line : `${cut(line, LINE_MAX - 1)}…`
}
