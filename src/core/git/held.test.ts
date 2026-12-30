import { beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir } from '../worktrees/testRepo'
import { heldIn } from './held'

const SLOW_IO = { timeout: 60_000 }
let repo: string, base: string
const put = async (rel: string, body: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true })
  await fs.writeFile(path.join(repo, rel), body)
}
beforeEach(async () => {
  repo = await makeRepo('astera-held-')
  await put('.gitignore', 'out/\n')
  await put('logo.png', 'old')
  await put('icon.png', 'old')
  await put('[a].png', 'old')
  gitSync(repo, ['add', '.'])
  gitSync(repo, ['commit', '-m', 'start'])
  base = gitSync(repo, ['rev-parse', 'HEAD'])
})

describe('heldIn', SLOW_IO, () => {
  it('tells what the attempt found, what it committed, and what no commit has', async () => {
    await put('cover.png', 'made')
    await put('icon.png', 'new')
    gitSync(repo, ['add', '.'])
    gitSync(repo, ['commit', '-m', 'made'])
    await put('out/intro.mp4', 'a film')
    await put('loose.png', 'made')
    await put('staged.png', 'made')
    gitSync(repo, ['add', 'staged.png'])
    await put('[a].png', 'changed')
    const at = await heldIn(repo, base)
    expect(['logo.png', 'icon.png', 'cover.png', 'out/intro.mp4', 'loose.png', 'staged.png', '[a].png'].map((f) => [f, at(f)])).toEqual([
      ['logo.png', 'base'],
      ['icon.png', 'commit'],
      ['cover.png', 'commit'],
      ['out/intro.mp4', 'none'],
      ['loose.png', 'none'],
      ['staged.png', 'none'],
      ['[a].png', 'none']
    ])
  })
  it('names files from the folder asked about, below the repository too', async () => {
    await put('site/hero.png', 'made')
    gitSync(repo, ['add', '.'])
    gitSync(repo, ['commit', '-m', 'site'])
    await put('site/out/clip.mp4', 'a film')
    const at = await heldIn(path.join(repo, 'site'), base)
    expect([at('hero.png'), at('out/clip.mp4')]).toEqual(['commit', 'none'])
  })
  it('takes every tracked file for the one that was there where the start is not known', async () => {
    const [none, gone] = await Promise.all([heldIn(repo), heldIn(repo, 'f'.repeat(40))])
    expect([none('logo.png'), gone('logo.png'), none('out/x.mp4')]).toEqual(['base', 'base', 'none'])
  })
  it('says none of every file where git cannot answer', async () => {
    const at = await heldIn(await tempDir('astera-held-none-'), base)
    expect(at('logo.png')).toBe('none')
  })
})
