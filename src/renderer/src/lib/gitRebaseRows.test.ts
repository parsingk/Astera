// The interactive rebase dialog's rows (git panel design §10, board G5d): moved, given an action each, checked before
// 리베이스 시작, and the pushed commits they would rewrite counted for the warning.
import { describe, it, expect } from 'vitest'
import type { GitRebaseCommit } from '../../../core/git/panelTypes'
import { canFold, changedPushed, initialRows, mergeRows, moveRow, rebaseSteps, type RebaseRow } from './gitRebaseRows'

const commit = (hash: string, pushed = false, message = `msg ${hash}\n`): GitRebaseCommit => ({ hash, author: 'Kim', time: 1, message, pushed })
const commits = [commit('a', true), commit('b', true), commit('c'), commit('d')]
const rows = (): RebaseRow[] => initialRows(commits)
const set = (rs: RebaseRow[], i: number, patch: Partial<RebaseRow>): RebaseRow[] => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))

describe('initialRows', () => {
  it('keeps every commit as it is, oldest first, its message without the trailing newline', () => {
    expect(rows()).toEqual([
      { hash: 'a', action: 'pick', message: 'msg a' },
      { hash: 'b', action: 'pick', message: 'msg b' },
      { hash: 'c', action: 'pick', message: 'msg c' },
      { hash: 'd', action: 'pick', message: 'msg d' }
    ])
  })
})

describe('moveRow', () => {
  it('moves a row up, down and to either end', () => {
    const order = (rs: RebaseRow[]): string => rs.map((r) => r.hash).join('')
    expect(order(moveRow(rows(), 2, 1))).toBe('acbd')
    expect(order(moveRow(rows(), 0, 1))).toBe('bacd')
    expect(order(moveRow(rows(), 3, 0))).toBe('dabc')
    expect(order(moveRow(rows(), 0, 3))).toBe('bcda')
    expect(order(moveRow(rows(), 1, 1))).toBe('abcd')
  })
})

describe('canFold', () => {
  it('needs a kept row above to squash or fix up into', () => {
    expect(canFold(rows(), 0)).toBe(false)
    expect(canFold(rows(), 1)).toBe(true)
    const dropped = set(set(rows(), 0, { action: 'drop' }), 1, { action: 'drop' })
    expect(canFold(dropped, 2)).toBe(false)
    expect(canFold(dropped, 3)).toBe(true)
  })
})

describe('rebaseSteps', () => {
  it('says unchanged when every row is kept in its place, a reword with its own text counting as kept', () => {
    expect(rebaseSteps(commits, rows())).toEqual({ ok: false, reason: 'unchanged' })
    expect(rebaseSteps(commits, set(rows(), 1, { action: 'reword', message: 'msg b\n' }))).toEqual({ ok: false, reason: 'unchanged' })
  })

  it('checks a blank reword first, then a fold with nothing above, then every row dropped', () => {
    expect(rebaseSteps(commits, set(set(rows(), 0, { action: 'squash' }), 2, { action: 'reword', message: '  \n' }))).toEqual({ ok: false, reason: 'emptyMessage' })
    expect(rebaseSteps(commits, set(rows(), 0, { action: 'fixup' }))).toEqual({ ok: false, reason: 'orphanFold' })
    expect(rebaseSteps(commits, rows().map((r) => ({ ...r, action: 'drop' as const })))).toEqual({ ok: false, reason: 'allDropped' })
  })

  it('gives the steps in the rows order, a reword with its new message trimmed at the end', () => {
    const rs = set(set(moveRow(rows(), 3, 0), 1, { action: 'reword', message: 'new a\n\nbody  \n' }), 2, { action: 'squash' })
    expect(rebaseSteps(commits, rs)).toEqual({
      ok: true,
      steps: [
        { hash: 'd', action: 'pick' },
        { hash: 'a', action: 'reword', message: 'new a\n\nbody' },
        { hash: 'b', action: 'squash' },
        { hash: 'c', action: 'pick' }
      ]
    })
  })
})

describe('changedPushed', () => {
  it('counts the pushed commits from the first row that changes on', () => {
    expect(changedPushed(commits, set(rows(), 3, { action: 'reword', message: 'new d' }))).toBe(0)
    expect(changedPushed(commits, set(rows(), 0, { action: 'reword', message: 'new a' }))).toBe(2)
    expect(changedPushed(commits, set(rows(), 1, { action: 'drop' }))).toBe(1)
    expect(changedPushed(commits, moveRow(rows(), 1, 0))).toBe(2)
    expect(changedPushed(commits, set(rows(), 1, { action: 'reword', message: 'msg b' }))).toBe(0)
  })

describe('mergeRows', () => {
  it('keeps the person order, actions and messages for the commits still there, and adds the new ones as kept at the end', () => {
    const prev = set(moveRow(rows(), 2, 0), 1, { action: 'reword', message: 'new a' })
    const now = [commit('a', true), commit('c'), commit('d'), commit('e')]
    expect(mergeRows(prev, now)).toEqual([
      { hash: 'c', action: 'pick', message: 'msg c' },
      { hash: 'a', action: 'reword', message: 'new a' },
      { hash: 'd', action: 'pick', message: 'msg d' },
      { hash: 'e', action: 'pick', message: 'msg e' }
    ])
  })
})
})
