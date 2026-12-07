// What the Trivy panel asks its Host code (batch D design §12): Trivy and its database's age, Update database (one at a
// time, cancellable, refused for a Trivy the check would refuse), and Scan now of the panel's project (the check's scan,
// compared with the last commit when the folder has changes in no commit). Both run past a panel message's 15 seconds,
// so a press answers at once and the end is posted to the panel.
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from '../lib/server.mjs'
import { fakeRunner } from './fakeRunner'

const ROOT = 'C:\\work\\my shop'
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const NOW = Date.parse('2026-12-07T10:00:00Z')
const version = (v = '0.77.0', updatedAt = '2026-12-06T00:00:00Z') => JSON.stringify({ Version: v, VulnerabilityDB: { Version: 2, UpdatedAt: updatedAt } })
const report = (ids: Array<[string, string]>, o: { title?: string; target?: string } = {}) =>
  JSON.stringify({
    SchemaVersion: 2,
    Results: [{ Target: o.target ?? 'package-lock.json', Vulnerabilities: ids.map(([id, sev]) => ({ VulnerabilityID: id, PkgName: 'lodash', InstalledVersion: '1.0.0', Severity: sev, ...(o.title ? { Title: o.title } : {}) })) }]
  })

/** A Trivy whose long calls (the update, a scan) wait until the test ends them, or until they are cancelled. */
function slowTrivy(o: { version?: string; head?: Array<[string, string]>; base?: Array<[string, string]>; title?: string; target?: string }) {
  const pending: Array<{ args: string[]; end: (r: Record<string, unknown>) => void }> = []
  const calls: string[][] = []
  return {
    calls,
    pending,
    async run(args: string[], opts: { timeoutMs: number; signal?: AbortSignal }) {
      calls.push(args)
      if (args[0] === 'version') return { code: 0, stdout: o.version ?? version(), stderr: '' }
      if (args.includes('--download-db-only'))
        return new Promise((resolve) => {
          const end = (r: Record<string, unknown>) => resolve({ code: 0, stdout: '', stderr: '', ...r })
          pending.push({ args, end })
          opts.signal?.addEventListener('abort', () => end({ code: null, failure: 'cancelled' }), { once: true })
        })
      const target = args[args.length - 1]
      return { code: 0, stdout: report(target === ROOT ? (o.head ?? []) : (o.base ?? []), { title: o.title, target: o.target }), stderr: '' }
    },
    stream(args: string[], opts: { timeoutMs: number; onOutput: (text: string, from: 'out' | 'err') => void }) {
      const done = this.run(args, opts).then((x: Record<string, unknown>) => {
        if (typeof x.stdout === 'string' && x.stdout) opts.onOutput(x.stdout, 'out')
        return { ...x, stdout: '' }
      })
      return { done, stop() {}, tail: () => '' }
    }
  }
}

function rig(o: { version?: string; head?: Array<[string, string]>; base?: Array<[string, string]>; dirty?: boolean; found?: boolean; readable?: boolean; title?: string; target?: string } = {}) {
  const posts: unknown[] = []
  const trivy = slowTrivy(o)
  const git = fakeRunner([
    [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
    [/status --porcelain/, { stdout: o.dirty ? ' M package-lock.json\n' : '' }],
    [/^cat-file blob/, { code: 128, stderr: 'fatal: path does not exist' }],
    [/ls-tree/, { stdout: '' }]
  ])
  const server = createServer({
    deps: (signal?: AbortSignal) => ({
      settings: {},
      findTrivy: () => (o.found === false ? null : 'C:\\tools\\trivy.exe'),
      trivy: () => trivy as never,
      git,
      now: () => NOW,
      tmpdir: async () => mkdtempSync(path.join(os.tmpdir(), 'trivy-server-test-')),
      rm: (d: string) => rm(d, { recursive: true, force: true }),
      writeFile: (p: string, text: string) => writeFile(p, text),
      readIgnore: async () => ({ ok: false as const, why: 'missing' }),
      isFolder: async () => o.readable !== false,
      ...(signal ? { signal } : {})
    }),
    post: (m: unknown) => void posts.push(m),
    now: () => NOW,
    log: () => {}
  })
  const send = (type: string, body: Record<string, unknown> = {}) => server.handle({ v: 1, type, projectRoot: ROOT, ...body }) as Promise<Record<string, any>>
  /** Until the Host has posted `t` as many times as asked: the end of an update or a scan, however long it takes. */
  const posted = async (t: string, times = 1) => {
    const t0 = Date.now()
    while (posts.filter((p) => (p as { t?: string }).t === t).length < times) {
      if (Date.now() - t0 > 5000) throw new Error(`no ${t} posted`)
      await new Promise((r) => setTimeout(r, 5))
    }
  }
  return { server, send, posts, trivy, posted }
}

describe('the Trivy panel’s Host side', () => {
  it('answers Trivy, its version and its database’s age', async () => {
    const r = rig()
    const s = await r.send('state')
    expect(s).toMatchObject({ ok: true, trivy: { found: true, path: 'C:\\tools\\trivy.exe', version: '0.77.0', problem: null }, db: { version: 2, updatedAt: '2026-12-06T00:00:00Z', stale: false }, threshold: 'HIGH', staleDays: 7 })
    expect(s).toMatchObject({ dbSource: 'mirror.gcr.io/aquasec/trivy-db', dbFallback: 'ghcr.io/aquasecurity/trivy-db', dbSizeMb: 151, dbDiskGb: 2 })
  })

  it('says why Trivy is not run: not found, the compromised release, no database', async () => {
    expect((await rig({ found: false }).send('state')).trivy).toMatchObject({ found: false, problem: 'missing' })
    expect((await rig({ version: version('0.69.4') }).send('state')).trivy).toMatchObject({ version: '0.69.4', problem: 'compromised' })
    const none = await rig({ version: JSON.stringify({ Version: '0.77.0' }) }).send('state')
    expect(none.trivy.problem).toBeNull()
    expect(none.db).toBeNull()
  })

  it('updates the database once at a time, says when it ends, and is cancelled on asking', async () => {
    const r = rig({ version: version('0.77.0', '2026-11-01T00:00:00Z') })
    expect(await r.send('db.update')).toMatchObject({ ok: true, started: true })
    expect(await r.send('db.update')).toMatchObject({ ok: false, problem: 'busy' })
    expect((await r.send('state')).update).toMatchObject({ running: true })
    expect(r.trivy.pending[0].args).toEqual(['fs', '--download-db-only', '--no-progress', '--disable-telemetry', '--skip-version-check', '--config='])
    r.trivy.pending[0].end({ code: 0 })
    await r.posted('db')
    expect(r.posts).toContainEqual({ t: 'db' })
    expect((await r.send('state')).update).toMatchObject({ running: false, result: 'done' })
    expect(await r.send('db.update')).toMatchObject({ ok: true })
    expect(await r.send('cancel', { what: 'update' })).toMatchObject({ ok: true })
    await r.posted('db', 2)
    expect((await r.send('state')).update).toMatchObject({ running: false, result: 'cancelled' })
  })

  it('refuses to update with a Trivy the check refuses', async () => {
    expect(await rig({ version: version('0.69.4') }).send('db.update')).toMatchObject({ ok: false, problem: 'compromised' })
    expect(await rig({ found: false }).send('db.update')).toMatchObject({ ok: false, problem: 'missing' })
  })

  it('scans the project, and with changes in no commit marks what is new since the last commit', async () => {
    const r = rig({ dirty: true, head: [['CVE-NEW', 'CRITICAL'], ['CVE-OLD', 'HIGH']], base: [['CVE-OLD', 'HIGH']] })
    expect(await r.send('scan')).toMatchObject({ ok: true, started: true })
    await r.posted('scan')
    expect(r.posts).toContainEqual({ t: 'scan', projectRoot: ROOT })
    const s = await r.send('state')
    expect(s.scan).toMatchObject({ head: HEAD, dirty: true, compared: HEAD, threshold: 'HIGH' })
    expect(s.scan.findings.map((f: { id: string; isNew?: boolean }) => [f.id, f.isNew])).toEqual([
      ['CVE-NEW', true],
      ['CVE-OLD', false]
    ])
  })

  it('scans a clean folder alone, every finding plain', async () => {
    const r = rig({ head: [['CVE-H', 'HIGH']] })
    await r.send('scan')
    await r.posted('scan')
    const s = await r.send('state')
    expect(s.scan.compared).toBeNull()
    expect(s.scan.findings[0].isNew).toBeUndefined()
  })

  it('refuses a scan with a database older than the limit, saying so', async () => {
    expect(await rig({ version: version('0.77.0', '2026-11-01T00:00:00Z') }).send('scan')).toMatchObject({ ok: false, problem: 'stale' })
  })

  // Final review I3: 250 findings with long titles and paths came to more than a panel message's 64 KiB, and the panel
  // stayed broken for that project
  it('answers a scan that fits a panel message, with the counts of every finding', async () => {
    const many = Array.from({ length: 400 }, (_, i): [string, string] => [`CVE-2026-${10000 + i}`, i % 3 === 0 ? 'CRITICAL' : 'HIGH'])
    const r = rig({ dirty: true, head: many, base: [], title: 'x'.repeat(400), target: `apps/${'deep/'.repeat(10)}package-lock.json` })
    await r.send('scan')
    await r.posted('scan')
    const s = await r.send('state')
    expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThan(64 * 1024)
    expect(s.scan.findings.length).toBeGreaterThan(0)
    expect(s.scan.findings.length + s.scan.more).toBe(400)
    expect(s.scan.counts).toEqual({ CRITICAL: 134, HIGH: 266 })
    expect(s.scan.newAtOrAbove).toBe(400)
  })

  it('refuses a project folder that is not absolute, and says when the folder cannot be read', async () => {
    const r = rig()
    expect(await r.server.handle({ v: 1, type: 'scan', projectRoot: 'relative\\shop' })).toMatchObject({ ok: false, problem: 'no-project' })
    expect(await rig({ readable: false }).send('scan')).toMatchObject({ ok: false, problem: 'folder' })
  })

  it('refuses a message it does not know', async () => {
    expect(await rig().send('nope')).toMatchObject({ ok: false, problem: 'unknown-message' })
  })
})
