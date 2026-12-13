// `tasks delegate` (universal agents Task 10, the plan's task-delegate): a Task handed to any eligible agent, with the
// criteria it must meet and a durable key, which Astera places itself (Task.hostPlaced) whoever drives its Run.
//
// **What is here and what is not.** This module reads the request, decides who may ask, answers a retried key, checks
// eligibility and builds the Task. What a new Task's target must pass (the account rules, the external agent's sandbox
// and shape rules, the agent profile it inherits) is task-create's, in command.ts, and reaches this module as the
// `target` port: the two commands share one copy of it. The Task is made by createTask, the state machine's own.
//
// **The key is what makes a retry safe** (a side-effecting command is never sent twice on a lost answer). It is unique
// per Run and kept on the Task (`delegation.key`), so it holds across a restart: the same key with the same request
// answers the Task it made, and starts nothing; with another request it is refused.
import type { EligibleAgent } from '../agents/eligible'
import { callerScopeOf } from './scope'
import { createTask, type OrchState, type Res } from './state'
import { ACCEPTANCE_ITEM_MAX, ACCEPTANCE_MAX, DEFAULT_TITLE_MAX, DELEGATION_KEY_MAX, type Task } from './types'
import { EXTERNAL_AGENT_ID } from '../settings/externalReviewers'
import { parseCheckIds } from './pluginChecks'

type Reply = { status: number; body: unknown }
const bad = (error: string): Reply => ({ status: 400, body: { error } })
const denied = (error: string): Reply => ({ status: 403, body: { error } })
const notFound = (error: string): Reply => ({ status: 404, body: { error } })
const conflict = (error: string): Reply => ({ status: 409, body: { error } })


/** Who works it, as `--agent` named it: an external agent, or accounts in failover order (still unchecked). */
export type DelegateTarget = { externalAgentId: string } | { accounts: string }

export interface DelegateRequest {
  runId: string
  title: string
  objective: string
  /** The objective, then the criteria under `## Acceptance criteria`: what the worker reads. */
  spec: string
  acceptance?: string[]
  /** The checks the result must pass (`--validate`, as tasks add takes it): run configuration ids or `plugin:<id>`, still
   *  unchecked against the Run's Job. Absent: none. */
  validate?: string[]
  target: DelegateTarget
  /** `--model-profile`: the model profile an OpenCode worker runs on, by id or name, still unchecked. */
  modelProfile?: string
  deps: string[]
  review: boolean
  reviewer?: DelegateTarget
  /** `--reviewer-model-profile`: the model profile an OpenCode reviewer runs on, by id or name, still unchecked. */
  reviewerModelProfile?: string
  /** `--require-different-model` (model profiles design 3.11): each review must be by another model than the work. */
  requireDifferentModel: boolean
  key?: string
}

/** The spec a worker reads: the objective, then a blank line and one bullet per criterion. No criteria, no section. */
export function delegationSpec(objective: string, acceptance: readonly string[] | undefined): string {
  if (acceptance === undefined || acceptance.length === 0) return objective
  return `${objective}\n\n## Acceptance criteria\n${acceptance.map((c) => `- ${c}`).join('\n')}`
}

/** An `--agent` or `--reviewer` value: an `ext_` id, or account ids separated by commas. */
function targetOf(raw: string, flag: string): DelegateTarget | string {
  if (!raw.startsWith('ext_')) return { accounts: raw }
  return EXTERNAL_AGENT_ID.test(raw) ? { externalAgentId: raw } : `${flag} must be an external agent id (ext_ and 8 hex, from Settings, Agents) or account ids`
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)

/** The request as the command reads it, or the 400 that refuses its shape. Nothing in the state is read here. */
export function parseDelegation(args: Record<string, unknown>): { ok: true; req: DelegateRequest } | { ok: false; reply: Reply } {
  const no = (msg: string) => ({ ok: false as const, reply: bad(msg) })
  const runId = text(args.run) ?? text(args.runId)
  if (runId === null) return no('--run is required: the Run the Task goes to (from `runs list`)')
  const raw = text(args.objective)
  if (raw === null) return no('--objective is required: the work, in full')
  const objective = raw.trim()
  let acceptance: string[] | undefined
  if (args.acceptance !== undefined) {
    const list = args.acceptance
    if (!Array.isArray(list) || list.length < 1 || list.length > ACCEPTANCE_MAX)
      return no(`--acceptance takes 1 to ${ACCEPTANCE_MAX} criteria (repeat the flag for each)`)
    acceptance = []
    for (const c of list) {
      if (typeof c !== 'string' || c.trim() === '') return no('--acceptance must not hold an empty criterion')
      if (c.trim().length > ACCEPTANCE_ITEM_MAX) return no(`each --acceptance criterion is at most ${ACCEPTANCE_ITEM_MAX} characters`)
      acceptance.push(c.trim())
    }
  }
  let validate: string[] | undefined
  if (args.validate !== undefined) {
    const parsed = parseCheckIds(args.validate)
    if (!parsed.ok) return no(parsed.error)
    validate = parsed.ids
  }
  const agent = text(args.agent)
  if (agent === null) return no('--agent is required: an account id (several separated by commas) or an external agent id, from `agents eligible --role worker`')
  const target = targetOf(agent.trim(), '--agent')
  if (typeof target === 'string') return no(target)
  let reviewer: DelegateTarget | undefined
  if (args.reviewer !== undefined) {
    const r = text(args.reviewer)
    if (r === null) return no('--reviewer must name an account id (several separated by commas) or an external agent id, from `agents eligible --role reviewer`')
    const t = targetOf(r.trim(), '--reviewer')
    if (typeof t === 'string') return no(t)
    reviewer = t
  }
  // The model profiles (model profiles design 3.7): a value each, checked by the command's ports
  const models: { modelProfile?: string; reviewerModelProfile?: string } = {}
  for (const [key, flag] of [['modelProfile', '--model-profile'], ['reviewerModelProfile', '--reviewer-model-profile']] as const) {
    if (args[key] === undefined) continue
    const v = text(args[key])
    if (v === null) return no(`${flag} needs a value: a model profile id or name (from \`model-profiles list\`)`)
    models[key] = v.trim()
  }
  const deps = args.deps ?? []
  if (!Array.isArray(deps) || !deps.every((d) => typeof d === 'string' && d !== '')) return no('--deps must be a JSON array of task ids')
  let key: string | undefined
  if (args.key !== undefined) {
    if (typeof args.key !== 'string' || args.key === '' || args.key.length > DELEGATION_KEY_MAX) return no(`--key must be a text of 1 to ${DELEGATION_KEY_MAX} characters`)
    key = args.key
  }
  const title = text(args.title) ?? objective.split('\n')[0].slice(0, DEFAULT_TITLE_MAX)
  return {
    ok: true,
    req: {
      runId,
      title,
      objective,
      spec: delegationSpec(objective, acceptance),
      ...(acceptance !== undefined ? { acceptance } : {}),
      ...(validate !== undefined ? { validate } : {}),
      target,
      ...models,
      deps: deps as string[],
      review: args.review === true,
      ...(reviewer !== undefined ? { reviewer } : {}),
      requireDifferentModel: args.requireDifferentModel === true,
      ...(key !== undefined ? { key } : {})
    }
  }
}

/** Who may delegate in this Run: a person, the app or the SDK in any; an agent only in a Run it coordinates, recognised
 *  by the coordinator fields the Host recorded (`coordinatorSessionId` for one Astera started, `externalCoordinatorSessionId`
 *  for one that made its Run with run-create or took it with `check --run`), as callerScopeOf reads them. A worker is
 *  refused before this (COORDINATOR_ONLY); one that reaches here is refused too. Null when it may. */
export function delegatorRefusal(s: OrchState, caller: { sessionId: string; agent: boolean }, runId: string): Reply | null {
  const scope = callerScopeOf(s, caller)
  if (scope.kind === 'person') return null
  if (!scope.worker && scope.runIds.has(runId)) return null
  return denied(`run ${runId} is not a Run this session coordinates`)
}

/** The account ids a `{ accounts }` target names, split as task-create splits `--account`. */
const accountIdsOf = (raw: string): string[] => raw.split(',').map((x) => x.trim())

/** The stored reviewer for a target the command has checked. */
const reviewerOf = (t: DelegateTarget, accountIds?: string[]): NonNullable<Task['reviewer']> =>
  'externalAgentId' in t ? { agentId: t.externalAgentId } : { accountIds: accountIds ?? accountIdsOf(t.accounts) }

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  (a ?? []).length === (b ?? []).length && (a ?? []).every((x, i) => x === (b ?? [])[i])

/** The ids a retry's model profiles name, read from the store (DelegatePorts.modelProfileIdOf): null for a name or id the
 *  store does not have, or a store that cannot be read, which matches no stored id. `job` is the Run's Job's profile, which
 *  a Task that named none may have taken. */
export interface NamedProfileIds {
  worker?: string | null
  reviewer?: string | null
  job?: string
}

/** Whether a Task this key made is the same request: its stored title, spec, criteria, checks, worker, deps, review,
 *  reviewer, whether its reviews require a different model (model profiles design 3.11), and the model profiles of its
 *  worker and reviewer (model profiles design 3.7, fix round 1), compared by the
 *  ids `ids` resolves the request's names to. What Astera derived (the sandbox mark, the inherited agent profile) is not
 *  the caller's and is not compared; a model profile the Task took from its Job matches a retry that again names none. */
export function sameDelegation(task: Task, req: DelegateRequest, ids: NamedProfileIds = {}): boolean {
  const worker = 'externalAgentId' in req.target
    ? task.externalAgentId === req.target.externalAgentId && (task.accountIds?.length ?? 0) === 0
    : task.externalAgentId === undefined && sameList(task.accountIds, accountIdsOf(req.target.accounts))
  const want = req.reviewer === undefined ? undefined : reviewerOf(req.reviewer)
  const has = task.reviewer
  const reviewer =
    want === undefined || has === undefined
      ? want === has
      : 'agentId' in want
        ? 'agentId' in has && has.agentId === want.agentId
        : 'accountIds' in has && sameList(has.accountIds, want.accountIds)
  const workerProfile =
    req.modelProfile === undefined
      ? task.modelProfileId === undefined || task.modelProfileId === ids.job
      : typeof ids.worker === 'string' && task.modelProfileId === ids.worker
  const hasReviewerProfile = has !== undefined && 'agentId' in has ? has.modelProfileId : undefined
  const reviewerProfile =
    req.reviewerModelProfile === undefined ? hasReviewerProfile === undefined : typeof ids.reviewer === 'string' && hasReviewerProfile === ids.reviewer
  return (
    task.title === req.title &&
    task.spec === req.spec &&
    sameList(task.acceptanceCriteria, req.acceptance) &&
    sameList(task.validateConfigIds, req.validate) &&
    worker &&
    sameList(task.deps, req.deps) &&
    (task.reviewRequested === true) === req.review &&
    (task.requireDifferentModel === true) === req.requireDifferentModel &&
    reviewer &&
    workerProfile &&
    reviewerProfile
  )
}

/** The Task a key already made in this Run, answered again (200, nothing started), or the refusal of a key reused for
 *  another request (409). Null when the key is new to the Run, or no key was given. The model profiles the request names
 *  are read from the store only when a Task is there to compare with (`profileIdOf`). */
export async function keyedAnswer(
  s: OrchState,
  req: DelegateRequest,
  profileIdOf: (named: string) => Promise<string | null>
): Promise<Reply | null> {
  if (req.key === undefined) return null
  const made = s.tasks.find((t) => t.runId === req.runId && t.delegation?.key === req.key)
  if (made === undefined) return null
  const job = s.jobs.find((j) => j.id === s.runs.find((r) => r.id === req.runId)?.jobId)?.modelProfileId
  const ids: NamedProfileIds = {
    ...(req.modelProfile !== undefined ? { worker: await profileIdOf(req.modelProfile) } : {}),
    ...(req.reviewerModelProfile !== undefined ? { reviewer: await profileIdOf(req.reviewerModelProfile) } : {}),
    ...(job !== undefined ? { job } : {})
  }
  if (!sameDelegation(made, req, ids)) return conflict(`the key ${req.key} was used for a different delegation in this Run`)
  return { status: 200, body: { task: made, deduplicated: true } }
}

/** Whether each ref may take the role, by `agents eligible`'s answer for this Run and caller: an id no entry has is 404
 *  (`unknown agent`, the agents' own words), one that may not is 400 with the entry's reason. Null when all may. */
export function eligibilityRefusal(entries: readonly EligibleAgent[], refs: readonly string[], role: 'worker' | 'reviewer'): Reply | null {
  for (const ref of refs) {
    const entry = entries.find((e) => e.ref === ref && e.role === role)
    if (entry === undefined) return notFound(`unknown agent: ${ref}`)
    if (!entry.eligible) return bad(`${ref} cannot be the ${role} here: ${entry.reason ?? 'not eligible'}`)
  }
  return null
}

/** What the command layer lends this module: its own checks and its commit. */
export interface DelegatePorts {
  /** The state now: read again after each await, so a commit never overwrites what landed meanwhile. */
  state(): OrchState
  now: string
  caller: { sessionId: string; agent: boolean }
  /** The caller runs in its CLI's sandbox: the Task is marked so its worker starts there (Task.sandboxed). */
  callerBoxed: boolean
  /** task-create's checks of a new Task's worker in this Run (command.ts), with the coordinator's refusal of an external
   *  agent lifted, since Astera places this Task: the ids it runs on and the agent profile it inherits, or the refusal. */
  target(
    runId: string,
    target: DelegateTarget,
    modelProfile?: string
  ): Promise<{ ok: true; accountIds?: string[]; externalAgentId?: string; agentProfileId?: string; modelProfileId?: string } | { ok: false; reply: Reply }>
  /** tasks add's check of `--validate`'s ids against the Run's Job (its run configurations, and the plugins that offer
   *  checks): the refusal, or null when each may be named. */
  checks(runId: string, ids: string[]): Promise<Reply | null>
  /** task-create's account check (`parseAccountList`), for `--reviewer`'s accounts. */
  accounts(raw: string, flag: string): Promise<{ ok: true; ids: string[] } | { ok: false; reply: Reply }>
  /** `agents eligible --run --role` for this caller (its sandbox included); a Reply when the agents cannot answer. */
  eligible(runId: string, role: 'worker' | 'reviewer'): Promise<EligibleAgent[] | Reply>
  /** task-create's refusal while the Run is carried through GitHub (its lifecycle Task is open), or null. */
  carried(s: OrchState, runId: string): Reply | null
  /** task-create's check of `--reviewer-model-profile` (command.ts reviewerOnModelProfile): the reviewer on the profile,
   *  by its id, or the refusal (no OpenCode reviewer, a profile that cannot be named here). */
  reviewerModelProfile(
    reviewer: NonNullable<Task['reviewer']> | undefined,
    named: string
  ): Promise<{ ok: true; reviewer?: NonNullable<Task['reviewer']> } | { ok: false; reply: Reply }>
  /** The id of the model profile `named` names, by id or name, archived included, for comparing a retry (keyedAnswer);
   *  null when the store does not have it or cannot be read. */
  modelProfileIdOf(named: string): Promise<string | null>
  commit(r: Res<Task>): Promise<Reply>
}

/** `tasks delegate`, all of it: 201 `{ task, placedBy: 'astera' }` for a new Task, 200 `{ task, deduplicated: true }`
 *  for a key already used for the same request. */
export async function delegateTask(io: DelegatePorts, args: Record<string, unknown>): Promise<Reply> {
  const parsed = parseDelegation(args)
  if (!parsed.ok) return parsed.reply
  const req = parsed.req
  const s = io.state()
  // Run ids only: a Job id is no Run, and the latest Run it would mean is not the caller's to guess
  if (!s.runs.some((r) => r.id === req.runId)) return notFound(`unknown run: ${req.runId}`)
  const who = delegatorRefusal(s, io.caller, req.runId)
  if (who) return who
  // A retry is answered before anything is asked again: the agent it named may be gone since, and the Task stands. Only
  // the ids of the model profiles it names are read, to compare them; a profile archived since still compares.
  const again = await keyedAnswer(s, req, io.modelProfileIdOf)
  if (again) return again
  const target = await io.target(req.runId, req.target, req.modelProfile)
  if (!target.ok) return target.reply
  const workers = await io.eligible(req.runId, 'worker')
  if (!Array.isArray(workers)) return workers
  const refs = target.externalAgentId !== undefined ? [target.externalAgentId] : (target.accountIds ?? [])
  const unfit = eligibilityRefusal(workers, refs, 'worker')
  if (unfit) return unfit
  let reviewer: NonNullable<Task['reviewer']> | undefined
  if (req.reviewer !== undefined) {
    const named = req.reviewer
    let ids: string[] | undefined
    if ('accounts' in named) {
      // Checked as `--agent`'s accounts are: each one Astera holds, of one provider
      const checked = await io.accounts(named.accounts, '--reviewer')
      if (!checked.ok) return checked.reply
      ids = checked.ids
    }
    const reviewers = await io.eligible(req.runId, 'reviewer')
    if (!Array.isArray(reviewers)) return reviewers
    const refused = eligibilityRefusal(reviewers, 'accounts' in named ? (ids ?? []) : [named.externalAgentId], 'reviewer')
    if (refused) return refused
    reviewer = reviewerOf(named, ids)
  }
  if (req.reviewerModelProfile !== undefined) {
    const on = await io.reviewerModelProfile(reviewer, req.reviewerModelProfile)
    if (!on.ok) return on.reply
    reviewer = on.reviewer
  }
  if (req.validate !== undefined) {
    const refused = await io.checks(req.runId, req.validate)
    if (refused) return refused
  }
  // The state again: the checks above awaited, and a second delegate with this key may have landed meanwhile
  const latest = io.state()
  const raced = await keyedAnswer(latest, req, io.modelProfileIdOf)
  if (raced) return raced
  const carried = io.carried(latest, req.runId)
  if (carried) return carried
  const made = createTask(
    latest,
    {
      runId: req.runId,
      title: req.title,
      spec: req.spec,
      deps: req.deps,
      ...(target.accountIds !== undefined ? { accountIds: target.accountIds } : {}),
      ...(target.externalAgentId !== undefined ? { externalAgentId: target.externalAgentId } : {}),
      ...(target.agentProfileId !== undefined ? { agentProfileId: target.agentProfileId } : {}),
      ...(target.modelProfileId !== undefined ? { modelProfileId: target.modelProfileId } : {}),
      ...(io.callerBoxed ? { sandboxed: true } : {}),
      ...(req.review ? { reviewRequested: true } : {}),
      ...(req.acceptance !== undefined ? { acceptanceCriteria: req.acceptance } : {}),
      ...(req.validate !== undefined ? { validateConfigIds: req.validate } : {}),
      delegation: { by: io.caller.agent ? io.caller.sessionId : 'person', ...(req.key !== undefined ? { key: req.key } : {}), at: io.now },
      ...(reviewer !== undefined ? { reviewer } : {}),
      ...(req.requireDifferentModel ? { requireDifferentModel: true as const } : {}),
      hostPlaced: true
    },
    io.now
  )
  const reply = await io.commit(made)
  if (reply.status !== 200) return reply
  return { status: 201, body: { task: reply.body, placedBy: 'astera' } }
}

