import { describe, it, expect } from 'vitest'
import { gitSide, operationFrom, sameStop, stopOf, type GitOperationFiles } from './operation'

const NONE: GitOperationFiles = { mergeHead: false, cherryPickHead: false, revertHead: false, rebase: null }

describe('operationFrom', () => {
  it('names a rebase before anything else, with its branch and step', () => {
    expect(operationFrom({ mergeHead: true, cherryPickHead: true, revertHead: false, rebase: { headName: 'refs/heads/feature\n', step: '2\n', total: '5\n' } })).toEqual({
      kind: 'rebase',
      branch: 'feature',
      step: 2,
      total: 5
    })
  })

  it('counts only the commits in a rebase step, not the exec, update-ref and label lines git also numbers', () => {
    const done = `pick a1 one\nexec git rev-parse HEAD >'/g/1.head'\npick b2 two\n`
    const todo = `exec test x = y || git commit --amend\n# a comment\n\nfixup c3 three\nupdate-ref refs/heads/side\nd d4 four\nlabel onto\n`
    expect(operationFrom({ ...NONE, rebase: { headName: 'refs/heads/main', step: '3', total: '7', done, todo } })).toEqual({ kind: 'rebase', branch: 'main', step: 2, total: 4 })
  })

  it('gives a rebase of a detached HEAD no branch, and unreadable steps as null', () => {
    expect(operationFrom({ ...NONE, rebase: { headName: 'detached HEAD', step: null, total: 'x' } })).toEqual({ kind: 'rebase', branch: null, step: null, total: null })
  })

  it('names a merge, then a cherry-pick, then a revert', () => {
    expect(operationFrom({ ...NONE, mergeHead: true, cherryPickHead: true, revertHead: true })).toEqual({ kind: 'merge' })
    expect(operationFrom({ ...NONE, cherryPickHead: true, revertHead: true })).toEqual({ kind: 'cherryPick', commit: null, empty: false })
    expect(operationFrom({ ...NONE, revertHead: true })).toEqual({ kind: 'revert', commit: null, empty: false })
  })

  it('names the commit a cherry-pick or revert applies, and whether nothing is left to commit', () => {
    const HASH = 'a'.repeat(40)
    expect(operationFrom({ ...NONE, cherryPickHead: true, head: `${HASH}\n`, empty: true })).toEqual({ kind: 'cherryPick', commit: HASH, empty: true })
    expect(operationFrom({ ...NONE, revertHead: true, head: 'not a hash', empty: false })).toEqual({ kind: 'revert', commit: null, empty: false })
  })

  it('answers null when nothing is in progress', () => {
    expect(operationFrom(NONE)).toBeNull()
  })
})

describe('gitSide', () => {
  it('maps mine to ours and other to theirs, swapped during a rebase', () => {
    expect(gitSide({ kind: 'merge' }, 'mine')).toBe('ours')
    expect(gitSide({ kind: 'merge' }, 'other')).toBe('theirs')
    expect(gitSide({ kind: 'cherryPick', commit: null, empty: false }, 'mine')).toBe('ours')
    expect(gitSide({ kind: 'rebase', branch: 'feature', step: 1, total: 2 }, 'mine')).toBe('theirs')
    expect(gitSide({ kind: 'rebase', branch: null, step: null, total: null }, 'other')).toBe('ours')
    expect(gitSide(null, 'mine')).toBe('ours')
  })
})

describe('stopOf and sameStop', () => {
  const A = 'a'.repeat(40)
  const B = 'b'.repeat(40)
  it('keeps a rebase step and a picked commit, and nothing for a merge', () => {
    expect(stopOf({ kind: 'rebase', branch: 'f', step: 2, total: 3 })).toEqual({ kind: 'rebase', step: 2, commit: null })
    expect(stopOf({ kind: 'cherryPick', commit: A, empty: true })).toEqual({ kind: 'cherryPick', step: null, commit: A })
    expect(stopOf({ kind: 'merge' })).toBeNull()
    expect(stopOf(null)).toBeNull()
  })

  it('tells a rebase that moved on, or a pick of another commit, from the one shown', () => {
    expect(sameStop({ kind: 'rebase', branch: 'f', step: 2, total: 3 }, { kind: 'rebase', step: 2, commit: null })).toBe(true)
    expect(sameStop({ kind: 'rebase', branch: 'f', step: 3, total: 3 }, { kind: 'rebase', step: 2, commit: null })).toBe(false)
    expect(sameStop({ kind: 'cherryPick', commit: A, empty: false }, { kind: 'cherryPick', step: null, commit: A })).toBe(true)
    expect(sameStop({ kind: 'cherryPick', commit: B, empty: false }, { kind: 'cherryPick', step: null, commit: A })).toBe(false)
    expect(sameStop({ kind: 'revert', commit: A, empty: false }, { kind: 'cherryPick', step: null, commit: A })).toBe(false)
    expect(sameStop({ kind: 'merge' }, { kind: 'revert', step: null, commit: null })).toBe(false)
    expect(sameStop(null, { kind: 'revert', step: null, commit: null })).toBe(false)
  })
})
