// The computer inside the app, for whoever looks around without a PC (Mobile M5 design §2). It is the other end of a
// connection and answers as Astera does, so nothing past the connection knows of it. What a person does to it is held in memory,
// and it is as it was at the start when the app begins anew.
import type { Platform, Wire } from '../../../../packages/mobile-client/src'
import { PHONE_ACTIONS, type PhoneGrant } from '../../../../src/core/remote/phoneGrant'
import type { Language } from '../words'
import { COVER, INTRO, type Made } from './film'
import { SAYS } from './says'
import { modelsOf, talksAt, type Said, type Talk, type Turn } from './talks'
import { isPassed, jobsAt, passes, PROJECTS, type Agent, type File, type Happened, type Job, type Next, type Say, type Task } from './work'

export const EXAMPLE = 'example'

const REPLY_MS = 1_500
const ALLOWED_MS = 3_000
const CHECKS_MS = 4_000
const WORK_MS = 6_000
/** As the Gateway has it: a phone takes a connection that is silent for longer for one that is gone. */
const PING_MS = 15_000

type Args = Record<string, unknown>
interface Reply {
  status: number
  body: unknown
}
export type Answer = (pc: Pc, args: Args) => Reply | Promise<Reply>
interface Ids {
  jobId?: string
  runId?: string
  taskId?: string
  sessionId?: string
}
interface Pc extends Pick<Platform, 'after' | 'now'> {
  boot: string
  jobs: Job[]
  talks: Talk[]
  say: Say
  events: Array<{ id: string; type: string } & Ids>
  /** Those that wait for the next event. */
  waiting: Set<() => void>
  /** What a change was answered with, by the id it was sent under. */
  receipts: Map<string, Reply>
  /** The last number an id had. It begins at the time: a phone keeps which it has read from one start to the next. */
  made: number
}

const GRANT: PhoneGrant = { actions: [...PHONE_ACTIONS], projects: PROJECTS.map((p) => p.id), namesOnly: false }
const ACCOUNTS = [
  { id: 'a_claude', name: 'account.claude', provider: 'claude', session: 38, weekly: 21 },
  { id: 'a_codex', name: 'account.codex', provider: 'codex', session: 12, weekly: 64 }
] as const

const ok = (body: unknown = {}): Reply => ({ status: 200, body })
const no = (status: number, body: object = {}): Reply => ({ status, body: { error: 'not in the example', ...body } })
const iso = (at: number): string => new Date(at).toISOString()
const id = (pc: Pc, of: string): string => `${of}_${++pc.made}`

function emit(pc: Pc, type: string, ids: Ids): void {
  pc.events.push({ id: id(pc, 'e'), type, ...ids })
  for (const go of [...pc.waiting]) go()
}

/** What comes of it by itself. While its Job is paused that waits. */
function follow(pc: Pc, of: { next?: Next; paused?: number }, ms: number, then: () => void): void {
  of.next?.stop()
  of.next = { ms, then, stop: () => {} }
  start(pc, of)
}
function start(pc: Pc, of: { next?: Next; paused?: number }): void {
  const { next } = of
  if (!next || of.paused !== undefined) return
  next.stop = pc.after(next.ms, () => {
    of.next = undefined
    next.then()
  })
}

const isDone = (t: Task): boolean => t.status === 'completed' || t.status === 'failed'
const isOver = (j: Job): boolean => j.tasks.every(isDone)
const outcomeOf = (j: Job): string => (isOver(j) ? (j.tasks.some((t) => t.status === 'failed') ? 'failed' : 'completed') : j.paused !== undefined ? 'paused' : 'running')
const jobOf = (pc: Pc, talk: Talk): Job | undefined => pc.jobs.find((j) => j.tasks.some((t) => t.session === talk.id))
const cardOf = (pc: Pc, talk: Talk | undefined): Talk['card'] => (talk && !talk.ended && jobOf(pc, talk)?.paused === undefined ? talk.card : undefined)
const talkOf = (pc: Pc, of: unknown): Talk | undefined => pc.talks.find((t) => t.id === of)
const taskOf = (pc: Pc, of: unknown): { job: Job; task: Task } | undefined => {
  for (const job of pc.jobs) for (const task of job.tasks) if (task.id === of) return { job, task }
  return undefined
}
const didOf = (pc: Pc, what: Happened['what']): Happened => ({ id: id(pc, 'ev'), at: pc.now(), what, stands: 'open' })
const wordsOf = (pc: Pc, said: Said): string => (typeof said === 'string' ? pc.say(said) : said.own)

function tell(pc: Pc, talk: Talk, role: Turn['role'], ...parts: Turn['parts']): void {
  talk.turns.push({ id: id(pc, talk.id), role, at: pc.now(), parts })
}
/** Its agent is stopped, and what it ran with it. */
function halt(talk: Talk): void {
  talk.state = 'waiting'
  for (const p of talk.turns.flatMap((t) => t.parts)) {
    if (!('tool' in p) || p.ok !== null) continue
    p.ok = false
    talk.cut = p.target
  }
}
function finish(pc: Pc, job: Job, task: Task, over: Partial<Task>): void {
  Object.assign(task, { status: 'completed', to: pc.now(), recheck: undefined, checks: task.checks?.map(passes), ...over })
  job.to = pc.now()
  job.did = didOf(pc, 'done')
  emit(pc, 'run.completed', { jobId: job.id, runId: job.run, taskId: task.id })
}
/** It answers what it was sent, whatever its Job has it at: `state` is of that alone. */
function reply(pc: Pc, talk: Talk): void {
  follow(pc, talk, REPLY_MS, () => {
    tell(pc, talk, 'assistant', { say: 'reply' })
    if (!jobOf(pc, talk)) talk.did = didOf(pc, 'replied')
    emit(pc, 'session.turn_ended', { sessionId: talk.id })
  })
  emit(pc, 'session.changed', { sessionId: talk.id })
}
const isAtWork = (talk: Talk): boolean => talk.state === 'working' || talk.next !== undefined
function calm(talk: Talk): void {
  talk.next?.stop()
  talk.next = undefined
}

const waitsOf = (pc: Pc, job: Job, task?: Task): object => {
  const q = job.question
  if (q && q.answer === undefined && (!task || task.id === q.task)) return { needs: 'answer', asks: { question: q.id }, ask: pc.say(q.text), askedAt: iso(q.at), choices: q.options.length }
  for (const t of task ? [task] : job.tasks) {
    const card = cardOf(pc, talkOf(pc, t.session))
    if (card) return { needs: 'permission', asks: { session: t.session }, ask: card.command, askedAt: iso(card.at) }
  }
  return {}
}
const checksOf = (tasks: Task[]): object => {
  const all = tasks.flatMap((t) => (isDone(t) ? (t.checks ?? []) : []))
  return all.length > 0 ? { checks: { passed: all.filter(isPassed).length, total: all.length } } : {}
}
const timesOf = ({ from, to }: { from?: number; to?: number }): object => ({ ...(from === undefined ? {} : { startedAt: iso(from) }), ...(to === undefined ? {} : { endedAt: iso(to) }) })

const jobRow = (pc: Pc, j: Job): object => {
  const at = j.tasks.find((t) => t.status === 'dispatched')
  return {
    id: j.id,
    objective: [pc.say(j.title), ...(j.about ? [pc.say(j.about)] : [])].join('\n'),
    projectId: j.project,
    createdAt: iso(j.from),
    outcome: outcomeOf(j),
    progress: { done: j.tasks.filter(isDone).length, total: j.tasks.length },
    questionsOpen: j.question && j.question.answer === undefined ? 1 : 0,
    runId: j.run,
    agent: (at ?? j.tasks[0]).agent,
    ...(at ? { now: pc.say(at.title) } : {}),
    ...(j.paused === undefined ? {} : { pausedAt: iso(j.paused) }),
    ...waitsOf(pc, j),
    ...(isOver(j) ? checksOf(j.tasks) : {}),
    ...timesOf(j)
  }
}
const taskRow = (pc: Pc, j: Job, t: Task): object => {
  const talk = talkOf(pc, t.session)
  return {
    id: t.id,
    title: pc.say(t.title),
    status: t.status,
    working: t.status === 'dispatched' && j.paused === undefined && (!talk || isAtWork(talk)),
    ...(t.agent ? { agent: t.agent } : {}),
    ...(talk ? { sessionId: talk.id } : {}),
    ...(t.revision > 1 ? { attempts: t.revision } : {}),
    ...waitsOf(pc, j, t),
    ...checksOf([t]),
    ...timesOf(t)
  }
}
const sessionRow = (pc: Pc, t: Talk): object => {
  const card = cardOf(pc, t)
  const last = t.turns.flatMap((x) => x.parts.flatMap((p) => ('say' in p ? [wordsOf(pc, p.say)] : []))).at(-1)
  return {
    id: t.id, kind: 'chat', title: wordsOf(pc, t.title), projectId: t.project, provider: t.agent, alive: !t.ended, state: t.ended ? 'unknown' : isAtWork(t) ? 'working' : 'waiting',
    ...(card ? { needs: 'permission', askedAt: iso(card.at) } : {}),
    ...(last === undefined ? {} : { last: last.split('\n')[0].replace(/[`*]/g, '') }),
    lastAt: iso(t.turns.at(-1)!.at)
  }
}
const fileRow = (pc: Pc, f: File, i: number): object => {
  const count = (c: string): number => f.patch(pc.say).split('\n').filter((l) => l[0] === c && !l.startsWith(c.repeat(3))).length
  return { id: `f${i}`, path: f.path, status: f.status, additions: count('+'), deletions: count('-'), binary: false }
}
const modelsBody = (agent: Agent, model: string, effort: string | null): object => ({ model, effort, models: modelsOf(agent) })
const usual = (agent: Agent): { id: string; efforts?: string[] } => modelsOf(agent)[0]

const OUTPUTS: ReadonlyArray<{ rel: string; kind: 'image' | 'video'; made: Made; facts: object }> = [
  { rel: 'out/intro.mp4', kind: 'video', made: INTRO, facts: { durationMs: 5_000, width: 640, height: 360, fps: 30, videoCodec: 'h264' } },
  { rel: 'out/cover.jpg', kind: 'image', made: COVER, facts: { width: 1280, height: 720 } }
]

/** Why it cannot be sent back, or checked again; null where it can. */
const notNow = (job: Job, task: Task): string | null => (job.next ? 'busy' : isDone(task) ? null : 'not-over')

function sendable(pc: Pc, talk: Talk | undefined): Reply | null {
  if (!talk) return no(404)
  const reason = talk.ended ? 'unknown' : cardOf(pc, talk) ? 'prompt' : null
  return reason && no(409, { code: 'SESSION_NOT_WAITING', reason })
}

export const ANSWERS: Readonly<Record<string, Answer>> = {
  'projects-list': () => ok(PROJECTS),
  'jobs-list': (pc) => ok(pc.jobs.map((j) => jobRow(pc, j))),
  'jobs-get': (pc, a) => {
    const j = pc.jobs.find((x) => x.id === a.id)
    return j ? ok({ ...jobRow(pc, j), tasks: j.tasks.map((t) => taskRow(pc, j, t)) }) : no(404)
  },
  'questions-list': (pc) =>
    ok(pc.jobs.flatMap(({ run, question: q }) => (q && q.answer === undefined ? [{ id: q.id, runId: run, taskId: q.task, question: pc.say(q.text), options: q.options.map(pc.say), createdAt: iso(q.at) }] : []))),
  'sessions-list': (pc) => ok(pc.talks.map((t) => sessionRow(pc, t))),
  'activity-list': (pc) => {
    const rows = [...pc.jobs.map((j) => ({ did: j.did, of: { job: jobRow(pc, j) } })), ...pc.talks.map((t) => ({ did: t.did, of: { session: sessionRow(pc, t) } }))]
    return ok({ rows: rows.flatMap(({ did, of }) => (did ? [{ did, of }] : [])).sort((a, b) => b.did.at - a.did.at).map(({ did, of }) => ({ ...did, at: iso(did.at), ...of })) })
  },
  'runtime-overview': () => ok({ cpu: { percent: 23 }, memory: { total: 32, available: 19 }, disk: { total: 1000, free: 540 } }),
  'accounts-usage': (pc) => ok({ accounts: ACCOUNTS.map((a) => ({ id: a.id, name: pc.say(a.name), provider: a.provider, session: { usedPercent: a.session }, weekly: { usedPercent: a.weekly }, readAt: iso(pc.now()) })) }),
  'accounts-models': (_, a) => {
    const account = ACCOUNTS.find((x) => x.id === a.account)
    return account ? ok(modelsBody(account.provider, usual(account.provider).id, null)) : no(404)
  },
  'agents-list': () => ok([]),
  'events-poll': (pc, a) => {
    const from = a.tail === true ? pc.events.length : Number(a.after)
    if (!Number.isInteger(from) || from < 0 || from > pc.events.length) return no(400)
    const types = typeof a.types === 'string' ? a.types.split(',') : null
    const page = (): Reply & { any: boolean } => {
      const events = pc.events.slice(from).filter((e) => !types || types.includes(e.type))
      return { ...ok({ events, cursor: String(pc.events.length), gap: false }), any: events.length > 0 }
    }
    if (a.tail === true || page().any) return page()
    return new Promise((give) => {
      const end = (): void => {
        stop()
        pc.waiting.delete(look)
        give(page())
      }
      const look = (): void => void (page().any && end())
      const stop = pc.after(typeof a.waitMs === 'number' ? a.waitMs : 0, end)
      pc.waiting.add(look)
    })
  },
  'requests-show': (pc, a) => {
    const response = pc.receipts.get(String(a.id))
    return ok(response ? { state: 'completed', response } : { state: 'absent' })
  },
  'phones-leave': () => ok(),

  'tasks-result': (pc, a) => {
    const at = taskOf(pc, a.id)
    if (!at) return no(404)
    const { job, task } = at
    const over = isDone(task)
    const why = notNow(job, task)
    return ok({
      runId: job.run,
      project: job.project,
      revision: task.revision,
      task: {
        title: pc.say(task.title), status: task.status, agent: task.agent, ...timesOf(task),
        ...(task.recheck === undefined ? {} : { recheck: { at: iso(task.recheck) } }),
        ...(over && task.reviewer ? { reviewedBy: { agent: task.reviewer } } : {}),
        checks: (over ? (task.checks ?? []) : []).map((c) => ({
          configId: c.id, name: pc.say(c.name), status: isPassed(c) ? 'passed' : 'failed', exitCode: isPassed(c) ? 0 : 1, tests: c.tests,
          diagnostics: c.failures.map((f) => ({ message: pc.say(f.name), file: f.file, line: f.line, detail: f.detail })), diagnosticsTotal: c.failures.length, outputTailLength: c.output?.length ?? 0
        })),
        reviewIssues: []
      },
      observed: { changedSinceChecks: false, review: over && task.reviewer ? { verdict: 'approved', blocking: 0 } : null },
      report: over && task.report ? { text: pc.say(task.report) } : null,
      next: { ask: why ?? true, recheck: why ?? (task.checks ? true : 'no-checks') }
    })
  },
  'tasks-check-output': (pc, a) => {
    const output = taskOf(pc, a.id)?.task.checks?.find((c) => c.id === a.check)?.output
    return output === undefined ? no(404) : ok({ text: output })
  },
  'runs-changed-files': (pc, a) => {
    const at = taskOf(pc, a.taskId)
    if (!at) return no(404)
    const files = (at.task.files ?? []).map((f, i) => fileRow(pc, f, i))
    return ok({ git: { files, total: files.length } })
  },
  'runs-diff': (pc, a) => {
    const files = taskOf(pc, a.taskId)?.task.files ?? []
    const i = files.findIndex((_, k) => `f${k}` === a.file)
    return i < 0 ? no(404) : ok({ file: fileRow(pc, files[i], i), diff: files[i].patch(pc.say), truncated: false })
  },
  'tasks-media': (pc, a) => {
    const task = taskOf(pc, a.id)?.task
    if (!task) return no(404)
    const files = task.made && task.to !== undefined ? OUTPUTS.map(({ rel, kind, made, facts }) => ({ rel, kind, size: made.size, mtimeMs: task.to, facts })) : []
    return ok({ files, total: files.length })
  },
  // Both are smaller than one piece, so the first is all of it
  'tasks-media-chunk': (pc, a) => {
    const task = taskOf(pc, a.id)?.task
    const file = task?.made && OUTPUTS.find((f) => f.rel === a.file)
    if (!task || !file || a.offset !== 0) return no(404)
    return ok({ identity: file.rel, size: file.made.size, mtimeMs: task.to, changing: false, offset: 0, base64: file.made.base64, sha256: file.made.sha256 })
  },
  'sessions-facts': (pc, a) => {
    const talk = talkOf(pc, a.id)
    if (!talk) return no(404)
    const card = cardOf(pc, talk)
    return ok({
      alive: !talk.ended, status: isAtWork(talk) ? 'working' : card ? 'waiting' : 'idle', prompt: card ? 'permission' : null, model: talk.model, proc: '1',
      requests: card ? [{ id: card.id, kind: 'approval', about: { tool: card.tool, lines: [card.command, pc.say(card.why)] }, decisions: ['accept', 'acceptForSession', 'decline'] }] : []
    })
  },
  'sessions-conversation': (pc, a) => {
    const talk = talkOf(pc, a.id)
    if (!talk) return no(404)
    const turns = talk.turns.map((t) => ({
      id: t.id, role: t.role, timestamp: iso(t.at),
      parts: t.parts.map((p, i) => ('say' in p ? { kind: 'text', text: wordsOf(pc, p.say) } : { kind: 'tool', id: `${t.id}_${i}`, name: p.tool, target: p.target, outcome: p.ok === null ? null : { ok: p.ok, detail: '' }, ...(p.files ? { files: p.files } : {}) }))
    }))
    return ok({ turns, from: 0, more: false, available: true })
  },
  'sessions-models': (pc, a) => {
    const talk = talkOf(pc, a.id)
    return talk ? ok(modelsBody(talk.agent, talk.model, talk.effort)) : no(404)
  },

  'sessions-send': (pc, a) => {
    const talk = talkOf(pc, a.id)
    const refused = sendable(pc, talk)
    if (refused || !talk) return refused ?? no(404)
    tell(pc, talk, 'user', { say: { own: String(a.text) } })
    reply(pc, talk)
    return ok()
  },
  'sessions-model': (pc, a) => {
    const talk = talkOf(pc, a.id)
    const model = talk && modelsOf(talk.agent).find((m) => m.id === (a.model ?? talk.model))
    if (!talk || !model) return no(404)
    const efforts: readonly string[] = 'efforts' in model && model.efforts ? model.efforts : []
    talk.model = model.id
    talk.effort = [a.effort, talk.effort].find((e): e is string => typeof e === 'string' && efforts.includes(e)) ?? null
    emit(pc, 'session.changed', { sessionId: talk.id })
    return ok(modelsBody(talk.agent, talk.model, talk.effort))
  },
  'tasks-revise': (pc, a) => {
    const at = taskOf(pc, a.task)
    if (!at) return no(404)
    const { job, task } = at
    const reason = notNow(job, task)
    if (reason) return no(409, { reason })
    Object.assign(task, { status: 'dispatched', revision: task.revision + 1, from: pc.now(), to: undefined })
    job.to = job.did = undefined
    follow(pc, job, WORK_MS, () => finish(pc, job, task, task.report === 'failed.report' ? { report: 'failed.fixed' } : {}))
    emit(pc, 'run.resumed', { jobId: job.id, runId: job.run, taskId: task.id })
    return ok({ revision: task.revision })
  },
  'tasks-recheck': (pc, a) => {
    const at = taskOf(pc, a.task)
    if (!at) return no(404)
    const { job, task } = at
    const reason = notNow(job, task) ?? (task.checks ? null : 'no-checks')
    if (reason) return no(409, { reason })
    task.recheck = pc.now()
    follow(pc, job, CHECKS_MS, () => finish(pc, job, task, task.report === 'failed.report' ? { report: 'failed.fixed' } : {}))
    emit(pc, 'task.changed', { jobId: job.id, runId: job.run, taskId: task.id })
    return ok()
  },
  'sessions-answer': (pc, a) => {
    const talk = talkOf(pc, a.id)
    const card = cardOf(pc, talk)
    const job = talk && jobOf(pc, talk)
    if (!talk || !job) return no(404)
    if (!card || card.id !== a.request) return no(409, { reason: 'not-open' })
    const allowed = (a.answer as { decision?: unknown } | undefined)?.decision !== 'decline'
    talk.card = undefined
    talk.state = 'working'
    tell(pc, talk, 'assistant', { tool: card.tool, target: card.command, ok: allowed ? null : false })
    if (job.did) job.did.stands = 'answered'
    follow(pc, job, ALLOWED_MS, () => {
      for (const p of talk.turns.flatMap((t) => t.parts)) if ('tool' in p && p.ok === null) p.ok = true
      const report = allowed ? 'logs.done' : 'logs.declined'
      tell(pc, talk, 'assistant', { say: report })
      talk.state = 'waiting'
      emit(pc, 'session.turn_ended', { sessionId: talk.id })
      finish(pc, job, job.tasks[0], { report })
    })
    emit(pc, 'session.changed', { sessionId: talk.id, jobId: job.id })
    return ok()
  },
  'questions-answer': (pc, a) => {
    const job = pc.jobs.find((j) => j.question?.id === a.id)
    const q = job?.question
    if (!job || !q) return no(404)
    if (q.answer === undefined) {
      const task = job.tasks.find((t) => t.id === q.task)!
      q.answer = String(a.answer)
      task.status = 'dispatched'
      if (job.did) job.did.stands = 'answered'
      follow(pc, job, WORK_MS, () => finish(pc, job, task, {}))
      emit(pc, 'question.answered', { jobId: job.id, runId: job.run, taskId: task.id })
    }
    return ok({ id: q.id, resolution: q.answer })
  },
  'runs-stop': (pc, a) => {
    const job = pc.jobs.find((j) => j.run === a.id)
    if (!job) return no(404)
    if (outcomeOf(job) !== 'running') return no(409)
    for (const talk of pc.talks.filter((t) => jobOf(pc, t) === job)) {
      // What it asked goes with whoever asked it, and is asked again once it goes on
      if (cardOf(pc, talk) && job.did) job.did.stands = 'over'
      calm(talk)
      halt(talk)
      emit(pc, 'session.changed', { sessionId: talk.id })
    }
    job.next?.stop()
    job.paused = pc.now()
    emit(pc, 'run.paused', { jobId: job.id, runId: job.run })
    return ok()
  },
  'runs-resume': (pc, a) => {
    const job = pc.jobs.find((j) => j.run === a.id)
    if (!job) return no(404)
    if (job.paused === undefined) return no(409)
    job.paused = undefined
    for (const talk of pc.talks.filter((t) => jobOf(pc, t) === job)) {
      calm(talk)
      talk.ended = undefined
      if (talk.card) {
        talk.card.at = pc.now()
        job.did = didOf(pc, 'asks')
      } else {
        talk.state = 'working'
        if (talk.cut !== undefined) tell(pc, talk, 'assistant', { tool: 'Bash', target: talk.cut, ok: null })
        talk.cut = undefined
      }
      emit(pc, 'session.changed', { sessionId: talk.id })
    }
    start(pc, job)
    emit(pc, 'run.resumed', { jobId: job.id, runId: job.run })
    return ok()
  },
  'sessions-cancel': (pc, a) => {
    const talk = talkOf(pc, a.id)
    if (!talk) return no(404)
    calm(talk)
    halt(talk)
    jobOf(pc, talk)?.next?.stop()
    emit(pc, 'session.changed', { sessionId: talk.id })
    return ok()
  },
  'sessions-stop': (pc, a) => {
    const talk = talkOf(pc, a.id)
    if (!talk) return no(404)
    const job = jobOf(pc, talk)
    if (cardOf(pc, talk) && job?.did) job.did.stands = 'over'
    calm(talk)
    halt(talk)
    job?.next?.stop()
    talk.ended = true
    emit(pc, 'session.changed', { sessionId: talk.id })
    return ok()
  },
  'sessions-create': (pc, a) => {
    const account = ACCOUNTS.find((x) => x.id === a.account)
    const project = PROJECTS.find((p) => p.id === a.project)
    if (!account || !project) return no(404)
    const agent = account.provider
    const model = modelsOf(agent).find((m) => m.id === a.model) ?? usual(agent)
    const prompt = String(a.prompt)
    const talk: Talk = { id: id(pc, 's'), title: { own: prompt.split('\n')[0].slice(0, 60) }, project: project.id, agent, model: model.id, effort: null, state: 'waiting', turns: [] }
    tell(pc, talk, 'user', { say: { own: prompt } })
    pc.talks.unshift(talk)
    reply(pc, talk)
    return ok({ id: talk.id })
  }
}

/** Those the app has no use for here: nothing in the example leads to one. */
export const UNANSWERED: readonly string[] = [
  'jobs-view', 'jobs-run', 'runs-list', 'runs-get', 'runs-timeline', 'runs-completion', 'runs-checks', 'runs-report', 'tasks-list', 'tasks-get', 'questions-get',
  'sessions-media', 'sessions-media-chunk', 'files-image', 'files-chunk', 'media-probe'
]

export interface Example {
  connect(): Wire
  /** It may speak another language from now on: then whoever is connected signs in again, and reads all of it anew. */
  tell(): void
}

export function createExample(o: { language(): Language } & Pick<Platform, 'after' | 'now'>): Example {
  let pc: Pc | null = null
  const wires = new Set<(f: object) => void>()
  let spoken: Language | null = null
  const say: Say = (key) => SAYS[o.language()][key]
  const make = (): Pc => {
    const now = o.now()
    return { after: o.after, now: o.now, boot: `boot_${now}`, jobs: jobsAt(now), talks: talksAt(now), say, events: [], waiting: new Set(), receipts: new Map(), made: now }
  }

  const answer = async (at: Pc, f: Record<string, unknown>): Promise<Reply> => {
    const request = typeof f.request === 'string' ? f.request : null
    const before = request === null ? undefined : at.receipts.get(request)
    if (before) return before
    const cmd = String(f.cmd)
    const r = await (Object.hasOwn(ANSWERS, cmd) ? ANSWERS[cmd](at, (f.args ?? {}) as Args) : no(501))
    if (request !== null) at.receipts.set(request, r)
    // Nobody is paired with it any more: whoever looks again finds it as it was
    if (cmd === 'phones-leave') pc = null
    return r
  }

  return {
    connect: () => {
      const at = (pc ??= make())
      spoken = o.language()
      let line: (l: string) => void = () => {}
      let open = true
      let stopPing = (): void => {}
      const give = (f: object): void => void Promise.resolve().then(() => open && line(JSON.stringify(f)))
      const ping = (): void => {
        stopPing = o.after(PING_MS, () => {
          give({ t: 'ping' })
          ping()
        })
      }
      wires.add(give)
      ping()
      return {
        send: (text) => {
          const f = JSON.parse(text) as Record<string, unknown>
          if (f.t === 'phone-pair') give({ t: 'phone-paired', device: EXAMPLE, runtimeId: EXAMPLE, displayName: say('pc'), grant: GRANT })
          else if (f.t === 'phone-hello') give({ t: 'phone-challenge', nonce: EXAMPLE, protocol: 1 })
          else if (f.t === 'phone-proof')
            give({ t: 'phone-ready', protocol: 1, runtimeId: EXAMPLE, displayName: say('pc'), version: '', bootId: at.boot, platform: 'win32', serverTime: iso(o.now()), device: { id: EXAMPLE, name: EXAMPLE }, grant: GRANT })
          else if (f.t === 'call') void answer(at, f).then(({ status, body }) => give({ t: 'result', id: f.id, status, body }))
        },
        onLine: (cb) => void (line = cb),
        // It never goes by itself
        onEnd: () => {},
        close: () => {
          open = false
          stopPing()
          wires.delete(give)
        }
      }
    },
    tell: () => {
      if (spoken === o.language()) return
      for (const give of wires) give({ t: 'closing', code: 'PHONE_GRANT_CHANGED' })
    }
  }
}
