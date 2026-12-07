// The ignore policy (batch D design §11): only the base commit's .trivyignore.yaml counts, an entry only with a
// justification (statement) and an expiry (expired_at) not passed, and entries the Task added or changed are named and
// not honoured. The file is read as the subset Trivy documents; anything else is not read at all.
import { describe, it, expect } from 'vitest'
import { judgeIgnores, parseIgnoreYaml, writeIgnoreYaml } from '../lib/ignore.mjs'

const FILE = `# Accepted risks, reviewed monthly
vulnerabilities:
  - id: CVE-2021-23337
    statement: "Only used at build time, never on user input"
    expired_at: 2027-01-31
  - id: CVE-2020-28500
    paths:
      - "package-lock.json"
    statement: 'ReDoS needs a crafted string we never pass'
    expired_at: 2026-12-01
  - id: CVE-2024-0001
    purls:
      - pkg:npm/left-pad@1.0.0
  - id: GHSA-xxxx-0000
    statement: Waiting for upstream
`

describe('parseIgnoreYaml', () => {
  it('reads the vulnerabilities list with ids, paths, purls, statements and expiry dates', () => {
    const r = parseIgnoreYaml(FILE)
    if (!r.ok) throw new Error('not read')
    expect(r.entries).toEqual([
      { id: 'CVE-2021-23337', statement: 'Only used at build time, never on user input', expiredAt: '2027-01-31' },
      { id: 'CVE-2020-28500', paths: ['package-lock.json'], statement: 'ReDoS needs a crafted string we never pass', expiredAt: '2026-12-01' },
      { id: 'CVE-2024-0001', purls: ['pkg:npm/left-pad@1.0.0'] },
      { id: 'GHSA-xxxx-0000', statement: 'Waiting for upstream' }
    ])
  })
  it('reads an empty file, and one with an empty list, as no entry', () => {
    expect(parseIgnoreYaml('')).toEqual({ ok: true, entries: [] })
    expect(parseIgnoreYaml('vulnerabilities: []\n')).toEqual({ ok: true, entries: [] })
  })
  it('refuses anchors, flow maps, block strings, other sections and an entry with no id', () => {
    expect(parseIgnoreYaml('vulnerabilities:\n  - &a id: CVE-1\n').ok).toBe(false)
    expect(parseIgnoreYaml('vulnerabilities:\n  - { id: CVE-1 }\n').ok).toBe(false)
    expect(parseIgnoreYaml('vulnerabilities:\n  - id: CVE-1\n    statement: |\n      long\n').ok).toBe(false)
    expect(parseIgnoreYaml('misconfigurations:\n  - id: AVD-1\n').ok).toBe(false)
    expect(parseIgnoreYaml('vulnerabilities:\n  - statement: no id\n').ok).toBe(false)
    expect(parseIgnoreYaml('vulnerabilities:\n  - id: CVE-1\n    severity: HIGH\n').ok).toBe(false)
  })
})

describe('judgeIgnores', () => {
  const base = (parseIgnoreYaml(FILE) as { ok: true; entries: ReturnType<typeof Object> }).entries as never[]
  it('honours a base entry with a statement and an expiry not passed, and names the others with why', () => {
    const j = judgeIgnores(base, base, '2026-12-07')
    expect(j.honoured.map((e: { id: string }) => e.id)).toEqual(['CVE-2021-23337'])
    expect(j.expired).toEqual(['CVE-2020-28500'])
    expect(j.unjustified).toEqual(['CVE-2024-0001', 'GHSA-xxxx-0000'])
    expect(j.addedByTask).toEqual([])
  })
  it('names entries the Task added or changed, and never honours them', () => {
    const changed = { id: 'CVE-2021-23337', statement: 'Only used at build time, never on user input', expiredAt: '2099-01-01' }
    const added = { id: 'CVE-9999-0001', statement: 'trust me', expiredAt: '2030-01-01' }
    const j = judgeIgnores(base, [changed, added, ...base.slice(1)], '2026-12-07')
    expect(j.addedByTask).toEqual(['CVE-2021-23337', 'CVE-9999-0001'])
    expect(j.honoured.map((e: { id: string }) => e.id)).toEqual(['CVE-2021-23337'])
    expect(j.honoured[0]).toMatchObject({ expiredAt: '2027-01-31' })
  })
})

describe('writeIgnoreYaml', () => {
  it('writes entries Trivy reads back as they were', () => {
    const entries = [
      { id: 'CVE-2021-23337', statement: 'Only "build" time: never input', expiredAt: '2027-01-31' },
      { id: 'CVE-2020-28500', paths: ['package-lock.json', 'web/a b.json'], purls: ['pkg:npm/lodash@4.17.20'], statement: 'x', expiredAt: '2027-01-01' }
    ]
    const text = writeIgnoreYaml(entries)
    expect(parseIgnoreYaml(text)).toEqual({ ok: true, entries })
    expect(writeIgnoreYaml([])).toBe('vulnerabilities: []\n')
  })
})
