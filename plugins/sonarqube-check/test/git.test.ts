// The branch a Task's folder is on, as the SonarQube check asks git for it (PE-03): a name, or null whenever git cannot
// give one.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { gitSync, tempDir } from '../../../src/core/worktrees/testRepo'

const { branchOf } = await import('../lib/git.mjs')

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await removeFixture(dirs.pop() as string)
})
async function repo() {
  const at = await tempDir('astera-sonar-git-')
  dirs.push(at)
  gitSync(at, ['init', '-q', '-b', 'main'])
  await fs.writeFile(path.join(at, 'a.txt'), 'a\n')
  gitSync(at, ['add', 'a.txt'])
  gitSync(at, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--no-verify', '-m', 'a'])
  return at
}

describe('branchOf', () => {
  it('names the branch checked out', async () => {
    const at = await repo()
    expect(await branchOf(at)).toBe('main')
    gitSync(at, ['checkout', '-q', '-b', 'feat/x'])
    expect(await branchOf(at)).toBe('feat/x')
  })

  it('names the branch, not a ref git would have to tell apart from a tag, and a branch with no commit yet', async () => {
    const at = await repo()
    gitSync(at, ['tag', 'main'])
    expect(await branchOf(at)).toBe('main')
    const unborn = await tempDir('astera-sonar-unborn-')
    dirs.push(unborn)
    gitSync(unborn, ['init', '-q', '-b', 'feat/new'])
    expect(await branchOf(unborn)).toBe('feat/new')
  })

  it('answers null on a detached HEAD, outside a checkout, and without git', async () => {
    const at = await repo()
    gitSync(at, ['checkout', '-q', '--detach'])
    expect(await branchOf(at)).toBeNull()
    const plain = await tempDir('astera-sonar-nogit-')
    dirs.push(plain)
    await fs.writeFile(path.join(plain, '.git'), 'not a repository\n')
    expect(await branchOf(plain)).toBeNull()
    expect(await branchOf(at, path.join(plain, 'no-such-git'))).toBeNull()
  })
})
