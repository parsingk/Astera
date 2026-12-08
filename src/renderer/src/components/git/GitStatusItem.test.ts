import { describe, it, expect } from 'vitest'
import type { GitStatusSummary } from '../../../../core/git/panelTypes'
import { branchStatusText } from './GitStatusItem'

const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)
const summary = (over: Partial<GitStatusSummary> = {}): GitStatusSummary => ({
  branch: 'main',
  head: 'abc1234def5678',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  entries: [],
  total: 0,
  ...over
})

describe('branchStatusText', () => {
  it('shows the branch with its arrows when it has an upstream', () => {
    expect(branchStatusText(summary(), t)).toBe('git.status.branch{"branch":"main","ahead":0,"behind":0}')
  })

  it('shows only the branch without an upstream', () => {
    expect(branchStatusText(summary({ upstream: null, ahead: null, behind: null }), t)).toBe('main')
  })

  it('names a detached HEAD by its short hash', () => {
    expect(branchStatusText(summary({ branch: null, upstream: null, ahead: null, behind: null }), t)).toBe('git.status.detached{"sha":"abc1234"}')
  })

  it('adds the uncommitted changes when there are any', () => {
    expect(branchStatusText(summary({ upstream: null, ahead: null, behind: null, total: 3 }), t)).toBe('main · git.status.changes{"count":3}')
  })
})
