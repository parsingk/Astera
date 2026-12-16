import { describe, it, expect } from 'vitest'
import { collaborationMatrix, matrixEntries, type CollaborationMatrix } from './matrix'
import { eligibleAgents, type EligibleAgent } from './eligible'
import { BUILTIN_CATALOG, customEntry } from './catalog'
import { ACP_CLASS, EVIDENCE, type CollaborationRecord } from './evidence'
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
const rows = (regs: ExternalReviewer[] = [AGY], accounts = ACCOUNTS) => agentRows({ accounts, registrations: regs, platform: 'win32', trusted: new Set() })
const entries = (regs: ExternalReviewer[] = [AGY], s: OrchState = emptyState(), runId?: string) =>
  eligibleAgents(s, { ...(runId !== undefined ? { runId } : {}), rows: rows(regs), callerSandboxed: false })
const withCollaborations = (collaborations: CollaborationRecord[]): typeof EVIDENCE => Object.assign([...EVIDENCE], { collaborations })
const NONE = withCollaborations([])
/** A collaboration record of the kind given; a real-account one names the versions it ran on. */
const ran = (kind: 'real-account' | 'contract', coordinator: string, worker: string, reviewer?: string): CollaborationRecord =>
  kind === 'real-account'
    ? { coordinator, worker, ...(reviewer !== undefined ? { reviewer } : {}), kind, ref: 'a real run', date: '2026-12-10', version: { [coordinator]: '1.0.0', [worker]: '2.0.0', ...(reviewer !== undefined ? { [reviewer]: '3.0.0' } : {}) }, platform: 'win32' }
    : { coordinator, worker, ...(reviewer !== undefined ? { reviewer } : {}), kind, ref: 'a contract test', date: '2026-12-10' }

/** A hand-made entry for a made-up agent: only what the matrix reads is meaningful. */
const entry = (agentId: string, role: Role, eligible: boolean, reason?: string): EligibleAgent => ({
  agentId,
  instance: { kind: 'external', id: `ext_${agentId}`, name: agentId, command: agentId, args: [], trusted: false, env: [] },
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
    const m: CollaborationMatrix = collaborationMatrix(input, NONE)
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

  it('a chat coordinator entry makes no matrix pair eligible', () => {
    const e = entries([AGY, BEEF])
    expect(e.some((x) => x.kind === 'chat' && x.eligible)).toBe(true)
    const m = collaborationMatrix(e, NONE)
    for (const p of m.pairs.filter((q) => q.coordinator === 'custom.ext_0000beef')) expect(p.status).toBe('blocked')
    expect(collaborationMatrix(e.filter((x) => x.kind !== 'chat'), NONE)).toEqual(m)
  })

  it('a terminal agent may coordinate on its contract record, and any other ACP agent is a candidate coordinator whose pairs are blocked with the reason its capability gives', () => {
    const m = collaborationMatrix(entries([AGY, BEEF]), NONE)
    // Antigravity runs `astera run create` from its own terminal session: unverified (its app-started run waits for its quota reset), so its pairs follow the worker side
    const terminal = BUILTIN_CATALOG.find((e) => e.id === 'google-antigravity')!.capabilities.roles.coordinator
    expect(terminal).toMatchObject({ status: 'unverified', reason: 'terminal sessions only; contract tests only' })
    const byAgy = m.pairs.filter((p) => p.coordinator === 'google-antigravity')
    // Every worker, none dropped
    expect(byAgy).toHaveLength(4)
    for (const p of byAgy) expect(p).toMatchObject({ status: 'eligible' })
    // A custom agent is kept out of coordinator Jobs
    const coordinated = m.pairs.filter((p) => p.coordinator === 'custom.ext_0000beef')
    expect(coordinated).toHaveLength(4)
    const capability = customEntry('ext_0000beef', 'Beef').capabilities.roles.coordinator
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
    const m = collaborationMatrix(entries([AGY, BEEF], boxed, 'run_1'), NONE)
    expect(m.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'google-antigravity')).toMatchObject({
      status: 'blocked',
      reason: expect.stringMatching(/^worker: .*sandbox/)
    })
    // Antigravity may coordinate, so as its own worker it is blocked on the worker side only
    expect(m.pairs.find((p) => p.coordinator === 'google-antigravity' && p.worker === 'google-antigravity')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^worker: .*sandbox/) })
    const both = m.pairs.find((p) => p.coordinator === 'custom.ext_0000beef' && p.worker === 'custom.ext_0000beef')!
    expect(both.reason).toMatch(/^coordinator: .+; worker: .*sandbox/)
    // Each side's reason on its own, so nobody splits the joined one
    expect(both.reasons.coordinator).toBe(customEntry('ext_0000beef', 'Beef').capabilities.roles.coordinator.reason)
    expect(both.reasons.worker).toMatch(/sandbox/)
    expect(both.reason).toBe(`coordinator: ${both.reasons.coordinator}; worker: ${both.reasons.worker}`)
    const workerOnly = m.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'google-antigravity')!
    expect(Object.keys(workerOnly.reasons)).toEqual(['worker'])
    for (const p of m.pairs.filter((x) => x.status === 'eligible')) expect(p.reasons).toEqual({})
  })

  it('per-role real-account evidence alone verifies no pair; only a record of that pair does', () => {
    // Claude and Codex each coordinate and work with real-account records, and still no pair of them is verified
    for (const id of ['claude', 'codex'])
      for (const role of ['coordinator', 'worker'] as const)
        expect(EVIDENCE.some((r) => r.agentId === id && r.capability === `role:${role}` && r.evidence.kind === 'real-account')).toBe(true)
    const m = collaborationMatrix(entries(), NONE)
    for (const p of m.pairs) expect(p).toMatchObject({ verified: 'none', records: [] })
    for (const t of m.triples) expect(t).toMatchObject({ verified: 'none', records: [] })

    const recorded = collaborationMatrix(
      entries(),
      withCollaborations([
        ran('real-account', 'claude', 'codex'),
        ran('contract', 'claude', 'codex'),
        ran('contract', 'claude', 'codex'),
        ran('contract', 'codex', 'google-antigravity'),
        ran('contract', 'claude', 'google-antigravity', 'codex')
      ])
    )
    const pair = (c: string, w: string) => recorded.pairs.find((p) => p.coordinator === c && p.worker === w)!
    // Both kinds kept apart, each once; verified is the best of them
    expect(pair('claude', 'codex')).toMatchObject({ verified: 'real-account', records: ['contract', 'real-account'] })
    expect(pair('codex', 'google-antigravity')).toMatchObject({ verified: 'contract', records: ['contract'] })
    // A triple's record shows its pair ran too
    expect(pair('claude', 'google-antigravity')).toMatchObject({ verified: 'contract', records: ['contract'] })
    // The other direction is another pair
    expect(pair('codex', 'claude')).toMatchObject({ verified: 'none', records: [] })
    const triple = (c: string, w: string, r: string) => recorded.triples.find((t) => t.coordinator === c && t.worker === w && t.reviewer === r)!
    expect(triple('claude', 'google-antigravity', 'codex')).toMatchObject({ verified: 'contract', records: ['contract'] })
    expect(triple('claude', 'google-antigravity', 'claude')).toMatchObject({ verified: 'none', records: [] })
    // A pair's record shows no reviewer ran
    expect(triple('claude', 'codex', 'google-antigravity')).toMatchObject({ verified: 'none', records: [] })
  })

  it('tallies the contract and the real-account pairs apart: a pair with both counts in both, unverified is neither', () => {
    const m = collaborationMatrix(
      entries([AGY, BEEF]),
      withCollaborations([
        ran('real-account', 'claude', 'codex'),
        ran('contract', 'claude', 'codex'),
        ran('contract', 'claude', 'custom.ext_0000beef'),
        ran('real-account', 'codex', 'claude'),
        ran('contract', 'google-antigravity', 'claude'),
        // A pair that is blocked here counts in nothing: a custom agent may not coordinate
        ran('contract', 'custom.ext_0000beef', 'claude')
      ])
    )
    const ok = m.pairs.filter((p) => p.status === 'eligible')
    // 3 coordinators (claude, codex, Antigravity) x 4 workers
    expect(ok).toHaveLength(12)
    expect(m.counts).toEqual({ eligiblePairs: 12, contractPassed: 3, realPassed: 2, unverified: 8 })
    expect(m.counts.contractPassed).toBe(ok.filter((p) => p.records.includes('contract')).length)
    expect(m.counts.realPassed).toBe(ok.filter((p) => p.records.includes('real-account')).length)
    expect(m.counts.unverified).toBe(ok.filter((p) => p.records.length === 0).length)
    // Real runs never hide a pair's contract: every eligible pair with a contract record is still counted as one
    expect(m.counts.contractPassed + m.counts.realPassed + m.counts.unverified).toBe(m.counts.eligiblePairs + 1)
  })

  it('counts each role over the eligible catalog agents from their role evidence, which still verifies no pair', () => {
    const m = collaborationMatrix(entries([AGY, BEEF]), NONE)
    // Claude and Codex coordinate on real-account records; Antigravity on its contract record; the custom agent may not
    expect(m.roles.coordinator).toEqual({ eligible: 3, realAccount: 2, contract: 1, unverified: 0 })
    // Antigravity's worker on its PoC-A real-account record, its reviewer and the custom agent on contract records, as the catalog reads them
    expect(m.roles.worker).toEqual({ eligible: 4, realAccount: 3, contract: 2, unverified: 0 })
    expect(m.roles.reviewer).toEqual({ eligible: 4, realAccount: 2, contract: 2, unverified: 0 })
    expect(m.counts.unverified).toBe(m.counts.eligiblePairs)
    // Without Antigravity's worker records it is an unverified worker
    const less = Object.assign(
      EVIDENCE.filter((r) => !(r.agentId === 'google-antigravity' && r.capability === 'role:worker')),
      { collaborations: [] as CollaborationRecord[] }
    )
    expect(collaborationMatrix(entries([AGY, BEEF]), less).roles.worker).toEqual({ eligible: 4, realAccount: 2, contract: 1, unverified: 1 })
  })

  it('the real-account collaboration records are PoC-A and the four release step 3 triples, and every record names catalog agents, its day and its versions', () => {
    expect(EVIDENCE.collaborations.filter((r) => r.kind === 'real-account')).toMatchObject([
      { coordinator: 'claude', worker: 'google-antigravity', reviewer: 'codex', ref: 'PoC-A 2026-12-10, run_548ca9398c113e94', date: '2026-12-10' },
      { coordinator: 'google-antigravity', worker: 'codex', reviewer: 'opencode', date: '2026-12-11' },
      { coordinator: 'claude', worker: 'opencode', reviewer: 'codex', date: '2026-12-11' },
      { coordinator: 'opencode', worker: 'claude', reviewer: 'codex', date: '2026-12-11' },
      { coordinator: 'opencode', worker: 'codex', reviewer: 'claude', date: '2026-12-11' }
    ])
    const ids = new Set(BUILTIN_CATALOG.map((e) => e.id))
    for (const r of EVIDENCE.collaborations) {
      const involved = [r.coordinator, r.worker, ...(r.reviewer !== undefined ? [r.reviewer] : [])]
      // The class `acp` only in a contract record: a real run names the product it ran
      for (const id of involved) expect(ids.has(id) || (r.kind === 'contract' && id === ACP_CLASS), id).toBe(true)
      expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      // A real run is tied to the versions it ran on (UA-64)
      if (r.kind === 'real-account') for (const id of involved) expect(typeof r.version[id], id).toBe('string')
    }
  })

  // Universal agents Task 20: the contract suite drives ACP agents with the generic fake agent, so its records name the
  // class `acp`, which stands for every ACP agent and for nothing else
  it('a record naming acp matches every ACP agent, built-in or custom, and never Claude or Codex', () => {
    const regs = [AGY, BEEF, { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }]
    const m = collaborationMatrix(entries(regs), withCollaborations([ran('contract', 'claude', ACP_CLASS, ACP_CLASS)]))
    const pair = (c: string, w: string) => m.pairs.find((p) => p.coordinator === c && p.worker === w)!
    for (const w of ['google-antigravity', 'opencode', 'custom.ext_0000beef']) expect(pair('claude', w), w).toMatchObject({ verified: 'contract', records: ['contract'] })
    for (const w of ['claude', 'codex']) expect(pair('claude', w), w).toMatchObject({ verified: 'none', records: [] })
    // Not the coordinator it does not name
    expect(pair('codex', 'opencode')).toMatchObject({ verified: 'none' })
    const triple = (c: string, w: string, r: string) => m.triples.find((t) => t.coordinator === c && t.worker === w && t.reviewer === r)!
    expect(triple('claude', 'opencode', 'custom.ext_0000beef')).toMatchObject({ verified: 'contract' })
    expect(triple('claude', 'opencode', 'google-antigravity')).toMatchObject({ verified: 'contract' })
    for (const r of ['claude', 'codex']) expect(triple('claude', 'opencode', r), r).toMatchObject({ verified: 'none' })
    // `acp` as the coordinator names the ACP agents only; a record naming claude matches no ACP agent
    const acpCoordinated = collaborationMatrix(entries(regs), withCollaborations([ran('contract', ACP_CLASS, 'claude'), ran('contract', 'codex', 'claude')]))
    expect(acpCoordinated.pairs.find((p) => p.coordinator === 'claude' && p.worker === 'claude')).toMatchObject({ verified: 'none' })
    expect(acpCoordinated.pairs.find((p) => p.coordinator === 'opencode' && p.worker === 'claude')).toMatchObject({ records: ['contract'] })
    expect(acpCoordinated.pairs.find((p) => p.coordinator === 'opencode' && p.worker === 'codex')).toMatchObject({ records: [] })
  })

  it('the contract suite’s records verify the pairs it drove, as contract, and only PoC-A’s and R3 run B’s pairs as real-account', () => {
    const m = collaborationMatrix(entries([AGY, BEEF]), EVIDENCE)
    const ok = m.pairs.filter((p) => p.status === 'eligible')
    // Claude and Codex coordinate Claude, Codex, Antigravity and the custom agent: every one of those pairs was driven.
    // Antigravity coordinates from its terminal session: only its R3 run B (with Codex as worker) is a record, so its other pairs are unverified
    expect(ok.map((p) => [p.coordinator, p.worker, p.verified])).toEqual(
      ok.map((p) => [p.coordinator, p.worker, p.coordinator === 'google-antigravity' ? (p.worker === 'codex' ? 'real-account' : 'none') : p.coordinator === 'claude' && p.worker === 'google-antigravity' ? 'real-account' : 'contract'])
    )
    expect(m.counts).toEqual({ eligiblePairs: 12, contractPassed: 8, realPassed: 2, unverified: 3 })
    for (const r of EVIDENCE.collaborations.filter((x) => x.kind === 'contract'))
      expect(r, JSON.stringify(r)).toMatchObject({ kind: 'contract', ref: 'src/core/orchestration/collabContract.test.ts', date: '2026-12-10', platform: 'win32' })
    // Each record says how it was driven: with the fake ACP agent wherever it names the class
    for (const r of EVIDENCE.collaborations.filter((x) => [x.coordinator, x.worker, x.reviewer].includes(ACP_CLASS))) expect(r.note).toContain('fake ACP agent')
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
    expect(m.triples).toEqual([{ coordinator: 'codex', worker: 'codex', reviewer: 'codex', independence: 'same-agent-separate-session', verified: 'none', records: [] }])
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
