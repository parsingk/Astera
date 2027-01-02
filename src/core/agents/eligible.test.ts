import { afterEach, describe, it, expect } from 'vitest'
import { eligibleAgents } from './eligible'
import { agentRows } from './view'
import { emptyState, type OrchState } from '../orchestration/state'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { declaredAgentsOf, setDeclaredAgents } from './declared'

const AGY: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
// An invented agent: nothing in the code knows it, and it is a candidate all the same
const BEEF: ExternalReviewer = { id: 'ext_0000beef', name: 'Beef', command: '/opt/beef', args: ['--acp'] }
const ACCOUNTS = [
  { id: 'acc_c1', provider: 'claude' as const },
  { id: 'acc_x1', provider: 'codex' as const },
  { id: 'acc_c2', provider: 'claude' as const }
]
const rows = (regs: ExternalReviewer[] = [AGY, BEEF]) => agentRows({ accounts: ACCOUNTS, registrations: regs, platform: 'win32', trusted: new Set() })
const withRun = (sandboxed: boolean): OrchState => ({
  ...emptyState(),
  jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', ...(sandboxed ? { sandboxed: true } : {}) } as OrchState['jobs'][number]],
  runs: [{ id: 'run_1', jobId: 'job_1' } as OrchState['runs'][number]]
})

describe('eligibleAgents', () => {
  it('lists worker, reviewer and coordinator, never interactive, one entry per account and per registration', () => {
    const r = eligibleAgents(emptyState(), { rows: rows(), callerSandboxed: false })
    expect(new Set(r.map((e) => e.role))).toEqual(new Set(['worker', 'reviewer', 'coordinator']))
    const claude = r.filter((e) => e.agentId === 'claude' && e.role === 'worker')
    expect(claude.map((e) => e.ref)).toEqual(['acc_c1', 'acc_c2'])
    expect(claude[0].instance).toEqual({ kind: 'account', provider: 'claude', accountIds: ['acc_c1'] })
    expect(r.find((e) => e.ref === 'ext_0a1b2c3d' && e.role === 'worker')?.instance).toMatchObject({ kind: 'external', id: 'ext_0a1b2c3d' })
    // A catalog row with no instance (opencode here) has nothing to reference
    expect(r.some((e) => e.agentId === 'opencode')).toBe(false)
  })

  it('in a Run of a sandboxed Job every external instance is ineligible with the sandbox reason, accounts stay eligible', () => {
    const r = eligibleAgents(withRun(true), { runId: 'run_1', role: 'worker', rows: rows(), callerSandboxed: false })
    const ext = r.filter((e) => e.instance.kind === 'external')
    expect(ext.length).toBe(2)
    for (const e of ext) {
      expect(e.eligible).toBe(false)
      expect(e.reason).toMatch(/sandbox/)
    }
    expect(r.filter((e) => e.instance.kind === 'account').every((e) => e.eligible)).toBe(true)
    const open = eligibleAgents(withRun(false), { runId: 'run_1', role: 'worker', rows: rows(), callerSandboxed: false })
    expect(open.find((e) => e.ref === 'ext_0000beef')?.eligible).toBe(true)
  })

  it('lists a terminal and a chat coordinator entry for each registered agent', () => {
    const r = eligibleAgents(withRun(false), { runId: 'run_1', role: 'coordinator', rows: rows(), callerSandboxed: false })
    const agy = r.filter((e) => e.ref === 'ext_0a1b2c3d')
    expect(agy.map((e) => e.kind).sort()).toEqual(['chat', 'terminal'])
    expect(agy.every((e) => e.eligible)).toBe(true)
    const beef = r.filter((e) => e.ref === 'ext_0000beef')
    expect(beef.find((e) => e.kind === 'terminal')).toMatchObject({ eligible: false, reason: expect.stringMatching(/^no terminal session: /) })
    expect(beef.find((e) => e.kind === 'chat')).toMatchObject({ eligible: true, status: 'unverified' })
    expect(r.filter((e) => e.instance.kind === 'account').every((e) => !('kind' in e))).toBe(true)
  })

  // Universal agents Task 18: a Task of a Job's plan names its reviewer before the Job has a Run
  it('a Job id is read by that Job’s own sandbox, as for its Runs', () => {
    const plan = (sandboxed: boolean): OrchState => ({ ...withRun(sandboxed), runs: [] })
    const boxed = eligibleAgents(plan(true), { runId: 'job_1', role: 'reviewer', rows: rows(), callerSandboxed: false })
    expect(boxed.find((e) => e.ref === 'ext_0000beef')).toMatchObject({ eligible: false, reason: expect.stringMatching(/sandbox/) })
    const open = eligibleAgents(plan(false), { runId: 'job_1', role: 'reviewer', rows: rows(), callerSandboxed: false })
    expect(open.find((e) => e.ref === 'ext_0000beef')?.eligible).toBe(true)
  })

  // Universal agents Task 18 ruling: a status short of supported says why, in a field of its own, beside `reason`
  it('carries the catalog role status reason whenever the status is not supported, apart from why it is not eligible', () => {
    const r = eligibleAgents(withRun(true), { runId: 'run_1', rows: rows(), callerSandboxed: false })
    const supported = r.find((e) => e.ref === 'acc_c1' && e.role === 'reviewer')!
    expect(supported).toMatchObject({ eligible: true, status: 'supported' })
    expect('statusReason' in supported).toBe(false)
    // Eligible and unverified: the catalog's reason, and no `reason`, which stays the why-not
    const open = eligibleAgents(withRun(false), { runId: 'run_1', role: 'reviewer', rows: rows(), callerSandboxed: false })
    const custom = open.find((e) => e.ref === 'ext_0000beef')!
    expect(custom).toMatchObject({ eligible: true, status: 'unverified', statusReason: 'contract tests only' })
    expect('reason' in custom).toBe(false)
    // Ineligible for the sandbox: a supported one says only why not, an unverified one both, each its own
    expect(r.find((e) => e.ref === 'ext_0a1b2c3d' && e.role === 'reviewer')).toMatchObject({
      eligible: false,
      status: 'supported',
      reason: expect.stringMatching(/sandbox/)
    })
    expect(r.find((e) => e.ref === 'ext_0000beef' && e.role === 'reviewer')).toMatchObject({
      eligible: false,
      status: 'unverified',
      statusReason: 'contract tests only',
      reason: expect.stringMatching(/sandbox/)
    })
    // Unsupported: the catalog's reason for it
    const coord = r.find((e) => e.ref === 'ext_0000beef' && e.role === 'coordinator' && e.kind === 'terminal')!
    expect(coord).toMatchObject({ eligible: false, status: 'unsupported', statusReason: expect.stringMatching(/chat session/) })
    for (const e of r) expect(e.status === 'supported' ? e.statusReason === undefined : typeof e.statusReason === 'string').toBe(true)
  })

  it('a sandboxed caller cannot delegate work to an external agent', () => {
    const r = eligibleAgents(emptyState(), { role: 'worker', rows: rows(), callerSandboxed: true })
    expect(r.find((e) => e.ref === 'ext_0000beef')).toMatchObject({ eligible: false, reason: expect.stringMatching(/sandbox/) })
  })

  it('a custom registration is a worker and reviewer candidate with no code change, its status the catalog unchanged', () => {
    const r = eligibleAgents(emptyState(), { rows: rows(), callerSandboxed: false })
    for (const role of ['worker', 'reviewer'] as const) {
      const e = r.find((x) => x.agentId === 'custom.ext_0000beef' && x.role === role)
      expect(e).toMatchObject({ ref: 'ext_0000beef', eligible: true, status: 'unverified' })
    }
  })

  it('role coordinator lists the claude and codex accounts and the registered terminal agent, and no other external agent', () => {
    const r = eligibleAgents(emptyState(), { role: 'coordinator', rows: rows(), callerSandboxed: false })
    const ok = r.filter((e) => e.eligible && e.kind !== 'chat')
    expect(new Set(ok.map((e) => e.agentId))).toEqual(new Set(['claude', 'codex', 'google-antigravity']))
    expect(ok.map((e) => e.ref).sort()).toEqual(['acc_c1', 'acc_c2', 'acc_x1', 'ext_0a1b2c3d'])
    // Antigravity's own terminal session coordinates, with a real-account run (2027-01-02); the custom registration stays out
    expect(ok.find((e) => e.agentId === 'google-antigravity')).toMatchObject({ status: 'supported' })
    expect(r.find((e) => e.ref === 'ext_0000beef' && e.role === 'coordinator' && e.kind === 'terminal')).toMatchObject({ eligible: false })
    const no = r.filter((e) => !e.eligible)
    expect(no.length).toBeGreaterThan(0)
    for (const e of no) expect(e.reason).toBeTruthy()
  })

  it('sorts eligible first, then catalog order, role order and ref, and is stable', () => {
    const a = eligibleAgents(withRun(true), { runId: 'run_1', rows: rows(), callerSandboxed: false })
    const firstIneligible = a.findIndex((e) => !e.eligible)
    expect(a.slice(firstIneligible).every((e) => !e.eligible)).toBe(true)
    expect(a.slice(0, firstIneligible).every((e) => e.eligible)).toBe(true)
    const eligibleKeys = a.slice(0, firstIneligible).map((e) => `${e.agentId}/${e.role}/${e.ref}`)
    expect(eligibleKeys.slice(0, 6)).toEqual([
      'claude/worker/acc_c1',
      'claude/worker/acc_c2',
      'claude/reviewer/acc_c1',
      'claude/reviewer/acc_c2',
      'claude/coordinator/acc_c1',
      'claude/coordinator/acc_c2'
    ])
    expect(a.findIndex((e) => e.agentId === 'codex')).toBeGreaterThan(a.findIndex((e) => e.agentId === 'claude'))
    expect(eligibleAgents(withRun(true), { runId: 'run_1', rows: rows(), callerSandboxed: false })).toEqual(a)
  })
})

// Provider plugin SDK §7: a registration of a declared agent is a candidate for the roles its plugin claims and its sides allow
describe('eligibleAgents, declared agents', () => {
  const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker'], acp: { args: ['acp'] } }
  const MOCK_REG: ExternalReviewer = { id: 'ext_0000f00d', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' }
  const GONE_REG: ExternalReviewer = { id: 'ext_0000dead', name: 'Gone', command: '', args: [], plugin: '@acme/gone:mock' }
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('lists one for the worker role it claims, unverified, and not for a role it does not claim; an orphan for none', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [mock] } }] }))
    const r = eligibleAgents(emptyState(), { rows: agentRows({ accounts: [], registrations: [MOCK_REG, GONE_REG], platform: 'win32', trusted: new Set([MOCK_REG.id]) }), callerSandboxed: false })
    const mine = r.filter((e) => e.ref === MOCK_REG.id)
    expect(mine.find((e) => e.role === 'worker')).toMatchObject({ agentId: '@acme/mock-agents:mock', eligible: true, status: 'unverified' })
    expect(mine.find((e) => e.role === 'reviewer')).toMatchObject({ eligible: false, statusReason: 'the plugin does not claim this role' })
    const gone = r.filter((e) => e.ref === GONE_REG.id)
    expect(gone.length).toBeGreaterThan(0)
    for (const e of gone) expect(e.eligible, e.role).toBe(false)
  })
})
