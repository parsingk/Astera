import { describe, it, expect } from 'vitest'
import type { GitBranchRow, GitSidebarRefs, GitStatusSummary } from '../../../core/git/panelTypes'
import { defaultRemote, pullDefaults, pushAfterCommit, pushDest, upstreamRemote } from './gitRemoteModel'

const status = (over: Partial<GitStatusSummary>): GitStatusSummary => ({ branch: 'main', head: 'h', upstream: null, ahead: null, behind: null, entries: [], total: 0, ...over })
const row = (over: Partial<GitBranchRow>): GitBranchRow => ({ name: 'main', current: true, upstream: null, ahead: null, behind: null, tip: 'c1', merged: true, ...over })
const refs = (remotes: Record<string, string[]>): GitSidebarRefs => ({
  branches: [],
  remotes: Object.entries(remotes).map(([name, branches]) => ({ name, url: null, branches: branches.map((b) => ({ name: b, tip: 'c' })) })),
  tags: [],
  stashes: [],
})

describe('upstreamRemote', () => {
  it('picks team/a over team for team/a/main', () => {
    expect(upstreamRemote('team/a/main', ['team', 'team/a'])).toBe('team/a')
    expect(upstreamRemote('team/main', ['team', 'team/a'])).toBe('team')
  })
  it('gives null for an upstream on no configured remote, and for none', () => {
    expect(upstreamRemote('gone/main', ['origin'])).toBeNull()
    expect(upstreamRemote(null, ['origin'])).toBeNull()
  })
})

describe('defaultRemote', () => {
  it('takes the upstream remote, else origin, else the first, else null', () => {
    expect(defaultRemote(status({ upstream: 'mirror/main' }), ['origin', 'mirror'])).toBe('mirror')
    expect(defaultRemote(status({}), ['mirror', 'origin'])).toBe('origin')
    expect(defaultRemote(status({}), ['mirror', 'other'])).toBe('mirror')
    expect(defaultRemote(status({}), [])).toBeNull()
  })
})

describe('pullDefaults', () => {
  it('pulls a tracking branch from its upstream', () => {
    expect(pullDefaults(status({ branch: 'main', upstream: 'origin/trunk' }), refs({ origin: ['trunk', 'main'] }), true)).toEqual({ remote: 'origin', branch: 'trunk', rebase: true })
  })
  it('pulls the same name from origin for a branch with no upstream when origin has it', () => {
    expect(pullDefaults(status({ branch: 'feat' }), refs({ origin: ['main', 'feat'] }), false)).toEqual({ remote: 'origin', branch: 'feat', rebase: false })
  })
  it('leaves the branch empty when the remote has no branch of that name', () => {
    expect(pullDefaults(status({ branch: 'local-only' }), refs({ origin: ['main'] }), false)).toEqual({ remote: 'origin', branch: '', rebase: false })
  })
  it('gives null on a detached HEAD and with no remote', () => {
    expect(pullDefaults(status({ branch: null }), refs({ origin: ['main'] }), false)).toBeNull()
    expect(pullDefaults(status({}), refs({}), false)).toBeNull()
  })
})

describe('pushDest', () => {
  it('lands on the upstream branch when the upstream is on that remote, else on its own name', () => {
    expect(pushDest(row({ name: 'main', upstream: 'origin/trunk' }), 'origin', ['origin', 'mirror'])).toBe('trunk')
    expect(pushDest(row({ name: 'main', upstream: 'mirror/trunk' }), 'origin', ['origin', 'mirror'])).toBe('main')
    expect(pushDest(row({ name: 'feat', upstream: null }), 'origin', ['origin'])).toBe('feat')
  })
})

describe('pushAfterCommit', () => {
  it('pushes the current branch to its upstream remote, and nothing when detached', () => {
    expect(pushAfterCommit(status({ branch: 'main', upstream: 'mirror/main' }), refs({ origin: [], mirror: ['main'] }))).toEqual({ remote: 'mirror', branches: ['main'], tags: [], force: false })
    expect(pushAfterCommit(status({ branch: null }), refs({ origin: [] }))).toBeNull()
    expect(pushAfterCommit(status({ branch: 'main' }), refs({}))).toBeNull()
  })
})
