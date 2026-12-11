import { describe, expect, it } from 'vitest'
import { ACP_CLASS, EVIDENCE } from './evidence'

describe('collaboration evidence', () => {
  it('every real-account collaboration names a version for each of its agents and never the acp class', () => {
    const real = EVIDENCE.collaborations.filter(c => c.kind === 'real-account')
    expect(real.length).toBeGreaterThan(0)
    for (const c of real) {
      for (const agent of [c.coordinator, c.worker, c.reviewer]) {
        if (agent === undefined) continue
        expect(agent, c.ref).not.toBe(ACP_CLASS)
        expect(Object.keys(c.version), c.ref).toContain(agent)
      }
    }
  })

  it('the step 3 runs are recorded', () => {
    const triples = [
      ['google-antigravity', 'codex', 'opencode'],
      ['claude', 'opencode', 'codex'],
      ['opencode', 'claude', 'codex'],
      ['opencode', 'codex', 'claude']
    ]
    for (const [coordinator, worker, reviewer] of triples) {
      const found = EVIDENCE.collaborations.filter(
        c => c.kind === 'real-account' && c.coordinator === coordinator && c.worker === worker && c.reviewer === reviewer
      )
      expect(found.length, `${coordinator}/${worker}/${reviewer}`).toBeGreaterThan(0)
    }
  })
})
