import { sizeText } from '../remote/outputs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDiagnostics } from './build'
import { parseDiagnostics } from './types'
import { foreignLine } from '../log/foreign'
import type { ReportFacts } from './report'
import { unzip } from './__fixtures__/unzip'

let dir: string
const AT = '2026-12-26T05:03:21.000Z '
const put = async (rel: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), text)
}
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-diag-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const FACTS: ReportFacts = {
  madeBy: { by: 'host' },
  astera: { running: '1.6.0', installed: '1.6.0', kind: 'host-package' },
  machine: { platform: 'linux', release: '6.8.0-51', arch: 'x64', node: '24.3.0', cpu: 'AMD EPYC', cores: 8, memory: { total: 16e9, available: 4e9 }, disk: { free: 1e11, total: 2.5e11 } },
  host: { startedAt: '2026-12-23T05:00:00.000Z' },
  checks: [
    { id: 'terminal', status: 'ok', message: 'the terminal module (node-pty) loads' },
    { id: 'accounts', status: 'warn', message: 'other users can read the sign-in folder of a1', fix: 'chmod 700 /home/leejh/.claude', code: 'accounts.open' },
    { id: 'network', status: 'fail', message: 'api.openai.com could not be reached' }
  ],
  tools: [
    { name: 'Git', version: '2.43.0' },
    { name: 'Chromium', version: null }
  ],
  settings: { permissionMode: 'ask', jobContinuity: true },
  remote: { enabled: true, port: 47831, beyond: true, paired: 2 },
  limits: { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 },
  counts: { jobs: 1, sessions: 2, runs: 0, terminals: 1 },
  plugins: [{ id: 'notes', version: '1.0.0', state: 'running' }]
}
const build = (o: Partial<Parameters<typeof buildDiagnostics>[0]> = {}) =>
  buildDiagnostics({
    profileDir: dir,
    at: new Date(2026, 11, 26, 14, 3),
    facts: async () => FACTS,
    secrets: async () => ({ values: ['Tr0ub4dor-and-3'], unchecked: [] }),
    scrub: { home: '/home/leejh', user: 'leejh', computers: ['build-box'], accounts: [], windows: false },
    allLogs: false,
    ...o
  })
const opened = (a: Awaited<ReturnType<typeof build>>): Map<string, string> => new Map([...unzip(Buffer.from(a.base64, 'base64'))].map(([k, v]) => [k, v.toString('utf8')]))

describe('buildDiagnostics (remote logs and diagnosis design §5.5)', () => {
  it("holds the report, Astera's own logs in both parts, and what was left out", async () => {
    await put('host/host.log.1', `${AT}first\n`)
    await put('host/host.log', `${AT}second\n${AT}half`)
    await put('slack.log', `${AT}[host] slack socket connected\n`)
    await put('plugins/logs/notes.log', `${AT}plugin words\n`)
    await put('language-servers/logs/typescript-0a1b2c3d.log', `${AT}server words\n`)
    await put('orch/review-logs/t1-d1.log', 'a conversation')
    await put('host/host.key', 'k'.repeat(64))
    await put('accounts.json', '[]')
    const a = await build()
    const files = opened(a)
    expect([...files.keys()]).toEqual(['left-out.txt', 'logs/host.log', 'logs/slack.log', 'report.txt'])
    expect(files.get('logs/host.log')).toBe(`${AT}first\n${AT}second\n${AT}half\n`)
    expect(files.get('left-out.txt')).toMatch(/plugin:notes/)
    expect(files.get('left-out.txt')).toMatch(/lsp:typescript-0a1b2c3d/)
    expect(files.get('left-out.txt')).toMatch(/1 review transcript, 14 B/)
    expect(JSON.stringify([...files])).not.toMatch(/plugin words|server words|a conversation|kkkk/)
    expect(a.name).toBe('astera-diagnostics-20261226-1403.zip')
    const bytes = Buffer.from(a.base64, 'base64')
    expect(a.size).toBe(bytes.length)
    expect(a.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(parseDiagnostics(JSON.parse(JSON.stringify(a)))).toEqual(a)
  })
  // Mobile M1 design §5: the port is open for phones too, so "off" would be wrong to whoever reads the report
  it('says who the port is open for', async () => {
    const said = async (remote: Extract<ReportFacts['remote'], { enabled: boolean }>): Promise<string> =>
      (opened(await build({ facts: async () => ({ ...FACTS, remote }) })).get('report.txt') ?? '').split('\n').find((l) => l.startsWith('Remote')) ?? ''
    const at = { port: 47831, beyond: true, paired: 2 }
    expect(await said({ enabled: true, ...at })).toMatch(/on, port 47831, listens beyond this computer, 2 paired$/)
    expect(await said({ enabled: true, phones: true, ...at })).toMatch(/on, port 47831, listens beyond this computer, 2 paired; phones too$/)
    expect(await said({ enabled: false, phones: true, ...at })).toMatch(/off for computers, on for phones: port 47831, listens beyond this computer$/)
    expect(await said({ enabled: false, ...at })).toMatch(/off$/)
  })
  it('with every log asked for, the others are in it, and still no transcript', async () => {
    await put('host/host.log', `${AT}${foreignLine('gateway: echo', 'const x = 1')}\n`)
    await put('plugins/logs/@lee+notes.log', `${AT}plugin words\n`)
    await put('language-servers/logs/typescript-0a1b2c3d.log', `${AT}server words\n`)
    await put('orch/review-logs/t1-d1.log', 'a conversation')
    const files = opened(await build({ allLogs: true }))
    expect([...files.keys()]).toEqual(['left-out.txt', 'logs/host.log', 'logs/lsp-typescript-0a1b2c3d.log', 'logs/plugin-@lee+notes.log', 'report.txt'])
    expect(files.get('logs/host.log')).toContain('const x = 1')
    expect(JSON.stringify([...files])).not.toContain('a conversation')
  })
  it('leaves out what other programs wrote in the Host log, and says so', async () => {
    await put('host/host.log', `${AT}${foreignLine('gateway: echo', 'const x = 1')}\n${AT}leaving\n`)
    const files = opened(await build())
    expect(files.get('logs/host.log')).toBe(`${AT}gateway: echo wrote: [left out: 11 characters another program wrote]\n${AT}leaving\n`)
    expect(files.get('left-out.txt')).toContain('what other programs wrote')
  })
  it('no secret, key, name or address is anywhere in it', async () => {
    const key = ['-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 20 }, () => 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj'), '-----END PRIVATE KEY-----']
    await put('host/host.log', [`${AT}sent Tr0ub4dor-and-3`, `${AT}Bearer abc.def-ghi`, ...key, `${AT}leejh on build-box at 10.1.2.3 wrote lee@example.com in /home/leejh/work/promo`, ''].join('\n'))
    const all = JSON.stringify([...opened(await build())])
    for (const gone of ['Tr0ub4dor', 'abc.def', 'MIIE', 'leejh', 'build-box', '10.1.2.3', 'lee@']) expect(all, gone).not.toContain(gone)
    expect(all).toContain('~/work/promo')
    expect(all).toContain('chmod 700 ~/.claude')
  })
  it('over its size it gives less of each log, from the end, and says what was cut', async () => {
    const noise = Array.from({ length: 3_000 }, (_, i) => `${AT}${i} ${randomBytes(60).toString('hex')}\n`).join('')
    await put('host/host.log', noise)
    await put('rolling.log', noise)
    const a = await build({ maxZip: 100_000 })
    expect(a.size).toBeLessThanOrEqual(100_000)
    const files = opened(a)
    const log = files.get('logs/host.log') as string
    expect(log.length).toBeGreaterThan(1_000)
    expect(log.startsWith(AT)).toBe(true)
    expect(log).toContain(' 2999 '.trimEnd())
    expect(files.get('left-out.txt')).toMatch(/host: only its last/)
    expect(a.leftOut.some((l) => l.startsWith('host: only its last'))).toBe(true)
  })
  // Final review, minor 7: characters are not bytes
  it('says the size of what it kept in bytes', async () => {
    await put('host/host.log', `${AT}${'가'.repeat(100)}\n`.repeat(400))
    const a = await build({ maxLog: 60_000 })
    const kept = Buffer.byteLength(opened(a).get('logs/host.log') as string)
    expect(a.leftOut.find((l) => l.startsWith('host: only its last'))).toContain(`only its last ${sizeText(kept)} of`)
  })
  it('gives no more than a log\'s share at first', async () => {
    await put('host/host.log', `${AT}a line that repeats itself\n`.repeat(4_000))
    const files = opened(await build({ maxLog: 10_000 }))
    expect((files.get('logs/host.log') as string).length).toBeLessThanOrEqual(10_100)
    expect(files.get('left-out.txt')).toMatch(/host: only its last/)
  })
  it('a part of the report that cannot be read says so, a store too, and the rest is made', async () => {
    await put('host/host.log', `${AT}x\n`)
    const files = opened(await build({ facts: async () => ({ ...FACTS, plugins: { error: 'EACCES: denied' }, host: null, madeBy: { by: 'cli', why: 'the Host did not answer in 40 s' } }), secrets: async () => ({ values: [], unchecked: ['plugins/notes'] }) }))
    expect(files.get('report.txt')).toContain('could not be read (EACCES: denied)')
    expect(files.get('report.txt')).toContain('the Host did not answer in 40 s')
    expect(files.get('left-out.txt')).toContain('plugins/notes')
    const none = opened(await build({ facts: () => Promise.reject(new Error('boom')), secrets: () => Promise.reject(new Error('locked')) }))
    expect(none.get('report.txt')).toContain('boom')
    expect(none.get('left-out.txt')).toContain('locked')
    expect(none.get('logs/host.log')).toBe(`${AT}x\n`)
  })
  it('the report says what a helper asks first', async () => {
    const report = opened(await build()).get('report.txt') as string
    for (const line of ['1.6.0', 'linux', '24.3.0', '8 cores', '[ok] terminal', '[warn] accounts', '[fail] network: api.openai.com could not be reached', 'Git 2.43.0', 'Chromium: not found', 'port 47831', '2 paired', 'notes 1.0.0 running'])
      expect(report, line).toContain(line)
  })
})
