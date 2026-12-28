// The computers a Job's Tasks may run on, and a new Task's place on one of them (several-remotes design §15, §16): what
// `jobs create --computers`, `jobs computers`, `computers list` and `tasks add --on` share. A person chooses the computers;
// the coordinator of a Run places its Tasks within them. command.ts lends the state, its commit and who asks.
import { HERE, computerNamed, notReady, placeOn, type Computer, type ComputersPort } from './computers'
import type { BriefComputers } from './handover'
import { isIntegrationTask } from './integrate'
import { isLifecycleTask } from './lifecycleTask'
import { jobHasComputer } from './remotePlacement'
import { jobOf, type OrchState } from './state'
import type { Job, JobComputers, Task, TaskPlacement } from './types'
import { isTerminal } from './view'

type Reply = { status: number; body: unknown }
type Refused = { ok: false; reply: Reply }
const no = (status: 400 | 403 | 404 | 409, error: string, more: Record<string, unknown> = {}): Refused => ({ ok: false, reply: { status, body: { error, ...more } } })

export const NO_COMPUTERS = 'the paired computers are read by the Astera Host, and this process is not it'
/** An app from before this places the Tasks of every Job itself, and would run one meant for another computer here. */
export const OLDER_APP = 'an Astera app that is open here is older than this and places the tasks itself, on this computer: update or close it first'

/** The computers `said` names, a comma list, for a Job in `root`; undefined for this one alone. One the Job has already stays
 *  as it is, answering or not. */
async function chosen(port: ComputersPort, root: string, said: string, flag: string, had?: JobComputers): Promise<{ ok: true; computers: JobComputers | undefined } | Refused> {
  const names = said.split(',').map((x) => x.trim())
  if (names.includes('')) return no(400, `${flag} takes computers, comma separated: ${HERE} for this one, others by name or Runtime id`)
  const paired = await port.paired()
  let here = false
  const ids = new Set<string>()
  for (const name of names) {
    const r = computerNamed(paired, name, flag)
    if (!r.ok) return r
    if (r.runtimeId === null) here = true
    else ids.add(r.runtimeId)
  }
  if (ids.size === 0) return { ok: true, computers: undefined }
  if (port.keptByApp()) return no(409, OLDER_APP)
  const remotes: JobComputers['remotes'] = []
  try {
    const read = await Promise.all([...ids].map(async (id) => had?.remotes.find((r) => r.runtimeId === id) ?? { id, c: await port.read(root, id) }))
    for (const r of read) {
      if ('runtimeId' in r) {
        remotes.push(r)
        continue
      }
      if (!r.c) return no(404, `the pairing with ${paired.find((p) => p.runtimeId === r.id)?.name ?? r.id} is gone`)
      const why = notReady(r.c)
      if (why !== null || !r.c.project) return no(409, why ?? `${r.c.name} has no project of the same repository`, { state: r.c.state })
      remotes.push({ runtimeId: r.id, projectId: r.c.project.id })
    }
  } catch (e) {
    return no(409, `other computers find this project by its commits, and ${root} has none to compare: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { ok: true, computers: { here, remotes } }
}

/** `--computers` of a new Job. `undefined` when it was not given. */
export async function computersOfNewJob(port: ComputersPort | undefined, who: 'person' | 'agent' | 'paired', root: string, said: unknown): Promise<{ ok: true; computers: JobComputers | undefined } | Refused> {
  if (said === undefined) return { ok: true, computers: undefined }
  if (who === 'agent') return no(403, CHOSEN_BY_A_PERSON)
  // Its names would be read as the ones of the computer they were typed on
  if (who === 'paired') return no(409, 'the computers of a Job are chosen on the computer it is made on, not through a pairing with it')
  if (typeof said !== 'string') return no(400, '--computers needs a value')
  return port ? chosen(port, root, said, '--computers') : no(409, NO_COMPUTERS)
}

const CHOSEN_BY_A_PERSON = 'a person chooses the computers of a Job: ask them to, in the app or with `astera jobs computers` from their own shell'

/** The Tasks that keep a computer (null: this one) among those of `job`: the plan's, copied into every run to come, and the
 *  unfinished ones of its runs. What Astera adds itself is always here and keeps nothing. */
const needing = (s: OrchState, job: Job, runtimeId: string | null): Task[] =>
  s.tasks.filter((t) => {
    if (runtimeId === null ? t.placement !== undefined || isIntegrationTask(t) || isLifecycleTask(t) : t.placement?.runtimeId !== runtimeId) return false
    if (t.jobId !== undefined) return t.jobId === job.id
    return s.runs.some((r) => r.id === t.runId && r.jobId === job.id) && !isTerminal(t)
  })

export interface JobComputersPorts {
  state(): OrchState
  commit(next: OrchState): Promise<unknown>
  computers: ComputersPort
  agent: boolean
}

/** `jobs computers`: those of a Job with what each offers, or, with `--set`, others in their place. */
export async function jobComputers(d: JobComputersPorts, args: Record<string, unknown>): Promise<Reply> {
  const id = typeof args.job === 'string' && args.job !== '' ? args.job : null
  if (id === null) return no(400, '--job is required').reply
  const job = d.state().jobs.find((j) => j.id === id)
  if (!job) return no(404, `unknown job: ${id}`).reply
  if (args.set === undefined) return listed(d.computers, job.cwd, job, job.computers?.remotes.map((r) => r.runtimeId) ?? [])
  if (d.agent) return no(403, CHOSEN_BY_A_PERSON).reply
  if (typeof args.set !== 'string') return no(400, '--set needs a value').reply
  const next = await chosen(d.computers, job.cwd, args.set, '--set', job.computers)
  if (!next.ok) return next.reply
  const paired = await d.computers.paired()
  const s = d.state()
  const now = s.jobs.find((j) => j.id === id)
  if (!now) return no(404, `unknown job: ${id}`).reply
  const { computers: had = { here: true, remotes: [] }, ...rest } = now
  const to = next.computers ?? { here: true, remotes: [] }
  const gone: (string | null)[] = [...(had.here && !to.here ? [null] : []), ...had.remotes.map((r) => r.runtimeId).filter((r) => !to.remotes.some((x) => x.runtimeId === r))]
  for (const runtimeId of gone) {
    const tasks = needing(s, now, runtimeId)
    if (tasks.length === 0) continue
    const name = runtimeId === null ? 'this computer' : (paired.find((p) => p.runtimeId === runtimeId)?.name ?? runtimeId)
    return no(409, `${name} still has tasks of job ${id} to run: ${tasks.map((t) => `${t.id} (${t.title})`).join(', ')}`, { computer: runtimeId ?? HERE, tasks: tasks.map((t) => t.id) }).reply
  }
  await d.commit({ ...s, jobs: s.jobs.map((j) => (j.id === id ? { ...rest, ...(next.computers ? { computers: next.computers } : {}) } : j)) })
  return { status: 200, body: { here: to.here, remotes: paired.filter((p) => to.remotes.some((r) => r.runtimeId === p.runtimeId)) } }
}

/** What `ids` offer a Job in `root`, each asked now. `job`: the one it is for, whose own choice is marked. */
async function listed(port: ComputersPort, root: string, job: Job | undefined, ids: readonly string[]): Promise<Reply> {
  const has = (id: string) => job?.computers?.remotes.find((r) => r.runtimeId === id)
  try {
    const remotes = await Promise.all(
      ids.map(async (id): Promise<(Computer & { chosen?: true }) | null> => {
        const c = await port.read(root, id, has(id)?.projectId)
        return c && { ...c, ...(has(id) ? { chosen: true as const } : {}) }
      })
    )
    return { status: 200, body: { here: job?.computers?.here ?? true, remotes: remotes.filter((c) => c !== null) } }
  } catch (e) {
    return no(409, `other computers find this project by its commits, and ${root} has none to compare: ${e instanceof Error ? e.message : String(e)}`).reply
  }
}

/** The computers of `job` for its coordinator's brief; undefined for a Job on this computer alone. One that cannot be read is
 *  one that does not answer: a brief is not held up over it. */
export async function briefComputers(port: ComputersPort | undefined, job: Job): Promise<BriefComputers | undefined> {
  if (!job.computers) return undefined
  const paired = (await port?.paired()) ?? []
  const remotes = await Promise.all(
    job.computers.remotes.map(async ({ runtimeId, projectId }): Promise<BriefComputers['remotes'][number]> => {
      const c = await port?.read(job.cwd, runtimeId, projectId).catch(() => null)
      return c ?? { name: paired.find((p) => p.runtimeId === runtimeId)?.name ?? runtimeId, state: 'offline', accounts: [], checks: [] }
    })
  )
  return { here: job.computers.here, remotes }
}

/** `computers list`: every paired computer, for a project folder or a Job. `names`: only who they are, with none asked;
 *  `computer`: that one alone. */
export async function listComputers(port: ComputersPort, s: OrchState, args: Record<string, unknown>): Promise<Reply> {
  const jobId = typeof args.job === 'string' ? args.job : undefined
  const job = s.jobs.find((j) => j.id === jobId)
  if (jobId !== undefined && !job) return no(404, `unknown job: ${jobId}`).reply
  const root = job?.cwd ?? (typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined)
  if (root === undefined) return no(400, '--job or --cwd is required').reply
  let paired = await port.paired()
  if (args.computer !== undefined) {
    const named = computerNamed(paired, String(args.computer), '--computer')
    if (!named.ok) return named.reply
    paired = paired.filter((p) => p.runtimeId === named.runtimeId)
  }
  if (args.names !== true) return listed(port, root, job, paired.map((p) => p.runtimeId))
  const mark = (id: string) => (job?.computers?.remotes.some((r) => r.runtimeId === id) ? { chosen: true as const } : {})
  return { status: 200, body: { here: job?.computers?.here ?? true, remotes: paired.map((p) => ({ ...p, ...mark(p.runtimeId) })) } }
}

/** What belongs to this computer, and so goes with no Task on another: the argument and its flag. */
const OF_THIS_ONE: [arg: string, flag: string][] = [
  ['externalAgent', '--external-agent'],
  ['agentProfileId', '--agent-profile'],
  ['modelProfile', '--model-profile'],
  ['reviewer', '--reviewer'],
  ['reviewerModelProfile', '--reviewer-model-profile'],
  ['requireDifferentModel', '--require-different-model']
]

const jobAt = (s: OrchState, id: string): { job?: Job; runId?: string } => {
  const job = s.jobs.find((j) => j.id === id)
  if (job) return { job }
  const run = s.runs.find((r) => r.id === id)
  return run ? { job: jobOf(s, run), runId: run.id } : {}
}

/** Why a Task on this computer cannot join the Job or Run `id`, whose person left this computer out; null when it can. */
export async function notHere(port: ComputersPort | undefined, s: OrchState, id: string): Promise<{ error: string } | null> {
  const { job } = jobAt(s, id)
  if (!job || jobHasComputer(job, null)) return null
  return { error: `job ${job.id} runs no task on this computer, only on ${await namesOf(port, job)}` }
}

const namesOf = async (port: ComputersPort | undefined, job: Job): Promise<string> => {
  const paired = (await port?.paired()) ?? []
  const { here, remotes } = job.computers ?? { here: true, remotes: [] }
  return [...(here ? [HERE] : []), ...remotes.map((r) => paired.find((p) => p.runtimeId === r.runtimeId)?.name ?? r.runtimeId)].join(', ')
}

/** Where a new Task of the Job or Run `id` goes: a place on the computer `--on` names, or null for this one. `drives`:
 *  whether the asking agent coordinates that Run. */
export async function placeNewTask(
  d: { state(): OrchState; computers?: ComputersPort; agent: boolean; sandboxed: boolean; drives(runId: string): boolean },
  id: string,
  args: Record<string, unknown>,
  a: { accounts: readonly string[]; checks: readonly string[] }
): Promise<{ ok: true; placement: TaskPlacement | null } | Refused> {
  const { job, runId } = jobAt(d.state(), id)
  if (args.on !== undefined && (typeof args.on !== 'string' || args.on === '')) return no(400, `--on needs a value: a computer of the job, or ${HERE}`)
  if (!job) return { ok: true, placement: null }
  if (args.on === undefined || args.on === HERE) {
    const away = await notHere(d.computers, d.state(), id)
    if (!away) return { ok: true, placement: null }
    return args.on === undefined ? no(400, `--on is required: ${away.error}`) : no(409, away.error)
  }
  if (!d.computers) return no(409, NO_COMPUTERS)
  const named = computerNamed(await d.computers.paired(), args.on, '--on')
  if (!named.ok) return named
  const at = job.computers?.remotes.find((r) => r.runtimeId === named.runtimeId)
  if (!at)
    return no(409, `${args.on} is not one of the computers of job ${job.id} (${await namesOf(d.computers, job)}); a person adds it with \`astera jobs computers --job ${job.id} --set …\``)
  if (d.agent && !(runId !== undefined && d.drives(runId))) return no(403, 'the coordinator of the run, or a person, places its tasks on other computers')
  const mine = OF_THIS_ONE.find(([arg]) => args[arg] !== undefined)
  if (mine) return no(400, `${mine[1]} is of this computer; a task on ${args.on} is worked by that computer’s accounts, and reviewed as its settings say`)
  if (d.sandboxed || job.sandboxed === true) return no(409, 'this work must run in a sandbox, which another computer does not give it')
  const c = await d.computers.read(job.cwd, at.runtimeId, at.projectId)
  if (!c) return no(404, `the pairing with ${args.on} is gone`)
  const placed = placeOn(c, { accounts: a.accounts, checks: a.checks, review: args.review === true, by: d.agent ? 'agent' : 'person' })
  if (!placed.ok) return placed
  // Asking took a while, and the person may have chosen otherwise
  const now = d.state().jobs.find((j) => j.id === job.id)
  return now && jobHasComputer(now, at.runtimeId) ? placed : no(409, `${args.on} is not one of the computers of job ${job.id} any more`)
}
