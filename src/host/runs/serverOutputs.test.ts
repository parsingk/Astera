// Remote render and outputs design §7.4: when a remote run ends, the videos and images written while it ran are found
// in its folder by a bounded scan (A3), then their facts are filled in
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OUTPUT_SCAN_LIMITS, OUTPUT_SINCE_SLACK_MS, OUTPUT_SKIP_DIRS, createRunOutputs, scanOutputs } from './serverOutputs'
import type { MediaProbe } from '../media/probe'
import type { MediaFacts, RunOutputs } from '../../core/remote/outputs'

let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})
/** A project root holding `files` (paths with `/`, each a few bytes), all written "now". */
const mk = async (files: string[] = []): Promise<string> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-outputs-'))
  bases.push(base)
  const root = path.join(base, 'proj')
  await fs.mkdir(root)
  for (const f of files) await put(root, f)
  return root
}
const put = async (root: string, rel: string, bytes = 'x'): Promise<void> => {
  const full = path.join(root, ...rel.split('/'))
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, bytes)
}
/** The read rules for a test: every folder and file under the root may be read, unless `refuse` names it. */
const realOf =
  (root: string, refuse: string[] = []) =>
  async (rel: string): Promise<string | null> =>
    refuse.includes(rel) ? null : path.join(root, ...rel.split('/').filter((s) => s !== ''))
const long = { entries: 20_000, depth: 8, ms: 60_000 }
const scan = (root: string, o: Partial<Parameters<typeof scanOutputs>[0]> = {}): Promise<RunOutputs | null> =>
  scanOutputs({ root, cwd: root, since: Date.now() - 1000, realOf: realOf(root), limits: long, ...o })
const rels = (o: RunOutputs | null): string[] => (o?.files ?? []).map((f) => f.rel)

describe('scanOutputs', () => {
  it('stops at 20 000 entries, eight levels or two seconds, and allows a file two seconds before the start', () => {
    expect(OUTPUT_SCAN_LIMITS).toEqual({ entries: 20_000, depth: 8, ms: 2_000 })
    expect(OUTPUT_SINCE_SLACK_MS).toBe(2_000)
    expect([...OUTPUT_SKIP_DIRS]).toEqual(['.git', 'node_modules', '.venv', 'venv', '__pycache__'])
  })

  it('lists the media written since the run started, relative to the project root', async () => {
    const root = await mk(['work/out/launch.mp4', 'work/out/poster.png', 'work/notes.txt', 'elsewhere/other.mp4'])
    const o = await scan(root, { cwd: path.join(root, 'work') })
    expect(o).toMatchObject({ total: 2, cut: false })
    expect(o!.files).toEqual([
      { rel: 'work/out/launch.mp4', kind: 'video', size: 1, mtimeMs: expect.any(Number) },
      { rel: 'work/out/poster.png', kind: 'image', size: 1, mtimeMs: expect.any(Number) }
    ])
  })

  it('answers null when the run made no media', async () => {
    expect(await scan(await mk(['a.txt', 'src/b.ts']))).toBeNull()
    expect(await scan(await mk())).toBeNull()
  })

  it('leaves out a file older than the start, and keeps one inside the two-second allowance', async () => {
    const root = await mk(['old.mp4', 'edge.mp4', 'new.mp4'])
    const since = Date.now() - 60_000
    await fs.utimes(path.join(root, 'old.mp4'), (since - 10_000) / 1000, (since - 10_000) / 1000)
    await fs.utimes(path.join(root, 'edge.mp4'), (since - 1_500) / 1000, (since - 1_500) / 1000)
    expect(rels(await scan(root, { since })).sort()).toEqual(['edge.mp4', 'new.mp4'])
  })

  it.each(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', '.next'])('does not enter %s', async (dir) => {
    expect(await scan(await mk([`${dir}/a.mp4`, `sub/${dir}/b.mp4`]))).toBeNull()
  })

  it.each(['out', 'dist', 'build'])('does enter %s', async (dir) => {
    expect((await scan(await mk([`${dir}/a.mp4`])))?.total).toBe(1)
  })

  it('follows no symbolic link, to a file or to a folder', async () => {
    const root = await mk(['work/keep.txt'])
    const outside = path.join(path.dirname(root), 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'real.mp4'), 'x')
    // Each kind of link on its own: Windows makes a folder junction for anyone and a file link only for some accounts
    const made = await Promise.all([
      fs.symlink(path.join(outside, 'real.mp4'), path.join(root, 'work', 'link.mp4'), 'file').then(
        () => true,
        () => false
      ),
      fs.symlink(outside, path.join(root, 'work', 'linked'), 'junction').then(
        () => true,
        () => false
      )
    ])
    if (!made.includes(true)) return // this computer will not make a link for this account: nothing to check
    expect(await scan(root, { cwd: path.join(root, 'work') })).toBeNull()
  })

  it('leaves out a file the read rules close by its name, and does not count it', async () => {
    const root = await mk(['secret/a.mp4', 'b.mp4'])
    const o = await scan(root, { closed: (real) => real === path.join(root, 'secret', 'a.mp4') })
    expect(o).toMatchObject({ total: 1, cut: false })
    expect(rels(o)).toEqual(['b.mp4'])
  })

  it('a name rule that throws leaves that file out and no more', async () => {
    const root = await mk(['a.mp4', 'b.mp4'])
    const o = await scan(root, {
      closed: (real) => {
        if (real.endsWith('a.mp4')) throw new Error('x')
        return false
      }
    })
    expect(rels(o)).toEqual(['b.mp4'])
  })

  // Final review Important 2: the read rules list every folder above a file, so asking them of each file listed a
  // folder of frames once per frame and the time cap ended the scan long before the entries cap
  it('asks the read rules of the run\'s folder once, however many files it holds', async () => {
    const root = await mk([...Array.from({ length: 40 }, (_, i) => `sub/frames/f${i}.png`), 'sub/out/a.mp4', 'sub/b.mp4'])
    const asked: string[] = []
    const real = realOf(root)
    const o = await scan(root, {
      cwd: path.join(root, 'sub'),
      realOf: async (rel) => {
        asked.push(rel)
        return real(rel)
      }
    })
    expect(asked).toEqual(['sub'])
    expect(o).toMatchObject({ total: 42, cut: false })
    expect(rels(o).slice(0, 2)).toEqual(['sub/b.mp4', 'sub/out/a.mp4'])
  })
  it('asks them of the project root as the empty path when the run started there', async () => {
    const root = await mk(['a.mp4'])
    const asked: string[] = []
    await scan(root, { realOf: async (rel) => (asked.push(rel), root) })
    expect(asked).toEqual([''])
  })
  it('finds nothing when the read rules refuse the run\'s folder', async () => {
    const root = await mk(['sub/a.mp4'])
    expect(await scan(root, { cwd: path.join(root, 'sub'), realOf: realOf(root, ['sub']) })).toBeNull()
  })
  it('gives the name rule each file\'s real path, built from the folder\'s', async () => {
    const root = await mk(['sub/out/a.mp4'])
    const seen: string[] = []
    await scan(root, { cwd: path.join(root, 'sub'), realOf: async () => path.join('R', 'eal'), closed: (real) => (seen.push(real), false) })
    expect(seen).toEqual([path.join('R', 'eal', 'out', 'a.mp4')])
  })

  // Review focus 4: a run that writes frames by the thousand
  it('lists twenty and counts the rest, videos first', async () => {
    const root = await mk([...Array.from({ length: 30 }, (_, i) => `out/frame-${i + 1}.png`), 'out/z.mp4'])
    const o = await scan(root)
    expect(o).toMatchObject({ total: 31, cut: false })
    expect(o!.files).toHaveLength(20)
    expect(rels(o).slice(0, 4)).toEqual(['out/z.mp4', 'out/frame-1.png', 'out/frame-2.png', 'out/frame-3.png'])
    expect(rels(o).at(-1)).toBe('out/frame-19.png')
  })

  it('stops at the entries cap and says it was cut', async () => {
    const root = await mk(Array.from({ length: 10 }, (_, i) => `f${i}.mp4`))
    const o = await scan(root, { limits: { entries: 5, depth: 8, ms: 60_000 } })
    expect(o!.cut).toBe(true)
    expect(o!.total).toBe(5)
  })

  it('stops at the depth cap, and says it was cut when it found something above', async () => {
    const root = await mk(['a/b/c/x.mp4'])
    expect(await scan(root, { limits: { entries: 20_000, depth: 3, ms: 60_000 } })).toBeNull()
    expect((await scan(root, { limits: { entries: 20_000, depth: 4, ms: 60_000 } }))?.total).toBe(1)
    await put(root, 'top.mp4')
    expect(await scan(root, { limits: { entries: 20_000, depth: 3, ms: 60_000 } })).toMatchObject({ total: 1, cut: true })
    expect(await scan(root, { limits: { entries: 20_000, depth: 4, ms: 60_000 } })).toMatchObject({ total: 2, cut: false })
  })

  it('stops at the time cap, keeping what it found', async () => {
    const root = await mk(['top.mp4', 'deep/x.mp4'])
    let t = 0
    // the clock jumps past the cap once the first folder has been read
    const o = await scan(root, {
      limits: { entries: 20_000, depth: 8, ms: 2_000 },
      now: () => t,
      closed: () => {
        t = 3_000
        return false
      }
    })
    expect(o).toMatchObject({ total: 1, cut: true })
    expect(rels(o)).toEqual(['top.mp4'])
  })

  it('reads shallow folders before deep ones', async () => {
    const root = await mk(['top.mp4', 'deep/deeper/x.mp4'])
    const o = await scan(root, { limits: { entries: 3, depth: 8, ms: 60_000 } })
    expect(o).toMatchObject({ total: 1, cut: true })
    expect(rels(o)).toEqual(['top.mp4'])
  })

  it('finds nothing from a folder outside the project', async () => {
    const root = await mk(['a.mp4'])
    const outside = path.join(path.dirname(root), 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'b.mp4'), 'x')
    expect(await scan(root, { cwd: outside })).toBeNull()
    expect(await scan(root, { cwd: path.dirname(root) })).toBeNull()
  })

  it('rejects when the run\'s folder cannot be read at all', async () => {
    const root = await mk()
    await expect(scan(root, { cwd: path.join(root, 'gone') })).rejects.toThrow()
  })

  it('a folder that cannot be read further down is passed over', async () => {
    const root = await mk(['a.mp4', 'sub/b.mp4'])
    // sub disappears while the scan runs: after the top folder's file was seen
    let gone: Promise<void> | null = null
    const o = await scan(root, {
      closed: () => {
        gone ??= fs.rm(path.join(root, 'sub'), { recursive: true, force: true })
        return false
      },
      // the removal is over before the scan opens the next folder
      now: () => Date.now()
    })
    await gone
    expect(rels(o)).toContain('a.mp4')
    expect(o?.cut).toBe(false)
  })
})

describe('createRunOutputs', () => {
  const exited = (root: string, startedAt = Date.now() - 1000) => ({ runId: 'r1', projectPath: root, startedAt })
  const make = (root: string, probe: MediaProbe['probe'], held: (runId: string) => boolean = () => true) => {
    const set = vi.fn<(runId: string, o: RunOutputs) => void>()
    const log = vi.fn()
    const outputs = createRunOutputs({ realOf: (r, rel) => realOf(r)(rel), probe: { probe }, set, held, log, limits: long })
    return { outputs, set, log }
  }

  // Final review Minor 7: a run dismissed or run again while its outputs are read has no row to put facts on, and its
  // probes would only hold the two slots an open tab's own question waits for
  it('probes nothing for a run that is no longer held when the scan ends', async () => {
    const root = await mk(['a.mp4', 'b.mp4', 'c.mp4'])
    const probe = vi.fn(async (): Promise<MediaFacts> => ({ width: 2, height: 1 }))
    const { outputs, set } = make(root, probe, () => false)
    await outputs.recordExit(exited(root), root)
    expect(probe).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })
  it('stops probing once the run is let go, between two batches', async () => {
    const root = await mk(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4'])
    let held = true
    const probe = vi.fn(async (): Promise<MediaFacts> => {
      // the run is dismissed while the first batch of two is being read
      held = false
      return { width: 2, height: 1 }
    })
    const { outputs, set } = make(root, probe, () => held)
    await outputs.recordExit(exited(root), root)
    expect(probe).toHaveBeenCalledTimes(2)
    // the scan was set while the run was held; the facts of a run nobody holds are not
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('sets nothing for a run that made no media', async () => {
    const root = await mk(['a.txt'])
    const probe = vi.fn(async () => ({}))
    const { outputs, set } = make(root, probe)
    await outputs.recordExit(exited(root), root)
    expect(set).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it('sets the scan at once, then again with the facts', async () => {
    const root = await mk(['out/a.mp4', 'out/b.png'])
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const probe = vi.fn(async (real: string): Promise<MediaFacts> => {
      await gate
      return { width: real.endsWith('a.mp4') ? 1920 : 800, height: 600 }
    })
    const { outputs, set } = make(root, probe)
    const done = outputs.recordExit(exited(root), root)
    await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(1))
    expect(set.mock.calls[0][0]).toBe('r1')
    expect(set.mock.calls[0][1].files.map((f) => f.facts)).toEqual([undefined, undefined])
    release()
    await done
    expect(set).toHaveBeenCalledTimes(2)
    expect(set.mock.calls[1][1]).toMatchObject({ total: 2, cut: false })
    expect(set.mock.calls[1][1].files.map((f) => [f.rel, f.facts])).toEqual([
      ['out/a.mp4', { width: 1920, height: 600 }],
      ['out/b.png', { width: 800, height: 600 }]
    ])
    expect(probe.mock.calls.map((c) => c[0])).toEqual([path.join(root, 'out', 'a.mp4'), path.join(root, 'out', 'b.png')])
  })

  // Review focus 4: thousands of frames cost twenty probes
  it('probes only the listed files, two at a time', async () => {
    const root = await mk(Array.from({ length: 30 }, (_, i) => `f-${i + 1}.png`))
    let inFlight = 0
    let most = 0
    const probe = vi.fn(async (): Promise<MediaFacts> => {
      inFlight += 1
      most = Math.max(most, inFlight)
      await new Promise((r) => setTimeout(r, 2))
      inFlight -= 1
      return { width: 1, height: 1 }
    })
    const { outputs, set } = make(root, probe)
    await outputs.recordExit(exited(root), root)
    expect(probe).toHaveBeenCalledTimes(20)
    expect(most).toBe(2)
    expect(set).toHaveBeenCalledTimes(11) // the scan, then one for each batch of two
    expect(set.mock.calls.at(-1)![1].files.every((f) => f.facts !== undefined)).toBe(true)
    expect(set.mock.calls.at(-1)![1].total).toBe(30)
  })

  it('stops probing when there is no ffprobe', async () => {
    const root = await mk(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4', 'f.mp4'])
    const probe = vi.fn(async () => 'no-ffprobe' as const)
    const { outputs, set } = make(root, probe)
    await outputs.recordExit(exited(root), root)
    expect(probe.mock.calls.length).toBeLessThanOrEqual(2) // the first batch, and no more
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('a file ffprobe cannot read keeps its row without facts', async () => {
    const root = await mk(['a.mp4', 'b.mp4'])
    const probe = vi.fn(async (real: string) => (real.endsWith('a.mp4') ? ('failed' as const) : { width: 2, height: 2 }))
    const { outputs, set } = make(root, probe)
    await outputs.recordExit(exited(root), root)
    expect(set.mock.calls.at(-1)![1].files.map((f) => [f.rel, f.facts])).toEqual([
      ['a.mp4', undefined],
      ['b.mp4', { width: 2, height: 2 }]
    ])
  })

  it('a batch that learned nothing does not wake anyone', async () => {
    const root = await mk(['a.mp4', 'b.mp4'])
    const { outputs, set } = make(
      root,
      vi.fn(async () => ({}))
    )
    await outputs.recordExit(exited(root), root)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('a probe that throws leaves the row as the scan set it', async () => {
    const root = await mk(['a.mp4'])
    const { outputs, set, log } = make(
      root,
      vi.fn(async () => {
        throw new Error('boom')
      })
    )
    await expect(outputs.recordExit(exited(root), root)).resolves.toBeUndefined()
    expect(set).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('logs and sets nothing when the scan cannot run', async () => {
    const root = await mk()
    const { outputs, set, log } = make(
      root,
      vi.fn(async () => ({}))
    )
    await expect(outputs.recordExit(exited(root), path.join(root, 'gone'))).resolves.toBeUndefined()
    expect(set).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('scans from the run\'s start, so a file of an earlier run is not this run\'s', async () => {
    const root = await mk(['earlier.mp4'])
    const started = Date.now() + 60_000
    const { outputs, set } = make(
      root,
      vi.fn(async () => ({}))
    )
    await outputs.recordExit(exited(root, started), root)
    expect(set).not.toHaveBeenCalled()
  })
})
