// Run folders (PE-06): each run's report, artifacts and record in a folder of the plugin's own under the temporary
// folder, never in the project; the newest ten kept; a folder is the plugin's only when its marker names it, and a link
// is never followed. An attachment is read only from inside its run folder, a screenshot only as a PNG or JPEG.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'

const { createRunFolders, MARKER } = await import('../lib/runFolders.mjs')

const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})
const temp = (): string => {
  const d = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'astera-pw-runs-')))
  made.push(d)
  return d
}
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const link = (target: string, at: string) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

function rig() {
  const base = path.join(temp(), 'astera-playwright-testing')
  return { base, folders: createRunFolders({ base, fs }) }
}

describe('run folders', () => {
  it('makes a run’s folder with its marker and output folder, and lists its record', async () => {
    const { base, folders } = rig()
    const dir = await folders.make(id(1))
    expect(dir).toBe(path.join(base, id(1)))
    expect(MARKER).toBe('.astera-playwright-run')
    expect(await fs.readFile(path.join(dir, MARKER), 'utf8')).toBe(id(1))
    expect(existsSync(folders.outputDir(id(1)))).toBe(true)
    expect(folders.outputDir(id(1))).toBe(path.join(dir, 'output'))
    expect(folders.reportFile(id(1))).toBe(path.join(dir, 'report.json'))
    expect(folders.lastRunFile(id(1))).toBe(path.join(dir, 'output', '.last-run.json'))
    await folders.write(id(1), { runId: id(1), startedAt: 5 })
    expect(await folders.list()).toEqual([{ runId: id(1), startedAt: 5 }])
    await folders.write(id(1), { runId: id(1), startedAt: 5, state: 'done' })
    expect(await folders.list()).toEqual([{ runId: id(1), startedAt: 5, state: 'done' }])
  })

  // Windows refuses to rename over a file another handle has open (a status read at that moment): the write waits for it
  it('writes a record while something is reading the old one', async () => {
    const { folders } = rig()
    const dir = await folders.make(id(1))
    await folders.write(id(1), { runId: id(1), startedAt: 1, state: 'running' })
    const reader = await fs.open(path.join(dir, 'run.json'), 'r')
    const closing = new Promise((resolve) => setTimeout(() => resolve(reader.close()), 150))
    await folders.write(id(1), { runId: id(1), startedAt: 1, state: 'done' })
    await closing
    expect(await folders.list()).toEqual([{ runId: id(1), startedAt: 1, state: 'done' }])
  })

  // The final review: the base has a fixed name in a shared temporary folder; another account could make it first, or
  // make it a link
  it('refuses a base that is a link, writing nothing through it and listing nothing from it', async () => {
    const outside = temp()
    const parent = temp()
    const base = path.join(parent, 'astera-playwright-testing')
    link(outside, base)
    mkdirSync(path.join(outside, id(9)))
    writeFileSync(path.join(outside, id(9), MARKER), id(9))
    writeFileSync(path.join(outside, id(9), 'run.json'), JSON.stringify({ runId: id(9), startedAt: 1 }))
    const folders = createRunFolders({ base, fs })
    await expect(folders.make(id(1))).rejects.toThrow(/not a folder of its own/)
    expect(existsSync(path.join(outside, id(1)))).toBe(false)
    expect(await folders.list()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('keeps its folders to their owner on macOS and Linux', async () => {
    const { base, folders } = rig()
    const dir = await folders.make(id(1))
    for (const p of [base, dir, folders.outputDir(id(1))]) expect((await fs.stat(p)).mode & 0o777, p).toBe(0o700)
  })

  it('refuses a run id that is not one', async () => {
    const { folders } = rig()
    for (const bad of ['..', '../x', 'a'.repeat(36), '-'.repeat(36), 'ABCDEF00-0000-4000-8000-000000000001',`${id(1)}/..`, ''])
      await expect(folders.make(bad), bad).rejects.toThrow(/run id/)
  })

  it('lists nothing when there is no folder yet', async () => {
    const { folders } = rig()
    expect(await folders.list()).toEqual([])
    await folders.prune(10, null)
  })

  it('lists the newest first, and skips a folder that is not a run’s', async () => {
    const { base, folders } = rig()
    for (const [n, at] of [[1, 10], [2, 30], [3, 20]]) {
      await folders.make(id(n))
      await folders.write(id(n), { runId: id(n), startedAt: at })
    }
    mkdirSync(path.join(base, id(4)))
    writeFileSync(path.join(base, id(4), 'run.json'), JSON.stringify({ runId: id(4), startedAt: 99 }))
    await folders.make(id(5))
    writeFileSync(path.join(base, id(5), MARKER), id(6))
    await folders.write(id(5), { runId: id(5), startedAt: 98 })
    await folders.make(id(7))
    writeFileSync(path.join(base, id(7), 'run.json'), '{ broken')
    expect((await folders.list()).map((r: any) => r.runId)).toEqual([id(2), id(3), id(1)])
  })

  it('keeps the newest, never the active run, and leaves what is not a run’s', async () => {
    const { base, folders } = rig()
    for (let n = 1; n <= 5; n++) {
      await folders.make(id(n))
      await folders.write(id(n), { runId: id(n), startedAt: n })
    }
    mkdirSync(path.join(base, 'notes'))
    writeFileSync(path.join(base, 'notes', 'keep.txt'), 'mine')
    await folders.prune(2, id(1))
    expect((await folders.list()).map((r: any) => r.runId)).toEqual([id(5), id(4), id(1)])
    expect(existsSync(path.join(base, id(2)))).toBe(false)
    expect(existsSync(path.join(base, 'notes', 'keep.txt'))).toBe(true)
  })

  it('neither lists nor follows a link to a folder outside, even one with a marker', async () => {
    const { base, folders } = rig()
    await folders.make(id(1))
    await folders.write(id(1), { runId: id(1), startedAt: 1 })
    const outside = temp()
    writeFileSync(path.join(outside, MARKER), id(2))
    writeFileSync(path.join(outside, 'run.json'), JSON.stringify({ runId: id(2), startedAt: 2 }))
    writeFileSync(path.join(outside, 'precious.txt'), 'not the plugin’s')
    link(outside, path.join(base, id(2)))
    expect((await folders.list()).map((r: any) => r.runId)).toEqual([id(1)])
    await folders.prune(0, null)
    expect(existsSync(path.join(outside, 'precious.txt'))).toBe(true)
    expect(existsSync(path.join(base, id(1)))).toBe(false)
  })
})

describe('an attachment', () => {
  async function run() {
    const { base, folders } = rig()
    const dir = await folders.make(id(1))
    const out = folders.outputDir(id(1))
    mkdirSync(path.join(out, 't'), { recursive: true })
    return { base, folders, dir, out }
  }

  it('is a screenshot when it is a PNG or a JPEG inside its run folder', async () => {
    const { folders, out } = await run()
    writeFileSync(path.join(out, 't', 'a.png'), PNG)
    writeFileSync(path.join(out, 't', 'b.jpg'), JPEG)
    expect(await folders.attachment(id(1), path.join(out, 't', 'a.png'), 'image')).toEqual({ ok: true, path: path.join(out, 't', 'a.png'), size: PNG.length, type: 'image/png' })
    expect(await folders.attachment(id(1), 'output/t/b.jpg', 'image')).toMatchObject({ ok: true, type: 'image/jpeg', size: JPEG.length })
  })

  it('is refused outside its run folder, however the path is written', async () => {
    const { folders, out } = await run()
    const elsewhere = temp()
    writeFileSync(path.join(elsewhere, 'x.png'), PNG)
    for (const raw of ['../../x.png', path.join(elsewhere, 'x.png'), path.join(os.homedir(), '.ssh', 'id_ed25519')])
      expect(await folders.attachment(id(1), raw, 'image'), raw).toEqual({ ok: false, problem: 'outside' })
    link(elsewhere, path.join(out, 'linked'))
    expect(await folders.attachment(id(1), path.join(out, 'linked', 'x.png'), 'image')).toEqual({ ok: false, problem: 'outside' })
  })

  it('is refused when it is not what it says', async () => {
    const { folders, out } = await run()
    writeFileSync(path.join(out, 't', 'a.png'), '<html><script>alert(1)</script></html>')
    writeFileSync(path.join(out, 't', 'b.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(path.join(out, 't', 'big.png'), Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]))
    writeFileSync(path.join(out, 't', 'trace.zip'), 'PK')
    writeFileSync(path.join(out, 't', 'c.png'), PNG)
    expect(await folders.attachment(id(1), path.join(out, 't', 'a.png'), 'image')).toEqual({ ok: false, problem: 'not-image' })
    expect(await folders.attachment(id(1), path.join(out, 't', 'b.png'), 'image')).toEqual({ ok: false, problem: 'not-image' })
    expect(await folders.attachment(id(1), path.join(out, 't', 'big.png'), 'image')).toEqual({ ok: false, problem: 'too-large' })
    expect(await folders.attachment(id(1), path.join(out, 't', 'trace.zip'), 'trace')).toEqual({ ok: true, path: path.join(out, 't', 'trace.zip'), size: 2 })
    expect(await folders.attachment(id(1), path.join(out, 't', 'c.png'), 'trace')).toEqual({ ok: false, problem: 'not-trace' })
    expect(await folders.attachment(id(1), path.join(out, 't', 'gone.png'), 'image')).toEqual({ ok: false, problem: 'not-found' })
    expect(await folders.attachment(id(1), path.join(out, 't'), 'image')).toEqual({ ok: false, problem: 'not-found' })
    expect(await folders.attachment('../x', 'a.png', 'image')).toEqual({ ok: false, problem: 'outside' })
  })
})
