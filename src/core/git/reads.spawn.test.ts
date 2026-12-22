// The flags every Git panel read passes to git (design §11.1): none may write the index, take .git/index.lock, colour
// its output, run an external diff tool or a text conversion filter, or print a signature. A recording `run` answers.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../worktrees/git'
import { readStatus, readOperation, readDiff, readAmendInfo } from './reads'

function recorder(stdout = ''): { run: (args: string[]) => Promise<GitResult>; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args)
      return { ok: true, stdout, stderr: '' }
    },
  }
}

const HASH = 'a'.repeat(40)

describe('the git the Git panel reads with', () => {
  it('reads status without taking the index lock', async () => {
    const r = recorder()
    await readStatus('C:/repo', r.run)
    expect(r.calls[0]).toEqual(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'])
  })

  it('reads the last commit message without a signature or colour', async () => {
    const r = recorder('m')
    await readAmendInfo('C:/repo', r.run)
    const log = r.calls.find((c) => c.includes('log'))!
    expect(log).toEqual(expect.arrayContaining(['-c', 'log.showSignature=false', '--no-color', '-1']))
  })

  it('reads a commit diff against its first parent without writing the index', async () => {
    const r = recorder(`${HASH} ${'b'.repeat(40)}\n`)
    await readDiff({ root: 'C:/repo', side: { commit: HASH }, path: 'x' }, r.run)
    const diff = r.calls.find((c) => c.includes('diff'))!
    expect(diff).toContain('diff.autoRefreshIndex=false')
    expect(diff).toContain('--no-ext-diff')
    expect(diff).toEqual(expect.arrayContaining(['--end-of-options', 'b'.repeat(40), HASH]))
  })

  it('reads the operation through git-path without touching the index', async () => {
    const r = recorder(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', ''].join(String.fromCharCode(10)))
    await readOperation('C:/repo', r.run)
    expect(r.calls[0]).toEqual(['rev-parse', '--git-path', 'MERGE_HEAD', '--git-path', 'CHERRY_PICK_HEAD', '--git-path', 'REVERT_HEAD', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply'])
  })
})
