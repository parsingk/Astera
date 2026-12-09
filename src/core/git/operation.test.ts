import { describe, it, expect } from 'vitest'
import { operationFrom, type GitOperationFiles } from './operation'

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

  it('gives a rebase of a detached HEAD no branch, and unreadable steps as null', () => {
    expect(operationFrom({ ...NONE, rebase: { headName: 'detached HEAD', step: null, total: 'x' } })).toEqual({ kind: 'rebase', branch: null, step: null, total: null })
  })

  it('names a merge, then a cherry-pick, then a revert', () => {
    expect(operationFrom({ ...NONE, mergeHead: true, cherryPickHead: true, revertHead: true })).toEqual({ kind: 'merge' })
    expect(operationFrom({ ...NONE, cherryPickHead: true, revertHead: true })).toEqual({ kind: 'cherryPick' })
    expect(operationFrom({ ...NONE, revertHead: true })).toEqual({ kind: 'revert' })
  })

  it('answers null when nothing is in progress', () => {
    expect(operationFrom(NONE)).toBeNull()
  })
})
