import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir } from '../../worktrees/testRepo'
import { BundleRefused, candidateCommits, makeBundle, reachableOf, sha256Of, takeBundle } from './commitBundle'

const head = (dir: string, ref = 'HEAD'): string => gitSync(dir, ['rev-parse', ref])
const commit = async (dir: string, file: string, body: string | Buffer = file): Promise<string> => {
  await fs.writeFile(path.join(dir, file), body)
  gitSync(dir, ['add', file])
  gitSync(dir, ['commit', '-m', file])
  return head(dir)
}
const refs = (dir: string): string => gitSync(dir, ['for-each-ref', 'refs/astera'])
const code = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(() => null, (err: unknown) => err)
  expect(e).toBeInstanceOf(BundleRefused)
  return (e as BundleRefused).code
}

let here: string, there: string, out: string, file: string
beforeEach(async () => {
  here = await makeRepo('astera-bundle-here-')
  await commit(here, 'shared.txt')
  there = path.join(await tempDir('astera-bundle-there-'), 'clone')
  gitSync(here, ['clone', '-q', here, there])
  for (const k of ['user.name', 'user.email']) gitSync(there, ['config', k, gitSync(here, ['config', k])])
  out = await tempDir('astera-bundle-out-')
  file = path.join(out, 'commits.bundle')
})
const REF = 'refs/astera/placed/d1'

// Real git on temp repositories, several processes a case
describe('commits carried in a bundle', { timeout: 60_000 }, () => {
  it('takes what the other side lacks, both ways, and leaves no ref where it was made', async () => {
    await commit(here, 'one.txt')
    const start = await commit(here, 'two.txt')
    const known = await reachableOf(there, await candidateCommits(here, start))
    expect(known).toEqual([head(there), head(there, 'HEAD~1')])
    const made = await makeBundle({ root: here, commit: start, known, file })
    expect(made?.bytes).toBe((await fs.stat(file)).size)
    expect(made?.commits).toBe(Number(gitSync(here, ['rev-list', '--count', start, '--not', ...known])))
    expect(refs(here)).toBe('')
    await takeBundle({ root: there, file, sha256: made!.sha256, ref: REF, head: start })
    expect(head(there, REF)).toBe(start)
    expect(gitSync(there, ['show', `${REF}:two.txt`])).toBe('two.txt')
    // Its branches and its folder are as they were
    expect(gitSync(there, ['status', '--porcelain'])).toBe('')
    expect(gitSync(there, ['branch', '--format=%(refname:short)']).split('\n')).toHaveLength(1)

    gitSync(there, ['checkout', '-q', '--detach', start])
    const result = await commit(there, 'made-there.txt')
    const back = path.join(out, 'back.bundle')
    const packed = await makeBundle({ root: there, commit: result, known: [start], file: back })
    await takeBundle({ root: here, file: back, sha256: packed!.sha256, ref: REF, head: result, base: start })
    expect(head(here, REF)).toBe(result)
  })

  it('makes none when the commit is there already', async () => {
    expect(await makeBundle({ root: here, commit: head(here), known: [head(here)], file })).toBeNull()
    await expect(fs.stat(file)).rejects.toThrow()
  })

  it('makes none for a repository that shares no commit', async () => {
    const other = await makeRepo('astera-bundle-other-')
    gitSync(other, ['commit', '--allow-empty', '--amend', '-m', 'another beginning'])
    const known = await reachableOf(other, await candidateCommits(here, head(here)))
    expect(known).toEqual([])
    expect(await code(makeBundle({ root: here, commit: head(here), known, file }))).toBe('NO_COMMON_COMMIT')
  })

  it('goes into a clone that has only the last commit', async () => {
    const shallow = path.join(out, 'shallow')
    gitSync(here, ['clone', '-q', '--depth', '1', `file://${here.replace(/\\/g, '/')}`, shallow])
    const start = await commit(here, 'later.txt')
    const known = await reachableOf(shallow, await candidateCommits(here, start))
    expect(known).toEqual([head(here, 'HEAD~1')])
    const made = await makeBundle({ root: here, commit: start, known, file })
    await takeBundle({ root: shallow, file, sha256: made!.sha256, ref: REF, head: start })
    expect(head(shallow, REF)).toBe(start)
  })

  it('is not written past the size that may be sent, nor past the room there is, and leaves no file', async () => {
    const known = [head(there)]
    const start = await commit(here, 'noise.bin', randomBytes(40 * 1024 * 1024))
    const left = async (): Promise<string[]> => await fs.readdir(out)
    expect(await code(makeBundle({ root: here, commit: start, known, file, max: 1024 * 1024 }))).toBe('BUNDLE_TOO_BIG')
    expect(await left()).toEqual([])
    // Asked while it is written, not only before
    let asked = 0
    expect(await code(makeBundle({ root: here, commit: start, known, file, fits: async () => ++asked < 2 }))).toBe('NO_ROOM')
    expect(asked).toBe(2)
    expect(await left()).toEqual([])
    expect(refs(here)).toBe('')
    // A disk that cannot be read holds nothing back
    expect(await makeBundle({ root: here, commit: start, known, file, fits: async () => Promise.reject(new Error('no figures')) })).toMatchObject({ commits: 1 })
  })

  it('does not count on a commit no ref reaches, which can be pruned before it is built on', async () => {
    const lost = await commit(there, 'lost.txt')
    gitSync(there, ['reset', '-q', '--hard', 'HEAD~1'])
    expect(await reachableOf(there, [lost, head(there)])).toEqual([head(there)])
    // What only a detached folder stands on is reached
    gitSync(there, ['checkout', '-q', '--detach', lost])
    expect(await reachableOf(there, [lost])).toEqual([lost])
  })

  it('takes nothing that is not a full commit id for one', async () => {
    expect(await reachableOf(there, ['--all', 'HEAD', head(there).slice(0, 12), ''])).toEqual([])
  })

  it('refuses a changed byte, another head and another base, and leaves no ref', async () => {
    const base = head(here)
    const start = await commit(here, 'one.txt')
    const made = await makeBundle({ root: here, commit: start, known: [base], file })
    const take = (over: Partial<Parameters<typeof takeBundle>[0]>): Promise<void> =>
      takeBundle({ root: there, file, sha256: made!.sha256, ref: REF, head: start, ...over })
    expect(await code(take({ head: base }))).toBe('HEAD_MISMATCH')
    const side = gitSync(there, ['commit-tree', `${base}^{tree}`, '-m', 'elsewhere'])
    expect(await code(take({ base: side }))).toBe('BASE_MISMATCH')
    const bytes = await fs.readFile(file)
    bytes[bytes.length - 30] ^= 0xff
    await fs.writeFile(file, bytes)
    expect(await code(take({}))).toBe('BUNDLE_DAMAGED')
    // Even when the digest was made of the damaged bytes, git's own does not agree: in a clone that has none of it yet
    const fresh = path.join(out, 'fresh')
    gitSync(there, ['clone', '-q', '--no-local', there, fresh])
    expect(await code(take({ root: fresh, sha256: await sha256Of(file) }))).toBe('BUNDLE_DAMAGED')
    expect(refs(there) + refs(fresh)).toBe('')
  })
})

describe('a long history', { timeout: 120_000 }, () => {
  let long: string
  const COMMITS = 25_000
  beforeAll(async () => {
    long = await makeRepo('astera-bundle-long-')
    const lines: string[] = []
    for (let i = 1; i <= COMMITS; i++)
      lines.push('commit refs/heads/long', `mark :${i}`, `committer a <a@a> ${1_700_000_000 + i} +0000`, 'data 1', 'x', ...(i > 1 ? [`from :${i - 1}`] : []), '')
    execFileSync('git', ['fast-import', '--quiet'], { cwd: long, input: lines.join('\n') })
    for (let i = 0; i < 130; i++) gitSync(long, ['update-ref', `refs/remotes/origin/b${i}`, `refs/heads/long~${i * 3}`])
  }, 120_000)

  it('is asked about in at most 256 commits: the last 64 in turn, then wider and wider, then the remote-tracking tips', async () => {
    const all = gitSync(long, ['rev-list', '--first-parent', 'refs/heads/long']).split('\n')
    const asked = await candidateCommits(long, head(long, 'refs/heads/long'))
    expect(asked.length).toBeLessThanOrEqual(256)
    expect(new Set(asked).size).toBe(asked.length)
    expect(asked.slice(0, 64)).toEqual(all.slice(0, 64))
    const at = asked.map((c) => all.indexOf(c)).filter((i) => i > 330)
    // Far enough back that a clone months old is found, and never past what is walked
    expect(Math.max(...at)).toBeGreaterThan(15_000)
    expect(Math.max(...at)).toBeLessThan(20_000)
    for (let i = 1; i < at.length; i++) expect(at[i]).toBeGreaterThan(at[i - 1])
  })
})
