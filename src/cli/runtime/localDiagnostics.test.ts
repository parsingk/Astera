import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { localDiagnostics, projectRootsOf } from './localDiagnostics'
import { unzip } from '../../core/diagnostics/__fixtures__/unzip'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-localdiag-'))
  await fs.mkdir(path.join(dir, 'host'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const STATUS = {
  host: 'running',
  hostVersion: '1.5.12',
  install: { kind: 'host-package', version: '1.6.0', node: '24.3.0', arch: 'x64' },
  checks: [{ id: 'terminal', status: 'ok', message: 'the terminal module (node-pty) loads' }],
  clients: [{ clientId: 'a' }, { clientId: 'b' }]
}

describe('localDiagnostics: the file made with no Host to make it (design §5.8)', () => {
  it('says so, with what `runtime status` says, and holds the logs', async () => {
    await fs.writeFile(path.join(dir, 'host', 'host.log'), '2026-12-26T05:00:00.000Z leaving\n')
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: true, listen: '127.0.0.1', port: 5000 }))
    const s = localDiagnostics({ profileDir: dir, env: {}, platform: process.platform, why: 'no Host is running', status: async () => STATUS, tryAddress: async () => true })
    const files = unzip(Buffer.from((await s.diagnose({ allLogs: false })).base64, 'base64'))
    const report = files.get('report.txt')?.toString() ?? ''
    for (const x of ['the command line: no Host is running', '1.5.12 running, 1.6.0 installed (host-package)', '[ok] terminal', '2 paired', 'Running:     not known']) expect(report, x).toContain(x)
    expect(files.get('logs/host.log')?.toString()).toContain('leaving')
  })
  it('a status that cannot be had costs its parts alone', async () => {
    const s = localDiagnostics({ profileDir: dir, env: {}, platform: process.platform, why: 'x', status: () => Promise.reject(new Error('EIO')), tryAddress: async () => true })
    const report = unzip(Buffer.from((await s.diagnose({ allLogs: false })).base64, 'base64')).get('report.txt')?.toString() ?? ''
    expect(report).toContain('could not be read (EIO)')
    expect(report).toContain(`Node ${process.versions.node}`)
  })
})

describe('projectRootsOf', () => {
  it("reads the projects' folders from the state file, and none from a file that is not one", async () => {
    expect(await projectRootsOf(dir)).toEqual([])
    await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify({ projects: [{ id: 'p1', path: '/w/a' }, { id: 'p2' }, null] }))
    expect(await projectRootsOf(dir)).toEqual(['/w/a'])
    await fs.writeFile(path.join(dir, 'orchestration.json'), '{')
    expect(await projectRootsOf(dir)).toEqual([])
  })
})
