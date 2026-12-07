// Reading Trivy's JSON report (schema 2) and judging it (batch D design §11): the findings by severity, a finding the
// Task's base already had kept apart from one the Task brought, the threshold, and a database older than the limit.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEVERITIES, atOrAbove, dbStale, newSince, parseReport, unreadOf } from '../lib/report.mjs'

const fixture = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'report.json'), 'utf8')
const DAY = 24 * 60 * 60 * 1000

describe('parseReport', () => {
  it('reads every finding with its package, versions, severity and the file Trivy found it in', () => {
    const r = parseReport(fixture)
    if (!r.ok) throw new Error('not read')
    expect(r.findings).toHaveLength(5)
    expect(r.findings[0]).toEqual({ id: 'CVE-2021-23337', pkg: 'lodash', installed: '4.17.20', fixed: '4.17.21', severity: 'HIGH', target: 'package-lock.json', title: 'lodash: command injection via template' })
    expect(r.findings[1]).toEqual({ id: 'CVE-2024-0001', pkg: 'left-pad', installed: '1.0.0', severity: 'CRITICAL', target: 'package-lock.json' })
    expect(r.findings.map((f) => f.severity)).toEqual(['HIGH', 'CRITICAL', 'MEDIUM', 'LOW', 'UNKNOWN'])
  })
  it('reads a folder with nothing to scan, whose Results is null', () => {
    expect(parseReport(JSON.stringify({ SchemaVersion: 2, Results: null }))).toEqual({ ok: true, findings: [] })
  })
  it('refuses what is not a schema 2 report', () => {
    expect(parseReport('not json')).toEqual({ ok: false })
    expect(parseReport(JSON.stringify({ SchemaVersion: 1, Results: [] }))).toEqual({ ok: false })
  })
  it('reads a severity Trivy does not name as UNKNOWN', () => {
    const r = parseReport(JSON.stringify({ SchemaVersion: 2, Results: [{ Target: 'a', Vulnerabilities: [{ VulnerabilityID: 'X', PkgName: 'p', InstalledVersion: '1', Severity: 'SEVERE' }] }] }))
    expect(r.ok && r.findings[0].severity).toBe('UNKNOWN')
  })
})

describe('the threshold', () => {
  it('orders severities from UNKNOWN to CRITICAL, and counts one at or above the threshold', () => {
    expect(SEVERITIES).toEqual(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
    const f = (severity: string) => ({ id: 'x', pkg: 'p', installed: '1', severity, target: 't' })
    expect(atOrAbove(f('CRITICAL'), 'HIGH')).toBe(true)
    expect(atOrAbove(f('HIGH'), 'HIGH')).toBe(true)
    expect(atOrAbove(f('MEDIUM'), 'HIGH')).toBe(false)
    expect(atOrAbove(f('UNKNOWN'), 'LOW')).toBe(false)
  })
})

describe('newSince', () => {
  it('keeps a finding the base already had apart from one the Task brought, by vulnerability, package and file', () => {
    const a = { id: 'CVE-1', pkg: 'lodash', installed: '4.17.20', severity: 'HIGH', target: 'package-lock.json' }
    const b = { id: 'CVE-2', pkg: 'left-pad', installed: '1.0.0', severity: 'CRITICAL', target: 'package-lock.json' }
    const sameElsewhere = { ...a, target: 'web/package-lock.json' }
    // A newer installed version of the same vulnerable package is still the base's finding
    const bumped = { ...a, installed: '4.17.19' }
    expect(newSince([a, b, sameElsewhere], [bumped])).toEqual({ counted: [b, sameElsewhere], already: [a] })
  })
})

// Trivy skips a file it cannot read and says so only in a --debug line (seen with Trivy 0.77.0, batch D Task 15 and its
// final review's measurements): a "Walk error" naming the file, or an "Analysis error" naming it in its reason
describe('unreadOf', () => {
  it('reads the file and the reason from a Walk error', () => {
    const line = '2026-12-07T17:01:32+09:00\tDEBUG\tWalk error\tfile_path="package-lock.json" err="parse error: failed to parse package-lock.json: decode error: jsontext: invalid character \'o\' in literal null (expecting \'u\') within \\"/packages\\" after offset 39"'
    expect(unreadOf(line)).toEqual({ file: 'package-lock.json', why: expect.stringContaining('failed to parse package-lock.json') })
  })
  it('reads an Analysis error, which names the file only in its reason', () => {
    const line = '2026-12-07T17:31:02+09:00\tDEBUG\t[analyzer] Analysis error\terr="unable to parse Pipfile.lock: failed to parse Pipfile.lock: failed to decode Pipenv.lock: json: cannot unmarshal"'
    expect(unreadOf(line)).toEqual({ file: 'Pipfile.lock', why: expect.stringContaining('cannot unmarshal') })
  })
  // Final review I4: the npm analyzer reads node_modules' package.json files for licences only, and one that does not
  // parse is no dependency file left unread
  it('leaves out a package.json under node_modules', () => {
    expect(unreadOf('2026-12-07T17:31:01+09:00\tDEBUG\tWalk error\tfile_path="node_modules/x/package.json" err="unable to parse"')).toBeNull()
    expect(unreadOf('2026-12-07T17:31:01+09:00\tDEBUG\tWalk error\tfile_path="web/node_modules/@a/b/package.json" err="unable to parse"')).toBeNull()
  })
  it('reads nothing from any other line', () => {
    expect(unreadOf('2026-12-07T17:00:58+09:00\tINFO\tNumber of language-specific files\tnum=1')).toBeNull()
  })
})

describe('dbStale', () => {
  const now = Date.parse('2026-12-07T10:00:00Z')
  it('is stale past the limit in days, and when Trivy has no database', () => {
    expect(dbStale(new Date(now - 6 * DAY).toISOString(), now, 7)).toBe(false)
    expect(dbStale(new Date(now - 7 * DAY - 1000).toISOString(), now, 7)).toBe(true)
    expect(dbStale(undefined, now, 7)).toBe(true)
    expect(dbStale('not a time', now, 7)).toBe(true)
  })
})
