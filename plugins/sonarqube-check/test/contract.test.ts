// The SonarQube check through Astera's real plugin runtime (PE-03): `astera plugins test`'s contract, against a fixture
// SonarQube, with the token never in what the run reports. Set up as src/cli/pluginTest.test.ts does.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleLauncher } from '../../../src/pluginHost/testkit'
import { removeFixture } from '../../../src/core/testFixtures'
import { testPlugin } from '../../../src/cli/pluginTest'
import { fixtureSonar } from './fixtureSonar'

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Short waits, so a stuck plugin is found in a moment: the checks are the same. */
const fast = { startMs: 15_000, stopGraceMs: 800, observeMs: 300 }

let work: string
let launcher: string
let sonar: Awaited<ReturnType<typeof fixtureSonar>>
beforeAll(async () => {
  work = mkdtempSync(path.join(os.tmpdir(), 'astera-sonar-contract-'))
  launcher = await bundleLauncher(work)
  sonar = await fixtureSonar({
    '/api/server/version': () => ({ text: '10.7.0.96327' }),
    '/api/navigation/global': () => ({ json: { edition: 'community' } }),
    '/api/project_analyses/search': () => ({ json: { analyses: [{ key: 'AN', date: '2026-12-04T11:00:00+0000', revision: 'c0ffee0c0ffee0c0ffee0c0ffee0c0ffee0c0ff' }] } }),
    '/api/qualitygates/project_status': () => ({ json: { projectStatus: { status: 'OK', conditions: [] } } })
  })
}, 60_000)
afterAll(async () => {
  await sonar?.close()
  await removeFixture(work)
})

describe('the SonarQube check in Astera’s plugin runtime', () => {
  it('passes Astera’s plugin contract against a fixture SonarQube', async () => {
    const r = await testPlugin({ folder: PLUGIN_DIR, version: '1.6.0', launcher, timings: fast, settings: { serverUrl: sonar.url, token: 'sq_contract', projectKey: 'astera-fixture' } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect(r.checks.map((c) => c.name)).toContain('completion-check')
    expect(JSON.stringify(r)).not.toContain('sq_contract')
    // It reached the fixture with the token, as Basic auth
    expect(sonar.requests.some((q) => q.authorization === `Basic ${Buffer.from('sq_contract:').toString('base64')}`)).toBe(true)
  }, 60_000)
})
