// What of a paired Runtime needs a person (IDE-04), as this computer's own list has it (core/orchestration/jobNeeds.ts),
// out of what the Runtime answers its other screens: its Jobs view, one project at a time, its Runs for when each ended,
// and its sessions. Nothing new is asked of a Runtime, so one of an earlier version answers too; what it has no answer for
// stays out. A session's usage limit is among those: no Runtime says it.
import { jobName } from '../../../core/findings/make'
import { PROVIDER_META } from '../../../core/providers/meta'
import type { JobRow, JobTask, NeedItem, OrchSnapshot } from '../../../core/types'
import type { Need } from './needsYou'
import type { RemoteFacts, RemoteSessionRow } from './remoteSessions'

type Reply = { status: number; body: unknown }
export interface RemoteNeedsApi {
  projects(runtimeId: string): Promise<Array<{ id: string; name: string | null; path: string | null }> | null>
  jobs(runtimeId: string, project: string): Promise<OrchSnapshot>
  call(runtimeId: string, cmd: string, args: Record<string, unknown>): Promise<Reply>
  facts(runtimeId: string, sessionId: string): Promise<Reply>
  /** What the Jobs of no registered project are listed under. */
  unregistered: string
}

const FAILED: ReadonlySet<string> = new Set(['failed', 'timed-out', 'error'])
const timeOf = (v: unknown): number | undefined => {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(ms) ? ms : undefined
}
/** The Runtime's paths, which no path helper of this computer reads (D8.1). A drive's have no case. */
const flat = (p: string): string => {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:/i.test(s) ? s.toLowerCase() : s
}
const within = (base: string, p: string): boolean => flat(p) === flat(base) || flat(p).startsWith(`${flat(base)}/`)
const lastName = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p

/** The times a list of records says, by id. */
const timesOf = (body: unknown, field: 'endedAt' | 'createdAt' | 'updatedAt'): Map<string, number> =>
  new Map(
    (Array.isArray(body) ? (body as Array<Record<string, unknown> | null>) : []).flatMap((r) => {
      const at = timeOf(r?.[field])
      return typeof r?.id === 'string' && at !== undefined ? [[r.id, at] as const] : []
    })
  )

type Line = Pick<NeedItem, 'title' | 'project' | 'open'>
type Draft = Omit<Need, 'runtime'>
interface Jobs {
  items: Draft[]
  /** The workers these lines speak for. */
  sessions: Set<string>
  /** The newest Runs that stand still at a Task that failed (jobNeeds.ts stoppedOf), whose time the Tasks say. */
  stopped: Array<Line & { runId: string; detail: string }>
}

/** What a Task that will not move by itself stands at: one behind a failed Task is pending. */
const STILL: ReadonlySet<string> = new Set(['completed', 'failed', 'pending'])

/** The Runs a coordinator, a session outside that still lives, or a person holds: what is next there is theirs. */
const heldOf = (body: unknown[], live: ReadonlySet<unknown>): Set<string> =>
  new Set(
    (body as Array<Record<string, unknown> | null>).flatMap((r) =>
      typeof r?.id === 'string' && (r.coordinatorSessionId !== undefined || r.coordinatorStartingAt !== undefined || live.has(r.externalCoordinatorSessionId) || r.paused === true) ? [r.id] : []
    )
  )

/** One project's Jobs. A Job another computer handed over is that computer's line, its worker included. */
function jobsOf(rows: readonly JobRow[], project: NeedItem['project'], ended: ReadonlyMap<string, number>, asked: ReadonlyMap<string, number>, held: ReadonlySet<string>, into: Jobs): void {
  for (const job of rows) {
    if (job.placed) {
      for (const t of [job, ...(job.children ?? [])].flatMap((r) => r.tasks)) if (t.sessionId !== undefined) into.sessions.add(t.sessionId)
      continue
    }
    // Its Runs, the newest first. A row with none of either has not run.
    const runs = job.children?.map((r) => ({ id: r.id, row: r })) ?? (job.foldedRunId === undefined ? [] : [{ id: job.foldedRunId, row: job }])
    const line = (runId: string): Line => ({ title: jobName(job), project, open: { runId } })
    for (const { id, row } of [...runs].reverse()) openOf(id, row, line(id), asked, into)
    const newest = runs[0]
    if (!newest || newest.row.pendingStart) continue
    if (newest.row.outcome === 'running') {
      const broke = newest.row.tasks.find((t) => t.status === 'failed')
      if (broke && !job.paused && !held.has(newest.id) && newest.row.tasks.every((t) => STILL.has(t.status))) into.stopped.push({ ...line(newest.id), runId: newest.id, detail: broke.title })
      continue
    }
    into.items.push({ ...endOf(newest.id, newest.row, ended.get(newest.id)), ...line(newest.id) })
  }
}

function openOf(runId: string, row: JobRow, line: Line, asked: ReadonlyMap<string, number>, into: Jobs): void {
  const resets: Array<number | undefined> = []
  for (const t of row.tasks) {
    const ask = askOf(t, row.tasks.length > 1, asked)
    if (ask) into.items.push({ kind: 'waiting', ...ask, ...line })
    if (t.waiting?.reason === 'waiting') resets.push(timeOf(t.waiting.resetsAt))
    if (t.sessionId !== undefined && (ask || t.waiting)) into.sessions.add(t.sessionId)
  }
  const known = resets.filter((r) => r !== undefined)
  if (resets.length > 0) into.items.push({ key: `limit:${runId}`, kind: 'limit', ...line, ...(known.length > 0 ? { resetsAt: Math.min(...known) } : {}) })
}

function askOf(t: JobTask, several: boolean, asked: ReadonlyMap<string, number>): Pick<NeedItem, 'key' | 'ask' | 'detail' | 'at'> | null {
  if (t.permissionAsk) return { key: `question:${t.permissionAsk.id}`, ask: 'permission', detail: t.permissionAsk.question }
  if (t.gate) {
    const at = asked.get(t.gate.id)
    return { key: `question:${t.gate.id}`, ask: 'question', detail: t.gate.question, ...(at !== undefined ? { at } : {}) }
  }
  return t.needsPerson ? { key: `session:${t.sessionId ?? t.id}`, ask: t.needsPerson.kind, ...(several ? { detail: t.title } : {}) } : null
}

function endOf(runId: string, row: JobRow, at: number | undefined): Omit<NeedItem, keyof Line> {
  const ran = row.tasks.flatMap((t) => t.checks ?? []).filter((c) => !c.skipped)
  const failed = ran.filter((c) => FAILED.has(c.status)).map((c) => c.name)
  const broke = failed.length === 0 ? row.tasks.find((t) => t.status === 'failed')?.title : undefined
  const bad = row.outcome === 'failed'
  return {
    key: `run:${runId}`,
    kind: bad ? 'failed' : 'done',
    ...(at !== undefined ? { at } : {}),
    ...(bad && broke !== undefined ? { detail: broke } : {}),
    ...(ran.length > 0 ? { checks: { passed: ran.filter((c) => c.status === 'passed').length, total: ran.length, failed } } : {})
  }
}

/** Reads one Runtime, one call at a time; null where it did not answer all of it, as what is missing is not known to be
 *  over. */
export async function readRemoteNeeds(runtime: NonNullable<Need['runtime']>, api: RemoteNeedsApi): Promise<Need[] | null> {
  const projects = await api.projects(runtime.id)
  if (projects === null) return null
  const runs = await api.call(runtime.id, 'runs-list', {})
  if (runs.status !== 200 || !Array.isArray(runs.body)) return null
  const asked = await api.call(runtime.id, 'questions-list', { status: 'open' })
  const jobs: Jobs = { items: [], sessions: new Set(), stopped: [] }
  const listed = await api.call(runtime.id, 'sessions-list', {})
  if (listed.status !== 200 || !Array.isArray(listed.body)) return null
  const held = heldOf(runs.body, new Set((listed.body as RemoteSessionRow[]).filter((s) => s.alive).map((s) => s.id)))
  const [endedAt, askedAt] = [timesOf(runs.body, 'endedAt'), timesOf(asked.body, 'createdAt')]
  for (const p of runs.body.length > 0 ? projects : []) {
    const snapshot = await api.jobs(runtime.id, p.id)
    if (snapshot.runtime?.offline) return null
    jobsOf(snapshot.runs, { path: p.id, name: p.name ?? (p.path === null ? api.unregistered : lastName(p.path)) }, endedAt, askedAt, held, jobs)
  }
  for (const { runId, ...line } of jobs.stopped) {
    const tasks = await api.call(runtime.id, 'tasks-list', { run: runId })
    if (tasks.status !== 200 || !Array.isArray(tasks.body)) return null
    const at = Math.max(...timesOf(tasks.body.filter((t) => t?.status === 'failed'), 'updatedAt').values())
    jobs.items.push({ key: `run:${runId}`, kind: 'failed', ...line, ...(Number.isFinite(at) ? { at } : {}) })
  }
  const items = [...jobs.items]
  for (const s of listed.body as Array<RemoteSessionRow & { agent?: { name?: string } }>) {
    // The list reads no chat's protocol and says `unknown` of each (host/sessions.ts): its facts say what it asks
    const mayAsk = s.state === 'waiting' || (s.kind === 'chat' && s.lifecycle === undefined && s.state === 'unknown')
    if (!s.alive || !mayAsk || s.cwd === null || jobs.sessions.has(s.id)) continue
    const ask = await askOfSession(runtime.id, s, api)
    if (ask === null) continue
    const home = projects.filter((p) => p.path !== null && within(p.path, s.cwd!)).sort((a, b) => b.path!.length - a.path!.length)[0]
    const agent = s.provider ? { id: s.provider, name: PROVIDER_META[s.provider].displayName } : s.agent?.name ? { name: s.agent.name } : undefined
    items.push({
      key: `session:${s.id}`,
      kind: 'waiting',
      title: s.title || lastName(s.cwd),
      project: home ? { path: home.id, name: home.name ?? lastName(home.path!) } : { path: s.cwd, name: lastName(s.cwd) },
      open: { sessionId: s.id },
      ...(agent ? { agent } : {}),
      ask
    })
  }
  return items.map((n) => ({ ...n, key: `${runtime.id}|${n.key}`, runtime }))
}

/** What a session asks: null for one whose turn ended, which waits for its next message, and for one at work. */
async function askOfSession(runtimeId: string, s: RemoteSessionRow, api: RemoteNeedsApi): Promise<'permission' | 'question' | null> {
  if (s.lifecycle !== undefined) return s.lifecycle === 'awaitingApproval' ? 'permission' : null
  const r = await api.facts(runtimeId, s.id)
  const prompt = r.status === 200 ? (r.body as RemoteFacts | null)?.prompt : undefined
  return prompt === 'permission' || prompt === 'question' ? prompt : null
}
