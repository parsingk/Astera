// A paired phone's reads (Mobile M1 design §8), all of them here and none through the commands' own way in orch.ts: each is
// answered from the phone's world (core/host/phoneScope.ts), so what it may not see is not there to be answered. A command
// whose answer comes from elsewhere than the state (a session's file, a figure of the computer) is asked only once its target
// is found in that world, and what it says is chosen field by field. `phoneGate.ts` has judged the command and its arguments.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ControllerPrincipal } from '../core/host/orchProtocol'
import { ACTIVITY_LIMIT, ACTIVITY_LIMIT_MAX, ACTIVITY_TYPES, activityRows, type ActivityJob, type ActivitySession } from '../core/host/phoneActivity'
import { PHONE_COMMANDS } from '../core/host/phoneGate'
import { jobGlance, resultGlance, sessionGlance, taskGlances, type GlanceFrom, type TurnSaid } from '../core/host/phoneGlance'
import { phoneHears, phoneReadDeps, phoneSessionRow, phoneTargetIn, phoneWorld } from '../core/host/phoneScope'
import { isFolder } from '../core/files/isFolder'
import { mediaKindOf } from '../core/files/media'
import { notFound, readablePath } from '../core/files/remoteFiles'
import type { NamedFiles } from '../core/files/resultFiles'
import { isPathWithin } from '../core/files/tree'
import { attemptsOf, resultStatusOf } from '../core/orchestration/collabResult'
import { handleCommand, pieceOf, sessionAliveOf, type HostSession, type OrchServerDeps } from '../core/orchestration/command'
import { findProjectByKey, jobInProject } from '../core/orchestration/projects'
import { sessionProjectId } from '../core/orchestration/sessionProject'
import { askedFor } from '../core/orchestration/exec/permissionText'
import { permissionQuestions, type OrchState } from '../core/orchestration/state'
import { taskNext } from '../core/orchestration/taskNext'
import type { CheckResult, Dispatch } from '../core/orchestration/types'
import type { RuntimeOverview } from '../core/remote/overview'
import type { PhoneGrant } from '../core/remote/phoneGrant'
import { sanitizeForController } from '../core/remote/sanitize'
import type { JobRow, JobTask, OrchSnapshot, RollStateEvent, WorktreeInfo } from '../core/types'
import { terminalPresetOf } from '../core/agents/catalog'
import type { AgentRow } from '../core/agents/view'
import type { AccountModels } from './accountModels'
import type { AccountsUsage } from './accountsUsage'
import { EVENT_RETAIN_EVENTS, type HostEventLog } from './eventLog'
import { pollEvents } from './eventsPoll'
import type { SinceChecks } from './sinceChecks'

/** A phone off the screen is woken by each answer, so it may wait longer than a computer does. */
const PHONE_WAIT_MAX_MS = 240_000

type Reply = { status: number; body: unknown }
type Args = Record<string, unknown>
/** A principal whose grant is there: what orch.ts hands over. */
export type PhonePrincipal = ControllerPrincipal & { phone: PhoneGrant }

export interface PhoneReadsHost {
  state(): OrchState
  deps(): OrchServerDeps
  worktrees(): WorktreeInfo[]
  session(id: string): Promise<HostSession | null>
  /** `jobs-view` and `runs-timeline` over the state given, with this Host's facts (orch.ts jobsRead), and the journal's own
   *  rows, which are texts, only when asked. */
  jobs(cmd: 'jobs-view' | 'runs-timeline', args: Args, state: () => OrchState, journal: boolean): Promise<Reply>
  /** `sessions-facts` and `sessions-conversation` (remoteSessions.ts), for a session the caller may see. */
  sessions(cmd: string, args: Args, principal: PhonePrincipal): Promise<Reply>
  /** The last thing said in a session, as one line, and when (remoteSessions.ts). */
  glance(s: HostSession): Promise<{ last?: string; lastAt?: string }>
  /** Whether it works and what it waits for, and where its account stands (remoteSessions.ts, rolling.ts). */
  turn(s: HostSession): Promise<TurnSaid>
  rollOf(s: HostSession): RollStateEvent | null
  sinceChecks: SinceChecks
  /** The files a conversation names. */
  files: NamedFiles
  /** `media-probe` over the state given (runs/serverCommands.ts). */
  media(args: Args, state: OrchState, principal: PhonePrincipal): Promise<Reply>
  overview(principal: PhonePrincipal): Promise<RuntimeOverview> | null
  events: Pick<HostEventLog, 'read' | 'tail' | 'next'> | null
  accountsUsage: AccountsUsage | null
  accountModels: Pick<AccountModels, 'read'> | null
  version: string
}

/** Reads of the whole record: the state sent anywhere else leaves out a check's output, a Run's report, and the key by which
 *  another computer is asked for the files of the work it was given. */
const WHOLE: ReadonlySet<string> = new Set(['tasks-check-output', 'runs-report', 'tasks-media', 'tasks-media-chunk'])
/** The longest name of a file that is looked for. */
const NAME_MAX = 4096
const FILES: ReadonlySet<string> = new Set(['files-image', 'files-chunk', 'media-probe'])
/** The changes that answer with a whole record, and the read of it. A question's is answered by phones that read texts only. */
const RECORD_READS: Readonly<Record<string, string>> = { 'runs-resume': 'runs-get', 'jobs-run': 'runs-get' }

/** What an agent working on a Task asks for a permission is a message there, and one more question to a phone. */
const withPermissions = (s: OrchState): OrchState => ({ ...s, gates: [...s.gates, ...permissionQuestions(s).flatMap((q) => (q.open ? [{ ...q.question, question: askedFor(q.question.question) }] : []))] })

const coded = (status: number, code: string, error: string): Reply => ({ status, body: { error, code } })
const chosen = (from: unknown, keys: readonly string[]): Args => {
  const r = from as Args
  return Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))
}

/** A check with what its tests said and only the length of its output, which `tasks-check-output` reads. */
const withoutOutput = ({ outputTail, ...c }: CheckResult): object => (outputTail === undefined ? c : { ...c, outputTailLength: outputTail.length })

export interface PhoneReads {
  answer(cmd: string, args: Args, principal: PhonePrincipal): Promise<Reply>
  /** Whether what a command names is in a project this phone may see. */
  reaches(cmd: string, args: Args, grant: PhoneGrant): Promise<boolean>
  /** What a change is answered with: the command's own answer is the whole record, so the phone's read of it goes instead. */
  told<R extends Reply>(cmd: string, r: R, principal: PhonePrincipal): Promise<R>
}

/** What a target the phone may not see answers, and one that is not there. */
export const phoneNotFound = (args: Args): Reply => coded(404, 'NOT_FOUND', `there is no ${JSON.stringify(args.id ?? args.task ?? args.project ?? null)} this phone may see`)

/** `sessions-create` as the command layer takes it, for a project found in the phone's world. An account's session is a chat:
 *  its permission prompts are cards a phone can answer, where a terminal draws them on a screen it does not see. */
export function phoneSessionArgs(args: Args, state: OrchState): Args {
  const { project, ...rest } = args
  return { ...rest, kind: 'chat', cwd: state.projects.find((p) => p.id === project)?.path }
}

export function createPhoneReads(h: PhoneReadsHost): PhoneReads {
  const projectOf = async (id: string): Promise<string | undefined> => {
    const session = await h.session(id)
    return session ? sessionProjectId(h.state(), session, h.worktrees()) : undefined
  }

  const reaches = async (cmd: string, args: Args, grant: PhoneGrant): Promise<boolean> => {
    const { target } = PHONE_COMMANDS[cmd]
    return target === undefined || phoneTargetIn(target, args, phoneWorld(h.state(), grant), projectOf)
  }

  /** Whether a file is of another project: one registered inside the named project's folder, or the worktree of another
   *  repository that lies there. A file that cannot be read is the command's to refuse. */
  const ofAnother = async (root: unknown, rel: string, world: OrchState): Promise<boolean> => {
    const found = findProjectByKey(world, String(root))
    if ('error' in found) return false
    const { id, path: folder } = found.project
    const real = await readablePath(folder, rel, { credentials: false })
    if (typeof real !== 'string') return false
    // Back under the folder's registered name, which the other projects' are written like
    const cwd = path.join(folder, path.relative(await fs.realpath(folder), real))
    return sessionProjectId(h.state(), { id: '', cwd }, h.worktrees()) !== id
  }

  /** A video or an image by the name a session's conversation has for it: from the folder it works in, in any folder of its
   *  project. `sessions-media` answers what to ask for it by, `file`, which names no folder above the project's. */
  const sessionMedia = async (cmd: string, args: Args): Promise<Reply> => {
    const { file } = args
    if (typeof file !== 'string' || file.length > NAME_MAX || mediaKindOf(file) === null) return coded(400, 'NOT_MEDIA', `${cmd} needs file: the name of a video or an image`)
    const none = (): Reply => coded(404, 'FILE_NOT_FOUND', `there is no ${JSON.stringify(file)} in the project of this session`)
    const s = await h.session(String(args.id))
    const trees = h.worktrees()
    const projectAt = (dir: string): string | undefined => sessionProjectId(h.state(), { id: '', cwd: dir }, trees)
    const project = h.state().projects.find((p) => p.id === (s && sessionProjectId(h.state(), s, trees)))
    if (!s || !project) return none()
    /** The folder of the project a file lies in: its own, or a worktree of it. Judged by the name, before anything is read. */
    const rootOf = (at: string): string | undefined =>
      projectAt(path.dirname(at)) === project.id ? [project.path, ...trees.map((w) => w.path)].filter((r) => isPathWithin(r, at)).sort((a, b) => b.length - a.length)[0] : undefined
    const cwd = s.cwd ?? project.path
    const at = path.resolve(cwd, file)
    if (cmd === 'sessions-media-chunk') {
      const root = rootOf(at)
      const piece = pieceOf(args)
      if ('status' in piece) return piece
      const r = root === undefined ? none() : await h.files.piece(root, path.relative(root, at).split(path.sep).join('/'), piece)
      if ('status' in r) return r
      if (!('refused' in r)) return { status: 200, body: r }
      return r.refused.status === 404 ? none() : coded(r.refused.status, r.refused.code, r.refused.message)
    }
    const root = rootOf(at) ?? rootOf(path.join(cwd, 'x'))
    const found = root === undefined ? null : await h.files.named(root, cwd, file, (rel) => rootOf(path.join(root, rel)) !== root)
    if (!found) return none()
    const { dir, ...f } = found
    return { status: 200, body: { ...f, file: path.relative(cwd, path.join(dir!, f.rel)).split(path.sep).join('/') } }
  }

  const answer = async (cmd: string, args: Args, principal: PhonePrincipal): Promise<Reply> => {
    const grant = principal.phone
    const world = (): OrchState => phoneWorld(h.state(), grant)
    const shown = (): OrchState => sanitizeForController(world())
    if (!(await reaches(cmd, args, grant))) return phoneNotFound(args)
    // A list or a view of one project: its id, looked up here, as the command layer takes a folder
    const project = args.project === undefined ? undefined : world().projects.find((p) => p.id === args.project)
    if (args.project !== undefined && project === undefined) return phoneNotFound(args)
    if (FILES.has(cmd)) {
      if (typeof args.path !== 'string' || mediaKindOf(args.path) === null) return coded(400, 'NOT_MEDIA', 'a phone reads pictures and videos only')
      if (await ofAnother(args.root, args.path, world())) {
        const { status, code, message } = notFound(args.path).refused
        return coded(status, code, message)
      }
    }

    switch (cmd) {
      case 'jobs-view':
      case 'runs-timeline':
        return h.jobs(cmd, args, shown, !grant.namesOnly)
      case 'sessions-facts': {
        const r = await h.sessions(cmd, args, principal)
        // What it waits for is a state; the command it asks about is a text
        return r.status === 200 ? { status: 200, body: chosen(r.body, ['id', 'alive', 'status', 'prompt', 'usage', 'model', ...(grant.namesOnly ? [] : ['requests', 'proc', 'asking'])]) } : r
      }
      case 'sessions-conversation':
      case 'sessions-models':
        return h.sessions(cmd, args, principal)
      case 'sessions-media':
      case 'sessions-media-chunk':
        return sessionMedia(cmd, args)
      case 'media-probe':
        return h.media(args, world(), principal)
      case 'runtime-overview': {
        const o = await h.overview(principal)
        if (!o) return coded(501, 'NOT_OFFERED', 'this Host does not answer runtime-overview')
        return { status: 200, body: { ...chosen(o, ['at', 'startedAt', 'platform', 'cpu', 'memory', 'disk']), version: h.version } }
      }
      case 'events-poll':
        return pollEvents(h.events, args, { only: (e) => phoneHears(h.state(), e, grant), bare: true, waitMax: PHONE_WAIT_MAX_MS })
      case 'activity-list': {
        const { limit = ACTIVITY_LIMIT } = args
        if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > ACTIVITY_LIMIT_MAX) return coded(400, 'INVALID_ARGUMENT', `activity-list needs limit: 1 to ${ACTIVITY_LIMIT_MAX}`)
        if (!h.events) return coded(501, 'NOT_OFFERED', 'this Host does not answer activity-list')
        const [jobs, sessions] = await Promise.all([answer('jobs-list', {}, principal), answer('sessions-list', {}, principal)])
        const failed = [jobs, sessions].find((r) => r.status !== 200)
        if (failed) return failed
        const read = h.events.read({ types: ACTIVITY_TYPES, only: (e) => phoneHears(h.state(), e, grant), limit: EVENT_RETAIN_EVENTS })
        const state = world()
        const jobOfRun = new Map(state.runs.map((r) => [r.id, r.jobId]))
        const jobOfTask = new Map(state.tasks.flatMap((t) => (t.runId === undefined ? [] : [[t.id, jobOfRun.get(t.runId)] as const])))
        const attempts = new Map(
          state.dispatches.flatMap((d) => {
            const jobId = jobOfTask.get(d.taskId)
            return jobId === undefined ? [] : [[d.sessionId, { ...d, jobId }] as const]
          })
        )
        const waits = new Set(permissionQuestions(state).flatMap((q) => (q.open ? [q.question.taskId] : [])))
        const byId = <T>(r: Reply): Map<string, T> => new Map((r.body as ({ id: string } & T)[]).map((x) => [x.id, x]))
        const rows = activityRows({
          events: 'error' in read ? [] : read.events,
          jobs: byId<ActivityJob>(jobs),
          sessions: byId<ActivitySession>(sessions),
          attemptOf: (id) => attempts.get(id),
          asking: (id) => waits.has(attempts.get(id)?.taskId ?? ''),
          gate: (id) => state.gates.find((g) => g.id === id),
          limit: limit as number
        })
        return { status: 200, body: { rows } }
      }
      case 'accounts-usage':
        return h.accountsUsage ? { status: 200, body: await h.accountsUsage.read() } : coded(501, 'NOT_OFFERED', 'this Host does not answer accounts-usage')
      case 'accounts-models': {
        if (!h.accountModels) return coded(501, 'NOT_OFFERED', 'this Host does not answer accounts-models')
        if (typeof args.account !== 'string' || args.account === '') return coded(400, 'INVALID_ARGUMENT', 'accounts-models needs account: an id from accounts-usage')
        // Why not is the CLI's own text, which may name a folder of the computer: the Host's log has it
        const said = await h.accountModels.read(args.account).catch(() => 'unread' as const)
        if (said === 'unread') return { status: 409, body: { error: 'the agent of this account did not say its models' } }
        return said ? { status: 200, body: said } : coded(404, 'NOT_FOUND', `there is no account ${JSON.stringify(args.account)}`)
      }
    }

    // As `ofAnother`: a Task that worked in the project's own folder has the folders of others below it
    const trees = h.worktrees()
    const at = new Map<string, string | undefined>()
    const lies = (cwd: string): string | undefined => {
      if (!at.has(cwd)) at.set(cwd, sessionProjectId(h.state(), { id: '', cwd }, trees))
      return at.get(cwd)
    }
    const hidden = (folder: string, rel: string): boolean => lies(path.dirname(path.join(folder, rel))) !== lies(path.join(folder))
    const deps = phoneReadDeps(h.deps(), WHOLE.has(cmd) ? world : cmd === 'questions-list' || cmd === 'questions-get' ? () => withPermissions(shown()) : shown, hidden)
    const caller = { sessionId: '', role: 'controller' as const, principal }
    if (cmd === 'agents-list') {
      const r = await handleCommand(deps, caller, cmd, {})
      if (r.status !== 200) return r
      // The registrations a session may name; an account's agent is named by its account
      const rows = (r.body as AgentRow[]).flatMap((row) => {
        const mark = terminalPresetOf(row.agentId)
        return row.instances.flatMap((i) => (i.kind === 'external' ? [{ id: i.id, agentId: row.agentId, name: i.name, ...(mark ? { mark } : {}), state: i.state }] : []))
      })
      return { status: 200, body: rows }
    }
    // Which agent each registration is of
    const marks = async (): Promise<(registrationId: string) => string | undefined> => {
      const r = await deps.agents?.command({ cmd: 'agents-list', args: {}, accounts: async () => [] }).catch(() => null)
      const of = new Map(((r?.status === 200 ? r.body : []) as AgentRow[]).flatMap((row) => row.instances.flatMap((i) => (i.kind === 'external' ? [[i.id, terminalPresetOf(row.agentId)] as const] : []))))
      return (id) => of.get(id) ?? undefined
    }
    const glanceFrom = async (state: OrchState, tasks: readonly JobTask[]): Promise<GlanceFrom> => {
      // A prompt began to wait with the last thing said before it
      const prompts = tasks.flatMap((t) => (t.needsPerson && t.sessionId ? [t.sessionId] : []))
      const times = new Map(
        await Promise.all(
          prompts.map(async (id) => {
            const s = await h.session(id)
            return [id, s ? (await h.glance(s)).lastAt : undefined] as const
          })
        )
      )
      const attempts = new Map<string, Dispatch[]>()
      for (const d of state.dispatches) attempts.set(d.taskId, [...(attempts.get(d.taskId) ?? []), d])
      // Judged on the whole record: a phone of names only has neither the commits nor the folders
      const stale = h.sinceChecks.of(h.state(), new Set(state.runs.map((r) => r.id)))
      return {
        namesOnly: grant.namesOnly,
        staleOf: (id) => stale.has(id),
        markOf: await marks(),
        askedAt: (id) => times.get(id) ?? [...state.gates, ...state.messages].find((x) => x.id === id)?.createdAt,
        attemptsOf: (id) => attempts.get(id) ?? []
      }
    }
    // The Jobs of these projects as their cards on the desktop are drawn
    const cards = async (state: OrchState, projects: readonly { id: string }[]): Promise<Map<string, JobRow>> => {
      const views = await Promise.all(projects.map((p) => h.jobs('jobs-view', { project: p.id }, () => state, false)))
      return new Map(views.flatMap((v) => (v.status === 200 ? (v.body as { snapshot: OrchSnapshot }).snapshot.runs : [])).map((row) => [row.id, row]))
    }
    if (cmd === 'jobs-get') {
      const r = await handleCommand(deps, caller, cmd, args)
      if (r.status !== 200) return r
      const job = r.body as { id: string; projectId?: string; run?: { id: string } }
      const state = shown()
      const card = (await cards(state, state.projects.filter((p) => p.id === job.projectId))).get(job.id)
      // The Run it was asked for, where the card holds that one's Tasks
      const at = card?.children?.find((c) => c.id === job.run?.id) ?? (card?.children || (job.run && card?.foldedRunId && card.foldedRunId !== job.run.id) ? undefined : card)
      if (!at) return { status: 200, body: job }
      const from = await glanceFrom(state, at.tasks)
      return { status: 200, body: { ...job, ...jobGlance(at, state.runs.find((run) => run.id === job.run?.id), from), tasks: taskGlances(at.tasks, from) } }
    }
    if (cmd === 'tasks-result') {
      const alive = await sessionAliveOf(h.deps(), cmd)
      // One state for all of it: Git is read for the answer, and the Task may be sent back meanwhile
      const whole = h.state()
      const mine = phoneWorld(whole, grant)
      const task = mine.tasks.find((t) => t.id === args.id)
      if (!task) return phoneNotFound(args)
      // One sent back and not begun again has nothing of its own yet: what it last came to, beside a row that says it waits
      const last = args.revision === undefined && resultStatusOf(task, mine.dispatches) === null ? attemptsOf(mine, task.id).at(-1) : undefined
      const state = sanitizeForController(mine)
      const r = await handleCommand({ ...deps, getState: () => state }, caller, cmd, last ? { ...args, revision: last.revision ?? 1 } : args)
      if (r.status === 404) return phoneNotFound(args)
      if (r.status !== 200) return r
      const { jobId, revision } = r.body as { jobId: string; revision: number }
      const job = mine.jobs.find((j) => j.id === jobId)
      const attempts = mine.dispatches.filter((d) => d.taskId === task.id)
      const of = job && mine.projects.find((p) => jobInProject(whole, job, p))
      return {
        status: 200,
        body: {
          ...(r.body as object),
          ...(of ? { project: of.id } : {}),
          task: { ...chosen(task, ['id', 'title', 'status', 'revision', 'reviewIssues', 'recheck', 'recheckFailed']), ...resultGlance(task, attempts, revision, { markOf: await marks() }), ...(task.checks ? { checks: task.checks.map(withoutOutput) } : {}) },
          next: taskNext(whole, task.id, h.deps().now?.() ?? new Date().toISOString(), { folderExists: isFolder, sessionAlive: alive })
        }
      }
    }
    if (cmd === 'jobs-list') {
      const r = await handleCommand(deps, caller, cmd, project ? { project: project.path } : {})
      if (r.status !== 200) return r
      // What each is at
      const state = shown()
      const drawn = await cards(state, project ? [project] : state.projects)
      const runs = new Map(state.runs.map((run) => [run.id, run]))
      const from = await glanceFrom(state, [...drawn.values()].flatMap((row) => (row.children?.[0] ?? row).tasks))
      const glanceOf = (row: JobRow | undefined): object => (row ? jobGlance(row, runs.get(row.children?.[0]?.id ?? row.foldedRunId ?? ''), from) : {})
      return { status: 200, body: (r.body as { id: string }[]).map((j) => ({ ...j, ...glanceOf(drawn.get(j.id)) })) }
    }
    if (cmd === 'sessions-list') {
      // Not the command's own `--project`: it does not know a worktree outside every project
      const r = await handleCommand(deps, caller, cmd, chosen(args, ['status']))
      if (r.status !== 200) return r
      const seen = new Set(world().projects.map((p) => p.id))
      const state = h.state()
      const trees = h.worktrees()
      const rows = (r.body as HostSession[]).flatMap((s) => {
        const id = sessionProjectId(state, s, trees)
        return id !== undefined && seen.has(id) && (project === undefined || id === project.id) ? [{ s, id }] : []
      })
      const markOf = rows.some(({ s }) => s.agent) ? await marks() : () => undefined
      const blocks = h.deps().blockedSessions?.()
      const body = await Promise.all(
        rows.map(async ({ s, id }) => {
          const [{ last, lastAt }, turn] = await Promise.all([h.glance(s), h.turn(s)])
          const at = sessionGlance({ turn, block: blocks?.get(s.id), roll: h.rollOf(s), lastAt })
          return { ...phoneSessionRow(s, id, s.agent && markOf(s.agent.id)), ...at, ...(last && !grant.namesOnly ? { last } : {}), ...(lastAt ? { lastAt } : {}) }
        })
      )
      return { status: 200, body }
    }
    return handleCommand(deps, caller, cmd, project ? { ...args, project: project.path } : args)
  }

  const told = async <R extends Reply>(cmd: string, r: R, principal: PhonePrincipal): Promise<R> => {
    if (r.status !== 200) return r
    if (cmd === 'tasks-revise') {
      const { task, revision } = r.body as { task: { id: string }; revision: number }
      return { ...r, body: { taskId: task.id, revision } }
    }
    if (!Object.hasOwn(RECORD_READS, cmd)) return r
    const { id } = r.body as Args
    const read = await answer(RECORD_READS[cmd], { id }, principal)
    return { ...r, body: read.status === 200 ? read.body : { id } }
  }

  return { answer, reaches, told }
}
