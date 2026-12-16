// Model profiles on Tasks, Jobs and reviewers (design 3.7): `tasks add` / `task-create`, `tasks delegate` and `jobs create`
// name a profile by id or name, stored by its id; a Task made for an OpenCode external agent with none takes its Job's,
// with no collaboration check (the person picked it for the Job). Refused, in the codes of sessions create: a remote
// controller (UNSUPPORTED runtime), a profile nobody made (UNKNOWN 404), an archived one (ARCHIVED 409), a worker or
// reviewer that is not an OpenCode external agent (UNSUPPORTED agent), and an agent naming one not allowed in
// collaboration (NOT_ALLOWED 403). The store is a stub; the agents are the Host's own over two registrations.
import { describe, it, expect, vi } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { createHostAgents } from '../../host/agents'
import type { ExternalReviewer } from '../settings/externalReviewers'
import type { ModelProfile, ModelProfilesPort } from '../modelProfiles/types'
import type { Job, Task } from './types'
import type { LaunchGate } from '../agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

const NOW = '2026-12-13T00:00:00.000Z'
const OPENCODE: ExternalReviewer = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }

const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'mp_0123456789ab',
  revision: 1,
  name: 'GPT OSS',
  agentProviderId: 'opencode',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  runtimeId: 'local',
  authKind: 'local-no-auth',
  endpoint: { baseUrl: 'http://127.0.0.1:11434' },
  billingKind: 'local',
  allowInCollaboration: true,
  status: 'active',
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})
const GPT = profileOf()
const PRIVATE = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Private', allowInCollaboration: false })
const OLD = profileOf({ id: 'mp_bbbbbbbbbbbb', name: 'Old', status: 'archived', archivedAt: NOW })

type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin'; principal?: never }
const person: Caller = { sessionId: '', role: 'cli' }
const agent: Caller = { sessionId: 'sess_agent', role: 'cli' }
const remote = { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'full-control', kind: 'person' } as never }

/** A Job and its Run, driven by the session `drv` from outside (so it may delegate there), the Job's model profile
 *  `jobProfile` when given. */
const jobState = (job: Partial<Job> = {}): OrchState => ({
  ...emptyState(),
  jobs: [{ id: 'jD', objective: 'o', cwd: 'D:/p', createdAt: NOW, ...job }],
  runs: [{ id: 'rD', jobId: 'jD', ordinal: 1, createdAt: NOW, externalCoordinatorSessionId: 'sess_agent' }]
})

function setup(initial: OrchState = jobState(), o: { port?: false; agents?: false | 'list-fails' } = {}) {
  const box = { state: initial }
  const read = vi.fn(async () => ({ version: 1 as const, profiles: [GPT, PRIVATE, OLD], allowedEndpoints: [] }))
  const port: ModelProfilesPort = { read, check: vi.fn(async () => ({ ok: true as const })) }
  const deps = {
    getState: () => box.state,
    setState: async (next: OrchState) => void (box.state = next),
    now: () => NOW,
    listAccounts: () => [{ id: 'acc1', label: 'one', provider: 'codex' as const }],
    ...(o.agents === false
      ? {}
      : o.agents === 'list-fails'
        ? { agents: { command: async () => ({ status: 500, body: { error: 'the agents could not be read' } }) } }
        : {
          agents: createHostAgents({
            checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
            registrations: async () => [OPENCODE, AGY],
            platform: 'win32',
            env: () => ({}),
            spawn: () => {
              throw new Error('nothing may be started')
            },
            clientVersion: 'test',
            launch: OPEN_GATE,
            trusted: async (all) => new Set(all.map((r) => r.id))
          })
        }),
    ...(o.port === false ? {} : { modelProfiles: port })
  } as unknown as OrchServerDeps
  const as = (caller: Caller, cmd: string, args: Record<string, unknown>) => handleCommand(deps, caller as never, cmd, args)
  const tasks = (): Task[] => box.state.tasks
  return { deps, as, read, tasks, state: () => box.state }
}
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>
const taskOf = (r: { body: unknown }): Task => r.body as Task

describe('task-create --model-profile', () => {
  it('stores the profile by its id for an OpenCode external agent, named by id or by name', async () => {
    const { as } = setup()
    const byId = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })
    expect(byId.status, JSON.stringify(byId.body)).toBe(200)
    expect(taskOf(byId)).toMatchObject({ externalAgentId: OPENCODE.id, modelProfileId: GPT.id })
    const byName = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: 'gpt oss' })
    expect(taskOf(byName).modelProfileId).toBe(GPT.id)
  })

  it('is the same through tasks add, the public name', async () => {
    const { as } = setup()
    const r = await as(person, 'tasks-add', { run: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.name })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r).modelProfileId).toBe(GPT.id)
  })

  it('is MODEL_PROFILE_UNSUPPORTED (agent) for an external agent that is not OpenCode, and for a Task on accounts', async () => {
    const { as, tasks } = setup()
    const agy = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: AGY.id, modelProfile: GPT.id })
    expect(agy.status).toBe(400)
    expect(body(agy)).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' })
    const accounts = await as(person, 'task-create', { runId: 'rD', spec: 's', account: 'acc1', modelProfile: GPT.id })
    expect(accounts.status).toBe(400)
    expect(body(accounts)).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' })
    expect(tasks()).toEqual([])
  })

  it('is UNKNOWN (404) for a profile nobody made or on a caller with no store, ARCHIVED (409) for an archived one, and 400 with no value', async () => {
    const { as, tasks } = setup()
    const unknown = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: 'mp_000000000000' })
    expect(unknown.status).toBe(404)
    expect(body(unknown).code).toBe('MODEL_PROFILE_UNKNOWN')
    const archived = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: 'old' })
    expect(archived.status).toBe(409)
    expect(body(archived).code).toBe('MODEL_PROFILE_ARCHIVED')
    for (const v of ['', true, 5]) expect((await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: v })).status, String(v)).toBe(400)
    const none = setup(jobState(), { port: false })
    const r = await none.as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })
    expect(r.status).toBe(404)
    expect(body(r).code).toBe('MODEL_PROFILE_UNKNOWN')
    expect([...tasks(), ...none.tasks()]).toEqual([])
  })

  it('is UNSUPPORTED (runtime) from a remote controller', async () => {
    const { as, tasks } = setup()
    const r = await as(remote as never, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })
    expect(r.status).toBe(400)
    expect(body(r)).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'runtime' })
    expect(tasks()).toEqual([])
  })

  it('is NOT_ALLOWED (403) when an agent names a profile not allowed in collaboration; a person may', async () => {
    const { as, tasks } = setup()
    const r = await as(agent, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: PRIVATE.name })
    expect(r.status).toBe(403)
    expect(body(r).code).toBe('MODEL_PROFILE_NOT_ALLOWED')
    expect(tasks()).toEqual([])
    expect((await as(agent, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })).status).toBe(200)
    expect((await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: PRIVATE.id })).status).toBe(200)
  })

  it("takes its Job's profile when it names none and its agent is OpenCode, with no collaboration check, even from an agent", async () => {
    const { as, read } = setup(jobState({ modelProfileId: PRIVATE.id }))
    const fromAgent = await as(agent, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id })
    expect(fromAgent.status, JSON.stringify(fromAgent.body)).toBe(200)
    expect(taskOf(fromAgent).modelProfileId).toBe(PRIVATE.id)
    // A plan's Task (a Job id) takes it too
    const planned = await as(person, 'task-create', { runId: 'jD', spec: 's', externalAgent: OPENCODE.id })
    expect(taskOf(planned)).toMatchObject({ jobId: 'jD', modelProfileId: PRIVATE.id })
    // Not read: the Job holds it
    expect(read).not.toHaveBeenCalled()
    // An agent that is not OpenCode and a Task on accounts take nothing
    expect(taskOf(await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: AGY.id })).modelProfileId).toBeUndefined()
    expect(taskOf(await as(person, 'task-create', { runId: 'rD', spec: 's', account: 'acc1' })).modelProfileId).toBeUndefined()
    // One it names beats the Job's
    expect(taskOf(await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })).modelProfileId).toBe(GPT.id)
  })

  it('a Run started from the plan copies the model profile of its Tasks and of their reviewer', async () => {
    const { as, state } = setup(jobState({ modelProfileId: GPT.id }))
    const planned = await as(person, 'task-create', { runId: 'jD', spec: 's', externalAgent: OPENCODE.id, reviewer: OPENCODE.id, reviewerModelProfile: PRIVATE.id })
    expect(planned.status, JSON.stringify(planned.body)).toBe(200)
    const { startJobRun } = await import('./state')
    const started = startJobRun(state(), 'jD', NOW)
    if (!started.ok) throw new Error(started.error)
    const copy = started.state.tasks.find((t) => t.runId === started.value.id)!
    expect(copy).toMatchObject({ modelProfileId: GPT.id, reviewer: { agentId: OPENCODE.id, modelProfileId: PRIVATE.id } })
  })
})

describe('task-create --reviewer ext_x --reviewer-model-profile', () => {
  it('stores reviewer: { agentId, modelProfileId } for an OpenCode reviewer, by id or name', async () => {
    const { as } = setup()
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', account: 'acc1', reviewer: OPENCODE.id, reviewerModelProfile: 'GPT OSS' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r).reviewer).toEqual({ agentId: OPENCODE.id, modelProfileId: GPT.id })
    // None named: the reviewer as before
    const plain = await as(person, 'task-create', { runId: 'rD', spec: 's', account: 'acc1', reviewer: OPENCODE.id })
    expect(taskOf(plain).reviewer).toEqual({ agentId: OPENCODE.id })
  })

  it('is refused with the same codes: no OpenCode reviewer, unknown, archived, a remote controller, an agent naming one not allowed', async () => {
    const { as, tasks } = setup()
    const cases: Array<[Caller, Record<string, unknown>, number, Record<string, unknown>]> = [
      [person, { reviewer: AGY.id, reviewerModelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [person, { reviewer: 'acc1', reviewerModelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [person, { reviewerModelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [person, { reviewer: OPENCODE.id, reviewerModelProfile: 'mp_000000000000' }, 404, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [person, { reviewer: OPENCODE.id, reviewerModelProfile: OLD.id }, 409, { code: 'MODEL_PROFILE_ARCHIVED' }],
      [remote as never, { reviewer: OPENCODE.id, reviewerModelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'runtime' }],
      [agent, { reviewer: OPENCODE.id, reviewerModelProfile: PRIVATE.id }, 403, { code: 'MODEL_PROFILE_NOT_ALLOWED' }]
    ]
    for (const [caller, extra, status, expected] of cases) {
      const r = await as(caller, 'task-create', { runId: 'rD', spec: 's', account: 'acc1', ...extra })
      expect(r.status, JSON.stringify(extra)).toBe(status)
      expect(body(r), JSON.stringify(extra)).toMatchObject(expected)
    }
    expect((await as(person, 'task-create', { runId: 'rD', spec: 's', account: 'acc1', reviewer: OPENCODE.id, reviewerModelProfile: '' })).status).toBe(400)
    expect(tasks()).toEqual([])
  })
})

describe('tasks-delegate --model-profile and --reviewer-model-profile', () => {
  it('stores both by id, through the same checks', async () => {
    const { as } = setup()
    const r = await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: OPENCODE.id, modelProfile: GPT.name, reviewer: OPENCODE.id, reviewerModelProfile: GPT.id })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect((body(r).task as Task)).toMatchObject({ externalAgentId: OPENCODE.id, modelProfileId: GPT.id, reviewer: { agentId: OPENCODE.id, modelProfileId: GPT.id } })
  })

  it("takes its Job's profile when it names none, and refuses what task-create refuses", async () => {
    const inherited = setup(jobState({ modelProfileId: PRIVATE.id }))
    const r = await inherited.as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: OPENCODE.id })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect((body(r).task as Task).modelProfileId).toBe(PRIVATE.id)
    const { as, tasks } = setup()
    const cases: Array<[Caller, Record<string, unknown>, number, Record<string, unknown>]> = [
      [agent, { agent: AGY.id, modelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [agent, { agent: 'acc1', modelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [agent, { agent: OPENCODE.id, modelProfile: 'nope' }, 404, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [agent, { agent: OPENCODE.id, modelProfile: OLD.name }, 409, { code: 'MODEL_PROFILE_ARCHIVED' }],
      [agent, { agent: OPENCODE.id, modelProfile: PRIVATE.id }, 403, { code: 'MODEL_PROFILE_NOT_ALLOWED' }],
      [agent, { agent: OPENCODE.id, reviewer: AGY.id, reviewerModelProfile: GPT.id }, 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [agent, { agent: OPENCODE.id, reviewer: OPENCODE.id, reviewerModelProfile: PRIVATE.id }, 403, { code: 'MODEL_PROFILE_NOT_ALLOWED' }]
    ]
    for (const [caller, extra, status, expected] of cases) {
      const res = await as(caller, 'tasks-delegate', { run: 'rD', objective: 'o', ...extra })
      expect(res.status, JSON.stringify(extra)).toBe(status)
      expect(body(res), JSON.stringify(extra)).toMatchObject(expected)
    }
    expect((await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: OPENCODE.id, modelProfile: '' })).status).toBe(400)
    expect(tasks()).toEqual([])
  })
})

// Fix round 1: a retry with the same --key and other model profiles is another delegation (409, as the docs say); the
// same profiles, by id or name, and an inherited one asked again without naming it, are the same one (200, deduplicated)
describe('tasks-delegate --key with model profiles', () => {
  const first = { run: 'rD', objective: 'o', agent: OPENCODE.id, key: 'k1' }
  it('answers a retry naming the same profiles, by id or by name, and refuses one naming others or none', async () => {
    const { as, tasks } = setup()
    const made = await as(person, 'tasks-delegate', { ...first, modelProfile: GPT.id, reviewer: OPENCODE.id, reviewerModelProfile: GPT.id })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    const same = await as(person, 'tasks-delegate', { ...first, modelProfile: 'gpt oss', reviewer: OPENCODE.id, reviewerModelProfile: GPT.name })
    expect(same.status, JSON.stringify(same.body)).toBe(200)
    expect(body(same).deduplicated).toBe(true)
    const others: Array<Record<string, unknown>> = [
      { modelProfile: PRIVATE.id, reviewer: OPENCODE.id, reviewerModelProfile: GPT.id },
      { reviewer: OPENCODE.id, reviewerModelProfile: GPT.id },
      { modelProfile: GPT.id, reviewer: OPENCODE.id, reviewerModelProfile: PRIVATE.id },
      { modelProfile: GPT.id, reviewer: OPENCODE.id },
      { modelProfile: 'nope', reviewer: OPENCODE.id, reviewerModelProfile: GPT.id }
    ]
    for (const extra of others) {
      const r = await as(person, 'tasks-delegate', { ...first, ...extra })
      expect(r.status, JSON.stringify(extra)).toBe(409)
      expect(String(body(r).error), JSON.stringify(extra)).toContain('k1')
    }
    expect(tasks()).toHaveLength(1)
  })

  it("answers a retry that again names none in a Job whose profile the Task took, and refuses one naming another", async () => {
    const { as, tasks } = setup(jobState({ modelProfileId: GPT.id }))
    const made = await as(person, 'tasks-delegate', first)
    expect((body(made).task as Task).modelProfileId).toBe(GPT.id)
    expect((await as(person, 'tasks-delegate', first)).status).toBe(200)
    expect((await as(person, 'tasks-delegate', { ...first, modelProfile: PRIVATE.id })).status).toBe(409)
    expect(tasks()).toHaveLength(1)
  })

  it('a Task made with no profile is not the same as a retry that names one', async () => {
    const { as } = setup()
    expect((await as(person, 'tasks-delegate', first)).status).toBe(201)
    expect((await as(person, 'tasks-delegate', { ...first, modelProfile: GPT.id })).status).toBe(409)
    expect((await as(person, 'tasks-delegate', first)).status).toBe(200)
  })
})

describe('jobs create --model-profile', () => {
  it("stores the Job's model profile by its id, by id or name, through run-create", async () => {
    const { as, state } = setup(emptyState())
    const r = await as(person, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: 'gpt oss' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).modelProfileId).toBe(GPT.id)
    expect(state().jobs[0].modelProfileId).toBe(GPT.id)
    const plain = await as(person, 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(state().jobs.find((j) => j.id === body(plain).id)?.modelProfileId).toBeUndefined()
  })

  it('is refused for an unknown or archived profile, from a remote controller, and for an agent naming one not allowed', async () => {
    const { as, state } = setup(emptyState())
    expect(body(await as(person, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: 'nope' }))).toMatchObject({ code: 'MODEL_PROFILE_UNKNOWN' })
    expect(body(await as(person, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: OLD.id }))).toMatchObject({ code: 'MODEL_PROFILE_ARCHIVED' })
    expect(body(await as(remote as never, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: GPT.id }))).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'runtime' })
    expect(body(await as(agent, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: PRIVATE.id }))).toMatchObject({ code: 'MODEL_PROFILE_NOT_ALLOWED' })
    expect((await as(person, 'jobs-create', { objective: 'o', cwd: 'D:/p', modelProfile: '' })).status).toBe(400)
    expect(state().jobs).toEqual([])
  })
})

describe('tasks review --reviewer keeps a model profile only for the same agent', () => {
  it('keeps the stored modelProfileId when the same agent is named again, and drops it for another', async () => {
    const { reviewKept } = await import('./reviewRequest')
    expect(reviewKept({ agentId: OPENCODE.id, modelProfileId: GPT.id }, { agentId: OPENCODE.id })).toEqual({ agentId: OPENCODE.id, modelProfileId: GPT.id })
    expect(reviewKept({ agentId: OPENCODE.id, modelProfileId: GPT.id }, { agentId: AGY.id })).toEqual({ agentId: AGY.id })
    expect(reviewKept({ agentId: OPENCODE.id, modelProfileId: GPT.id }, { accountIds: ['acc1'] })).toEqual({ accountIds: ['acc1'] })
    expect(reviewKept(undefined, { agentId: OPENCODE.id })).toEqual({ agentId: OPENCODE.id })
  })
})

describe('dispatch-show carries the model an attempt ran on', () => {
  it('has modelBinding on the Dispatch JSON', async () => {
    const binding = { profileId: GPT.id, revision: 1, name: GPT.name, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local' as const, authKind: 'local-no-auth' as const }
    const s = jobState()
    const { as } = setup({
      ...s,
      tasks: [{ id: 'tsk_1', runId: 'rD', title: 't', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, externalAgentId: OPENCODE.id }],
      dispatches: [
        { id: 'dsp_1', taskId: 'tsk_1', provider: 'claude', accountId: '', sessionId: 'acp:0a1b2c3d', cwd: 'D:/p', specPath: '', startedAt: NOW, workerState: 'ready', retained: false, externalAgent: { id: OPENCODE.id, name: 'OpenCode' }, modelBinding: binding }
      ]
    })
    const r = await as(person, 'dispatch-show', { task: 'tsk_1' })
    expect(r.status).toBe(200)
    expect((r.body as Array<Record<string, unknown>>)[0].modelBinding).toEqual(binding)
  })
})

// Fix round 1: the app's own copy of the command layer has no agents, so it cannot tell whether an agent is OpenCode. A Task
// for an external agent in a Job with a model profile is refused there rather than stored without the profile; the window
// sends such a Task to the Host (needsHostModelProfiles), so this only guards a path that should never be taken.
describe('a command layer without the agents', () => {
  it("refuses a Task for an external agent in a Job with a model profile, and stores nothing", async () => {
    const { as, tasks } = setup(jobState({ modelProfileId: GPT.id }), { agents: false })
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id })
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(String(body(r).error)).toContain(OPENCODE.id)
    expect(tasks()).toHaveLength(0)
  })

  it('makes it as before in a Job without one', async () => {
    const { as } = setup(jobState(), { agents: false })
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r)).not.toHaveProperty('modelProfileId')
  })
})

// Fix round 2: on the Host too, an agent list that cannot be read (agents-list answers 500), or that does not list the
// agent, cannot confirm whether the agent is OpenCode: a Task that would run on a model profile, its Job's or one it
// names, is refused rather than stored without it. A Task in a Job without one is not asked.
describe('an agent whose registration cannot be confirmed', () => {
  it("refuses a Task for it in a Job with a model profile when the agent list cannot be read, and stores nothing", async () => {
    const { as, tasks } = setup(jobState({ modelProfileId: GPT.id }), { agents: 'list-fails' })
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id })
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(String(body(r).error)).toContain('the agent list could not be read')
    expect(tasks()).toHaveLength(0)
  })

  it('refuses a Task naming a model profile when the agent list cannot be read', async () => {
    const { as, tasks } = setup(jobState(), { agents: 'list-fails' })
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id, modelProfile: GPT.id })
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(String(body(r).error)).toContain('the agent list could not be read')
    expect(tasks()).toHaveLength(0)
  })

  it('refuses a Task for an agent the list does not have, in a Job with a model profile or naming one', async () => {
    const { as, tasks } = setup(jobState({ modelProfileId: GPT.id }))
    for (const extra of [{}, { modelProfile: GPT.id }]) {
      const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: 'ext_0000dead', ...extra })
      expect(r.status, JSON.stringify(extra)).toBe(409)
      expect(String(body(r).error), JSON.stringify(extra)).toContain('ext_0000dead')
    }
    expect(tasks()).toHaveLength(0)
  })

  it('makes a Task in a Job without a model profile as before, the list unread', async () => {
    const { as } = setup(jobState(), { agents: 'list-fails' })
    const r = await as(person, 'task-create', { runId: 'rD', spec: 's', externalAgent: OPENCODE.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r)).not.toHaveProperty('modelProfileId')
  })
})
