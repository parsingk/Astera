// The completion check (batch D design §11): the person's Trivy, version gated, against a database not older than the
// limit; the folder scanned, and with a recorded base the base exported and scanned too, so only what the Task brought
// counts; the threshold; ignore entries only from the base, justified and dated; and every way it cannot tell said as
// unknown. Trivy, git and tar are fakes; the temporary folders are real, and checked to be gone.
import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runTrivyCheck } from '../lib/check.mjs'
import { fakeRunner, type FakeAnswer } from './fakeRunner'

const ROOT = 'C:\\work\\my shop'
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const BASE = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const NOW = Date.parse('2026-12-07T10:00:00Z')
const version = (v = '0.77.0', updatedAt = '2026-12-07T00:00:00Z') => JSON.stringify({ Version: v, VulnerabilityDB: { Version: 2, UpdatedAt: updatedAt, NextUpdate: '2026-12-08T00:00:00Z' } })
type V = { id: string; pkg?: string; sev: string; fixed?: string; target?: string }
const report = (vs: V[]) =>
  JSON.stringify({
    SchemaVersion: 2,
    Results: [{ Target: 'package-lock.json', Vulnerabilities: vs.map((v) => ({ VulnerabilityID: v.id, PkgName: v.pkg ?? 'lodash', InstalledVersion: '1.0.0', ...(v.fixed ? { FixedVersion: v.fixed } : {}), Severity: v.sev })) }]
  })
/** A runner's `stream` answered from its `run`: the scan's output handed over at once, then its end. */
function streaming<R extends { run: (args: string[], o: any) => Promise<any> }>(r: R) {
  return Object.assign(r, {
    stream(args: string[], o: { timeoutMs: number; onOutput: (text: string, from: 'out' | 'err') => void }) {
      const done = r.run(args, o).then((x: { stdout?: string; stderr?: string }) => {
        if (x.stdout) o.onOutput(x.stdout, 'out')
        if (x.stderr) o.onOutput(x.stderr, 'err')
        return { ...x, stdout: '' }
      })
      return { done, stop() {}, tail: () => '' }
    }
  })
}

const BASE_IGNORE = 'vulnerabilities:\n  - id: CVE-OK\n    statement: "Build time only"\n    expired_at: 2027-01-31\n  - id: CVE-NOWHY\n'

function rig(o: { head?: V[]; base?: V[] | null; trivy?: Array<[RegExp, FakeAnswer]>; git?: Array<[RegExp, FakeAnswer]>; version?: string; found?: boolean; folderIgnore?: string | { ok: false; why: string }; settings?: Record<string, unknown>; readable?: boolean } = {}) {
  const made: string[] = []
  const scans: string[][] = []
  const ignoreFiles: string[] = []
  const trivy = streaming(fakeRunner([
    ...(o.trivy ?? []),
    [/^version --format json$/, { stdout: o.version ?? version() }],
    [
      /^fs /,
      (args) => {
        scans.push(args)
        const target = args[args.length - 1]
        return { stdout: report(target === ROOT ? (o.head ?? []) : (o.base ?? [])) }
      }
    ]
  ]))
  const git = fakeRunner([
    ...(o.git ?? []),
    [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
    [/status --porcelain/, { stdout: '' }],
    [/^cat-file blob/, (args) => (args[2].startsWith(BASE) ? { stdout: BASE_IGNORE } : { code: 128, stderr: 'fatal: path does not exist' })],
    // The base's tree: empty here, so no blob is read (the export writes an empty folder)
    [/ls-tree/, { stdout: '' }]
  ])
  const deps = {
    settings: o.settings ?? {},
    findTrivy: () => (o.found === false ? null : 'C:\\tools\\trivy.exe'),
    trivy: () => trivy,
    git,
    now: () => NOW,
    tmpdir: async () => {
      const d = mkdtempSync(path.join(os.tmpdir(), 'trivy-check-test-'))
      made.push(d)
      return d
    },
    rm: (d: string) => rm(d, { recursive: true, force: true }),
    writeFile: async (p: string, text: string) => {
      ignoreFiles.push(text)
      await writeFile(p, text)
    },
    readIgnore: async (p: string) =>
      p === path.join(ROOT, '.trivyignore.yaml') && o.folderIgnore !== undefined ? (typeof o.folderIgnore === 'string' ? { ok: true as const, text: o.folderIgnore } : o.folderIgnore) : { ok: false as const, why: 'missing' },
    isFolder: async () => o.readable !== false
  }
  const input = (base: string | null = BASE) => ({ jobId: 'j', runId: 'r', taskId: 't', task: { title: 'x' }, workspace: { root: ROOT, ...(base ? { base } : {}) } })
  const gone = () => made.every((d) => !existsSync(d))
  return { deps, input, trivy, git, scans, made, gone, ignoreFiles }
}

describe('the Trivy check', () => {
  it('passes when the Task brought nothing at or above the threshold, scanning the folder and its base the same way', async () => {
    const r = rig({ head: [{ id: 'CVE-M', sev: 'MEDIUM' }], base: [] })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('passed')
    expect(r.scans).toHaveLength(2)
    // Every severity asked for (a TRIVY_SEVERITY the person set never narrows it), no config file read (a trivy.yaml in the
    // folder narrowed the scan when measured), no telemetry, no version check
    expect(r.scans[0].slice(0, -2)).toEqual([
      'fs', '--scanners', 'vuln', '--format', 'json', '--severity', 'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL', '--config=', '--skip-db-update',
      '--skip-java-db-update', '--offline-scan', '--disable-telemetry', '--skip-version-check', '--debug', '--ignorefile'
    ])
    expect(r.scans[0].at(-1)).toBe(ROOT)
    expect(a.summary).toMatch(/Trivy 0.77.0/)
    expect(a.summary).toMatch(/a1b2c3d/)
    expect(a.summary).toMatch(/HIGH/)
    expect(a).not.toHaveProperty('revision')
    expect(r.gone()).toBe(true)
  })

  it('fails on what the Task brought at HIGH and above, the worst first, with the fixed version or no fix', async () => {
    const r = rig({ head: [{ id: 'CVE-H', sev: 'HIGH', fixed: '1.2.0' }, { id: 'CVE-C', pkg: 'left-pad', sev: 'CRITICAL' }, { id: 'CVE-L', sev: 'LOW' }], base: [] })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('failed')
    expect(a.diagnosticsTotal).toBe(2)
    expect(a.diagnostics).toEqual([
      { message: 'CRITICAL CVE-C left-pad 1.0.0 → no fix', severity: 'error', file: 'package-lock.json' },
      { message: 'HIGH CVE-H lodash 1.0.0 → 1.2.0', severity: 'error', file: 'package-lock.json' }
    ])
  })

  it('never fails on a finding the base already had, and names it', async () => {
    const r = rig({ head: [{ id: 'CVE-H', sev: 'HIGH' }], base: [{ id: 'CVE-H', sev: 'HIGH' }] })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('passed')
    expect(a.summary).toMatch(/1 already in the base \(not counted\): CVE-H/)
  })

  // Final review M: a file the base cannot read made the whole check unknown; its findings now count as the Task's
  it('counts as the Task\u2019s the findings of a base file Trivy could not read, and says so', async () => {
    const r = rig({
      head: [{ id: 'CVE-H', sev: 'HIGH' }],
      trivy: [[/^fs .* (?!C:)\S*base$/, { stdout: report([]), stderr: '2026-12-07T17:01:32+09:00\tDEBUG\tWalk error\tfile_path="package-lock.json" err="parse error"\n' }]]
    })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('failed')
    expect(a.summary).toMatch(/the base's package-lock\.json could not be read/)
  })

  it('says it cannot tell when the base cannot be exported, naming the commit', async () => {
    const r = rig({ git: [[/ls-tree/, { code: 128, stderr: 'fatal: not a tree object' }]] })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/b1b2c3d could not be exported/)
    expect(r.gone()).toBe(true)
  })

  it('names the folder\u2019s own ignore file when it cannot be read', async () => {
    const r = rig({ folderIgnore: { ok: false, why: 'too-large' } })
    expect((await runTrivyCheck(r.input(), r.deps)).summary).toMatch(/the folder's \.trivyignore\.yaml could not be read/)
  })

  it('says a check cancelled while Trivy says its version was cancelled', async () => {
    const ac = new AbortController()
    const r = rig({ trivy: [[/^version/, () => (ac.abort(), { code: null, failure: 'cancelled' })]] })
    expect((await runTrivyCheck(r.input(), { ...r.deps, signal: ac.signal })).summary).toMatch(/cancelled/)
  })

  it('judges the whole folder without a base, says so, and honours no ignore entry', async () => {
    const r = rig({ head: [{ id: 'CVE-H', sev: 'HIGH' }], folderIgnore: BASE_IGNORE })
    const a = await runTrivyCheck(r.input(null), r.deps)
    expect(a.status).toBe('failed')
    expect(r.scans).toHaveLength(1)
    expect(a.summary).toMatch(/no base commit/i)
    expect(r.ignoreFiles).toEqual(['vulnerabilities: []\n'])
  })

  it('says it cannot tell with a database older than the limit, before scanning', async () => {
    const r = rig({ version: version('0.77.0', '2026-11-29T00:00:00Z') })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/database/i)
    expect(r.scans).toEqual([])
  })

  it('says it cannot tell with no database at all', async () => {
    const r = rig({ version: JSON.stringify({ Version: '0.77.0' }) })
    expect((await runTrivyCheck(r.input(), r.deps)).status).toBe('unknown')
  })

  it('refuses the compromised release, naming the advisory', async () => {
    const r = rig({ version: version('0.69.4') })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/GHSA-69fq-xp46-6x23/)
    expect(r.scans).toEqual([])
  })

  it('says it cannot tell when Trivy is not found, and an error when the folder cannot be read', async () => {
    expect((await runTrivyCheck(rig({ found: false }).input(), rig({ found: false }).deps)).status).toBe('unknown')
    const r = rig({ readable: false })
    expect((await runTrivyCheck(r.input(), r.deps)).status).toBe('error')
  })

  it('says it cannot tell when a scan fails or times out, and removes its folders', async () => {
    const failed = rig({ trivy: [[/^fs /, { code: 1, stderr: 'FATAL scan error: x' }]] })
    const a = await runTrivyCheck(failed.input(), failed.deps)
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/scan error/)
    expect(failed.gone()).toBe(true)
    const slow = rig({ trivy: [[/^fs /, { code: null, failure: 'timeout' }]] })
    const b = await runTrivyCheck(slow.input(), slow.deps)
    expect(b.status).toBe('unknown')
    expect(b.summary).toMatch(/timed out/)
    expect(slow.gone()).toBe(true)
  })

  // Seen with Trivy 0.77.0 (batch D Task 15): a lockfile Trivy cannot parse is skipped, the scan passes, and only a
  // --debug line says so
  it('says it cannot tell when Trivy could not read a file, naming it', async () => {
    const r = rig({ trivy: [[/^fs /, { stdout: report([]), stderr: '2026-12-07T17:01:32+09:00\tDEBUG\tWalk error\tfile_path="web/package-lock.json" err="parse error: failed to parse"\n' }]] })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/web\/package-lock\.json/)
    expect(a.summary).toMatch(/failed to parse/)
    const fs = r.trivy.calls.find((c) => c.args[0] === 'fs')?.args ?? []
    expect(fs).toContain('--debug')
    expect(fs).not.toContain('--quiet')
    expect(r.gone()).toBe(true)
  })

  it('stops when cancelled mid-scan and leaves no temporary folder', async () => {
    const ac = new AbortController()
    const r = rig({ trivy: [[/^fs /, () => (ac.abort(), { code: null, failure: 'cancelled' })]] })
    const a = await runTrivyCheck(r.input(), { ...r.deps, signal: ac.signal })
    expect(a.status).toBe('unknown')
    expect(a.summary).toMatch(/cancel/)
    expect(r.made.length).toBeGreaterThan(0)
    expect(r.gone()).toBe(true)
  })

  it('honours a justified, dated base entry, and names one without why, and one the Task added', async () => {
    const r = rig({ head: [], base: [], folderIgnore: `${BASE_IGNORE}  - id: CVE-MINE\n    statement: "trust me"\n    expired_at: 2030-01-01\n` })
    const a = await runTrivyCheck(r.input(), r.deps)
    expect(r.ignoreFiles[0]).toContain('CVE-OK')
    expect(r.ignoreFiles[0]).not.toContain('CVE-NOWHY')
    expect(r.ignoreFiles[0]).not.toContain('CVE-MINE')
    expect(a.summary).toMatch(/CVE-NOWHY/)
    expect(a.summary).toMatch(/CVE-MINE/)
  })

  it('lets HIGH pass with the threshold at CRITICAL', async () => {
    const r = rig({ head: [{ id: 'CVE-H', sev: 'HIGH' }], base: [], settings: { threshold: 'CRITICAL' } })
    expect((await runTrivyCheck(r.input(), r.deps)).status).toBe('passed')
  })

  it('reads the database limit within 1 to 30 days', async () => {
    const r = rig({ version: version('0.77.0', '2026-12-05T00:00:00Z'), settings: { staleDays: 0 } })
    expect((await runTrivyCheck(r.input(), r.deps)).status).toBe('unknown')
    const ok = rig({ version: version('0.77.0', '2026-11-20T00:00:00Z'), settings: { staleDays: 90 } })
    expect((await runTrivyCheck(ok.input(), ok.deps)).status).toBe('passed')
  })
})

