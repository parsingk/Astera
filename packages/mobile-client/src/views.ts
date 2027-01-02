// The lists of one computer, and what is watched beside them (Mobile M2 design §8, §9): read again when the computer says
// something changed, and by the clock for what no event speaks of. The names and states of the lists are kept for a day, so
// that a computer that cannot be reached still shows what it had. What was said in it is never kept.
import type { Calls } from './calls'
import { count, oneOf, rows, text, textsOf } from './fields'
import { kindsOf, type Heard, type Kind } from './follow'
import type { Platform } from './platform'
import { createReader, type Reader, type View } from './reader'
import { isRecord } from './wire'

export type { View } from './reader'

export interface ProjectRow {
  id: string
  name: string
}
export type Asks = { question: string } | { session: string }
/** What a Job, or a Task of one, is at. */
interface Glance {
  /** What works on it now, or did last: `claude`, `codex`, or the name an agent was given. */
  agent?: string
  /** Which agent one of a given name is, as its mark is called. */
  mark?: string
  /** What it waits for a person for, and the words of that, where the computer has them. */
  needs?: 'permission' | 'answer' | 'input'
  /** What an answer goes to: a question by its id, or the session whose prompt waits. */
  asks?: Asks
  ask?: string
  /** Since when it waits. */
  askedAt?: string
  /** How many answers it offers. */
  choices?: number
  checks?: { passed: number; total: number }
  /** It is over, and its code is not what the checks ran on any more. */
  stale?: true
  startedAt?: string
  endedAt?: string
  /** A usage limit stops its agent, until then where that is known. */
  limit?: { resetsAt?: string }
}
/** `startedAt` and `endedAt` are its newest run's. */
export interface JobRow extends Glance {
  id: string
  /** The first line of what it is for. */
  title: string
  projectId?: string
  createdAt: string
  outcome: 'running' | 'completed' | 'failed' | 'paused' | 'pending' | 'unknown'
  done: number
  total: number
  questionsOpen: number
  scheduled: boolean
  /** The Task that is worked on. */
  now?: string
  /** Its newest run, which is what can be paused. */
  runId?: string
  pausedAt?: string
}
export const TASK_STATUSES = ['pending', 'ready', 'dispatched', 'validating', 'reviewing', 'completed', 'failed', 'blocked'] as const
export interface TaskRow extends Glance {
  id: string
  title: string
  status: (typeof TASK_STATUSES)[number] | 'unknown'
  /** `agent` works on it now. */
  working: boolean
  /** Astera added it, for GitHub: its title is nobody's. */
  added: boolean
  /** How often it was begun, where that is more than once. */
  attempts?: number
  sessionId?: string
}
export interface JobDetail extends JobRow {
  /** What it is for beyond its title. */
  about: string
  /** null where the computer does not say. */
  tasks: TaskRow[] | null
}
export interface QuestionRow {
  id: string
  runId: string
  taskId: string
  /** Empty where this phone is given names only, and in a list kept from before. */
  question: string
  options?: string[]
  kind?: string
  createdAt: string
}
export interface SessionRow {
  id: string
  kind: 'terminal' | 'chat'
  title: string | null
  projectId?: string
  provider?: string
  /** The name of the agent, where it is neither Claude nor Codex, and which it is, as its mark is called. */
  agent?: string
  mark?: string
  alive: boolean
  state: 'working' | 'waiting' | 'unknown'
  /** What it waits for the person with, where it is more than its next turn, and since when. */
  needs?: 'permission' | 'answer' | 'input'
  askedAt?: string
  /** A usage limit stops it, until then where that is known. */
  limit?: { resetsAt?: string }
  /** The last thing said in it, as one line, and when it last went on. */
  last?: string
  lastAt?: string
}

/** As the computer gives a Job's name where it gives names only: one written in a single line is no name to keep whole. */
const TITLE_MAX = 120

export const projectRows = rows<ProjectRow>((v) => (text(v.name) ? { id: v.id as string, name: v.name } : null))

const titleOf = (objective: string): string => objective.trim().split('\n')[0].trim().slice(0, TITLE_MAX)

const waitsOf = (v: Record<string, unknown>): Pick<Glance, 'needs' | 'askedAt' | 'limit'> => {
  const needs = (['permission', 'answer', 'input'] as const).find((n) => n === v.needs)
  return { ...textsOf(v, ['askedAt']), ...(needs ? { needs } : {}), ...(isRecord(v.limit) ? { limit: textsOf(v.limit, ['resetsAt']) } : {}) }
}
const asksOf = (v: unknown): Asks | undefined => {
  const { question, session } = isRecord(v) ? v : {}
  return text(question) && question !== '' ? { question } : text(session) && session !== '' ? { session } : undefined
}
const glanceOf = (v: Record<string, unknown>): Glance => {
  const { passed, total } = isRecord(v.checks) ? v.checks : {}
  const asks = asksOf(v.asks)
  return {
    ...textsOf(v, ['agent', 'mark', 'ask', 'startedAt', 'endedAt']),
    ...waitsOf(v),
    ...(asks ? { asks } : {}),
    ...(typeof v.choices === 'number' ? { choices: v.choices } : {}),
    ...(typeof passed === 'number' && typeof total === 'number' ? { checks: { passed, total } } : {}),
    ...(v.stale === true ? { stale: true as const } : {})
  }
}

export const jobRows = rows<JobRow>((v) => {
  if (!text(v.objective) || !text(v.createdAt)) return null
  const progress = isRecord(v.progress) ? v.progress : {}
  return {
    id: v.id as string,
    title: titleOf(v.objective),
    ...(text(v.projectId) ? { projectId: v.projectId } : {}),
    createdAt: v.createdAt,
    outcome: oneOf(v.outcome, ['running', 'completed', 'failed', 'paused', 'pending'], 'unknown'),
    done: count(progress.done),
    total: count(progress.total),
    questionsOpen: count(v.questionsOpen),
    scheduled: isRecord(v.schedule),
    ...textsOf(v, ['now', 'runId', 'pausedAt']),
    ...glanceOf(v)
  }
})

const taskRows = rows<TaskRow>((v) => {
  if (!text(v.title)) return null
  return {
    id: v.id as string,
    title: v.title,
    status: oneOf(v.status, TASK_STATUSES, 'unknown'),
    working: v.working === true,
    added: v.added === true,
    ...(typeof v.attempts === 'number' ? { attempts: v.attempts } : {}),
    ...textsOf(v, ['sessionId']),
    ...glanceOf(v)
  }
})

/** The answer of `jobs-get`. */
export function jobDetail(body: unknown): JobDetail | null {
  const row = jobRows([body])?.[0]
  if (!row || !isRecord(body)) return null
  const [first, ...rest] = (body.objective as string).trim().split('\n')
  return { ...row, about: (first.trim() === row.title ? rest : [first, ...rest]).join('\n').trim(), tasks: taskRows(body.tasks) }
}

export const questionRows = rows<QuestionRow>((v) => {
  if (!text(v.runId) || !text(v.taskId) || !text(v.question) || !text(v.createdAt)) return null
  return {
    id: v.id as string,
    runId: v.runId,
    taskId: v.taskId,
    question: v.question,
    // Some of the choices would be read as all of them
    ...(Array.isArray(v.options) && v.options.every(text) ? { options: v.options } : {}),
    ...(text(v.kind) ? { kind: v.kind } : {}),
    createdAt: v.createdAt
  }
})

export const sessionRows = rows<SessionRow>((v) => {
  if (v.kind !== 'terminal' && v.kind !== 'chat') return null
  return {
    id: v.id as string,
    kind: v.kind,
    title: text(v.customTitle) ? v.customTitle : text(v.title) ? v.title : null,
    ...(text(v.projectId) ? { projectId: v.projectId } : {}),
    ...(text(v.provider) ? { provider: v.provider } : {}),
    ...(isRecord(v.agent) && text(v.agent.name) ? { agent: v.agent.name, ...textsOf(v.agent, ['mark']) } : {}),
    alive: v.alive === true,
    state: oneOf(v.state, ['working', 'waiting'], 'unknown'),
    ...waitsOf(v),
    ...textsOf(v, ['last', 'lastAt'])
  }
})

/** Something that happened to a Job, or to a session that is no Job's: one row for each, its newest or what it waits with. */
export interface ActivityRow {
  id: string
  at: string
  what: 'asks' | 'done' | 'failed' | 'replied' | 'limit' | 'switched'
  stands: 'open' | 'answered' | 'over'
  job?: JobRow
  session?: SessionRow
}
const happened = rows<ActivityRow>((v) => {
  const what = (['asks', 'done', 'failed', 'replied', 'limit', 'switched'] as const).find((w) => w === v.what)
  const job = jobRows([v.job])?.[0]
  const session = sessionRows([v.session])?.[0]
  if (!what || !text(v.at) || !(job ?? session)) return null
  return { id: v.id as string, at: v.at, what, stands: oneOf(v.stands, ['open', 'answered'], 'over'), ...(job ? { job } : { session }) }
})
/** The answer of `activity-list`. */
export const activityRows = (body: unknown): ActivityRow[] | null => (isRecord(body) ? happened(body.rows) : null)

/** How much of the computer is in use, in percent; null where it was not measured. */
export interface Load {
  cpu: number | null
  memory: number | null
  disk: number | null
}
/** What an account has used up of its two windows, in percent; null where that is not known. */
export interface UsageRow {
  id: string
  /** What the person called it. */
  name: string
  provider: 'claude' | 'codex'
  session: number | null
  weekly: number | null
  readAt?: string
}
const percent = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null)
/** Of `total`, what is not `free`. */
const usedOf = (v: unknown, free: 'available' | 'free'): number | null => {
  if (!isRecord(v) || typeof v.total !== 'number' || typeof v[free] !== 'number' || v.total <= 0) return null
  return percent(100 - (v[free] / v.total) * 100)
}

/** The answer of `runtime-overview`. */
export const loadOf = (body: unknown): Load | null =>
  isRecord(body) ? { cpu: isRecord(body.cpu) ? percent(body.cpu.percent) : null, memory: usedOf(body.memory, 'available'), disk: usedOf(body.disk, 'free') } : null

const usages = rows<UsageRow>((v) => {
  if (!text(v.name) || (v.provider !== 'claude' && v.provider !== 'codex')) return null
  const used = (w: unknown): number | null => (isRecord(w) ? percent(w.usedPercent) : null)
  return { id: v.id as string, name: v.name, provider: v.provider, session: used(v.session), weekly: used(v.weekly), ...textsOf(v, ['readAt']) }
})
/** The answer of `accounts-usage`. */
export const usageRows = (body: unknown): UsageRow[] | null => (isRecord(body) ? usages(body.accounts) : null)

/** An agent the computer has besides its accounts; `state` is what the computer calls it, `ready` where it can be started. */
export interface AgentRow {
  id: string
  name: string
  mark?: string
  state: string
}
/** The answer of `agents-list`. */
export const agentRows = rows<AgentRow>((v) => (text(v.name) && text(v.state) ? { id: v.id as string, name: v.name, state: v.state, ...textsOf(v, ['mark']) } : null))

/** The model a conversation is on, and what may be picked instead: `model` is an id of the list, or the agent's own word for one
 *  that is not on it. */
export interface SessionModels {
  model: string | null
  effort: string | null
  models: { id: string; name: string; default?: true; /** How hard it can think. */ efforts?: string[] }[]
}
const models = rows<SessionModels['models'][number]>((v) => {
  if (!text(v.name)) return null
  const efforts = Array.isArray(v.efforts) ? v.efforts.filter(text) : []
  return { id: v.id as string, name: v.name, ...(v.default === true ? { default: true as const } : {}), ...(efforts.length > 0 ? { efforts } : {}) }
})
/** The answer of `sessions-models`, `accounts-models` and `sessions-model`. */
export function sessionModels(body: unknown): SessionModels | null {
  const list = isRecord(body) ? models(body.models) : null
  return list && { model: null, effort: null, ...textsOf(body as Record<string, unknown>, ['model', 'effort']), models: list }
}

/** No event says that a session began, ended or took a turn. */
const SESSIONS_MS = 10_000
/** Nor that a Job or a project was deleted. */
const EVERY_MS = 60_000
const WRITE_MS = 5_000
const KEPT_MS = 24 * 60 * 60_000
/** Of what is kept: another shape is another number, and what has an older one is not read. */
const KEPT_AS = 1

const jobKept = ({ ask: _ask, ...j }: JobRow): JobRow => j
const sessionKept = ({ last: _last, ...s }: SessionRow): SessionRow => s

export interface Watch<T> {
  /** null for a shape it does not know. */
  read(body: unknown): T | null
  hears(e: Heard): boolean
  onView(v: View<T>): void
  /** How often it is read with nothing heard, or what says so after each time; a minute where it does not say. */
  every?: number | (() => number | undefined)
}

export interface Views {
  projects(): View<ProjectRow[]>
  jobs(): View<JobRow[]>
  /** The open ones. */
  questions(): View<QuestionRow[]>
  sessions(): View<SessionRow[]>
  /** What happened, the newest first. */
  activity(): View<ActivityRow[]>
  /** Reads something else and keeps it current, until what it gives back is called. */
  watch<T>(cmd: string, args: Record<string, unknown>, o: Watch<T>): () => void
  heard(e: Heard[]): void
  /** Off the screen: only what happened is read, and by no clock. All of it again takes an `all()`. */
  rest(on: boolean): void
  /** Everything is read, as after a sign-in. */
  all(): void
  ended(): void
  load(): Promise<void>
  /** Forgets the lists and what is kept of them; what is read next is shown and kept again. */
  forget(): Promise<void>
  /** Forgets them, with the computer. */
  clear(): Promise<void>
}

export function createViews(o: { runtimeId: string; calls: Pick<Calls, 'call'>; platform: Pick<Platform, 'store' | 'after' | 'now'>; onChange(): void }): Views {
  const { platform, calls } = o
  const key = `names:${o.runtimeId}`
  let writes: Promise<unknown> = Promise.resolve()
  let stopWrite: (() => void) | null = null
  /** Nobody sees what is read. */
  let resting = false

  const list = <T>(cmd: string, args: Record<string, unknown>, read: (b: unknown) => T[] | null, ms = EVERY_MS): Reader<T[]> =>
    createReader<T[]>({
      cmd, args, read, every: () => (resting ? null : ms), calls, platform,
      onView: (v) => {
        if (v.problem === null) writeSoon()
        o.onChange()
      }
    })
  const lists = {
    projects: list('projects-list', {}, projectRows),
    jobs: list('jobs-list', {}, jobRows),
    questions: list('questions-list', { status: 'open' }, questionRows),
    sessions: list('sessions-list', {}, sessionRows, SESSIONS_MS),
    activity: list('activity-list', {}, activityRows)
  }
  const watched = new Set<{ reader: Reader<unknown>; hears(e: Heard): boolean }>()

  /** Names and states are kept, and nothing anybody asked or said. */
  const write = async (): Promise<void> => {
    const kept: Record<string, unknown> = { as: KEPT_AS }
    const keep = <T>(name: keyof typeof lists, { value, readAt }: View<T[]>, row: (v: T) => unknown): void => {
      if (value !== null) kept[name] = { at: readAt, rows: value.map(row) }
    }
    keep('projects', lists.projects.view(), (p) => p)
    keep('jobs', lists.jobs.view(), jobKept)
    keep('questions', lists.questions.view(), ({ options: _options, ...q }) => ({ ...q, question: '' }))
    keep('sessions', lists.sessions.view(), sessionKept)
    keep('activity', lists.activity.view(), ({ job, session, ...r }) => ({ ...r, ...(job ? { job: jobKept(job) } : {}), ...(session ? { session: sessionKept(session) } : {}) }))
    await platform.store.set(key, JSON.stringify(kept))
  }
  const writeSoon = (): void => {
    stopWrite ??= platform.after(WRITE_MS, () => {
      stopWrite = null
      writes = writes.then(write).catch(() => {})
    })
  }

  const forget = async (): Promise<void> => {
    stopWrite?.()
    stopWrite = null
    for (const l of Object.values(lists)) l.clear()
    o.onChange()
    await (writes = writes.catch(() => {}).then(() => platform.store.drop(key)))
  }

  return {
    projects: () => lists.projects.view(),
    jobs: () => lists.jobs.view(),
    questions: () => lists.questions.view(),
    sessions: () => lists.sessions.view(),
    activity: () => lists.activity.view(),
    watch: (cmd, args, w) => {
      const reader = createReader({ cmd, args, read: w.read, every: () => (typeof w.every === 'function' ? w.every() : w.every) ?? EVERY_MS, calls, platform, onView: w.onView })
      const one = { reader: reader as Reader<unknown>, hears: w.hears }
      watched.add(one)
      if (!resting) reader.ask()
      return () => {
        watched.delete(one)
        reader.clear()
      }
    },
    heard: (events) => {
      const kinds = new Set<Kind>(events.flatMap((e) => kindsOf(e.type)))
      if (resting) {
        // No event tells of a prompt that was answered at the computer itself: it is looked at after each wait
        const waits = events.length === 0 && lists.activity.view().value?.some((r) => r.what === 'asks' && r.stands === 'open')
        if (waits || kinds.has('activity')) lists.activity.ask()
        return
      }
      for (const k of kinds) lists[k].ask()
      for (const w of watched) if (events.some((e) => w.hears(e))) w.reader.ask()
    },
    rest: (on) => {
      resting = on
      if (!on) return
      for (const l of Object.values(lists)) l.ended()
      for (const w of watched) w.reader.ended()
      lists.activity.ask()
    },
    all: () => {
      if (resting) return lists.activity.ask()
      for (const l of Object.values(lists)) l.ask()
      for (const w of watched) w.reader.ask()
    },
    ended: () => {
      for (const l of Object.values(lists)) l.ended()
      for (const w of watched) w.reader.ended()
    },
    load: async () => {
      let kept: unknown = null
      try {
        kept = JSON.parse((await platform.store.get(key)) ?? 'null')
      } catch {
        /* what nobody can read is nothing */
      }
      if (kept === null) return
      let any = false
      for (const [name, l] of Object.entries(lists)) {
        const v = isRecord(kept) && kept.as === KEPT_AS ? kept[name] : null
        if (!isRecord(v) || typeof v.at !== 'number' || !Array.isArray(v.rows)) continue
        const age = platform.now() - v.at
        if (age < 0 || age >= KEPT_MS) continue
        ;(l as Reader<unknown[]>).keep(v.rows.filter((r) => isRecord(r) && text(r.id)), v.at)
        any = true
      }
      if (!any) await platform.store.drop(key).catch(() => {})
    },
    forget,
    clear: () => {
      for (const w of watched) w.reader.clear()
      watched.clear()
      return forget()
    }
  }
}
