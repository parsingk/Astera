// What the Git panel asks git for its submodules (design §10): the index with -z (paths raw, no quoting), one HEAD read
// per populated submodule with its folder as cwd and never more than 8 at once, and an update with the network
// environment. A recording `run` answers; the populated check reads the disk, so the fixture makes .git where needed.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GitResult } from '../../core/worktrees/git'
import { tempDir } from '../../core/worktrees/testRepo'
import { readSubmodules, updateSubmodule } from './submodules'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
const NUL = String.fromCharCode(0)
const C = 'c'.repeat(40)

describe('readSubmodules (recorded)', () => {
  it('reads ls-files -z --stage once and one rev-parse HEAD per populated submodule, at most 8 at once', async () => {
    const root = await tempDir('astera-subspawn-')
    const paths = Array.from({ length: 20 }, (_, i) => `s${i}`)
    for (const p of paths) await fs.mkdir(path.join(root, p, '.git'), { recursive: true })
    await fs.mkdir(path.join(root, 'empty'))
    const index = [...paths, 'empty'].map((p) => `160000 ${C} 0\t${p}`).concat([`100644 ${'d'.repeat(40)} 0\tREADME.md`]).join(NUL) + NUL
    const calls: { args: string[]; opts?: Opts }[] = []
    let running = 0
    let most = 0
    const run = async (args: string[], opts?: Opts): Promise<GitResult> => {
      calls.push({ args, opts })
      if (args.includes('ls-files')) return { ok: true, stdout: index, stderr: '' }
      // The index file is not on disk here, so nothing is kept between reads
      if (args.includes('--git-path')) return { ok: true, stdout: '.git/index\n', stderr: '' }
      running += 1
      most = Math.max(most, running)
      await new Promise((r) => setTimeout(r, 5))
      running -= 1
      return { ok: true, stdout: C + '\n', stderr: '' }
    }
    const rows = await readSubmodules(root, run)
    expect(calls.filter((c) => c.args.includes('ls-files')).map((c) => c.args.slice(-3))).toEqual([['ls-files', '-z', '--stage']])
    const heads = calls.filter((c) => c.args.slice(-2).join(' ') === 'rev-parse HEAD')
    expect(heads.map((c) => c.args.slice(-2))).toEqual(paths.map(() => ['rev-parse', 'HEAD']))
    expect(heads.map((c) => c.opts?.cwd).sort()).toEqual(paths.map((p) => path.join(root, p)).sort())
    expect(most).toBeLessThanOrEqual(8)
    expect(rows?.find((r) => r.path === 'empty')?.state).toBe('uninitialized')
    expect(rows?.length).toBe(21)
  })
})

describe('updateSubmodule (recorded)', () => {
  it('runs submodule update --init --recursive -- <path> with no terminal prompt', async () => {
    const calls: { args: string[]; opts?: Opts }[] = []
    const run = async (args: string[], opts?: Opts): Promise<GitResult> => {
      calls.push({ args, opts })
      return args.includes('core.sshCommand') ? { ok: false, stdout: '', stderr: '', exitCode: 1 } : { ok: true, stdout: '', stderr: '' }
    }
    expect(await updateSubmodule('C:/repo', 'a (b)', run)).toEqual({ ok: true })
    const up = calls.find((c) => c.args.includes('submodule'))!
    expect(up.args.slice(up.args.indexOf('submodule'))).toEqual(['submodule', 'update', '--init', '--recursive', '--', 'a (b)'])
    expect(up.opts?.env?.GIT_TERMINAL_PROMPT).toBe('0')
  })
})
