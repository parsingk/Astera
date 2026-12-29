// A paired phone's reads (Mobile M1 design §8), all of them here and none through the commands' own way in orch.ts: each is
// answered from the phone's world (core/host/phoneScope.ts), so what it may not see is not there to be answered. A command
// whose answer comes from elsewhere than the state (a session's file, a figure of the computer) is asked only once its target
// is found in that world, and what it says is chosen field by field. `phoneGate.ts` has judged the command and its arguments.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ControllerPrincipal } from '../core/host/orchProtocol'
import { PHONE_COMMANDS } from '../core/host/phoneGate'
import { jobGlance } from '../core/host/phoneGlance'
import { phoneHears, phoneReadDeps, phoneSessionRow, phoneTargetIn, phoneWorld } from '../core/host/phoneScope'
import { mediaKindOf } from '../core/files/media'
import { notFound, readablePath } from '../core/files/remoteFiles'
import { handleCommand, type HostSession, type OrchServerDeps } from '../core/orchestration/command'
import { findProjectByKey } from '../core/orchestration/projects'
import { sessionProjectId } from '../core/orchestration/sessionProject'
import type { OrchState } from '../core/orchestration/state'
import type { RuntimeOverview } from '../core/remote/overview'
import type { PhoneGrant } from '../core/remote/phoneGrant'
import { sanitizeForController } from '../core/remote/sanitize'
import type { JobRow, OrchSnapshot, WorktreeInfo } from '../core/types'
import type { AgentRow } from '../core/agents/view'
import type { AccountsUsage } from './accountsUsage'
import type { HostEventLog } from './eventLog'
import { pollEvents } from './eventsPoll'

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
  /** `media-probe` over the state given (runs/serverCommands.ts). */
  media(args: Args, state: OrchState, principal: PhonePrincipal): Promise<Reply>
  overview(principal: PhonePrincipal): Promise<RuntimeOverview> | null
  events: Pick<HostEventLog, 'read' | 'tail' | 'next'> | null
  accountsUsage: AccountsUsage | null
  version: string
}

/** Reads of the whole record: the state sent anywhere else leaves out a check's output and a Run's report. */
const WHOLE: ReadonlySet<string> = new Set(['tasks-check-output', 'runs-report'])
const FILES: ReadonlySet<string> = new Set(['files-image', 'files-chunk', 'media-probe'])
/** The changes that answer with a whole record, and the read of it. A question's is answered by phones that read texts only. */
const RECORD_READS: Readonly<Record<string, string>> = { 'runs-resume': 'runs-get', 'jobs-run': 'runs-get' }

const coded = (status: number, code: string, error: string): Reply => ({ status, body: { error, code } })
const chosen = (from: unknown, keys: readonly string[]): Args => {
  const r = from as Args
  return Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))
}

export interface PhoneReads {
  answer(cmd: string, args: Args, principal: PhonePrincipal): Promise<Reply>
  /** Whether what a command names is in a project this phone may see. */
  reaches(cmd: string, args: Args, grant: PhoneGrant): Promise<boolean>
  /** What a change is answered with: the command's own answer is the whole record, so the phone's read of it goes instead. */
  told<R extends Reply>(cmd: string, r: R, principal: PhonePrincipal): Promise<R>
}

/** What a target the phone may not see answers, and one that is not there. */
export const phoneNotFound = (args: Args): Reply => coded(404, 'NOT_FOUND', `there is no ${JSON.stringify(args.id ?? args.project ?? null)} this phone may see`)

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
        return r.status === 200 ? { status: 200, body: chosen(r.body, ['id', 'alive', 'status', 'prompt', 'usage', 'model', ...(grant.namesOnly ? [] : ['requests'])]) } : r
      }
      case 'sessions-conversation':
        return h.sessions(cmd, args, principal)
      case 'media-probe':
        return h.media(args, world(), principal)
      case 'runtime-overview': {
        const o = await h.overview(principal)
        if (!o) return coded(501, 'NOT_OFFERED', 'this Host does not answer runtime-overview')
        return { status: 200, body: { ...chosen(o, ['at', 'startedAt', 'platform', 'cpu', 'memory', 'disk']), version: h.version } }
      }
      case 'events-poll':
        return pollEvents(h.events, args, { only: (e) => phoneHears(h.state(), e, grant), bare: true })
      case 'accounts-usage':
        return h.accountsUsage ? { status: 200, body: await h.accountsUsage.read() } : coded(501, 'NOT_OFFERED', 'this Host does not answer accounts-usage')
    }

    const deps = phoneReadDeps(h.deps(), WHOLE.has(cmd) ? world : shown)
    const caller = { sessionId: '', role: 'controller' as const, principal }
    if (cmd === 'agents-list') {
      const r = await handleCommand(deps, caller, cmd, {})
      if (r.status !== 200) return r
      // The registrations a session may name; an account's agent is named by its account
      const rows = (r.body as AgentRow[]).flatMap((row) => row.instances.flatMap((i) => (i.kind === 'external' ? [{ id: i.id, agentId: row.agentId, name: i.name, state: i.state }] : [])))
      return { status: 200, body: rows }
    }
    if (cmd === 'jobs-list') {
      const r = await handleCommand(deps, caller, cmd, project ? { project: project.path } : {})
      if (r.status !== 200) return r
      // What each is at, from the fold its card on the desktop is drawn from
      const state = shown()
      const views = await Promise.all((project ? [project] : state.projects).map((p) => h.jobs('jobs-view', { project: p.id }, () => state, false)))
      const drawn = new Map(views.flatMap((v) => (v.status === 200 ? (v.body as { snapshot: OrchSnapshot }).snapshot.runs : [])).map((row) => [row.id, row]))
      const runs = new Map(state.runs.map((run) => [run.id, run]))
      const glanceOf = (row: JobRow | undefined): object => (row ? jobGlance(row, runs.get(row.children?.[0]?.id ?? row.foldedRunId ?? ''), grant) : {})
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
      const body = await Promise.all(
        rows.map(async ({ s, id }) => {
          const { last, lastAt } = await h.glance(s)
          return { ...phoneSessionRow(s, id), ...(last && !grant.namesOnly ? { last } : {}), ...(lastAt ? { lastAt } : {}) }
        })
      )
      return { status: 200, body }
    }
    return handleCommand(deps, caller, cmd, project ? { ...args, project: project.path } : args)
  }

  const told = async <R extends Reply>(cmd: string, r: R, principal: PhonePrincipal): Promise<R> => {
    if (r.status !== 200 || !Object.hasOwn(RECORD_READS, cmd)) return r
    const { id } = r.body as Args
    const read = await answer(RECORD_READS[cmd], { id }, principal)
    return { ...r, body: read.status === 200 ? read.body : { id } }
  }

  return { answer, reaches, told }
}
