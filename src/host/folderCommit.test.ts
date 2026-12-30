// The folder's commit and whether it holds changes in no commit, as a completion check's revision is judged against them
// (PE-B part 2), read with git from real temporary repositories.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { folderClean, folderHead, folderState } from './folderCommit'
import { gitSync, makeRepo, tempDir } from '../core/worktrees/testRepo'
import { removeFixture } from '../core/testFixtures'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeFixture(d)
})
const repo = async (): Promise<string> => {
  const r = await makeRepo('astera-folder-commit ')
  dirs.push(r)
  return r
}

describe('the folder’s commit', () => {
  it('is the commit git names for HEAD', async () => {
    const r = await repo()
    expect(await folderHead(r)).toBe(gitSync(r, ['rev-parse', 'HEAD']).trim().toLowerCase())
  })

  it('is clean with nothing changed, and holds changes after a tracked edit or a new file', async () => {
    const r = await repo()
    expect(await folderClean(r)).toBe(true)
    await fs.writeFile(path.join(r, 'f.txt'), 'changed', 'utf8')
    expect(await folderClean(r)).toBe(false)
    gitSync(r, ['checkout', '--', 'f.txt'])
    expect(await folderClean(r)).toBe(true)
    await fs.writeFile(path.join(r, 'new.txt'), 'n', 'utf8')
    expect(await folderClean(r)).toBe(false)
  })

  // Review Focus 3: a Task folder inside a larger repository counts every change of the working tree
  it('holds changes for a Task folder inside the repository when the change is in a folder beside it', async () => {
    const r = await repo()
    await fs.mkdir(path.join(r, 'task'))
    await fs.mkdir(path.join(r, 'other'))
    await fs.writeFile(path.join(r, 'task', 'a.txt'), 'a', 'utf8')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-m', 'two folders'])
    expect(await folderClean(path.join(r, 'task'))).toBe(true)
    await fs.writeFile(path.join(r, 'other', 'b.txt'), 'b', 'utf8')
    expect(await folderClean(path.join(r, 'task'))).toBe(false)
    expect(await folderHead(path.join(r, 'task'))).toBe(await folderHead(r))
  })

  it('is unknown for a folder that is no repository', async () => {
    const plain = await tempDir('astera-folder-plain ')
    dirs.push(plain)
    expect(await folderHead(plain)).toBeNull()
    expect(await folderClean(plain)).toBeNull()
    expect(await folderState(plain)).toBeNull()
  })

  it('is read together with whether the folder is clean, and not at all once the folder is gone', async () => {
    const r = await repo()
    const head = gitSync(r, ['rev-parse', 'HEAD']).trim().toLowerCase()
    expect(await folderState(r)).toEqual({ head, clean: true })
    await fs.writeFile(path.join(r, 'new.txt'), 'n', 'utf8')
    expect(await folderState(r)).toEqual({ head, clean: false })
    expect(await folderState(path.join(r, 'not-there'))).toBeNull()
  })
})
