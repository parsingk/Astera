// Database Explorer through Astera's real plugin runtime (PE-05): `astera plugins test`'s contract. It starts without
// its drivers installed (they load on first connection, and the root suite runs before the plugin's own npm ci), lives
// through its calls being refused, and stops when asked. Set up as sonarqube-check's contract test is.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleLauncher } from '../../../src/pluginHost/testkit'
import { removeFixture } from '../../../src/core/testFixtures'
import { testPlugin } from '../../../src/cli/pluginTest'

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Short waits, so a stuck plugin is found in a moment: the checks are the same. */
const fast = { startMs: 15_000, stopGraceMs: 800, observeMs: 300 }

let work: string
let launcher: string
beforeAll(async () => {
  work = mkdtempSync(path.join(os.tmpdir(), 'astera-db-contract-'))
  launcher = await bundleLauncher(work)
}, 60_000)
afterAll(async () => {
  await removeFixture(work)
})

describe('Database Explorer in Astera’s plugin runtime', () => {
  it('passes Astera’s plugin contract', async () => {
    const r = await testPlugin({ folder: PLUGIN_DIR, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect(r.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['starts', 'stops']))
  }, 60_000)
})
