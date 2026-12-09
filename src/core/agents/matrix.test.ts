import { describe, it, expect } from 'vitest'
import { collaborationMatrix, matrixEntries } from './matrix'
import { eligibleAgents, type EligibleAgent } from './eligible'
import { BUILTIN_CATALOG } from './catalog'
import { EVIDENCE, type CollaborationRecord } from './evidence'
import { agentRows } from './view'
import { emptyState, type OrchState } from '../orchestration/state'
import type { ExternalReviewer } from '../settings/externalReviewers'
import type { Role } from './types'

const AGY: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
// An invented agent: nothing in the code knows it
const BEEF: ExternalReviewer = { id: 'ext_0000beef', name: 'Beef', command: '/opt/beef', args: ['--acp'] }
const ACCOUNTS = [
  { id: 'acc_c1', provider: 'claude' as const },
  { id: 'acc_x1', provider: 'codex' as const },
  { id: 'acc_c2', provider: 'claude' as const }
]
const rows = (regs: ExternalReviewer[] = [AGY], accounts = ACCOUNTS) => agentRows({ accounts, registrations: regs, platform: 'win32' })
const entries = (regs: ExternalReviewer[] = [AGY], s: OrchState = emptyState(), runId?: string) =>
  eligibleAgents(s, { ...(runId !== undefined ? { runId } : {}), rows: rows(regs), callerSandboxed: false })
const withCollaborations = (collaborations: CollaborationRecord[]): typeof EVIDENCE => Object.assign([...EVIDENCE], { collaborations })
const NONE = withCollaborations([])

/** A hand-made entry for a made-up agent: only what the matrix reads is meaningful. */
const entry = (agentId: string, role: Role, eligible: boolean, reason?: string): EligibleAgent => ({
  agentId,
  instance: { kind: 'external', id: `ext_${agentId}`, name: agentId, command: agentId, args: [] },
  role,
  eligible,
  status: eligible ? 'unverified' : 'unsupported',
  ...(eligible ? {} : { reason: reason ?? `${agentId} may not ${role}` }),
  ref: `ext_${agentId}`
})
/** Agents with the roles each may take; every other collaboration role is listed as not eligible. */
const made = (agents: Record<string, Role[]>): EligibleAgent[] =>
  Object.entries(agents).flatMap(([id, ok]) => (['worker', 'reviewer', 'coordinator'] as Role[]).map((role) => entry(id, role, ok.includes(role))))

const key = (p: { coordinator: string; worker: string }) => `${p.coordinator}>${p.worker}`

describe('collaborationMatrix', () => {
  it('the pairs are every agent as coordinator against every agent as worker, eligible exactly on C x W of the eligible sets', () => {
    const input = made({ a: ['coordinator', 'worker', 'reviewer'], b: ['coordinator', 'worker'], c: ['worker', 'reviewer'], d: ['reviewer'] })
    const m = collaborationMatrix(input, NONE)
    const agents = ['a', 'b', 'c', 'd']
    // Every directed pair, same-agent ones included, each once
    expect(new Set(m.pairs.map(key))).toEqual(new Set(agents.flatMap((c) => agents.map((w) => `${c}>${w}`))))
    expect(m.pairs).toHaveLength(16)
    // Eligible on the product of the sets the entries give, nothing else
    const C = [...new Set(input.filter((e) => e.role === 'coordinator' && e.eligible).map((e) => e.agentId))]
    const W = [...new Set(input.filter((e) => e.role === 'worker' && e.eligible).map((e) => e.agentId))]
    const product = new Set(C.flatMap((c) => W.map((w) => `${c}>${w}`)))
    expect(new Set(m.pairs.filter((p) => p.status === 'eligible').map(key))).toEqual(product)
    expect(m.pairs.find((p) => key(p) === 'a>a')).toMatchObject({ status: 'eligible' })
    for (const p of m.pairs) expect(p.status === 'eligible' ? p.reason === undefined : typeof p.reason === 'string').toBe(true)
    // Eligible pairs come first
    const firstBlocked = m.pairs.findIndex((p) => p.status === 'blocked')
    expect(m.pairs.slice(firstBlocked).every((p) => p.status === 'blocked')).toBe(true)
  })

  it('an invented agent adds its pairs and triples with no code change', () => {
    const before = made({ a: ['coordinator', 'worker', 'reviewer'], b: ['coordinator', 'worker', 'reviewer'] })
    const after = [...before, ...made({ zed: ['worker', 'reviewer'] })]
    const m0 = collaborationMatrix(before, NONE)
    const m1 = collaborationMatrix(after, NONE)
    expect(m0.pairs).toHaveLength(4)
    expect(m1.pairs).toHaveLength(9)
    const added = m1.pairs.filter((p) => p.coordinator === 'zed' || p.worker === 'zed')
    expect(added).toHaveLength(5)
    // zed works for a and b; as a coordinator it is blocked by its own reason
    expect(added.filter((p) => p.status === 'eligible').map(key).sort()).toEqual(['a>zed', 'b>zed'])
    for (const p of added.filter((x) => x.coordinator === 'zed')) expect(p).toMatchObject({ status: 'blocked', reason: 'coordinator: zed may not coordinator' })
    expect(m1.counts.eligiblePairs).toBe(m0.counts.eligiblePairs + 2)
    // and reviews every eligible pair
    expect(m1.triples.filter((t) => t.reviewer === 'zed')).toHaveLength(m1.counts.eligiblePairs)
  })

  it('a triple per eligible pair and eligible reviewer; a reviewer that is the worker is same-agent-separate-session', () => {
    const m = collaborationMatrix(made({ a: ['coordinator', 'worker', 'reviewer'], b: ['worker', 'reviewer'], c: ['worker'] }), NONE)
    // Eligible pairs a>a, a>b, a>c; reviewers a and b
    expect(m.triples).toHaveLength(3 * 2)
    for (const t of m.triples) {
      expect(m.pairs.find((p) => key(p) === key(t))?.status).toBe('eligible')
      expect(t.independence).toBe(t.reviewer === t.worker ? 'same-agent-separate-session' : 'cross-agent')
    }
    expect(m.triples.find((t) => t.worker === 'a' && t.reviewer === 'a')?.independence).toBe('same-agent-separate-session')
    expect(m.triples.find((t) => t.worker === 'b' && t.reviewer === 'b')?.independence).toBe('same-agent-separate-session')
    // The coordinator reviewing another agent's work is still cross-agent to that worker
    expect(m.triples.find((t) => t.coordinator === 'a' && t.worker === 'b' && t.reviewer === 'a')?.independence).toBe('cross-agent')
    expect(m.triples.some((t) => t.reviewer === 'c')).toBe(false)
  })

  it('one candidate per catalog agent, not per account: two Claude accounts make one claude', () => {
    const m = collaborationMatrix(entries(), NONE)
    expect(m.pairs.filter((p) => p.coordinator === 'claude' && p.worker === 'claude')).toHaveLength(1)
    expect(new Set(m.pairs.map((p) => p.coordinator))).toEqual(new Set(['claude', 'codex', 'google-antigravity']))
  })

  it('an ACP agent is a candidate coordinator, its pairs blocked with the reason its capability gives', () => {
    const m = collaborationMatrix(entries([AGY, BEEF]), NONE)
    const coordinated = m.pairs.filter((p) => p.coordinator === 'google-antigravity' || p.coordinator === 'custom.ext_0000beef')
    // Every worker, none dropped
    expect(coordinated).toHaveLength(2 * 4)
    const capability = BUILTIN_CATALOG.find((e) => e.id === 'google-antigravity')!.capabilities.roles.coordinator
    expect(capability.status).toBe('unsupported')
    for (const p of coordinated) {
      expect(p.status).toBe('blocked')
      expect(p.reason).toContain(`coordinator: ${capability.reason}`)
    }
    // As a worker it is eligible under a native coordinator
    expect(m.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'google-antigravity')).toMatchObject({ status: 'eligible' })
  })

  it('a pair blocked on both sides says both, and a worker ruled out by a sandboxed Job says why', () => {
    const boxed: OrchState = {
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', sandboxed: true } as OrchState['jobs'][number]],
      runs: [{ id: 'run_1', jobId: 'job_1' } as OrchState['runs'][number]]
    }
    const m = collaborationMatrix(entries([AGY], boxed, 'run_1'), NONE)
    expect(m.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'google-antigravity')).toMatchObject({
      status: 'blocked',
      reason: expect.stringMatching(/^worker: .*sandbox/)
    })
    const both = m.pairs.find((p) => p.coordinator === 'google-antigravity' && p.worker === 'google-antigravity')!
    expect(both.reason).toMatch(/^coordinator: .+; worker: .*sandbox/)
  })

  it('per-role real-account evidence alone verifies no pair; only a record of that pair does', () => {
    // Claude and Codex each coordinate and work with real-account records, and still no pair of them is verified
    for (const id of ['claude', 'codex'])
      for (const role of ['coordinator', 'worker'] as const)
        expect(EVIDENCE.some((r) => r.agentId === id && r.capability === `role:${role}` && r.evidence.kind === 'real-account')).toBe(true)
    const m = collaborationMatrix(entries(), EVIDENCE)
    for (const p of m.pairs) expect(p.verified).toBe('none')
    for (const t of m.triples) expect(t.verified).toBe('none')

    const recorded = collaborationMatrix(
      entries(),
      withCollaborations([
        { coordinator: 'claude', worker: 'codex', kind: 'real-account', ref: 'a real run' },
        { coordinator: 'claude', worker: 'codex', kind: 'contract', ref: 'a contract test' },
        { coordinator: 'codex', worker: 'google-antigravity', kind: 'contract', ref: 'a contract test' },
        { coordinator: 'claude', worker: 'google-antigravity', reviewer: 'codex', kind: 'contract', ref: 'a contract test with a review' }
      ])
    )
    const pair = (c: string, w: string) => recorded.pairs.find((p) => p.coordinator === c && p.worker === w)!
    expect(pair('claude', 'codex').verified).toBe('real-account')
    expect(pair('codex', 'google-antigravity').verified).toBe('contract')
    // A triple's record shows its pair ran too
    expect(pair('claude', 'google-antigravity').verified).toBe('contract')
    // The other direction is another pair
    expect(pair('codex', 'claude').verified).toBe('none')
    const triple = (c: string, w: string, r: string) => recorded.triples.find((t) => t.coordinator === c && t.worker === w && t.reviewer === r)!
    expect(triple('claude', 'google-antigravity', 'codex').verified).toBe('contract')
    expect(triple('claude', 'google-antigravity', 'claude').verified).toBe('none')
    // A pair's record shows no reviewer ran
    expect(triple('claude', 'codex', 'google-antigravity').verified).toBe('none')
  })

  it('counts the eligible pairs, and each of them is real-account, contract or unverified exactly once', () => {
    const m = collaborationMatrix(
      entries([AGY, BEEF]),
      withCollaborations([
        { coordinator: 'claude', worker: 'codex', kind: 'real-account', ref: 'r' },
        { coordinator: 'claude', worker: 'custom.ext_0000beef', kind: 'contract', ref: 'c' },
        // A pair that is blocked here counts in nothing
        { coordinator: 'google-antigravity', worker: 'claude', kind: 'contract', ref: 'c' }
      ])
    )
    const ok = m.pairs.filter((p) => p.status === 'eligible')
    expect(m.counts).toEqual({ eligiblePairs: ok.length, contractPassed: 1, realPassed: 1, unverified: ok.length - 2 })
    expect(m.counts.contractPassed + m.counts.realPassed + m.counts.unverified).toBe(m.counts.eligiblePairs)
    // 2 coordinators (claude, codex) x 4 workers
    expect(m.counts.eligiblePairs).toBe(8)
  })

  it('no real-account collaboration record exists yet, and every record names catalog agents', () => {
    expect(EVIDENCE.collaborations.filter((r) => r.kind === 'real-account')).toEqual([])
    const ids = new Set(BUILTIN_CATALOG.map((e) => e.id))
    for (const r of EVIDENCE.collaborations) {
      expect(ids.has(r.coordinator), r.coordinator).toBe(true)
      expect(ids.has(r.worker), r.worker).toBe(true)
      if (r.reviewer !== undefined) expect(ids.has(r.reviewer), r.reviewer).toBe(true)
    }
  })
})

describe('matrixEntries', () => {
  it('an agent with no account or registration is still a candidate, every pair of it blocked with its row’s reason', () => {
    // No Claude account, and nothing registered for any ACP agent
    const listed = rows([], [{ id: 'acc_x1', provider: 'codex' }])
    const m = collaborationMatrix(matrixEntries(emptyState(), { rows: listed, callerSandboxed: false }), NONE)
    const agents = listed.map((r) => r.agentId)
    expect(new Set(m.pairs.map((p) => p.coordinator))).toEqual(new Set(agents))
    expect(m.pairs).toHaveLength(agents.length ** 2)
    expect(m.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'codex')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^coordinator: AUTH_REQUIRED/) })
    expect(m.pairs.find((p) => p.coordinator === 'codex' && p.worker === 'opencode')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^worker: NOT_REGISTERED/) })
    // Only codex coordinating codex is left
    expect(m.pairs.filter((p) => p.status === 'eligible').map(key)).toEqual(['codex>codex'])
    expect(m.triples).toEqual([{ coordinator: 'codex', worker: 'codex', reviewer: 'codex', independence: 'same-agent-separate-session', verified: 'none' }])
  })

  it('keeps the entries `agents eligible` gives, in the order of `agents list`', () => {
    const listed = rows([AGY, BEEF])
    const got = matrixEntries(emptyState(), { rows: listed, callerSandboxed: false })
    const eligible = eligibleAgents(emptyState(), { rows: listed, callerSandboxed: false })
    expect(got.filter((e) => e.ref !== '')).toEqual(expect.arrayContaining(eligible))
    expect(got.filter((e) => e.ref !== '')).toHaveLength(eligible.length)
    expect([...new Set(got.map((e) => e.agentId))]).toEqual(listed.map((r) => r.agentId))
    // The agents with nothing to name are never eligible
    for (const e of got.filter((x) => x.ref === '')) expect(e).toMatchObject({ eligible: false, reason: expect.stringMatching(/^(AUTH_REQUIRED|NOT_REGISTERED)/) })
  })
})
