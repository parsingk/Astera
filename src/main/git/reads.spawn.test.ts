// The flags every Git panel read passes to git (design §11.1): none may write the index, take .git/index.lock, colour
// its output, run an external diff tool or a text conversion filter, or print a signature. A recording `run` answers.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { logArgs } from '../../core/git/log'
import { readStatus, readLogPage, readRefs, readCommitDetail, readStashDetail, readDiff, readAmendInfo, readOperation, readLeaving } from './reads'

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

  it('reads a log page with the pinned flags', async () => {
    const r = recorder()
    await readLogPage('C:/repo', { skip: 500, scope: 'all' }, r.run)
    expect(r.calls[0]).toEqual(logArgs({ skip: 500, scope: 'all' }))
  })

  it('reads as many rows as asked in one call and cuts the reply there', async () => {
    const US = String.fromCharCode(31)
    const NUL = String.fromCharCode(0)
    const row = (i: number): string => [String(i).padStart(40, '0'), '', 'a', 'a@x', '1', 's' + i, ''].join(US)
    const r = recorder(Array.from({ length: 1201 }, (_, i) => row(i)).join(NUL))
    const page = (await readLogPage('C:/repo', { skip: 0, scope: 'current', count: 1200 }, r.run))!
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]).toEqual(logArgs({ skip: 0, scope: 'current', count: 1200 }))
    expect(page.rows).toHaveLength(1200)
    expect(page.more).toBe(true)
  })

  it('reads refs and stashes without a signature or colour', async () => {
    const r = recorder()
    await readRefs('C:/repo', r.run)
    const stash = r.calls.find((c) => c.includes('stash'))!
    expect(stash.slice(0, 4)).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false'])
    expect(stash).toContain('--no-color')
    expect(stash).toContain('--format=%gd%x1f%H%x1f%s')
    expect(r.calls.find((c) => c.includes('for-each-ref'))).toBeDefined()
  })

  it('reads a commit with the hash after --end-of-options', async () => {
    const r = recorder()
    await readCommitDetail('C:/repo', HASH, r.run)
    const show = r.calls.find((c) => c.includes('show'))!
    expect(show.slice(0, 4)).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false'])
    expect(show).toContain('--no-color')
    expect(show.indexOf('--end-of-options')).toBe(show.indexOf(HASH) - 1)
  })

  it('reads a stash in UTF-8 without a signature or colour', async () => {
    const r = recorder()
    await readStashDetail('C:/repo', HASH, r.run)
    const show = r.calls.find((c) => c.includes('show'))!
    expect(show.slice(0, 4)).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false'])
    expect(show).toContain('--no-color')
    expect(show.indexOf('--end-of-options')).toBe(show.indexOf(HASH) - 1)
  })

  for (const side of ['working', 'staged'] as const) {
    it(`reads the ${side} diff without writing the index`, async () => {
      const r = recorder('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n')
      await readDiff({ root: 'C:/repo', side, path: 'x' }, r.run)
      const diff = r.calls.find((c) => c.includes('diff'))!
      // The prefixes and context pinned too: a person's diff.noprefix or diff.context must not reach a patch git applies.
      for (const flag of ['--literal-pathspecs', 'diff.autoRefreshIndex=false', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-U3']) {
        expect(diff).toContain(flag)
      }
      expect(diff.includes('--cached')).toBe(side === 'staged')
      expect(diff.slice(diff.indexOf('--'))).toEqual(['--', 'x'])
    })
  }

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

  it('counts the commits leaving the branch with rev-list, and lists what the commit has and the index lacks', async () => {
    const r = recorder('3' + String.fromCharCode(10))
    expect(await readLeaving('C:/repo', HASH, r.run)).toEqual({ commits: 3, untracked: [] })
    expect(r.calls[0]).toEqual(['rev-list', '--count', `${HASH}..HEAD`])
    expect(r.calls[1]).toEqual(expect.arrayContaining(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D', '-z', HASH, '--']))
    expect(r.calls[1].slice(-2)).toEqual([HASH, '--'])
  })
})
