import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDiagnosticsService } from './service'
import { lspLogFile } from '../lsp/session'
import { logWriterFor, releaseLogWriter } from '../../core/log/logWriter'
import type { ReportFacts } from '../../core/diagnostics/report'
import { unzip } from '../../core/diagnostics/__fixtures__/unzip'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-diagsvc-'))
  await fs.mkdir(path.join(dir, 'host'))
})
afterEach(async () => {
  await releaseLogWriter(path.join(dir, 'host', 'host.log'))
  await fs.rm(dir, { recursive: true, force: true })
})
const facts = (checks: ReportFacts['checks']): ReportFacts => {
  const e = { error: 'not here' }
  return { madeBy: { by: 'host' }, astera: e, machine: e, host: null, checks, tools: e, settings: e, remote: e, limits: null, counts: null, plugins: [] }
}
type Deps = Parameters<typeof createDiagnosticsService>[0]
const service = (over: Partial<Deps> = {}) => {
  const tried: string[] = []
  const s = createDiagnosticsService({
    profileDir: dir,
    now: () => new Date(2026, 11, 26, 14, 3),
    env: () => ({}),
    accounts: async () => [{ id: 'a1', label: '회사', provider: 'claude', configDir: path.join(dir, 'acc', 'lee-example-com') }],
    roots: async () => [path.join(dir, 'promo')],
    names: () => ({ home: '/home/leejh', user: 'leejh', computers: ['build-box'], windows: process.platform === 'win32' }),
    facts: async (network) => facts(network),
    tryAddress: async (h) => (tried.push(h), h !== 'api.anthropic.com'),
    ...over
  })
  return { s, tried }
}

describe('createDiagnosticsService (remote logs and diagnosis design §5.3, §5.5)', () => {
  it('lists the logs with a plugin by its id and a language server by its project', async () => {
    await fs.mkdir(path.join(dir, 'plugins', 'logs'), { recursive: true })
    await fs.writeFile(path.join(dir, 'plugins', 'logs', '@lee+notes.log'), 'x\n')
    const lsp = lspLogFile(dir, 'typescript', path.join(dir, 'promo'))
    await fs.mkdir(path.dirname(lsp), { recursive: true })
    await fs.writeFile(lsp, 'yy\n')
    await fs.writeFile(lsp.replace(/[0-9a-f]{8}\.log$/, '00000000.log'), 'z\n')
    const { s } = service()
    const l = await s.logs()
    expect(l.logs.map((x) => x.label)).toEqual(['@lee/notes', ...(path.basename(lsp) < 'typescript-00000000.log' ? ['typescript · promo', 'typescript'] : ['typescript', 'typescript · promo'])])
    expect(await s.logBytes()).toBe(7)
  })
  it('gives a page with what the writer still holds, its secrets out', async () => {
    await fs.writeFile(path.join(dir, 'mcp-http-token'), 'entrance-token-value\n')
    logWriterFor(path.join(dir, 'host', 'host.log')).write('2026-12-26T05:00:00.000Z asked with entrance-token-value\n')
    const { s } = service()
    expect(await s.log({ name: 'host' })).toMatchObject({ name: 'host', text: '2026-12-26T05:00:00.000Z asked with [redacted]\n', atStart: true, atEnd: true })
  })
  it('says which secrets could not be looked for', async () => {
    await fs.writeFile(path.join(dir, 'host', 'host.log'), 'x\n')
    await fs.writeFile(path.join(dir, 'slack.json'), '{')
    expect(await service().s.log({ name: 'host' })).toMatchObject({ unchecked: ['Slack'] })
  })
  it('a name off the list, and a log with no file, are null', async () => {
    const { s } = service()
    for (const name of ['host', '../accounts', 'orch']) expect(await s.log({ name })).toBeNull()
  })
  it('asks the internet for the accounts and the projects here, once for two that ask at once', async () => {
    await fs.mkdir(path.join(dir, 'promo', '.git'), { recursive: true })
    await fs.writeFile(path.join(dir, 'promo', '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:o/r.git\n')
    const { s, tried } = service()
    const [a, b] = await Promise.all([s.network(), s.network()])
    expect(a).toEqual({ checks: [{ id: 'network', status: 'fail', code: 'network.agent', params: { host: 'api.anthropic.com', agent: 'Claude' } }] })
    expect(b).toEqual(a)
    expect(tried).toEqual(['api.anthropic.com', 'github.com'])
  })
  it('an account that talks elsewhere asks for no address, and no sentence is sent', async () => {
    const { s, tried } = service({ env: () => ({ ANTHROPIC_BASE_URL: 'https://x' }) })
    expect(await s.network()).toEqual({ checks: [{ id: 'network', status: 'skipped' }] })
    expect(tried).toEqual([])
  })
  it('makes the file with the internet tried, and the names of this computer out', async () => {
    await fs.writeFile(path.join(dir, 'host', 'host.log'), '2026-12-26T05:00:00.000Z leejh at lee-example-com on build-box\n')
    const { s, tried } = service()
    const a = await s.diagnose({ allLogs: false })
    const files = unzip(Buffer.from(a.base64, 'base64'))
    expect(tried).toEqual(['api.anthropic.com'])
    expect(files.get('report.txt')?.toString()).toContain('api.anthropic.com could not be reached')
    expect(files.get('logs/host.log')?.toString()).toBe('2026-12-26T05:00:00.000Z <user> at <account 1> on <computer>\n')
    expect(a.name).toBe('astera-diagnostics-20261226-1403.zip')
  })
  // Final review I8: `stop-all asked by <name>` names the other computer, by its own name when nobody gave it another
  it('takes out the names of the computers paired with this one', async () => {
    await fs.mkdir(path.join(dir, 'remote'))
    await fs.writeFile(path.join(dir, 'remote', 'clients.json'), JSON.stringify({ clients: [{ clientId: 'c1', name: 'MINSU-PC' }, { clientId: 'c2' }, null] }))
    await fs.writeFile(path.join(dir, 'host', 'host.log'), '2026-12-26T05:00:00.000Z stop-all asked by minsu-pc: ended 1 run\n')
    const files = unzip(Buffer.from((await service().s.diagnose({ allLogs: false })).base64, 'base64'))
    expect(files.get('logs/host.log')?.toString()).toBe('2026-12-26T05:00:00.000Z stop-all asked by <computer>: ended 1 run\n')
  })
  it('a part that cannot be read costs that part: no accounts, no projects, still a file', async () => {
    const no = () => Promise.reject(new Error('EIO'))
    const { s } = service({ accounts: no, roots: no })
    expect(unzip(Buffer.from((await s.diagnose({ allLogs: true })).base64, 'base64')).has('report.txt')).toBe(true)
    expect(await s.network()).toEqual({ checks: [{ id: 'network', status: 'skipped' }] })
    expect((await s.logs()).logs).toEqual([])
  })
})
