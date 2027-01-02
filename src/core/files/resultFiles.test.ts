// Mobile M3d design §3: a Task's videos and images are found each time they are asked for, in its folder or where they were kept
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir } from '../worktrees/testRepo'
import { keepOutputs, keptDirOf } from '../worktrees/keepOutputs'
import { createResultFiles, type OutputSpan } from './resultFiles'
import type { TaskMedia } from '../remote/outputs'

const SLOW_IO = { timeout: 60_000 }
const start = Date.now() - 600_000
let folder: string, span: OutputSpan
/** Written `minute` minutes after the Task began. */
const put = async (rel: string, minute = 1, body = rel): Promise<void> => {
  const full = path.join(folder, ...rel.split('/'))
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, body)
  const t = new Date(start + minute * 60_000)
  await fs.utimes(full, t, t)
}
const files = createResultFiles()
const list = async (s = span, from = files): Promise<TaskMedia> => {
  const r = await from.list(s)
  if ('refused' in r) throw new Error(r.refused.code)
  return r
}
const named = (r: TaskMedia): string[] => r.files.map((f) => f.rel)
const chunk = async (file: string, a: { offset?: number; length?: number; since?: { identity: string; size: number } } = {}, s = span): Promise<string> => {
  const r = await files.chunk(s, file, { offset: 0, length: 100, ...a })
  return 'refused' in r ? r.refused.code : Buffer.from(r.base64, 'base64').toString('utf8')
}
beforeEach(async () => {
  folder = path.join(await tempDir('astera-results-'), 'shop', 'intro')
  await fs.mkdir(folder, { recursive: true })
  span = { folder, since: start, until: start + 5 * 60_000 }
})

describe('list', SLOW_IO, () => {
  it('has the videos and images written in the Task’s time, videos first', async () => {
    await put('before.mp4', -1)
    await put('after.mp4', 6)
    await put('notes.txt')
    await put('out/cover.png', 3)
    await put('out/intro.mp4', 2)
    const got = await list()
    expect(got).toMatchObject({ total: 2, cut: false })
    expect(got.files).toEqual([
      expect.objectContaining({ rel: 'out/intro.mp4', kind: 'video', size: 13, dir: folder }),
      expect.objectContaining({ rel: 'out/cover.png', kind: 'image', dir: folder })
    ])
    expect(named(await list({ ...span, until: undefined }))).toContain('after.mp4')
  })
  it('shows twenty and counts the rest', async () => {
    for (let i = 0; i < 23; i++) await put(`f_${i}.png`)
    const got = await list()
    expect([got.total, got.files.length]).toEqual([23, 20])
  })
  it('leaves out the pictures a checkout wrote meanwhile', async () => {
    await fs.rm(folder, { recursive: true })
    await fs.rename(await makeRepo('astera-results-repo-'), folder)
    await put('logo.png')
    gitSync(folder, ['add', '.'])
    gitSync(folder, ['commit', '-m', 'logo'])
    const base = gitSync(folder, ['rev-parse', 'HEAD'])
    await put('cover.png')
    gitSync(folder, ['add', '.'])
    gitSync(folder, ['commit', '-m', 'cover'])
    expect(named(await list({ ...span, base }))).toEqual(['cover.png'])
  })
  it('goes on with what was kept once the folder is gone, and says what went with it', async () => {
    for (let i = 0; i < 22; i++) await put(`out/f_${i}.png`)
    await put('out/intro.mp4', 4)
    await keepOutputs(folder, { since: 0 })
    // One could not be moved: the folder stays, with it
    await put('out/late.mp4', 4)
    expect(named(await list()).slice(0, 2).sort()).toEqual(['out/intro.mp4', 'out/late.mp4'])
    await fs.rm(folder, { recursive: true })
    const got = await list()
    expect(got).toMatchObject({ total: 20, left: 3 })
    expect(got.files[0]).toMatchObject({ rel: 'out/intro.mp4', kept: true, dir: keptDirOf(folder) })
    // Another Task of the same folder has its own time
    expect(await list({ ...span, since: start + 6 * 60_000, until: undefined })).toEqual({ total: 0, cut: false, files: [], left: 3 })
  })
  it('is empty where there is neither', async () => {
    await fs.rm(folder, { recursive: true })
    expect(await list()).toEqual({ total: 0, cut: false, files: [] })
  })
  it('gives each file its facts, read once while it stays the same, and does not wait long for them', async () => {
    await put('a.mp4')
    await put('b.mp4')
    const probe = vi.fn((real: string) => (real.endsWith('a.mp4') ? Promise.resolve({ width: 2, height: 1 }) : new Promise<never>(() => {})))
    const slow = createResultFiles({ probe, factsMs: 50 })
    for (let i = 0; i < 2; i++) {
      const got = await list(span, slow)
      expect(got.files.map((f) => [f.rel, f.facts])).toEqual(expect.arrayContaining([['a.mp4', { width: 2, height: 1 }], ['b.mp4', undefined]]))
    }
    expect(probe).toHaveBeenCalledTimes(2)
    await put('a.mp4', 2, 'another')
    await list(span, slow)
    expect(probe).toHaveBeenCalledTimes(3)
  })
})

describe('chunk', SLOW_IO, () => {
  it('reads a piece, and the same file on where it was kept meanwhile', async () => {
    await put('out/intro.mp4', 1, 'a film')
    const first = await files.chunk(span, 'out/intro.mp4', { offset: 0, length: 2 })
    if ('refused' in first) throw new Error(first.refused.code)
    expect(first.size).toBe(6)
    await keepOutputs(folder, { since: 0 })
    await fs.rm(folder, { recursive: true })
    expect(await chunk('out/intro.mp4', { offset: 2, since: { identity: first.identity, size: 6 } })).toBe('film')
  })
  it('refuses what the list would not have', async () => {
    await put('notes.txt')
    await put('old.mp4', -1)
    await put('sub/x.mp4')
    await fs.writeFile(path.join(folder, '..', 'theirs.mp4'), 'x')
    expect(await Promise.all(['notes.txt', 'old.mp4', '../theirs.mp4', path.join(folder, 'sub', 'x.mp4'), 'nothing.mp4'].map((f) => chunk(f)))).toEqual([
      'NOT_MEDIA', 'FILE_NOT_FOUND', 'PATH_REFUSED', 'PATH_REFUSED', 'FILE_NOT_FOUND'
    ])
  })
  it('refuses a file through a link, which no list has', async () => {
    const theirs = path.join(folder, 'theirs')
    await put('theirs/x.mp4')
    await fs.symlink(theirs, path.join(folder, 'link'), 'junction')
    expect([await chunk('theirs/x.mp4'), await chunk('link/x.mp4')]).toEqual(['theirs/x.mp4', 'FILE_NOT_FOUND'])
  })
  it('leaves out and refuses what the asker is not to see', async () => {
    await put('mine/a.mp4')
    await put('theirs/b.mp4')
    const hidden = (rel: string): boolean => rel.startsWith('theirs/')
    const r = await files.list(span, hidden)
    expect(r).toMatchObject({ total: 1, files: [{ rel: 'mine/a.mp4' }] })
    expect(await files.chunk(span, 'theirs/b.mp4', { offset: 0, length: 1 }, hidden)).toMatchObject({ refused: { code: 'FILE_NOT_FOUND' } })
  })
  it('refuses to go on with another version of the file', async () => {
    await put('a.mp4', 1, 'one')
    const first = await files.chunk(span, 'a.mp4', { offset: 0, length: 1 })
    if ('refused' in first) throw new Error(first.refused.code)
    const since = { identity: first.identity, size: first.size }
    await put('b.mp4', 2, 'two')
    await fs.rename(path.join(folder, 'b.mp4'), path.join(folder, 'a.mp4'))
    expect(await chunk('a.mp4', { offset: 1, since })).toBe('FILE_REPLACED')
    // Written again in its place, after the Task
    await put('a.mp4', 9, 'three')
    const now = await fs.stat(path.join(folder, 'a.mp4'), { bigint: true })
    expect(await chunk('a.mp4', { offset: 1, since: { identity: `${now.dev}:${now.ino}`, size: 3 } })).toBe('FILE_REPLACED')
  })
})

describe('a file by the name someone wrote', SLOW_IO, () => {
  const named = async (name: string, over: { cwd?: string; hidden?: (rel: string) => boolean } = {}, from = files): Promise<string | null> =>
    (await from.named(folder, over.cwd ?? folder, name, over.hidden))?.rel ?? null

  it('is the one it says from the folder it was written in, and otherwise the newest that ends so', async () => {
    await put('intro.mp4', 1)
    await put('video/out/intro.mp4', 3)
    await put('old/out/intro.mp4', 2)
    await put('video/out/reintro.mp4', 4)
    expect(await named('intro.mp4')).toBe('intro.mp4')
    expect(await named('out/intro.mp4')).toBe('video/out/intro.mp4')
    expect(await named('intro.mp4', { cwd: path.join(folder, 'old') })).toBe('video/out/intro.mp4')
    expect(await named('../intro.mp4', { cwd: path.join(folder, 'old') })).toBe('intro.mp4')
    expect(await named(path.join(folder, 'old', 'out', 'intro.mp4'))).toBe('old/out/intro.mp4')
  })
  it('is none that is not there, is no video or image, lies outside, or is not to be seen', async () => {
    await put('out/intro.mp4')
    await put('notes.ts')
    await fs.writeFile(path.join(folder, '..', 'beside.mp4'), 'beside')
    for (const name of ['none.mp4', 'notes.ts', '../beside.mp4', path.join(folder, '..', 'beside.mp4'), path.join(folder, 'none', 'intro.mp4'), '.', '']) expect(await named(name), name).toBeNull()
    for (const name of ['out/intro.mp4', 'intro.mp4']) expect(await named(name, { hidden: (rel) => rel.startsWith('out/') }), name).toBeNull()
  })
  it('comes with its facts, and is read by the piece', async () => {
    await put('out/intro.mp4', 1, 'a film')
    const facts = { durationMs: 30_000 }
    expect(await createResultFiles({ probe: async () => facts }).named(folder, folder, 'intro.mp4')).toMatchObject({ rel: 'out/intro.mp4', kind: 'video', size: 6, facts })
    const r = await files.piece(folder, 'out/intro.mp4', { offset: 2, length: 100 })
    expect('refused' in r ? r.refused.code : Buffer.from(r.base64, 'base64').toString()).toBe('film')
    await put('notes.ts')
    for (const [rel, code] of [['notes.ts', 'NOT_MEDIA'], ['none.mp4', 'FILE_NOT_FOUND']]) {
      const no = await files.piece(folder, rel, { offset: 0, length: 100 })
      expect('refused' in no && no.refused.code, rel).toBe(code)
    }
  })
})
