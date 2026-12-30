// Remote render and outputs design §7.4: when a remote run ends, the videos and images written while it ran are found
// in its folder by a bounded scan (A3), then their facts are filled in
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRunOutputs } from './serverOutputs'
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
