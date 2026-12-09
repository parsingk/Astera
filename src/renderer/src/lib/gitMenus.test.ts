import { describe, it, expect } from 'vitest'
import type { GitBranchRow } from '../../../core/git/panelTypes'
import { sideMenu } from './gitMenus'

const row = (over: Partial<GitBranchRow>): GitBranchRow => ({ name: 'main', current: true, upstream: null, ahead: null, behind: null, tip: 'c1', merged: true, ...over })
const actions = (entries: { action: string; remote?: string }[]): string[] => entries.map((e) => (e.remote ? `${e.action}:${e.remote}` : e.action))

describe('sideMenu', () => {
  it('offers push and rename on the current branch', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({}) }, ['origin']))).toEqual(['push', 'rename'])
  })
  it('offers checkout, push, rename and delete on another local branch', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({ name: 'feat', current: false }) }, ['origin']))).toEqual(['checkout', 'push', 'rename', 'delete'])
  })
  it('offers checkout and a delete on its remote for a remote branch', () => {
    expect(actions(sideMenu({ kind: 'remoteBranch', remote: 'mirror', name: 'x' }, ['origin', 'mirror']))).toEqual(['checkout', 'deleteRemote:mirror'])
  })
  it('offers a push per remote, the local delete and a delete per remote for a tag', () => {
    expect(actions(sideMenu({ kind: 'tag', name: 'v1' }, ['origin', 'mirror']))).toEqual(['pushTag:origin', 'pushTag:mirror', 'delete', 'deleteRemote:origin', 'deleteRemote:mirror'])
  })
  it('leaves out every push and remote delete with no remote', () => {
    expect(actions(sideMenu({ kind: 'branch', row: row({}) }, []))).toEqual(['rename'])
    expect(actions(sideMenu({ kind: 'branch', row: row({ name: 'feat', current: false }) }, []))).toEqual(['checkout', 'rename', 'delete'])
    expect(actions(sideMenu({ kind: 'tag', name: 'v1' }, []))).toEqual(['delete'])
  })
  it('offers nothing on a remote branch whose remote is no longer configured: main refuses every write there', () => {
    expect(sideMenu({ kind: 'remoteBranch', remote: 'gone', name: 'x' }, ['origin'])).toEqual([])
  })
})
