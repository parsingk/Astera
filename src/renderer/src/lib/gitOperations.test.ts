import { describe, it, expect } from 'vitest'
import type { GitCommitRow, GitRefChip } from '../../../core/git/panelTypes'
import { absPath, gitSide, mergeTargetOf, targetLabel } from './gitOperations'

const row = (refs: GitRefChip[]): GitCommitRow => ({ hash: 'abcdef1234567890', parents: ['p'], author: 'a', email: 'e', time: 0, subject: 's', refs })

describe('gitOperations', () => {
  it('maps mine to ours and other to theirs, swapped during a rebase', () => {
    expect(gitSide({ kind: 'merge' }, 'mine')).toBe('ours')
    expect(gitSide({ kind: 'merge' }, 'other')).toBe('theirs')
    expect(gitSide({ kind: 'cherryPick' }, 'mine')).toBe('ours')
    expect(gitSide({ kind: 'rebase', branch: 'feature', step: 1, total: 2 }, 'mine')).toBe('theirs')
    expect(gitSide({ kind: 'rebase', branch: null, step: null, total: null }, 'other')).toBe('ours')
    expect(gitSide(null, 'mine')).toBe('ours')
  })

  it('merges a local branch chip that is not the current branch first', () => {
    const r = row([{ kind: 'head', name: 'HEAD' }, { kind: 'branch', name: 'main', current: true }, { kind: 'remote', name: 'origin/topic' }, { kind: 'branch', name: 'topic' }])
    expect(mergeTargetOf(r, 'main', ['origin'])).toEqual({ branch: 'topic' })
  })

  it('falls back to a remote branch chip on a configured remote, then the hash', () => {
    expect(mergeTargetOf(row([{ kind: 'remote', name: 'origin/x' }]), 'main', ['origin'])).toEqual({ remote: 'origin', branch: 'x' })
    expect(mergeTargetOf(row([{ kind: 'remote', name: 'gone/x' }, { kind: 'tag', name: 'v1' }]), 'main', ['origin'])).toEqual({ commit: 'abcdef1234567890' })
    expect(mergeTargetOf(row([{ kind: 'remote', name: 'a/b/c' }]), 'main', ['a', 'a/b'])).toEqual({ remote: 'a/b', branch: 'c' })
    expect(mergeTargetOf(row([{ kind: 'branch', name: 'main', current: true }]), 'main', [])).toEqual({ commit: 'abcdef1234567890' })
  })

  it('labels a target for a question', () => {
    expect(targetLabel({ branch: 'topic' })).toBe('topic')
    expect(targetLabel({ remote: 'origin', branch: 'x' })).toBe('origin/x')
    expect(targetLabel({ commit: 'abcdef1234567890' })).toBe('abcdef12')
  })

  it('joins a path with the root own separator', () => {
    expect(absPath(String.raw`D:\r`, 'a/b.txt')).toBe(String.raw`D:\r\a\b.txt`)
    expect(absPath(String.raw`D:\r\\`, 'a.txt')).toBe(String.raw`D:\r\a.txt`)
    expect(absPath('/r', 'a/b.txt')).toBe('/r/a/b.txt')
    expect(absPath('/r/', 'a.txt')).toBe('/r/a.txt')
  })
})
