// The official plugins' compatibility smoke (PE-J design §3): each packed plugin installed into a scratch Host,
// waited on until it runs, tested in Astera's plugin runtime, and removed, with the Host always stopped after.
// The CLI is faked here; the workflow runs the real one.
import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compatCells, judgeRow, packagesIn, smokeAll, smokeOne, summaryLines } from './plugin-smoke.mjs'

const PLUGIN = { dir: 'trivy-check', id: '@astera-app/trivy-check', tgz: '/p/trivy-check.tgz', folder: '/p/trivy-check' }

/** A fake CLI: each call recorded, answered by the first matcher whose words start the call. */
function fakeCli(answers = []) {
  const calls = []
  const run = async (args) => {
    calls.push(args)
    for (const [words, answer] of answers) {
      if (words.every((w, i) => args[i] === w)) return typeof answer === 'function' ? answer(args) : answer
    }
    if (args[0] === 'plugins' && args[1] === 'list') return { code: 0, data: { plugins: [{ id: PLUGIN.id, status: 'running' }] } }
    if (args[0] === 'plugins' && args[1] === 'audit') return { code: 0, data: { entries: [] } }
    return { code: 0, data: {} }
  }
  return { run, calls }
}
const quick = { waitMs: 50, pollMs: 1, sleep: async () => {} }

describe('judgeRow', () => {
  it('passes running and ready, and waits on starting', () => {
    expect(judgeRow({ status: 'running' })).toEqual({ ok: true })
    expect(judgeRow({ status: 'ready' })).toEqual({ ok: true })
    expect(judgeRow({ status: 'starting' })).toEqual({ wait: true })
    expect(judgeRow({ status: 'stopped' })).toEqual({ wait: true })
    expect(judgeRow(undefined)).toEqual({ wait: true })
  })

  // Review Focus 4: a plugin held back says why at once, not after the wait runs out
  it('fails at once on stopped or failed, naming the reason', async () => {
    expect(judgeRow({ status: 'stopped', reason: 'needs the setting token' })).toEqual({ ok: false, why: 'stopped: needs the setting token' })
    expect(judgeRow({ status: 'failed', reason: 'exited 3 times' })).toEqual({ ok: false, why: 'failed: exited 3 times' })
    expect(judgeRow({ status: 'incompatible', reason: 'needs Astera 1.5.7' })).toEqual({ ok: false, why: 'incompatible: needs Astera 1.5.7' })
    expect(judgeRow({ status: 'disabled' })).toEqual({ ok: false, why: 'disabled' })
    let slept = 0
    const { run } = fakeCli([[['plugins', 'list'], { code: 0, data: { plugins: [{ id: PLUGIN.id, status: 'stopped', reason: 'needs the setting token' }] } }]])
    const r = await smokeOne(PLUGIN, run, { waitMs: 60_000, pollMs: 1_000, sleep: async () => void slept++ })
    expect(r).toMatchObject({ dir: 'trivy-check', ok: false, why: 'stopped: needs the setting token' })
    expect(slept).toBe(0)
  })

  it('fails when it never runs within the wait, saying what it last was', async () => {
    const { run } = fakeCli([[['plugins', 'list'], { code: 0, data: { plugins: [{ id: PLUGIN.id, status: 'starting' }] } }]])
    expect(await smokeOne(PLUGIN, run, quick)).toMatchObject({ ok: false, why: expect.stringMatching(/did not run within .*starting/) })
  })
})

describe('smokeOne', () => {
  it('runs plugins test on the extracted package with its fixtures when it has them', async () => {
    const { run, calls } = fakeCli()
    expect(await smokeOne({ ...PLUGIN, fixtures: '/p/trivy-check.fixtures.json' }, run, quick)).toMatchObject({ ok: true })
    expect(calls).toContainEqual(['plugins', 'install', '--file', '/p/trivy-check.tgz', '--yes'])
    expect(calls).toContainEqual(['plugins', 'test', '--path', '/p/trivy-check', '--fixtures', '/p/trivy-check.fixtures.json'])
    expect(calls.at(-1)).toEqual(['plugins', 'remove', '--id', PLUGIN.id, '--delete-data'])
    const plain = fakeCli()
    await smokeOne(PLUGIN, plain.run, quick)
    expect(plain.calls).toContainEqual(['plugins', 'test', '--path', '/p/trivy-check'])
  })

  // Found by the local run: a plugin that needs a setting (SonarQube's server) is held back until it has one
  it('gives a plugin its settings after the install and to plugins test', async () => {
    const { run, calls } = fakeCli()
    expect(await smokeOne({ ...PLUGIN, settings: { serverUrl: 'https://sonarqube.invalid', token: 'x' } }, run, quick)).toMatchObject({ ok: true })
    const configure = calls.findIndex((c) => c[1] === 'configure')
    expect(calls[configure]).toEqual(['plugins', 'configure', '--id', PLUGIN.id, '--set', 'serverUrl=https://sonarqube.invalid', '--set', 'token=x'])
    expect(configure).toBeGreaterThan(calls.findIndex((c) => c[1] === 'install'))
    expect(configure).toBeLessThan(calls.findIndex((c) => c[1] === 'list'))
    expect(calls).toContainEqual(['plugins', 'test', '--path', '/p/trivy-check', '--set', 'serverUrl=https://sonarqube.invalid', '--set', 'token=x'])
  })

  it('reads each plugin of a packages folder with its fixtures and settings when they are there', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-smoke-test-'))
    try {
      for (const name of ['a', 'b']) {
        mkdirSync(path.join(dir, name))
        writeFileSync(path.join(dir, name, 'package.json'), JSON.stringify({ name: `@x/${name}` }))
        writeFileSync(path.join(dir, `${name}.tgz`), '')
      }
      mkdirSync(path.join(dir, 'not-a-package'))
      writeFileSync(path.join(dir, 'b.fixtures.json'), '{}')
      writeFileSync(path.join(dir, 'b.settings.json'), JSON.stringify({ serverUrl: 'https://s.invalid' }))
      expect(packagesIn(dir)).toEqual([
        { dir: 'a', id: '@x/a', tgz: path.join(dir, 'a.tgz'), folder: path.join(dir, 'a') },
        { dir: 'b', id: '@x/b', tgz: path.join(dir, 'b.tgz'), folder: path.join(dir, 'b'), fixtures: path.join(dir, 'b.fixtures.json'), settings: { serverUrl: 'https://s.invalid' } }
      ])
      expect(packagesIn(dir, ['b']).map((p) => p.dir)).toEqual(['b'])
      expect(packagesIn(dir, ['b', 'zzz']).map((p) => [p.dir, p.missing === true])).toEqual([
        ['b', false],
        ['zzz', true]
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails on a crash the Host recorded, and on a failed plugins test naming its checks, removing the plugin either way', async () => {
    const crashed = fakeCli([[['plugins', 'audit'], { code: 0, data: { entries: [{ plugin: PLUGIN.id, event: 'exited', detail: 'code 1' }] } }]])
    expect(await smokeOne(PLUGIN, crashed.run, quick)).toMatchObject({ ok: false, why: 'the Host recorded exited (code 1)' })
    expect(crashed.calls.at(-1)?.slice(0, 2)).toEqual(['plugins', 'remove'])
    // The CLI's own shape on a failed check: exit 1, the checks in the error's details (final review M4)
    const failing = fakeCli([[['plugins', 'test'], { code: 1, error: '@astera-app/trivy-check failed a check: crash: no restart', details: { checks: [{ name: 'starts', ok: true }, { name: 'crash', ok: false, detail: 'no restart' }] } }]])
    expect(await smokeOne(PLUGIN, failing.run, quick)).toMatchObject({ ok: false, why: 'plugins test failed: crash (no restart)' })
    expect(failing.calls.at(-1)?.slice(0, 2)).toEqual(['plugins', 'remove'])
  })
})

// Branch 2's final review: a step the smoke could not do, or a crash after the first look, is never a pass
describe('what fails a plugin', () => {
  it('reads the Host audit after plugins test, so a crash during the test is seen (I1)', async () => {
    let tested = false
    const { run } = fakeCli([
      [['plugins', 'test'], () => ((tested = true), { code: 0, data: {} })],
      [['plugins', 'audit'], () => ({ code: 0, data: { entries: tested ? [{ plugin: PLUGIN.id, event: 'exited', detail: 'code 1' }] : [] } })]
    ])
    expect(await smokeOne(PLUGIN, run, quick)).toMatchObject({ ok: false, why: 'the Host recorded exited (code 1)' })
  })

  it('fails on an audit it could not read, and on a remove that failed (I2)', async () => {
    const noAudit = fakeCli([[['plugins', 'audit'], { code: 3, error: 'no Host is running' }]])
    expect(await smokeOne(PLUGIN, noAudit.run, quick)).toMatchObject({ ok: false, why: 'audit: no Host is running' })
    const noRemove = fakeCli([[['plugins', 'remove'], { code: 1, error: 'the plugin did not stop' }]])
    expect(await smokeOne(PLUGIN, noRemove.run, quick)).toMatchObject({ ok: false, why: 'remove: the plugin did not stop' })
    // An earlier failure keeps its why, the remove's added
    const both = fakeCli([
      [['plugins', 'install'], { code: 0, data: {} }],
      [['plugins', 'list'], { code: 0, data: { plugins: [{ id: PLUGIN.id, status: 'failed', reason: 'exited 3 times' }] } }],
      [['plugins', 'remove'], { code: 1, error: 'the plugin did not stop' }]
    ])
    expect(await smokeOne(PLUGIN, both.run, quick)).toMatchObject({ ok: false, why: 'failed: exited 3 times; remove: the plugin did not stop' })
  })

  it('names a plugin asked for that is not in the packages folder, and runs nothing for it (M3)', async () => {
    const { run, calls } = fakeCli()
    expect(await smokeOne({ dir: 'zzz', missing: true }, run, quick)).toEqual({ dir: 'zzz', ok: false, why: 'not in the packages folder' })
    expect(calls).toEqual([])
  })
})

describe('smokeAll', () => {
  it('fails the run when the scratch Host does not stop, saying why (I3)', async () => {
    const { run } = fakeCli([[['host', 'stop'], { code: 7, error: 'retire was sent; the Host may still be running' }]])
    expect(await smokeAll([PLUGIN], run, quick)).toEqual([
      expect.objectContaining({ dir: 'trivy-check', ok: true }),
      { dir: 'scratch Host', ok: false, why: 'host stop: retire was sent; the Host may still be running' }
    ])
  })

  it('fails every plugin when the catalog check cannot be turned off, and stops the Host (M1)', async () => {
    const { run, calls } = fakeCli([[['plugins', 'catalog-configure'], { code: 1, error: 'refused' }]])
    expect(await smokeAll([PLUGIN], run, quick)).toEqual([{ dir: 'trivy-check', ok: false, why: 'the catalog check could not be turned off: refused' }])
    expect(calls.some((c) => c[1] === 'install')).toBe(false)
    expect(calls.at(-1)).toEqual(['host', 'stop'])
  })

  // Review Focus 5: no Host outlives a run, whatever step failed
  it('stops the scratch Host when a step fails', async () => {
    const refused = fakeCli([[['plugins', 'install'], { code: 1, error: 'the package is not one' }]])
    const results = await smokeAll([PLUGIN], refused.run, quick)
    expect(results).toEqual([expect.objectContaining({ ok: false, why: 'install: the package is not one' })])
    expect(refused.calls[0]).toEqual(['host', 'start'])
    expect(refused.calls).toContainEqual(['plugins', 'catalog-configure', '--auto-check', 'off'])
    expect(refused.calls.at(-1)).toEqual(['host', 'stop'])
    const thrown = fakeCli([[['plugins', 'list'], () => Promise.reject(new Error('pipe closed'))]])
    expect(await smokeAll([PLUGIN], thrown.run, quick)).toEqual([expect.objectContaining({ ok: false, why: expect.stringMatching(/pipe closed/) })])
    expect(thrown.calls.at(-1)).toEqual(['host', 'stop'])
  })

  it('fails every plugin, saying why, when the Host does not start', async () => {
    const { run, calls } = fakeCli([[['host', 'start'], { code: 1, error: 'exit 9' }]])
    expect(await smokeAll([PLUGIN, { ...PLUGIN, dir: 'jira-integration' }], run, quick)).toEqual([
      expect.objectContaining({ dir: 'trivy-check', ok: false, why: 'the scratch Host did not start: exit 9' }),
      expect.objectContaining({ dir: 'jira-integration', ok: false, why: 'the scratch Host did not start: exit 9' })
    ])
    expect(calls.at(-1)).toEqual(['host', 'stop'])
  })
})

// PE-J design §3: which Asteras a run installs into, from the plugins' minAsteraVersion
describe('compatCells', () => {
  it('builds develop as the highest minimum, and tests each minimum release with the plugins it can run', () => {
    expect(compatCells([{ dir: 'a', min: '1.5.7' }, { dir: 'b', min: '1.5.7' }])).toEqual({
      min: '1.5.7',
      cells: [
        { astera: 'develop', plugins: '' },
        { astera: 'v1.5.7', plugins: 'a,b' }
      ]
    })
    expect(compatCells([{ dir: 'a', min: '1.5.7' }, { dir: 'b', min: '1.6.0' }, { dir: 'c', min: '1.10.0' }])).toEqual({
      min: '1.10.0',
      cells: [
        { astera: 'develop', plugins: '' },
        { astera: 'v1.5.7', plugins: 'a' },
        { astera: 'v1.6.0', plugins: 'a,b' },
        { astera: 'v1.10.0', plugins: 'a,b,c' }
      ]
    })
  })

  it('names one plugin when asked for one', () => {
    expect(compatCells([{ dir: 'a', min: '1.5.7' }, { dir: 'b', min: '1.6.0' }], 'b')).toEqual({
      min: '1.6.0',
      cells: [
        { astera: 'develop', plugins: '' },
        { astera: 'v1.6.0', plugins: 'b' }
      ]
    })
    expect(() => compatCells([{ dir: 'a', min: '1.5.7' }], 'zzz')).toThrow(/no official plugin zzz/)
  })
})

describe('summaryLines', () => {
  it('writes one summary line per plugin, failed ones first', () => {
    expect(
      summaryLines([
        { dir: 'a', ok: true },
        { dir: 'b', ok: false, why: 'stopped: x' },
        { dir: 'c', ok: true }
      ])
    ).toEqual(['- FAIL b: stopped: x', '- ok a', '- ok c'])
  })
})
