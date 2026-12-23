// The Host's store of server runs' test results (server runs design §5.9): real folders, a real report reader.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RunConfig, RunStatus } from '../../core/run/config'
import type { TestRunResult } from '../../core/tests/model'
import { execFileSync } from 'node:child_process'
import { createServerTests, serverReportFs, type ServerTests } from './serverTests'

let dir: string
let root: string
let configsFile: string
let tests: ServerTests

const junit = (cases: Array<{ name: string; fail?: boolean }>): string =>
  `<?xml version="1.0"?><testsuites><testsuite name="src/a.test.ts">${cases
    .map((c) => `<testcase classname="src/a.test.ts" name="${c.name}">${c.fail ? '<failure message="boom">boom</failure>' : ''}</testcase>`)
    .join('')}</testsuite></testsuites>`

const testCfg: RunConfig = { id: 'user:t', name: 'test', type: 'shell', command: 'vitest run', testReport: { format: 'junit-xml', path: 'out/junit.xml' } }

async function store(list: RunConfig[]): Promise<void> {
  await fs.writeFile(configsFile, JSON.stringify({ [root]: list }), 'utf8')
}
async function report(text: string, rel = 'out/junit.xml'): Promise<void> {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true })
  await fs.writeFile(path.join(root, rel), text, 'utf8')
}
const exited = (o: Partial<RunStatus> = {}): RunStatus => ({
  runId: 'r1',
  projectPath: root,
  projectName: 'proj',
  configId: 'user:t',
  configName: 'test',
  command: 'vitest run',
  seq: 1,
  status: 'exited',
  exitCode: 1,
  startedAt: Date.now() - 60_000,
  exitedAt: Date.now(),
  ...o
})

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvtests-'))
  root = path.join(dir, 'proj')
  await fs.mkdir(root, { recursive: true })
  configsFile = path.join(dir, 'run-configs.json')
  tests = createServerTests({ dir: path.join(dir, 'server-test-results'), configsFile })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('createServerTests', () => {
  it('keeps a failed result of a server run of a configuration that names a report, and moves seqOf', async () => {
    await store([testCfg])
    await report(junit([{ name: 'adds' }, { name: 'breaks', fail: true }]))
    const before = tests.seqOf(root)
    expect(await tests.recordExit(exited(), root)).toBe(true)
    const [r] = await tests.list(root)
    expect(r).toMatchObject({ configId: 'user:t', configName: 'test', outcome: 'failed', cwd: root, counts: { passed: 1, failed: 1 } })
    expect(tests.seqOf(root)).not.toBe(before)
    await expect(fs.readdir(path.join(dir, 'server-test-results'))).resolves.toEqual(['user_t.json'])
  })

  it('keeps nothing for a configuration whose report was removed while it ran, nor for one deleted', async () => {
    await report(junit([{ name: 'breaks', fail: true }]))
    await store([{ ...testCfg, testReport: undefined }])
    expect(await tests.recordExit(exited(), root)).toBe(false)
    await store([])
    expect(await tests.recordExit(exited(), root)).toBe(false)
    expect(await tests.list(root)).toEqual([])
  })

  it('keeps a stopped run as stopped, never as passed', async () => {
    await store([testCfg])
    await report(junit([{ name: 'adds' }]))
    expect(await tests.recordExit(exited({ stopped: true, exitCode: 143 }), root)).toBe(true)
    expect((await tests.list(root))[0]).toMatchObject({ outcome: 'stopped', cases: [] })
  })

  it.skipIf(process.platform === 'win32')('reads no report through a link that leads out of the project', async () => {
    await store([testCfg])
    await fs.mkdir(path.join(dir, 'outside'))
    await fs.writeFile(path.join(dir, 'outside', 'junit.xml'), junit([{ name: 'secret', fail: true }]), 'utf8')
    await fs.mkdir(path.join(root, 'out'))
    await fs.symlink(path.join(dir, 'outside', 'junit.xml'), path.join(root, 'out', 'junit.xml'))
    await tests.recordExit(exited(), root)
    const [r] = await tests.list(root)
    expect(r).toMatchObject({ outcome: 'unknown', reason: 'unreadable', cases: [] })
  })

  it.skipIf(process.platform === 'win32')('reads no file of a report folder through a link that leads out of the project', async () => {
    await store([{ ...testCfg, testReport: { format: 'junit-xml', path: 'out' } }])
    await report(junit([{ name: 'adds' }]), 'out/a.xml')
    await fs.mkdir(path.join(dir, 'outside'))
    await fs.writeFile(path.join(dir, 'outside', 'b.xml'), junit([{ name: 'secret', fail: true }]), 'utf8')
    await fs.symlink(path.join(dir, 'outside', 'b.xml'), path.join(root, 'out', 'b.xml'))
    await tests.recordExit(exited(), root)
    const [r] = await tests.list(root)
    expect(r.cases.map((c) => c.name)).not.toContain('secret')
  })

  // Final review (server tests), Minor 7: the report was read by its path after the check, so whatever was put there since
  // (a link swapped in, a pipe) was opened. It is opened only as the regular file the check saw, as files-read opens one.
  it('opens a report only as a regular file, anything else reads unreadable', async () => {
    await fs.mkdir(path.join(root, 'out', 'junit.xml'), { recursive: true })
    await expect(serverReportFs(root).readFile(path.join(root, 'out', 'junit.xml'))).rejects.toMatchObject({ code: 'EACCES' })
    await report(junit([{ name: 'adds' }]), 'out/a.xml')
    await expect(serverReportFs(root).readFile(path.join(root, 'out', 'a.xml'))).resolves.toContain('adds')
  })

  it.skipIf(process.platform === 'win32')('opens no pipe put where the report goes, so a read never waits on it', async () => {
    await fs.mkdir(path.join(root, 'out'))
    execFileSync('mkfifo', [path.join(root, 'out', 'junit.xml')])
    await expect(serverReportFs(root).readFile(path.join(root, 'out', 'junit.xml'))).rejects.toMatchObject({ code: 'EACCES' })
  }, 5000)

  it('says missing for a report the run did not write', async () => {
    await store([testCfg])
    await tests.recordExit(exited(), root)
    expect((await tests.list(root))[0]).toMatchObject({ outcome: 'unknown', reason: 'missing' })
  })

  it('merges a failures-only rerun into the result it reran, then forgets the mark', async () => {
    await store([testCfg])
    await report(junit([{ name: 'one', fail: true }, { name: 'two', fail: true }]))
    await tests.recordExit(exited({ runId: 'r1' }), root)
    const [base] = await tests.list(root)
    expect(base.counts.failed).toBe(2)
    tests.markRerun('r2', base)
    await report(junit([{ name: 'one' }]))
    await tests.recordExit(exited({ runId: 'r2', startedAt: Date.now() - 1000 }), root)
    const [merged] = await tests.list(root)
    expect(merged).toMatchObject({ scope: 'failures', counts: { passed: 1, failed: 1 } })
    // The mark went with that run's end: a later whole run replaces the result
    await report(junit([{ name: 'one' }]))
    await tests.recordExit(exited({ runId: 'r2', startedAt: Date.now() - 500 }), root)
    const [whole] = await tests.list(root)
    expect(whole.scope).toBeUndefined()
    expect(whole.counts).toMatchObject({ passed: 1, failed: 0 })
  })

  it('forgetGone lets go of a configuration that no longer names a report, and moves seqOf', async () => {
    await store([testCfg])
    await report(junit([{ name: 'breaks', fail: true }]))
    await tests.recordExit(exited(), root)
    const before = tests.seqOf(root)
    await tests.forgetGone(root, [testCfg], [{ ...testCfg, testReport: undefined }])
    expect(tests.seqOf(root)).not.toBe(before)
    await expect(fs.readdir(path.join(dir, 'server-test-results'))).resolves.toEqual([])
  })

  it('forgetGone moves nothing when every configuration that named a report still does', async () => {
    const before = tests.seqOf(root)
    await tests.forgetGone(root, [testCfg], [{ ...testCfg, name: 'renamed' }])
    expect(tests.seqOf(root)).toBe(before)
  })

  it('lists only the stored configurations that name a report, by their names now', async () => {
    await store([testCfg])
    await report(junit([{ name: 'breaks', fail: true }]))
    await tests.recordExit(exited(), root)
    await store([{ ...testCfg, name: 'unit' }])
    const list: TestRunResult[] = await tests.list(root)
    expect(list.map((r) => r.configName)).toEqual(['unit'])
    await store([{ ...testCfg, testReport: undefined }])
    expect(await tests.list(root)).toEqual([])
  })
})
