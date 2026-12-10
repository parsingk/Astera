import { describe, it, expect } from 'vitest'
import type { GitBranchRow } from '../../../core/git/panelTypes'
import { flowMenu, rowMenu, sideMenu, type GitFlowEntry } from './gitMenus'

const row = (over: Partial<GitBranchRow>): GitBranchRow => ({ name: 'main', current: true, upstream: null, ahead: null, behind: null, tip: 'c1', merged: true, ...over })
const actions = (entries: { action: string; remote?: string }[]): string[] => entries.map((e) => (e.remote ? `${e.action}:${e.remote}` : e.action))

const IDLE = { busy: false }
const BUSY = { busy: true }

describe('sideMenu', () => {
  it('a stash offers apply and delete, and only delete while busy', () => {
    const stash = { kind: 'stash' as const, stash: { ref: 'stash@{0}', hash: 'c'.repeat(40), message: 'm' } }
    expect(actions(sideMenu(stash, ['origin'], IDLE))).toEqual(['applyStash', 'dropStash'])
    expect(actions(sideMenu(stash, ['origin'], BUSY))).toEqual(['dropStash'])
  })
  it('a remote offers fetch, rename and delete, busy or not, as none moves HEAD', () => {
    const remote = { kind: 'remote' as const, name: 'origin' }
    expect(actions(sideMenu(remote, ['origin'], IDLE))).toEqual(['fetchRemote', 'renameRemote', 'removeRemote'])
    expect(actions(sideMenu(remote, ['origin'], BUSY))).toEqual(['fetchRemote', 'renameRemote', 'removeRemote'])
  })
  it('a submodule offers update, open and copy; open is off with no checkout, update off on a conflict', () => {
    const sub = (state: 'ok' | 'uninitialized' | 'changed' | 'conflict') => ({ kind: 'submodule' as const, sub: { path: 'sub dir', commit: 'c'.repeat(40), state } })
    const shape = (es: { action: string; disabled?: boolean }[]) => es.map((e) => `${e.action}${e.disabled ? ' off' : ''}`)
    expect(shape(sideMenu(sub('ok'), [], IDLE))).toEqual(['updateSubmodule', 'openSubmodule', 'copySubmodulePath'])
    expect(shape(sideMenu(sub('changed'), [], BUSY))).toEqual(['updateSubmodule', 'openSubmodule', 'copySubmodulePath'])
    expect(shape(sideMenu(sub('uninitialized'), [], IDLE))).toEqual(['updateSubmodule', 'openSubmodule off', 'copySubmodulePath'])
    expect(shape(sideMenu(sub('conflict'), [], IDLE))).toEqual(['updateSubmodule off', 'openSubmodule', 'copySubmodulePath'])
  })
  it('offers push and rename on the current branch', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({}) }, ['origin'], IDLE))).toEqual(['push', 'rename'])
  })
  it('offers checkout, merge, rebase, push, rename and delete on another local branch', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({ name: 'feat', current: false }) }, ['origin'], IDLE))).toEqual(['checkout', 'merge', 'rebase', 'push', 'rename', 'delete'])
  })
  it('offers checkout, merge, rebase and a delete on its remote for a remote branch', () => {
    expect(actions(sideMenu({ kind: 'remoteBranch', remote: 'mirror', name: 'x' }, ['origin', 'mirror'], IDLE))).toEqual(['checkout', 'merge', 'rebase', 'deleteRemote:mirror'])
  })
  it('offers a push per remote, the local delete and a delete per remote for a tag', () => {
    expect(actions(sideMenu({ kind: 'tag', name: 'v1' }, ['origin', 'mirror'], IDLE))).toEqual(['pushTag:origin', 'pushTag:mirror', 'delete', 'deleteRemote:origin', 'deleteRemote:mirror'])
  })
  it('leaves out every push and remote delete with no remote', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({}) }, [], IDLE))).toEqual(['rename'])
    expect(actions(sideMenu({ kind: 'branch', row: row({ name: 'feat', current: false }) }, [], IDLE))).toEqual(['checkout', 'merge', 'rebase', 'rename', 'delete'])
    expect(actions(sideMenu({ kind: 'tag', name: 'v1' }, [], IDLE))).toEqual(['delete'])
  })
  it('offers nothing on a remote branch whose remote is no longer configured: main refuses every write there', () => {
    expect(sideMenu({ kind: 'remoteBranch', remote: 'gone', name: 'x' }, ['origin'], IDLE)).toEqual([])
  })
  it('offers merge and rebase on a local branch that is not current and on a configured remote branch', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({}) }, ['origin'], IDLE))).not.toContain('merge')
    expect(actions(sideMenu({ kind: 'remoteBranch', remote: 'origin', name: 'x' }, ['origin'], IDLE))).toEqual(['checkout', 'merge', 'rebase', 'deleteRemote:origin'])
    expect(actions(sideMenu({ kind: 'tag', name: 'v1' }, ['origin'], IDLE))).not.toContain('merge')
  })
  it('offers neither while busy', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({ name: 'feat', current: false }) }, ['origin'], BUSY))).toEqual(['checkout', 'push', 'rename', 'delete'])
    expect(actions(sideMenu({ kind: 'remoteBranch', remote: 'origin', name: 'x' }, ['origin'], BUSY))).toEqual(['checkout', 'deleteRemote:origin'])
  })
})

describe('rowMenu', () => {
  const rowActions = (entries: { action: string }[]): string[] => entries.map((e) => e.action)
  it('gives HEAD row no merge, rebase or cherry-pick', () => {
    expect(rowActions(rowMenu('h1', { head: 'h1', busy: false }))).toEqual(['branchHere', 'tagHere', 'revert', 'reset'])
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false }))).toEqual(['branchHere', 'tagHere', 'merge', 'rebase', 'cherryPick', 'revert', 'reset'])
  })
  it('offers 두 커밋 비교에 추가 last when another commit was selected, busy or not', () => {
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, compareWith: 'c1' }))).toEqual(['branchHere', 'tagHere', 'merge', 'rebase', 'cherryPick', 'revert', 'reset', 'compare'])
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: true, compareWith: 'c1' }))).toEqual(['branchHere', 'tagHere', 'compare'])
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, compareWith: 'c2' }))).not.toContain('compare')
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, compareWith: null }))).not.toContain('compare')
  })
  it('offers 이후 커밋 대화형 리베이스 after reset on a commit below HEAD of a branch, when idle', () => {
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, branch: true }))).toEqual(['branchHere', 'tagHere', 'merge', 'rebase', 'cherryPick', 'revert', 'reset', 'interactiveRebase'])
    expect(rowActions(rowMenu('h1', { head: 'h1', busy: false, branch: true }))).not.toContain('interactiveRebase')
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, branch: false }))).not.toContain('interactiveRebase')
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: true, branch: true }))).not.toContain('interactiveRebase')
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: false, branch: true, compareWith: 'c1' })).slice(-2)).toEqual(['interactiveRebase', 'compare'])
  })
  it('gives a busy row only branch and tag', () => {
    expect(rowActions(rowMenu('c2', { head: 'h1', busy: true }))).toEqual(['branchHere', 'tagHere'])
    expect(rowActions(rowMenu('h1', { head: 'h1', busy: true }))).toEqual(['branchHere', 'tagHere'])
  })
})

describe('flowMenu', () => {
  const CFG = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: 'v' }
  const PENDING = { kind: 'release' as const, name: '1.6.0', tag: 'v1.6.0', deleteBranch: true }
  const shape = (es: GitFlowEntry[]): string[] =>
    es.map((e) => {
      const off = 'disabled' in e && e.disabled ? ' off' : ''
      if (e.action === 'start') return `start ${e.kind}${off}`
      if (e.action === 'finish') return `finish ${e.kind} ${e.name}${off}`
      if (e.action === 'resume') return `resume ${e.finish.name}${off}`
      return e.action
    })

  it('offers only setup when git-flow is not set up', () => {
    expect(shape(flowMenu({ config: null, pending: null, found: {} }, 'main', false))).toEqual(['setup'])
  })

  it('offers a heading and the three starts, and on a flow branch a finish of it', () => {
    expect(shape(flowMenu({ config: CFG, pending: null, found: {} }, 'develop', false))).toEqual(['heading', 'start feature', 'start release', 'start hotfix'])
    expect(shape(flowMenu({ config: CFG, pending: null, found: {} }, 'feature/catalog-search', false))).toEqual(['heading', 'start feature', 'start release', 'start hotfix', 'separator', 'finish feature catalog-search'])
  })

  it('offers to resume or drop a finish that stopped, while HEAD is on no flow branch', () => {
    expect(shape(flowMenu({ config: CFG, pending: PENDING, found: {} }, 'main', false))).toEqual(['heading', 'start feature', 'start release', 'start hotfix', 'separator', 'resume 1.6.0', 'forget'])
    expect(shape(flowMenu({ config: CFG, pending: PENDING, found: {} }, null, false))).toContain('resume 1.6.0')
    expect(shape(flowMenu({ config: CFG, pending: PENDING, found: {} }, 'hotfix/1.5.9', false))).toEqual(['heading', 'start feature', 'start release', 'start hotfix', 'separator', 'finish hotfix 1.5.9'])
  })

  it('keeps the starts, finishes and resume off while busy, and dropping on', () => {
    expect(shape(flowMenu({ config: CFG, pending: null, found: {} }, 'feature/x', true))).toEqual(['heading', 'start feature off', 'start release off', 'start hotfix off', 'separator', 'finish feature x off'])
    expect(shape(flowMenu({ config: CFG, pending: PENDING, found: {} }, 'main', true)).slice(-2)).toEqual(['resume 1.6.0 off', 'forget'])
  })
})
