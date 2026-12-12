// The Git panel's submodules against real git on temp repositories (design §10, board G5e 2): paths read as git lists
// them (spaces, non-ASCII, " ("), each row's state, a conflicted gitlink as one row, and 초기화와 업데이트. The fixture
// alone allows the file transport (git refuses a local path as a submodule URL since 2.38); the app never does.
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { gitSync, makeRepo } from '../../core/worktrees/testRepo'
import { readSubmodules, updateSubmodule } from './submodules'

const ALLOW_FILE = ['-c', 'protocol.file.allow=always']

/** A library repository and a main one holding it at `sub dir`, `한글` and `a (b)`. */
async function fixture(): Promise<{ lib: string; main: string; l0: string }> {
  const lib = await makeRepo('astera-sublib-')
  const l0 = gitSync(lib, ['rev-parse', 'HEAD'])
  const main = await makeRepo('astera-submain-')
  gitSync(main, ['config', 'core.autocrlf', 'false'])
  for (const p of ['sub dir', '한글', 'a (b)']) {
    gitSync(main, [...ALLOW_FILE, 'submodule', 'add', '-q', lib, p])
    // A clone does not copy the library's user config; without it a commit inside fails where git has no global identity (CI)
    gitSync(path.join(main, p), ['config', 'user.email', 't@t.com'])
    gitSync(path.join(main, p), ['config', 'user.name', 'Test User'])
  }
  gitSync(main, ['commit', '-q', '-m', 'subs'])
  return { lib, main, l0 }
}

const byPath = (rows: { path: string; state: string }[] | null): Record<string, string> => Object.fromEntries((rows ?? []).map((r) => [r.path, r.state]))

// Each case builds its repositories with a dozen synchronous git calls: about 5 s alone, up to 40 s on the full local
// suite (2026-12-12), past the 30 s default
const REAL_GIT = { timeout: 60_000 }

describe('readSubmodules', REAL_GIT, () => {
  it('reads every path exactly as git lists it, each at its recorded commit', async () => {
    const { main, l0 } = await fixture()
    const rows = await readSubmodules(main)
    expect(rows?.map((r) => r.path).sort()).toEqual(['a (b)', 'sub dir', '한글'].sort())
    expect(rows?.every((r) => r.commit === l0 && r.state === 'ok')).toBe(true)
  })

  it('says uninitialized for one deinitialised by hand, changed for one checked out at another commit', async () => {
    const { main } = await fixture()
    gitSync(main, ['submodule', 'deinit', '-q', '-f', '--', 'a (b)'])
    gitSync(path.join(main, 'sub dir'), ['commit', '-q', '--allow-empty', '-m', 'moved'])
    expect(byPath(await readSubmodules(main))).toEqual({ 'a (b)': 'uninitialized', 'sub dir': 'changed', 한글: 'ok' })
  })

  it('lists a conflicted gitlink once, as a conflict', async () => {
    const { main, l0 } = await fixture()
    const sub = path.join(main, '한글')
    gitSync(main, ['switch', '-q', '-c', 'side'])
    gitSync(sub, ['commit', '-q', '--allow-empty', '-m', 's'])
    gitSync(main, ['add', '한글'])
    gitSync(main, ['commit', '-q', '-m', 'side'])
    gitSync(main, ['switch', '-q', 'main'])
    gitSync(sub, ['checkout', '-q', l0])
    gitSync(sub, ['commit', '-q', '--allow-empty', '-m', 'm'])
    gitSync(main, ['add', '한글'])
    gitSync(main, ['commit', '-q', '-m', 'main side'])
    expect(() => gitSync(main, ['merge', 'side'])).toThrow()
    const rows = await readSubmodules(main)
    expect(rows?.filter((r) => r.path === '한글')).toEqual([{ path: '한글', commit: gitSync(main, ['rev-parse', ':2:한글']), state: 'conflict' }])
  })

  it('reads the index again only when it changed, each submodule HEAD every time, so a refresh in a big repository stays cheap', async () => {
    const { main } = await fixture()
    const calls: string[][] = []
    const counting = ((args: string[], o?: Parameters<typeof git>[1]) => {
      calls.push(args)
      return git(args, o)
    }) as typeof git
    const lsFiles = (): number => calls.filter((a) => a.includes('ls-files')).length
    expect((await readSubmodules(main, counting))?.length).toBe(3)
    expect((await readSubmodules(main, counting))?.length).toBe(3)
    expect(lsFiles()).toBe(1)
    gitSync(path.join(main, 'sub dir'), ['commit', '-q', '--allow-empty', '-m', 'moved'])
    expect(byPath(await readSubmodules(main, counting))['sub dir']).toBe('changed')
    expect(lsFiles()).toBe(1)
    gitSync(main, ['rm', '-q', '--cached', '--', '한글'])
    expect(byPath(await readSubmodules(main, counting))).toEqual({ 'a (b)': 'ok', 'sub dir': 'changed' })
    expect(lsFiles()).toBe(2)
  })

  it('reads an empty list in a repository with no submodule', async () => {
    expect(await readSubmodules(await makeRepo('astera-nosub-'))).toEqual([])
  })
})

describe('updateSubmodule', REAL_GIT, () => {
  it('initialises and checks out an uninitialized one', async () => {
    const { main } = await fixture()
    gitSync(main, ['submodule', 'deinit', '-q', '-f', '--', 'a (b)'])
    expect(await updateSubmodule(main, 'a (b)')).toEqual({ ok: true })
    expect(byPath(await readSubmodules(main))['a (b)']).toBe('ok')
  })

  it('shows git refusing a local path as the URL, and leaves the list readable', async () => {
    const { main } = await fixture()
    const copy = path.join(path.dirname(main), `${path.basename(main)}-clone`)
    gitSync(path.dirname(main), ['clone', '-q', main, copy])
    const answer = await updateSubmodule(copy, 'sub dir')
    expect(answer).toMatchObject({ ok: false, reason: 'failed' })
    expect(answer.ok === false ? answer.output : '').toContain("transport 'file' not allowed")
    expect(byPath(await readSubmodules(copy))['sub dir']).toBe('uninitialized')
  })
})
