// A render is written where the project ignores it, so no commit has it and git does not mention it: it must outlive the
// work folder (Mobile M3d design §2). Real git and real files throughout.
import { beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { findOutputs } from '../files/outputs'
import { gitSync, makeRepo, tempDir } from './testRepo'
import { KEPT_NOTE, dropKept, goneOf, keepOutputs, keptDirOf, keptNoteOf, keptOf, sweepKept } from './keepOutputs'

const SLOW_IO = { timeout: 60_000 }
let root: string, folder: string, base: string, since: number
const at = (rel: string): string => path.join(folder, ...rel.split('/'))
const put = async (rel: string, body = rel): Promise<void> => {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true })
  await fs.writeFile(at(rel), body)
}
const commit = (m: string): void => {
  gitSync(folder, ['add', '.'])
  gitSync(folder, ['commit', '-m', m])
}
/** Every file below `dir`, by its path from there. */
const under = async (dir: string): Promise<string[]> =>
  (await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []))
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort()
const kept = async (): Promise<string[]> => (await under(keptDirOf(folder))).filter((f) => f !== KEPT_NOTE)
const keep = (o: Parameters<typeof keepOutputs>[1] | object = {}): ReturnType<typeof keepOutputs> => keepOutputs(folder, { since, base, ...o })

beforeEach(async () => {
  root = await tempDir('astera-keep-')
  folder = path.join(root, 'shop', 'intro-video')
  await fs.mkdir(path.dirname(folder))
  await fs.rename(await makeRepo('astera-keep-repo-'), folder)
  await put('.gitignore', 'out/\n')
  await put('logo.png')
  commit('start')
  base = gitSync(folder, ['rev-parse', 'HEAD'])
  since = Date.now() - 1000
})

describe('keepOutputs', SLOW_IO, () => {
  it('moves an ignored render out beside the folder, its path, bytes and time as they were', async () => {
    await put('out/ko/intro.mp4', 'a film')
    const { mtimeMs } = await fs.stat(at('out/ko/intro.mp4'))
    expect(await keep()).toEqual({ kept: 1, left: 0 })
    const to = path.join(path.dirname(folder), '.outputs', 'intro-video', 'out', 'ko', 'intro.mp4')
    expect(await fs.readFile(to, 'utf8')).toBe('a film')
    expect((await fs.stat(to)).mtimeMs).toBe(mtimeMs)
    await expect(fs.stat(at('out/ko/intro.mp4'))).rejects.toThrow()
    expect(await keptNoteOf(folder)).toMatchObject({ v: 1, folder, left: 0 })
  })
  it('leaves what was there before the work, and copies what the work committed, so the folder stays clean', async () => {
    await put('cover.png', 'made')
    commit('a cover')
    const past = new Date(Date.now() - 500)
    await fs.utimes(at('cover.png'), past, past)
    expect(await keep()).toEqual({ kept: 1, left: 0 })
    expect(await kept()).toEqual(['cover.png'])
    expect((await fs.stat(path.join(keptDirOf(folder), 'cover.png'))).mtimeMs).toBeCloseTo(past.getTime(), -1)
    expect(gitSync(folder, ['status', '--porcelain'])).toBe('')
  })
  it('moves a picture that was changed or staged and never committed', async () => {
    await put('logo.png', 'redrawn')
    await put('new.png')
    gitSync(folder, ['add', 'new.png'])
    await keep()
    expect(await kept()).toEqual(['logo.png', 'new.png'])
  })
  it('keeps twenty at most, what only the folder has first and videos before images, and notes how many it left', async () => {
    for (let i = 0; i < 6; i++) await put(`art/${i}.png`)
    commit('art')
    for (let i = 0; i < 25; i++) await put(`out/f_${i}.png`)
    await put('out/z.mp4')
    expect(await keep()).toEqual({ kept: 20, left: 6 })
    const names = await kept()
    expect(names).toHaveLength(20)
    expect(names).toContain('out/z.mp4')
    expect(names.filter((n) => n.startsWith('art/'))).toEqual([])
    expect((await keptNoteOf(folder))?.left).toBe(6)
  })
  it('leaves a file from before the work, a link, and one that holds a credential', async () => {
    await put('out/old.mp4')
    const old = new Date(since - 60_000)
    await fs.utimes(at('out/old.mp4'), old, old)
    await put('.aws/credentials.png')
    const outside = path.join(await tempDir('astera-keep-out-'), 'theirs.mp4')
    await fs.writeFile(outside, 'theirs')
    await fs.symlink(outside, at('out/link.mp4'), 'file').catch(() => {}) // not allowed to every Windows account
    expect(await keep()).toEqual({ kept: 0, left: 0 })
    expect(await fs.readFile(outside, 'utf8')).toBe('theirs')
  })
  it('makes no folder where there is nothing to keep', async () => {
    expect(await keep()).toEqual({ kept: 0, left: 0 })
    await expect(fs.stat(path.join(path.dirname(folder), '.outputs'))).rejects.toThrow()
    expect(await keptNoteOf(folder)).toBeNull()
  })
  it('fails where a file cannot be moved, and goes on from there the next time', async () => {
    await put('out/a.mp4', 'one')
    await put('out/b.mp4', 'two')
    const held = async (from: string, to: string): Promise<void> => {
      if (from.endsWith('b.mp4')) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      await fs.rename(from, to)
    }
    await expect(keepOutputs(folder, { since, base, rename: held })).rejects.toThrow('EBUSY')
    expect(await fs.readFile(at('out/b.mp4'), 'utf8')).toBe('two')
    expect(await keep()).toEqual({ kept: 1, left: 0 })
    expect(await kept()).toEqual(['out/a.mp4', 'out/b.mp4'])
  })
  it('keeps all it found where git cannot read the folder', async () => {
    await put('out/intro.mp4')
    await fs.rm(at('.git'), { recursive: true, force: true })
    await keep()
    expect(await kept()).toContain('out/intro.mp4')
  })
  it('fails where the folder may not be looked through: it is not to be removed for that', async () => {
    await put('out/intro.mp4', 'a film')
    await expect(keep({ look: async () => null })).rejects.toThrow('UNREACHABLE')
    expect(await fs.readFile(at('out/intro.mp4'), 'utf8')).toBe('a film')
  })
  it('says that a look did not go all the way', async () => {
    await put('out/intro.mp4', 'a film')
    const look: typeof findOutputs = async (a) => ({ ...(await findOutputs(a))!, cut: true })
    expect(await keep({ look })).toEqual({ kept: 1, left: 0, cut: true })
  })
  it('has nothing to keep of a folder that is gone', async () => {
    await fs.rm(folder, { recursive: true, force: true })
    expect(await keep()).toEqual({ kept: 0, left: 0 })
  })
})

describe('what was kept, later', SLOW_IO, () => {
  const there = (p: string): Promise<boolean> => fs.stat(p).then(() => true, () => false)
  it('says how many files are kept and how large, and removes them', async () => {
    await put('out/a.mp4', '12345')
    await put('out/ko/b.mp4', '123')
    await keep()
    const gone = path.join(path.dirname(folder), 'never-kept')
    expect(await keptOf([folder, gone])).toEqual({ files: 2, bytes: 8 })
    await dropKept([folder, gone])
    expect(await there(path.dirname(keptDirOf(folder)))).toBe(false)
    expect(await keptOf([folder])).toEqual({ files: 0, bytes: 0 })
    expect(await there(folder)).toBe(true)
  })
  it('takes the repository’s folder too once nothing is in it, and never the root', async () => {
    await put('out/a.mp4')
    await keep()
    await fs.rm(folder, { recursive: true, force: true })
    await dropKept([folder], root)
    expect(await there(path.dirname(folder))).toBe(false)
    expect(await there(root)).toBe(true)
    // Right under the root, whose own folder that is
    const bare = path.join(root, 'bare')
    await fs.mkdir(path.join(bare, 'out'), { recursive: true })
    await fs.writeFile(path.join(bare, 'out', 'b.mp4'), 'b')
    await keepOutputs(bare, { since })
    await fs.rm(bare, { recursive: true, force: true })
    await dropKept([bare], root)
    expect(await there(keptDirOf(bare))).toBe(false)
    expect(await there(root)).toBe(true)
  })
  it('tells the folders that are gone from those still there', async () => {
    const gone = path.join(path.dirname(folder), 'gone')
    expect(await goneOf([folder, gone])).toEqual([gone])
  })
  it('never removes a folder without its note, or with the note of another', async () => {
    const dir = keptDirOf(folder)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'mine.mp4'), 'x')
    await dropKept([folder])
    await fs.writeFile(path.join(dir, KEPT_NOTE), JSON.stringify({ v: 1, folder: path.join(folder, 'other'), at: '2020-01-01T00:00:00Z', left: 0 }))
    await dropKept([folder])
    expect(await there(path.join(dir, 'mine.mp4'))).toBe(true)
  })
  it('sweeps what no attempt names once it is old, and not before', async () => {
    await put('out/a.mp4')
    await keep()
    const at = Date.parse((await keptNoteOf(folder))!.at)
    expect(await sweepKept(root, () => true, at + 1)).toBe(0)
    expect(await sweepKept(root, () => false, at)).toBe(0)
    expect(await there(keptDirOf(folder))).toBe(true)
    await fs.rm(folder, { recursive: true, force: true })
    expect(await sweepKept(root, () => false, at + 1)).toBe(1)
    expect(await there(path.dirname(folder))).toBe(false)
    expect(await sweepKept(path.join(root, 'nowhere'), () => false, at + 1)).toBe(0)
  })
})
