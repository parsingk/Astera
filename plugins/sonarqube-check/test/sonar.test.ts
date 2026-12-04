// The SonarQube check's Web API client (PE-03): what it asks, how it sends the token, and the sentence it gives for each
// way a call fails, which never holds the token.
import { describe, it, expect, afterEach } from 'vitest'
import { fixtureSonar, closedPort, type FixtureRoute } from './fixtureSonar'

const { createSonar, SonarError, CALL_TIMEOUT_MS } = await import('../lib/sonar.mjs')
const { serverBase } = await import('../lib/config.mjs')

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.()
})

async function start(routes: Record<string, FixtureRoute>, prefix = '') {
  const f = await fixtureSonar(routes, prefix)
  closers.push(f.close)
  return f
}
const baseOf = (url: string) => {
  const r = serverBase(url)
  if (!r.ok) throw new Error(r.reason)
  return r.base
}
/** The SonarError a call rejects with. */
async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    if (e instanceof SonarError) return e
    throw e
  }
  throw new Error('the call did not fail')
}

const ok = (json: unknown): FixtureRoute => () => ({ json })

describe('the SonarQube client', () => {
  it('sends the token as Basic auth with an empty password, and nothing without one', async () => {
    const f = await start({ '/api/server/version': () => ({ text: '10.7.0.96327' }) })
    await createSonar({ base: baseOf(f.url), token: 'sq_abc' }).version()
    await createSonar({ base: baseOf(f.url), token: '' }).version()
    expect(f.requests.map((r) => r.authorization)).toEqual([`Basic ${Buffer.from('sq_abc:').toString('base64')}`, undefined])
  })

  it('reads the version, the edition and the analyses newest first', async () => {
    let edition: unknown = 'Developer'
    const f = await start({
      '/api/server/version': () => ({ text: '10.7.0.96327\n' }),
      '/api/navigation/global': () => ({ json: edition === undefined ? {} : { edition } }),
      '/api/project_analyses/search': ok({
        paging: { pageIndex: 1, pageSize: 20, total: 2 },
        analyses: [
          { key: 'AN2', date: '2026-12-04T10:00:00+0000', revision: 'ABCDEF1234567890ABCDEF1234567890ABCDEF12', events: [] },
          { key: 'AN1', date: '2026-12-04T09:00:00+0000', events: [] }
        ]
      })
    })
    const sonar = createSonar({ base: baseOf(f.url), token: '' })
    expect(await sonar.version()).toBe('10.7.0.96327')
    expect(await sonar.edition()).toBe('developer')
    edition = undefined
    expect(await sonar.edition()).toBe('community')
    const analyses = await sonar.analyses('my:app')
    expect(analyses).toEqual([
      { key: 'AN2', date: '2026-12-04T10:00:00+0000', revision: 'ABCDEF1234567890ABCDEF1234567890ABCDEF12' },
      { key: 'AN1', date: '2026-12-04T09:00:00+0000' }
    ])
    expect('revision' in analyses[1]).toBe(false)
    await sonar.analyses('my:app', 'feat/x')
    const asked = f.requests.filter((r) => r.path === '/api/project_analyses/search').map((r) => r.query)
    expect(asked).toEqual([{ project: 'my:app', ps: '20' }, { project: 'my:app', ps: '20', branch: 'feat/x' }])
  })

  it('reads a quality gate by analysis', async () => {
    const f = await start({
      '/api/qualitygates/project_status': () => ({
        json: { projectStatus: { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '61.2' }] } }
      })
    })
    const gate = await createSonar({ base: baseOf(f.url), token: '' }).gate('AN2')
    expect(gate).toEqual({ status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '61.2' }] })
    expect(f.requests[0].query).toEqual({ analysisId: 'AN2' })
  })

  // Review Focus 3
  it('keeps a context path: requests land under /sonar/api/', async () => {
    const f = await start({ '/api/server/version': () => ({ text: '9.9.8' }) }, '/sonar')
    expect(f.url).toMatch(/\/sonar$/)
    expect(await createSonar({ base: baseOf(f.url), token: '' }).version()).toBe('9.9.8')
    expect(f.requests[0].path).toBe('/sonar/api/server/version')
  })

  it('says a 404 project is missing and projectExists answers false', async () => {
    let exists = false
    const f = await start({
      '/api/project_analyses/search': () => ({ status: 404, json: { errors: [{ msg: "Component key 'nope' not found" }] } }),
      '/api/components/show': () => (exists ? { json: { component: { key: 'nope' } } } : { status: 404, json: { errors: [{ msg: "Component key 'nope' not found" }] } })
    })
    const sonar = createSonar({ base: baseOf(f.url), token: '' })
    const e = await failure(sonar.analyses('nope'))
    expect([e.kind, e.status]).toEqual(['missing', 404])
    expect(e.message).toContain("Component key 'nope' not found")
    expect(await sonar.projectExists('nope')).toBe(false)
    exists = true
    expect(await sonar.projectExists('nope')).toBe(true)
    expect(f.requests.filter((r) => r.path === '/api/components/show').map((r) => r.query)).toEqual([{ component: 'nope' }, { component: 'nope' }])
  })

  it('classifies failures', async () => {
    const answers: Record<string, ReturnType<FixtureRoute>> = {
      auth: { status: 401, text: '' },
      forbidden: { status: 403, json: { errors: [{ msg: 'Insufficient privileges' }] } },
      http: { status: 500, text: 'oops' },
      busy7: { status: 429, headers: { 'retry-after': '7' }, text: '' },
      busyDate: { status: 503, headers: { 'retry-after': new Date(Date.now() + 30_000).toUTCString() }, text: '' },
      busy: { status: 503, text: '' },
      moved: { status: 302, headers: { location: 'https://elsewhere.example/login' }, text: '' },
      badJson: { text: '<html>not json</html>' },
      hang: { hang: true }
    }
    let now = 'auth'
    const f = await start({ '/api/navigation/global': () => answers[now] })
    const sonar = createSonar({ base: baseOf(f.url), token: 'sq_x', timeoutMs: 200 })
    const kind = async (name: string) => {
      now = name
      return failure(sonar.edition())
    }
    expect((await kind('auth')).kind).toBe('auth')
    expect((await kind('forbidden')).kind).toBe('forbidden')
    expect((await kind('forbidden')).message).toContain('Insufficient privileges')
    const http = await kind('http')
    expect([http.kind, http.status]).toEqual(['http', 500])
    const busy7 = await kind('busy7')
    expect([busy7.kind, busy7.status, busy7.retryAfterSeconds]).toEqual(['busy', 429, 7])
    const busyDate = await kind('busyDate')
    expect(busyDate.kind).toBe('busy')
    expect(busyDate.retryAfterSeconds).toBeGreaterThanOrEqual(29)
    expect(busyDate.retryAfterSeconds).toBeLessThanOrEqual(30)
    const busy = await kind('busy')
    expect([busy.kind, busy.retryAfterSeconds]).toEqual(['busy', undefined])
    const moved = await kind('moved')
    expect([moved.kind, moved.status]).toEqual(['http', 302])
    expect(moved.message).not.toContain('elsewhere.example')
    expect((await kind('badJson')).kind).toBe('bad-answer')
    const timeout = await kind('hang')
    expect(timeout.kind).toBe('timeout')
    expect(timeout.message).toContain('within 0.2 s')

    const port = await closedPort()
    const unreachable = await failure(createSonar({ base: baseOf(`http://127.0.0.1:${port}`), token: '' }).version())
    expect(unreachable.kind).toBe('unreachable')
    expect(unreachable.message).toContain(`127.0.0.1:${port}`)
    for (const e of [http, busy7, moved, timeout, unreachable]) expect(e.message, e.kind).toMatch(/^SonarQube/)
  })

  it('says a 404 on the version is the server URL or its context path', async () => {
    const f = await start({})
    const e = await failure(createSonar({ base: baseOf(f.url), token: '' }).version())
    expect([e.kind, e.status]).toEqual(['http', 404])
    expect(e.message).toBe('SonarQube answered 404 for api/server/version: check that the server URL setting names the server and its context path')
  })

  it('names the main branch the server keeps, and null when it names none', async () => {
    let branches: unknown = [{ name: 'feat', isMain: false }, { name: 'trunk', isMain: true }]
    const f = await start({ '/api/project_branches/list': () => ({ json: { branches } }) })
    const sonar = createSonar({ base: baseOf(f.url), token: '' })
    expect(await sonar.mainBranch('my:app')).toBe('trunk')
    expect(f.requests[0].query).toEqual({ project: 'my:app' })
    branches = [{ name: 'feat', isMain: false }]
    expect(await sonar.mainBranch('my:app')).toBeNull()
    branches = 'nope'
    expect((await failure(sonar.mainBranch('my:app'))).kind).toBe('bad-answer')
  })

  it('waits 20 s by default before it calls a silent server timed out', async () => {
    expect(CALL_TIMEOUT_MS).toBe(20_000)
    const f = await start({ '/api/server/version': () => ({ hang: true }) })
    const sonar = createSonar({ base: baseOf(f.url), token: '', signal: AbortSignal.timeout(300) })
    // Astera's own signal ends first: the call's own timer, 20 s, has not run out
    await expect(sonar.version()).rejects.not.toBeInstanceOf(SonarError)
  })

  it('lets an abort from Astera through, not as a timeout', async () => {
    const f = await start({ '/api/server/version': () => ({ hang: true }) })
    const astera = new AbortController()
    const call = createSonar({ base: baseOf(f.url), token: '', signal: astera.signal, timeoutMs: 5000 }).version()
    setTimeout(() => astera.abort(), 50)
    const e = await call.then(
      () => null,
      (err: unknown) => err
    )
    expect(e).not.toBeInstanceOf(SonarError)
    expect((e as Error).name).toBe('AbortError')
  })

  // Review Focus 1
  it('never puts the token in a sentence, even when the server echoes it', async () => {
    const token = 'sq_tok/en+1'
    const encoded = encodeURIComponent(token)
    expect(encoded).not.toBe(token)
    const long = `bad token ${token} ${'x'.repeat(1000)}`
    const answers: Record<string, ReturnType<FixtureRoute>> = {
      json400: { status: 400, json: { errors: [{ msg: `bad token ${token}` }, { msg: `as sent: ${encoded}` }] } },
      text500: { status: 500, text: `oops ${token} ${encoded}` },
      text401: { status: 401, text: `no ${token}` },
      redirect: { status: 307, headers: { location: `https://evil.example/?t=${encoded}` }, text: token },
      long: { status: 400, json: { errors: [{ msg: long }] } },
      badJson: { text: `{"not json ${token}` }
    }
    let now = 'json400'
    const f = await start({ '/api/navigation/global': () => answers[now] })
    const sonar = createSonar({ base: baseOf(f.url), token })
    const messages: string[] = []
    for (const name of Object.keys(answers)) {
      now = name
      messages.push((await failure(sonar.edition())).message)
    }
    for (const m of messages) {
      expect(m).not.toContain(token)
      expect(m).not.toContain(encoded)
      expect(m).not.toContain('sq_tok')
    }
    expect(messages[0]).toContain('bad token ••••')
    expect(messages[0]).toContain('as sent: ••••')
    const kept = messages[4].slice(messages[4].indexOf('bad token'))
    expect(kept.length).toBeLessThanOrEqual(300)
    expect(kept.startsWith('bad token ••••')).toBe(true)
  })

  it('only ever sends GET', async () => {
    const f = await start({
      '/api/server/version': () => ({ text: '10.7' }),
      '/api/navigation/global': ok({ edition: 'community' }),
      '/api/project_analyses/search': ok({ analyses: [] }),
      '/api/components/show': ok({ component: {} }),
      '/api/qualitygates/project_status': ok({ projectStatus: { status: 'OK', conditions: [] } })
    })
    const sonar = createSonar({ base: baseOf(f.url), token: 't' })
    await sonar.version()
    await sonar.edition()
    await sonar.analyses('p')
    await sonar.projectExists('p')
    await sonar.gate('a')
    expect(f.requests.map((r) => r.method)).toEqual(['GET', 'GET', 'GET', 'GET', 'GET'])
  })
})
