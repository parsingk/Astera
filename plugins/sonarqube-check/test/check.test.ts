// The SonarQube check (PE-03): it waits for SonarQube's analysis of the Task's commit and answers that analysis's quality
// gate, read-only, with a sentence for every way it cannot tell and never the token. Run against a fixture SonarQube.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { fixtureSonar, closedPort, type FixtureRoute } from './fixtureSonar'

const { runSonarCheck, gateAnswer } = await import('../lib/check.mjs')

const HEAD = '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER = '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const TOKEN = 'sq_check/tok+en'
const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const json = (body: unknown): FixtureRoute => () => ({ json: body })
const analysis = (key: string, revision?: string) => ({ key, date: '2026-12-04T11:00:00+0000', ...(revision === undefined ? {} : { revision }), events: [] })
const gateOf = (status: string, conditions: unknown[] = []): FixtureRoute => json({ projectStatus: { status, conditions } })

/** A Community server whose one analysis is of HEAD, its gate OK; `routes` replaces any of it. */
async function sonar(routes: Record<string, FixtureRoute> = {}, prefix = '') {
  const f = await fixtureSonar(
    {
      '/api/server/version': () => ({ text: '10.7.0.96327' }),
      '/api/navigation/global': json({ edition: 'community' }),
      '/api/project_analyses/search': json({ analyses: [analysis('AN_HEAD', HEAD)] }),
      '/api/components/show': json({ component: { key: 'astera-fixture' } }),
      '/api/qualitygates/project_status': gateOf('OK'),
      '/api/project_branches/list': json({ branches: [{ name: 'main', isMain: true, type: 'BRANCH' }] }),
      ...routes
    },
    prefix
  )
  cleanups.push(f.close)
  return f
}

interface RunOptions {
  workspace?: { head?: string; branch?: string }
  previous?: { pending: number; since: string }
  settings?: Record<string, string | number | boolean>
  properties?: string
  branch?: string | null
  now?: number
  signal?: AbortSignal
}
/** One ask, in a temp folder of its own; nothing is written anywhere else. */
async function run(url: string, o: RunOptions = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'astera-sonar-check-'))
  cleanups.push(() => removeFixture(root))
  if (o.properties !== undefined) await fs.writeFile(path.join(root, 'sonar-project.properties'), o.properties)
  const branchAsked: string[] = []
  const answer = await runSonarCheck(
    {
      jobId: 'j',
      runId: 'r',
      taskId: 't',
      task: { title: 'A task' },
      workspace: { root, head: HEAD, ...o.workspace },
      ...(o.previous === undefined ? {} : { previous: o.previous })
    },
    {
      settings: { serverUrl: url, token: TOKEN, projectKey: 'astera-fixture', warnFails: false, ...o.settings },
      readFile: (p: string) => fs.readFile(p, 'utf8'),
      branchOf: async (at: string) => {
        branchAsked.push(at)
        return o.branch ?? null
      },
      now: () => o.now ?? NOW,
      signal: o.signal,
      timeoutMs: 2000
    }
  )
  return { answer, root, branchAsked }
}

describe('the SonarQube check', () => {
  it('passes when the gate of the Task’s commit is OK, naming that commit, the server and the dashboard', async () => {
    const f = await sonar()
    const { answer } = await run(f.url)
    expect(answer).toEqual({
      status: 'passed',
      summary: 'SonarQube 10.7.0.96327: the quality gate passed for 1111111 on the main branch',
      revision: HEAD,
      externalUrl: `${f.url}/dashboard?id=astera-fixture`
    })
    const gateAsk = f.requests.find((r) => r.path === '/api/qualitygates/project_status')
    expect(gateAsk?.query).toEqual({ analysisId: 'AN_HEAD' })
  })

  it('fails with each failing condition as a finding', async () => {
    const f = await sonar({
      '/api/qualitygates/project_status': gateOf('ERROR', [
        { status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '61.2' },
        { status: 'OK', metricKey: 'duplicated_lines', comparator: 'GT', errorThreshold: '3', actualValue: '1' },
        { status: 'ERROR', metricKey: 'new_bugs', comparator: 'GT', errorThreshold: '0', actualValue: '2' }
      ])
    })
    const { answer } = await run(f.url)
    expect(answer).toMatchObject({ status: 'failed', revision: HEAD, externalUrl: `${f.url}/dashboard?id=astera-fixture` })
    expect(answer.summary).toBe('SonarQube 10.7.0.96327: the quality gate failed for 1111111 on the main branch, 2 conditions not met')
    expect(answer.diagnostics).toEqual([
      { message: 'new_coverage is 61.2; the gate needs it at least 80', severity: 'error' },
      { message: 'new_bugs is 2; the gate needs it at most 0', severity: 'error' }
    ])
    expect(answer.diagnosticsTotal).toBeUndefined()
  })

  it('keeps the first 20 failing conditions and counts the rest', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ status: 'ERROR', metricKey: `m${i}`, comparator: 'GT', errorThreshold: '0', actualValue: '1' }))
    const f = await sonar({ '/api/qualitygates/project_status': gateOf('ERROR', many) })
    const { answer } = await run(f.url)
    expect(answer.diagnostics).toHaveLength(20)
    expect(answer.diagnosticsTotal).toBe(25)
    expect(answer.summary).toContain('25 conditions not met')
  })

  it('passes WARN with a note unless warnFails, and answers NONE or an unknown status as unknown', async () => {
    const warn = { status: 'WARN', metricKey: 'code_smells', comparator: 'GT', actualValue: '4' }
    const f = await sonar({ '/api/qualitygates/project_status': gateOf('WARN', [warn]) })
    const passed = (await run(f.url)).answer
    expect(passed).toMatchObject({ status: 'passed', revision: HEAD })
    expect(passed.summary).toBe('SonarQube 10.7.0.96327: the quality gate passed for 1111111 on the main branch (passed with a warning: WARN)')
    const failed = (await run(f.url, { settings: { warnFails: true } })).answer
    expect(failed).toMatchObject({ status: 'failed', revision: HEAD })
    expect(failed.summary).toContain('WARN')
    expect(failed.diagnostics).toEqual([{ message: 'code_smells is 4, which the gate warns about', severity: 'warning' }])

    const opts = { warnFails: false, revision: HEAD, url: 'https://s/dashboard?id=k', where: 'the main branch', version: '9.9' }
    expect(gateAnswer({ status: 'NONE', conditions: [] }, opts)).toEqual({
      status: 'unknown',
      summary: 'SonarQube 9.9: the project has no quality gate, so 1111111 on the main branch cannot be judged',
      revision: HEAD,
      externalUrl: 'https://s/dashboard?id=k'
    })
    expect(gateAnswer({ status: 'MAYBE', conditions: [] }, opts)).toMatchObject({ status: 'unknown', summary: 'SonarQube 9.9 answered quality gate status MAYBE for 1111111 on the main branch', revision: HEAD })
  })

  it('waits while no analysis is of the Task’s commit, 15 s then longer', async () => {
    const f = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER), analysis('AN_OLD')] }) })
    const first = (await run(f.url)).answer
    expect(first).toEqual({ status: 'pending', retryAfterSeconds: 15, summary: 'Waiting for SonarQube to analyse 1111111 on the main branch (its latest analysis is of 2222222)' })
    const second = (await run(f.url, { previous: { pending: 1, since: iso(15_000) } })).answer
    expect(second).toMatchObject({ status: 'pending', retryAfterSeconds: 30 })
    expect(f.requests.some((r) => r.path === '/api/qualitygates/project_status')).toBe(false)

    const empty = await sonar({ '/api/project_analyses/search': json({ analyses: [] }) })
    expect((await run(empty.url)).answer).toEqual({ status: 'pending', retryAfterSeconds: 15, summary: 'Waiting for SonarQube to analyse 1111111 on the main branch (there is no analysis yet)' })
  })

  it('answers unknown when its next wait would cross 30 minutes', async () => {
    const f = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER)] }) })
    const { answer } = await run(f.url, { previous: { pending: 5, since: iso(1700_000) } })
    expect(answer).toEqual({ status: 'unknown', summary: 'No analysis of 1111111 on the main branch after 30 minutes' })
  })

  it('says why when analyses name no commit, and when the folder’s commit is unknown', async () => {
    const f = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('A1'), analysis('A2')] }) })
    expect((await run(f.url)).answer).toEqual({
      status: 'unknown',
      summary: "SonarQube's analyses of astera-fixture name no commit: run the scanner in the git checkout so it records one"
    })
    const g = await sonar()
    expect((await run(g.url, { workspace: { head: undefined } })).answer).toEqual({
      status: 'unknown',
      summary: 'Astera could not read the commit of this folder, so there is no analysis to look for'
    })
    expect(g.requests).toEqual([])
  })

  it('takes the project key from sonar-project.properties before the setting, and errors with neither', async () => {
    const f = await sonar()
    await run(f.url, { properties: '# the app\nsonar.projectKey=from-file\nsonar.sources=src\n' })
    expect(f.requests.find((r) => r.path === '/api/project_analyses/search')?.query.project).toBe('from-file')
    const { answer } = await run(f.url, { properties: 'sonar.sources=src\n' })
    expect(answer.status).toBe('passed')
    expect(f.requests.filter((r) => r.path === '/api/project_analyses/search').map((r) => r.query.project)).toEqual(['from-file', 'astera-fixture'])
    const g = await sonar()
    expect((await run(g.url, { settings: { projectKey: '' } })).answer).toEqual({
      status: 'error',
      summary: "No project key: set sonar.projectKey in sonar-project.properties or the plugin's projectKey setting"
    })
    expect(g.requests).toEqual([])
  })

  it('asks the branch on Developer edition and treats an unanalysed branch as not yet analysed', async () => {
    let exists = true
    const f = await sonar({
      '/api/navigation/global': json({ edition: 'developer' }),
      '/api/project_analyses/search': (q) => (q.branch === 'feat/x' ? { status: 404, json: { errors: [{ msg: "Branch 'feat/x' not found" }] } } : { json: { analyses: [] } }),
      '/api/components/show': () => (exists ? { json: { component: {} } } : { status: 404, json: { errors: [{ msg: "Component key 'astera-fixture' not found" }] } })
    })
    const pending = await run(f.url, { branch: 'feat/x' })
    expect(pending.answer).toEqual({ status: 'pending', retryAfterSeconds: 15, summary: 'Waiting for SonarQube to analyse 1111111 on branch feat/x (there is no analysis yet)' })
    expect(pending.branchAsked).toEqual([pending.root])
    expect(f.requests.find((r) => r.path === '/api/project_analyses/search')?.query).toEqual({ project: 'astera-fixture', ps: '20', branch: 'feat/x' })
    exists = false
    const missing = (await run(f.url, { branch: 'feat/x' })).answer
    expect(missing.status).toBe('error')
    expect(missing.summary).toMatch(/astera-fixture was not found/)

    // Astera's own word for the branch comes before git's
    const g = await sonar({
      '/api/navigation/global': json({ edition: 'enterprise' }),
      '/api/project_analyses/search': json({ analyses: [analysis('AN_HEAD', HEAD.toUpperCase())] })
    })
    const named = await run(g.url, { workspace: { branch: 'release/1' }, branch: 'feat/x' })
    expect(named.branchAsked).toEqual([])
    expect(named.answer).toMatchObject({ status: 'passed', summary: 'SonarQube 10.7.0.96327: the quality gate passed for 1111111 on branch release/1', externalUrl: `${g.url}/dashboard?id=astera-fixture&branch=release%2F1` })
  })

  // Review Focus 4
  it('judges the analysis of the Task’s commit even when a later one is newer', async () => {
    const f = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER), analysis('AN_HEAD', HEAD)] }) })
    const { answer } = await run(f.url)
    expect(answer.status).toBe('passed')
    expect(f.requests.filter((r) => r.path === '/api/qualitygates/project_status').map((r) => r.query.analysisId)).toEqual(['AN_HEAD'])
  })

  // Review Focus 5
  it('on Community, a Task on another branch says from the first ask that only the main branch is analysed', async () => {
    const f = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER)] }) })
    const waiting = await run(f.url, { branch: 'feat/x' })
    expect(waiting.answer).toEqual({
      status: 'pending',
      retryAfterSeconds: 15,
      summary: 'Waiting for SonarQube to analyse 1111111 on the main branch (its latest analysis is of 2222222; Community edition analyses only the main branch, main, and this folder is on feat/x)'
    })
    expect(f.requests.find((r) => r.path === '/api/project_analyses/search')?.query.branch).toBeUndefined()
    expect(f.requests.find((r) => r.path === '/api/project_branches/list')?.query).toEqual({ project: 'astera-fixture' })
    const { answer } = await run(f.url, { branch: 'feat/x', previous: { pending: 5, since: iso(1700_000) } })
    expect(answer).toEqual({
      status: 'unknown',
      summary: 'No analysis of 1111111 on the main branch after 30 minutes (Community edition analyses only the main branch, main, and this folder is on feat/x)'
    })
  })

  it('on Community, a folder on the main branch gets no note, and a server that cannot name its main branch gets one only when giving up', async () => {
    const f = await sonar({
      '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER)] }),
      '/api/project_branches/list': json({ branches: [{ name: 'feature', isMain: false }, { name: 'trunk', isMain: true }] })
    })
    expect((await run(f.url, { branch: 'trunk' })).answer.summary).toBe('Waiting for SonarQube to analyse 1111111 on the main branch (its latest analysis is of 2222222)')
    expect((await run(f.url, { branch: 'trunk', previous: { pending: 5, since: iso(1700_000) } })).answer.summary).toBe('No analysis of 1111111 on the main branch after 30 minutes')
    expect((await run(f.url, { branch: null })).answer.summary).toBe('Waiting for SonarQube to analyse 1111111 on the main branch (its latest analysis is of 2222222)')

    const old = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('AN_OTHER', OTHER)] }), '/api/project_branches/list': () => ({ status: 404, text: '' }) })
    expect((await run(old.url, { branch: 'feat/x' })).answer.summary).toBe('Waiting for SonarQube to analyse 1111111 on the main branch (its latest analysis is of 2222222)')
    expect((await run(old.url, { branch: 'feat/x', previous: { pending: 5, since: iso(1700_000) } })).answer.summary).toBe(
      'No analysis of 1111111 on the main branch after 30 minutes (Community edition analyses only the main branch, and this folder is on feat/x)'
    )
  })

  // Review Focus 3
  it('keeps a context path in the dashboard link', async () => {
    const f = await sonar({}, '/sonar')
    expect(f.url).toMatch(/\/sonar$/)
    const { answer } = await run(f.url)
    expect(answer).toMatchObject({ status: 'passed', externalUrl: `${f.url}/dashboard?id=astera-fixture` })
    expect(f.requests.every((r) => r.path.startsWith('/sonar/api/'))).toBe(true)
  })

  it('trims the token it was given', async () => {
    const f = await sonar()
    await run(f.url, { settings: { token: '  sq_trim \n' } })
    expect(new Set(f.requests.map((r) => r.authorization))).toEqual(new Set([`Basic ${Buffer.from('sq_trim:').toString('base64')}`]))
  })

  it('answers error for 401, 403, a missing project, a bad URL, a bad answer and an unreachable server', async () => {
    const cases: Array<[FixtureRoute, RegExp]> = [
      [() => ({ status: 401, text: '' }), /refused the token \(401/],
      [() => ({ status: 403, json: { errors: [{ msg: 'Insufficient privileges' }] } }), /403.*Insufficient privileges/],
      [() => ({ status: 404, json: { errors: [{ msg: 'nope' }] } }), /Project astera-fixture was not found on SonarQube/],
      [() => ({ json: { nothing: true } }), /not one the check can read/]
    ]
    for (const [route, said] of cases) {
      const f = await sonar({ '/api/project_analyses/search': route })
      const { answer } = await run(f.url)
      expect(answer.status, String(said)).toBe('error')
      expect(answer.summary).toMatch(said)
    }
    const bad = (await run('http://ci.example')).answer
    expect(bad).toEqual({ status: 'error', summary: 'The server URL must use https (http only for a server on this computer)' })
    const port = await closedPort()
    const down = (await run(`http://127.0.0.1:${port}`)).answer
    expect(down.status).toBe('error')
    expect(down.summary).toMatch(/could not be reached/)
  })

  it('answers pending with the server’s Retry-After for 429 and 503, kept within 5 to 120, and unknown once 30 minutes would pass', async () => {
    const after = (status: number, retryAfter?: string): FixtureRoute => () => ({ status, text: '', headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } })
    const cases: Array<[FixtureRoute, number]> = [
      [after(429, '7'), 7],
      [after(503, '500'), 120],
      [after(503, '1'), 5],
      [after(503), 15]
    ]
    for (const [route, wait] of cases) {
      const f = await sonar({ '/api/project_analyses/search': route })
      const { answer } = await run(f.url)
      expect(answer).toMatchObject({ status: 'pending', retryAfterSeconds: wait })
      expect(answer.summary).toMatch(/^SonarQube is busy/)
    }
    const f = await sonar({ '/api/project_analyses/search': after(503, '7') })
    const late = (await run(f.url, { previous: { pending: 5, since: iso(1700_000) } })).answer
    expect(late.status).toBe('unknown')
    expect(late.summary).toMatch(/busy/)
  })

  it('lets an abort from Astera through', async () => {
    const f = await sonar({ '/api/project_analyses/search': () => ({ hang: true }) })
    const astera = new AbortController()
    setTimeout(() => astera.abort(), 50)
    await expect(run(f.url, { signal: astera.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  // Review Focus 1
  it('no answer holds the token', async () => {
    const encoded = encodeURIComponent(TOKEN)
    const echo = (status: number): FixtureRoute => () => ({ status, json: { errors: [{ msg: `token ${TOKEN} (${encoded}) refused` }] }, headers: { location: `https://x.example/?t=${encoded}` } })
    const answers: unknown[] = []
    for (const status of [400, 401, 403, 404, 429, 500, 503, 302]) {
      for (const where of ['/api/server/version', '/api/navigation/global', '/api/project_analyses/search', '/api/qualitygates/project_status']) {
        const f = await sonar({ [where]: echo(status) })
        answers.push((await run(f.url)).answer)
      }
    }
    const g = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('A', OTHER)] }) })
    answers.push((await run(g.url)).answer, (await run(g.url, { previous: { pending: 5, since: iso(1700_000) } })).answer)
    // A server that echoes the token in what it answers with 2xx: the version, the gate and a revision
    const echoing = await sonar({
      '/api/server/version': () => ({ text: `10.7 ${TOKEN}` }),
      '/api/qualitygates/project_status': gateOf('ERROR', [
        { status: 'ERROR', metricKey: `m ${TOKEN}`, comparator: 'GT', errorThreshold: encoded, actualValue: TOKEN },
        { status: 'ERROR', metricKey: 'forged\nnew_line', comparator: 'GT', errorThreshold: '0', actualValue: '1' }
      ])
    })
    const failed = (await run(echoing.url)).answer
    answers.push(failed)
    const oddStatus = await sonar({ '/api/qualitygates/project_status': gateOf(`X ${TOKEN}`) })
    answers.push((await run(oddStatus.url)).answer)
    const tokenRevision = await sonar({ '/api/project_analyses/search': json({ analyses: [analysis('A', TOKEN)] }) })
    answers.push((await run(tokenRevision.url)).answer)
    for (const a of answers) {
      const text = JSON.stringify(a)
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(encoded)
      expect(text).not.toContain('sq_check')
    }
    expect(answers.some((a) => JSON.stringify(a).includes('••••'))).toBe(true)
    // A line break in the server's words cannot forge another line in the repair request
    expect(failed.diagnostics?.[1].message).toBe('forged new_line is 1; the gate needs it at most 0')
  })

  it('is read-only: it only ever sends GET', async () => {
    const f = await sonar({
      '/api/navigation/global': json({ edition: 'developer' }),
      '/api/project_analyses/search': (q) => (q.branch !== undefined ? { status: 404, text: '' } : { json: { analyses: [] } })
    })
    await run(f.url, { branch: 'feat/y' })
    const g = await sonar({ '/api/qualitygates/project_status': gateOf('ERROR', [{ status: 'ERROR', metricKey: 'm', comparator: 'GT', errorThreshold: '0', actualValue: '1' }]) })
    await run(g.url)
    const all = [...f.requests, ...g.requests]
    expect(all.length).toBeGreaterThanOrEqual(8)
    expect(new Set(all.map((r) => r.method))).toEqual(new Set(['GET']))
  })
})
