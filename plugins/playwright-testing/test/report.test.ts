// Reading Playwright's JSON (PE-06): the list (`test --list --reporter=json`) and a run's report, from Playwright 1.65.2's
// own output (fixtures made from the spike, its folder replaced by C:\work\shop). Only test names, places, projects,
// http(s) base addresses and results leave the Host: never the config's `use` or `metadata`, never an attachment's path.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { stripAnsi, cut, readList, readResults } = await import('../lib/report.mjs')

const fixture = (name: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8')

describe('text from Playwright', () => {
  it('loses its colour codes', () => {
    expect(stripAnsi('Error: \u001b[2mexpect(\u001b[22m\u001b[31mlocator\u001b[39m\u001b[2m)\u001b[22m')).toBe('Error: expect(locator)')
  })

  it('is cut to a length, ending with …', () => {
    expect(cut('abc', 5)).toBe('abc')
    expect(cut('x'.repeat(20_000), 8000)).toHaveLength(8000)
    expect(cut('x'.repeat(20_000), 8000).endsWith('…')).toBe(true)
  })
})

describe('the list', () => {
  it('names each test in the order Playwright lists it, with its place and project', () => {
    const r = readList(fixture('list.json'))
    if (!r.ok) throw new Error('malformed')
    expect(r.rootDir).toBe('C:/work/shop/tests')
    expect(r.version).toBe('1.65.2')
    expect(r.tests.map((t: any) => t.titles.join(' › '))).toEqual(['passes', 'flaky', '한글 이름 & <xml>', 'group › fails', 'group › times out', 'group › skipped'])
    expect(r.tests[3]).toMatchObject({ file: 'basic.spec.ts', line: 11, titles: ['group', 'fails'], groupLines: [10], project: 'chromium', expected: 'passed', skipped: false })
    expect(r.tests[0]).toMatchObject({ file: 'basic.spec.ts', line: 5, column: 1, groupLines: [] })
    for (const t of r.tests) expect(t.key).toMatch(/^[0-9a-f]{20}\|chromium$/)
    expect(r.tests.map((t: any) => t.skipped)).toEqual([false, false, false, false, false, true])
    expect(r.projects).toEqual([{ name: 'chromium', baseURL: 'http://127.0.0.1:4791' }])
    expect(r.errors).toEqual([])
    expect(r.truncated).toBe(false)
  })

  it('carries nothing of the config but project names and http(s) base addresses', () => {
    const text = JSON.stringify(readList(fixture('list.json')))
    for (const secret of ['secret-token', 'secret-owner', 'secret-password', 'secret-state', 'httpCredentials', 'Authorization', 'metadata', 'storageState', 'extraHTTPHeaders'])
      expect(text, secret).not.toContain(secret)
  })

  it('keeps a base address only when it is http or https', () => {
    const j = JSON.parse(fixture('list.json'))
    j.config.filteredProjects[0].use.baseURL = 'file:///C:/work/shop/index.html'
    const r = readList(JSON.stringify(j))
    if (!r.ok) throw new Error('malformed')
    expect(r.projects).toEqual([{ name: 'chromium' }])
  })

  // The final review: https://user:pass@host reached the panel and its storage
  it('keeps a base address’s user, password, query and fragment on the Host', () => {
    const j = JSON.parse(fixture('list.json'))
    j.config.filteredProjects[0].use.baseURL = 'https://admin:hunter2@staging.example.invalid/app?token=abc#x'
    const r = readList(JSON.stringify(j))
    if (!r.ok) throw new Error('malformed')
    expect(r.projects).toEqual([{ name: 'chromium', baseURL: 'https://staging.example.invalid/app' }])
    expect(JSON.stringify(r)).not.toMatch(/hunter2|admin|token=abc/)
  })

  it('lists a test once per project', () => {
    const r = readList(fixture('list-two-projects.json'))
    if (!r.ok) throw new Error('malformed')
    expect(r.projects.map((p: any) => p.name)).toEqual(['desktop', 'mobile'])
    // The spike's two-project run was of two tests
    expect(r.tests.map((t: any) => [t.titles.join(' › '), t.project])).toEqual([['passes', 'desktop'], ['passes', 'mobile'], ['group › fails', 'desktop'], ['group › fails', 'mobile']])
    expect(new Set(r.tests.map((t: any) => t.key)).size).toBe(4)
  })

  it('names a test file that throws, with its place and no colour codes', () => {
    const r = readList(fixture('list-broken-file.json'))
    if (!r.ok) throw new Error('malformed')
    expect(r.tests).toEqual([])
    // Playwright adds its own "No tests found", with no place
    expect(r.errors).toEqual([{ message: 'Error: boom in file', file: 'broken.spec.ts', line: 2 }, { message: 'Error: No tests found' }])
  })

  // The real run: a broken file's place read from the testDir (broken.spec.ts:2) where a run's places read from the project
  it('names a broken file’s place from the project when it is given', () => {
    const r = readList(fixture('list-broken-file.json'), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    expect(r.errors[0]).toEqual({ message: 'Error: boom in file', file: 'tests2/broken.spec.ts', line: 2 })
  })

  it('says what is not a list', () => {
    for (const text of ['x', '{}', '[]', '{"config":{},"suites":{}}', ''])
      expect(readList(text), text).toEqual({ ok: false, problem: 'malformed' })
  })

  // The final review: one test larger than a page was refused on every page and paging never passed it
  it('cuts a title so long that one test would not fit a page', () => {
    const j = JSON.parse(fixture('list.json'))
    j.suites[0].specs[0].title = '긴 제목 '.repeat(20_000)
    const r = readList(JSON.stringify(j))
    if (!r.ok) throw new Error('malformed')
    expect(Buffer.byteLength(JSON.stringify(r.tests[0]))).toBeLessThan(8_000)
    expect(r.tests[0].titles[0].endsWith('…')).toBe(true)
  })

  it('stops at 20,000 tests and says so', () => {
    const j = JSON.parse(fixture('list.json'))
    const spec = j.suites[0].specs[0]
    j.suites = [{ title: 'big.spec.ts', file: 'big.spec.ts', line: 0, column: 0, specs: Array.from({ length: 20_001 }, (_, i) => ({ ...spec, id: `s${i}`, title: `t${i}` })), suites: [] }]
    const r = readList(JSON.stringify(j))
    if (!r.ok) throw new Error('malformed')
    expect(r.tests).toHaveLength(20_000)
    expect(r.truncated).toBe(true)
  })
})

describe('a run’s results', () => {
  const read = () => {
    const r = readResults(fixture('report.json'), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    return r
  }
  const byTitle = (r: ReturnType<typeof read>, title: string) => {
    const list = readList(fixture('report.json'))
    if (!list.ok) throw new Error('malformed')
    const key = list.tests.find((t: any) => t.titles.join(' › ') === title)!.key
    return { key, result: r.results.find((x: any) => x.key === key)!, attempts: r.attempts.get(key)! }
  }

  it('counts each test’s outcome, a retried pass as flaky', () => {
    const r = read()
    expect(r.counts).toEqual({ passed: 2, failed: 1, timedOut: 1, skipped: 1, flaky: 1, interrupted: 0 })
    expect(r.results).toHaveLength(6)
    expect(r.browsersMissing).toBeNull()
    expect(r.errors).toEqual([])
  })

  it('gives a failed test its attempts, error, place, screenshots and trace', () => {
    const r = read()
    const { key, result, attempts } = byTitle(r, 'group › fails')
    expect(result).toMatchObject({ status: 'failed', attempts: 2, shots: 2, trace: true })
    expect(result.durationMs).toBeGreaterThan(0)
    expect(attempts).toHaveLength(2)
    expect(attempts[0].error.message.startsWith('Error: expect(locator).toHaveText(expected) failed')).toBe(true)
    expect(attempts[0].error.message).not.toContain('\u001b')
    expect(attempts[0].error).toMatchObject({ file: 'tests/basic.spec.ts', line: 13 })
    expect(attempts[0].attachments.map((a: any) => a.kind)).toEqual(['screenshot', 'other', 'trace'])
    expect(attempts[0].attachments[0]).toEqual({ index: 0, name: 'screenshot', kind: 'screenshot', contentType: 'image/png' })
    expect(r.paths.get(key)![1][2]).toMatch(/trace\.zip$/)
  })

  it('keeps every attachment’s path on the Host', () => {
    const r = read()
    const text = JSON.stringify([r.results, [...r.attempts.values()], r.errors, r.counts])
    expect(text).not.toContain('pw-runs')
    expect(text).not.toContain('.png')
    expect(text).not.toContain('.zip')
  })

  // The real run: a spec's id is its first test's, so a run of one project of two gave its tests other ids than the
  // list did, and the tree showed the mobile test it had run as not run
  it('keys a test the same in a run of one project as in a list of two', () => {
    const list = readList(fixture('list-two-projects.json'))
    if (!list.ok) throw new Error('malformed')
    const mobile = list.tests.find((t: any) => t.titles.join(' › ') === 'passes' && t.project === 'mobile')!
    const run = readResults(fixture('report-one-project.json'), 'C:\\work\\shop')
    if (!run.ok) throw new Error('malformed')
    expect(run.results.map((r: any) => r.key)).toEqual([mobile.key])
    expect(new Set(list.tests.map((t: any) => t.key)).size).toBe(list.tests.length)
  })

  // The final review: toHaveScreenshot's actual and diff images and an image a test attached itself were not shown
  it('shows any PNG or JPEG attachment as a screenshot, whatever its name', () => {
    const j = JSON.parse(fixture('report.json'))
    const result = j.suites[0].suites[0].specs[0].tests[0].results[0]
    result.attachments = [
      { name: 'home-actual.png', contentType: 'image/png', path: 'C:\\pw-runs\\a-actual.png' },
      { name: 'home-diff.png', contentType: 'image/png', path: 'C:\\pw-runs\\a-diff.png' },
      { name: 'my photo', contentType: 'image/jpeg', path: 'C:\\pw-runs\\photo.jpg' },
      { name: 'inline', contentType: 'image/png', body: 'iVBORw0K' },
      { name: 'drawing', contentType: 'image/svg+xml', path: 'C:\\pw-runs\\d.svg' }
    ]
    const r = readResults(JSON.stringify(j), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    const first = [...r.attempts.values()].flat().find((a: any) => a.attachments.length === 5)!
    expect(first.attachments.map((a: any) => a.kind)).toEqual(['screenshot', 'screenshot', 'screenshot', 'other', 'other'])
  })

  it('says which browser is missing', () => {
    const r = readResults(fixture('report-no-browser.json'), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    expect(r.browsersMissing).toEqual({ browser: 'chromium', path: expect.stringMatching(/chromium_headless_shell-1255.*chrome-headless-shell\.exe$/) })
  })

  it('cuts a long error to 8,000 characters', () => {
    const j = JSON.parse(fixture('report.json'))
    const result = j.suites[0].suites[0].specs[0].tests[0].results[0]
    result.error.message = 'y'.repeat(20_000)
    const r = readResults(JSON.stringify(j), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    const first = [...r.attempts.values()].flat().find((a: any) => a.error?.message.startsWith('y'))!
    expect(first.error!.message).toHaveLength(8000)
    expect(first.error!.message.endsWith('…')).toBe(true)
  })

  it('leaves out a place outside the folder', () => {
    const j = JSON.parse(fixture('report.json'))
    const result = j.suites[0].suites[0].specs[0].tests[0].results[0]
    result.error.location = { file: 'C:\\Users\\x\\node_modules\\lib.js', line: 4, column: 1 }
    result.errorLocation = result.error.location
    const r = readResults(JSON.stringify(j), 'C:\\work\\shop')
    if (!r.ok) throw new Error('malformed')
    const first = [...r.attempts.values()].flat().find((a: any) => a.error?.message.startsWith('Error: expect(locator)'))!
    expect(first.error).toEqual({ message: expect.any(String) })
  })

  it('says what is not a report', () => {
    for (const text of ['x', '{}', '{"suites":3}']) expect(readResults(text, 'C:\\work\\shop'), text).toEqual({ ok: false, problem: 'malformed' })
  })
})
