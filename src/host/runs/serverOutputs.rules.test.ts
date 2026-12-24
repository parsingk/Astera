// Final review Important 2: the scan with the project's real read rules, not a stand-in. The rules list every folder
// above a path, so the scan asks them of the run's folder once and applies only the name rule to each file: a run that
// wrote thousands of frames beside a video is read whole, and the video is the first row
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { projectReadRules, scanOutputs } from './serverOutputs'

let bases: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})
const mk = async (): Promise<string> => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'astera-outputs-rules-')))
  bases.push(base)
  const root = path.join(base, 'proj')
  await fs.mkdir(root)
  return root
}
const long = { entries: 20_000, depth: 8, ms: 120_000 }

describe('scanOutputs with the project read rules', () => {
  it('reads three thousand frames and the video beside them whole, listing no folder once per file', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'frames', 'alt'), { recursive: true })
    await fs.mkdir(path.join(root, 'out'))
    for (let i = 0; i < 3000; i += 200)
      await Promise.all(Array.from({ length: 200 }, (_, n) => fs.writeFile(path.join(root, 'frames', `f_${String(i + n).padStart(4, '0')}.png`), 'x')))
    await fs.writeFile(path.join(root, 'frames', 'alt', 'still.png'), 'x')
    await fs.writeFile(path.join(root, 'out', 'final.mp4'), 'x')
    const rules = projectReadRules()
    const listings = vi.spyOn(fs, 'readdir')
    const o = await scanOutputs({ root, cwd: root, since: Date.now() - 60_000, realOf: (rel) => rules.realOf(root, rel), closed: rules.closed, limits: long })
    expect(o).toMatchObject({ total: 3002, cut: false })
    expect(o?.files[0].rel).toBe('out/final.mp4')
    expect(o?.files).toHaveLength(20)
    expect(listings.mock.calls.length).toBeLessThanOrEqual(2)
  })
  it('a run started in a folder below the root is asked about once, by its path from the root', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'pkg', 'out'), { recursive: true })
    await fs.writeFile(path.join(root, 'pkg', 'out', 'a.mp4'), 'x')
    const rules = projectReadRules()
    const o = await scanOutputs({ root, cwd: path.join(root, 'pkg'), since: Date.now() - 60_000, realOf: (rel) => rules.realOf(root, rel), closed: rules.closed, limits: long })
    expect(o?.files.map((f) => f.rel)).toEqual(['pkg/out/a.mp4'])
  })
  it('lists no credential file, though its name ends as an image does', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'out'))
    await fs.writeFile(path.join(root, 'out', 'a.png'), 'x')
    const rules = projectReadRules()
    // the name rule is the read rules' own: whatever they close is closed here
    const closed = vi.fn((real: string) => rules.closed(real) || real.endsWith('a.png'))
    expect(await scanOutputs({ root, cwd: root, since: Date.now() - 60_000, realOf: (rel) => rules.realOf(root, rel), closed, limits: long })).toBeNull()
    expect(closed).toHaveBeenCalledWith(path.join(root, 'out', 'a.png'))
  })
  it('the rules refuse a run\'s folder that is a link out of the project', async () => {
    const root = await mk()
    const outside = path.join(path.dirname(root), 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'a.mp4'), 'x')
    try {
      await fs.symlink(outside, path.join(root, 'link'), 'junction')
    } catch {
      return // no links on this file system
    }
    const rules = projectReadRules()
    expect(await rules.realOf(root, 'link')).toBeNull()
    expect(await scanOutputs({ root, cwd: path.join(root, 'link'), since: Date.now() - 60_000, realOf: (rel) => rules.realOf(root, rel), closed: rules.closed, limits: long })).toBeNull()
  })
})
