// Git-flow's settings and branches (git panel design §10): what git config holds, which kind a branch is, and where a
// finish merges it.
import { describe, it, expect } from 'vitest'
import { flowBranchOf, flowTargets, parseFlowConfig } from './gitflow'

const NUL = String.fromCharCode(0)
const config = (o: Record<string, string>): string => Object.entries(o).map(([k, v]) => `${k}\n${v}${NUL}`).join('')
const FULL = {
  'gitflow.branch.master': 'main',
  'gitflow.branch.develop': 'develop',
  'gitflow.prefix.feature': 'feature/',
  'gitflow.prefix.release': 'release/',
  'gitflow.prefix.hotfix': 'hotfix/',
  'gitflow.prefix.versiontag': 'v'
}
const CFG = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: 'v' }

describe('parseFlowConfig', () => {
  it('reads the branches and prefixes, gitflow.branch.master as the production branch', () => {
    expect(parseFlowConfig(config(FULL))).toEqual(CFG)
  })

  it('takes gitflow.branch.main when master is not set, and master when both are', () => {
    const { 'gitflow.branch.master': _, ...rest } = FULL
    expect(parseFlowConfig(config({ ...rest, 'gitflow.branch.main': 'trunk' }))?.production).toBe('trunk')
    expect(parseFlowConfig(config({ ...FULL, 'gitflow.branch.main': 'trunk' }))?.production).toBe('main')
  })

  it('reads the prefixes the git-flow program wrote, and no version tag prefix as empty', () => {
    const { 'gitflow.prefix.versiontag': _, ...rest } = FULL
    expect(parseFlowConfig(config({ ...rest, 'gitflow.prefix.feature': 'feat-', 'gitflow.prefix.bugfix': 'bugfix/' }))).toEqual({ ...CFG, feature: 'feat-', versionTag: '' })
  })

  it('is null unless production, develop and the three prefixes are all set', () => {
    for (const k of ['gitflow.branch.master', 'gitflow.branch.develop', 'gitflow.prefix.feature', 'gitflow.prefix.release', 'gitflow.prefix.hotfix']) {
      const o: Record<string, string> = { ...FULL }
      delete o[k]
      expect(parseFlowConfig(config(o)), k).toBeNull()
      expect(parseFlowConfig(config({ ...FULL, [k]: '' })), `${k} empty`).toBeNull()
    }
    expect(parseFlowConfig('')).toBeNull()
  })
})

describe('flowBranchOf', () => {
  it('names the kind and the name after its prefix', () => {
    expect(flowBranchOf('release/1.6.0', CFG)).toEqual({ kind: 'release', name: '1.6.0' })
    expect(flowBranchOf('feature/catalog-search', CFG)).toEqual({ kind: 'feature', name: 'catalog-search' })
    expect(flowBranchOf('hotfix/1.5.9', CFG)).toEqual({ kind: 'hotfix', name: '1.5.9' })
  })

  it('is null for another branch, a bare prefix, and the production and develop branches', () => {
    for (const b of ['main', 'develop', 'feature/', 'fix/x', 'features/x']) expect(flowBranchOf(b, CFG), b).toBeNull()
  })
})

describe('flowTargets', () => {
  it('merges a feature into develop, and a release or hotfix into production then develop', () => {
    expect(flowTargets('feature', CFG)).toEqual(['develop'])
    expect(flowTargets('release', CFG)).toEqual(['main', 'develop'])
    expect(flowTargets('hotfix', CFG)).toEqual(['main', 'develop'])
  })
})
