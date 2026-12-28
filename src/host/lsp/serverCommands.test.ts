// Server language servers (design §5.2): a paired computer opens server files to the Host's language servers, waits for
// their problems, and reads and changes this server's language-server settings, by project and relative path
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serverLspCommand } from './serverCommands'
import { emptyState, type OrchState } from '../../core/orchestration/state'
import type { LspServerStatus } from '../../core/lsp/model'
import type { StoredFile } from './problemStore'

const NOW = '2026-12-23T00:00:00.000Z'
let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await fs.rm(d, { recursive: true, force: true })
  dirs = []
})

type Principal = { clientId: string; name: string; permission: 'full-control' | 'read-only'; kind?: 'person' | 'agent' | 'unsaid' }
const person: Principal = { clientId: 'client-1', name: 'laptop', permission: 'full-control', kind: 'person' }

async function rig(o: { stored?: StoredFile[]; servers?: LspServerStatus[]; appAttached?: boolean; projects?: OrchState['projects'] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvlsp-'))
  dirs.push(dir)
  const settingsFile = path.join(dir, 'app-settings.json')
  const state: OrchState = {
    ...emptyState(),
    projects: o.projects ?? [
      { id: 'p1', path: '/srv/web', name: 'web', addedAt: NOW },
      { id: 'p2', path: '/srv/api', name: 'api', addedAt: NOW }
    ]
  }
  const openSets = {
    controller: vi.fn(async () => {}),
    touch: vi.fn(),
    rootsOf: vi.fn(() => ['/srv/web']),
    reinterpret: vi.fn(async () => {})
  }
  const store = {
    wait: vi.fn(async () => ({ cursor: 7, files: o.stored ?? [], servers: o.servers ?? [] }))
  }
  const installer = { list: vi.fn(async () => []), install: vi.fn(async () => {}), remove: vi.fn(async () => {}) }
  const manager = {
    status: vi.fn(() => o.servers ?? []),
    refresh: vi.fn(),
    restart: vi.fn(),
    withServerStopped: vi.fn(async (_id: string, fn: () => Promise<void>) => fn()),
    logFile: vi.fn(() => path.join(dir, 'missing.log'))
  }
  const run = (cmd: string, args: Record<string, unknown> = {}, principal: Principal = person, agent = false) =>
    serverLspCommand({
      cmd,
      args,
      caller: { principal, agent },
      state,
      openSets,
      store,
      installer,
      manager,
      settingsFile,
      appAttached: () => o.appAttached === true,
      interpreterFor: async () => '/usr/bin/python3',
      venvFound: async (root) => `${root}/.venv/bin/python`
    })
  return { run, openSets, store, installer, manager, settingsFile }
}
const body = (r: { body: unknown }) => r.body as Record<string, unknown> & { code?: string }

describe('serverLspCommand', () => {
  it("opens a person's server files by project and relative path", async () => {
    const r = await rig()
    const a = await r.run('lsp-open', { files: [{ project: 'p1', path: 'src/a.ts' }] })
    expect([a.status, body(a)]).toEqual([200, { accepted: 1, refused: [] }])
    expect(r.openSets.controller).toHaveBeenCalledWith('client-1', [{ path: '/srv/web/src/a.ts', root: '/srv/web' }])
  })

  it('refuses a path outside, a .git path and a credential file, and opens the rest', async () => {
    const r = await rig()
    const a = await r.run('lsp-open', {
      files: [
        { project: 'web', path: '../x.ts' },
        { project: 'web', path: '.git/hooks/a.py' },
        { project: 'web', path: '.env.local' },
        { project: 'nope', path: 'a.ts' },
        { project: 'api', path: 'main.py' }
      ]
    })
    expect(a.status).toBe(200)
    expect(body(a).accepted).toBe(1)
    expect((body(a).refused as Array<{ code: string }>).map((x) => x.code)).toEqual(['PATH_REFUSED', 'PATH_REFUSED', 'CREDENTIAL_FILE', 'ROOT_NOT_FOUND'])
    expect(r.openSets.controller).toHaveBeenCalledWith('client-1', [{ path: '/srv/api/main.py', root: '/srv/api' }])
  })

  it('refuses a file whose real path leads out of the project or into .git, as files-read does, and keeps one not there yet (final review M6)', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvlsp-real-'))
    dirs.push(base)
    const proj = path.join(base, 'proj')
    await fs.mkdir(path.join(proj, 'src'), { recursive: true })
    await fs.mkdir(path.join(proj, '.git'))
    await fs.mkdir(path.join(base, 'elsewhere'))
    await fs.writeFile(path.join(base, 'elsewhere', 'secret.ts'), 'export const k = 1')
    await fs.writeFile(path.join(proj, '.git', 'config.ts'), '')
    await fs.writeFile(path.join(proj, 'src', 'a.ts'), 'x')
    // Folder links: made without a privilege on Windows too
    await fs.symlink(path.join(base, 'elsewhere'), path.join(proj, 'src', 'out'), 'junction')
    await fs.symlink(path.join(proj, '.git'), path.join(proj, 'src', 'g'), 'junction')
    const r = await rig({ projects: [{ id: 'p1', path: proj, name: 'proj', addedAt: NOW }] })
    const a = await r.run('lsp-open', {
      files: [
        { project: 'p1', path: 'src/out/secret.ts' },
        { project: 'p1', path: 'src/g/config.ts' },
        { project: 'p1', path: 'src/a.ts' },
        { project: 'p1', path: 'src/later.ts' }
      ]
    })
    expect((body(a).refused as Array<{ code: string }>).map((x) => x.code)).toEqual(['OUTSIDE_ROOT', 'PATH_REFUSED'])
    const opened = (r.openSets.controller.mock.calls[0] as unknown as [string, Array<{ path: string; root: string }>])[1]
    expect(opened.map((f) => [path.relative(proj, f.path).split(path.sep).join('/'), f.root])).toEqual([
      ['src/a.ts', proj],
      ['src/later.ts', proj]
    ])
  })

  it('refuses more than 500 files whole', async () => {
    const r = await rig()
    const files = Array.from({ length: 501 }, (_, i) => ({ project: 'p1', path: `f${i}.ts` }))
    const a = await r.run('lsp-open', { files })
    expect([a.status, body(a).code]).toEqual([400, 'TOO_MANY_FILES'])
    expect(r.openSets.controller).not.toHaveBeenCalled()
  })

  it('answers the problems of the projects the controller has files open in, mapped back to relative paths', async () => {
    const problem = { line: 1, column: 1, endLine: 1, endColumn: 2, severity: 'error' as const, message: 'x' }
    const r = await rig({
      stored: [{ root: '/srv/web', path: '/srv/web/src/a.ts', server: 'typescript', producedAt: NOW, problems: [problem], stale: 'changed' }],
      servers: [{ server: 'typescript', root: '/srv/web', status: 'running' }]
    })
    const a = await r.run('lsp-problems', { cursor: 3, wait: 99_000 })
    expect(r.openSets.touch).toHaveBeenCalledWith('client-1')
    expect(r.store.wait).toHaveBeenCalledWith(expect.objectContaining({ cursor: 3, roots: ['/srv/web'], wait: 25_000 }))
    expect(body(a)).toEqual({
      cursor: 7,
      files: [{ project: 'p1', path: 'src/a.ts', server: 'typescript', producedAt: NOW, problems: [problem], stale: 'changed' }],
      servers: [{ server: 'typescript', root: '/srv/web', status: 'running', project: 'p1' }]
    })
  })

  it("maps problems back with the project's path as registered, not its real path", async () => {
    const r = await rig({
      projects: [{ id: 'p9', path: '/tmp/x/link', name: 'link', addedAt: NOW }],
      stored: [
        { root: '/tmp/x/link', path: '/tmp/x/link/src/a.ts', server: 'python', producedAt: NOW, problems: [] },
        // a file under the real path is no registered project's: left out
        { root: '/tmp/x/real', path: '/tmp/x/real/src/a.ts', server: 'python', producedAt: NOW, problems: [] }
      ]
    })
    const a = await r.run('lsp-problems', {})
    expect((body(a).files as Array<{ project: string; path: string }>).map((f) => [f.project, f.path])).toEqual([['p9', 'src/a.ts']])
  })

  it('refuses every lsp command to a controller that is not a person', async () => {
    const r = await rig()
    for (const cmd of ['lsp-open', 'lsp-problems', 'lsp-status', 'lsp-log', 'lsp-settings', 'lsp-install', 'lsp-settings-set']) {
      const a = await r.run(cmd, { server: 'python', project: 'p1', files: [] }, { ...person, kind: 'agent' }, true)
      expect([cmd, a.status, body(a).code]).toEqual([cmd, 403, 'RUNTIME_PERMISSION_DENIED'])
    }
    expect(r.openSets.controller).not.toHaveBeenCalled()
  })

  it('refuses install, remove, restart and settings-set on a read-only pairing', async () => {
    const r = await rig()
    const ro = { ...person, permission: 'read-only' as const }
    for (const cmd of ['lsp-install', 'lsp-remove', 'lsp-restart', 'lsp-settings-set']) {
      const a = await r.run(cmd, { server: 'python', project: 'p1', python: { enabled: false } }, ro)
      expect([cmd, a.status, body(a).code]).toEqual([cmd, 403, 'RUNTIME_PERMISSION_DENIED'])
    }
    expect(r.installer.install).not.toHaveBeenCalled()
    expect(r.manager.restart).not.toHaveBeenCalled()
    expect((await r.run('lsp-status', {}, ro)).status).toBe(200)
  })

  it('installs, restarts and reads a log by project', async () => {
    const r = await rig()
    expect((await r.run('lsp-install', { server: 'python' })).status).toBe(200)
    expect(r.installer.install).toHaveBeenCalledWith('python')
    expect((await r.run('lsp-restart', { server: 'python', project: 'web' })).status).toBe(200)
    expect(r.manager.restart).toHaveBeenCalledWith('python', '/srv/web')
    const log = await r.run('lsp-log', { server: 'python', project: 'p1' })
    expect([log.status, body(log)]).toEqual([200, { lines: [] }])
    expect(r.manager.logFile).toHaveBeenCalledWith('python', '/srv/web')
    const missing = await r.run('lsp-restart', { server: 'python', project: 'nope' })
    expect([missing.status, body(missing).code]).toEqual([404, 'ROOT_NOT_FOUND'])
  })

  it('answers the status with each server’s project', async () => {
    const r = await rig({ servers: [{ server: 'python', root: '/srv/api', status: 'running' }, { server: 'python', root: '/elsewhere', status: 'stopped' }] })
    expect(body(await r.run('lsp-status'))).toEqual({
      installed: [],
      servers: [
        { server: 'python', root: '/srv/api', status: 'running', project: 'p2' },
        { server: 'python', root: '/elsewhere', status: 'stopped' }
      ]
    })
  })

  it('refuses settings-set while an app is attached', async () => {
    const r = await rig({ appAttached: true })
    await fs.writeFile(r.settingsFile, '{"languageServers":{"python":{"enabled":true}}}')
    const a = await r.run('lsp-settings-set', { python: { enabled: false } })
    expect([a.status, body(a).code]).toEqual([409, 'APP_ATTACHED'])
    expect(await fs.readFile(r.settingsFile, 'utf8')).toBe('{"languageServers":{"python":{"enabled":true}}}')
    expect(body(await r.run('lsp-settings')).appAttached).toBe(true)
  })

  it('refuses a path a language server cannot run', async () => {
    const r = await rig()
    const a = await r.run('lsp-settings-set', { typescript: { enabled: true, path: 'relative/tsc' } })
    expect([a.status, body(a).code]).toEqual([400, 'PATH_INVALID'])
    const b = await r.run('lsp-settings-set', { python: { enabled: true, interpreter: '/x/run.bat' } })
    expect([b.status, body(b).code]).toEqual([400, 'PATH_INVALID'])
    expect(r.manager.refresh).not.toHaveBeenCalled()
  })

  it("stores a venv allowance as the project's folder on the server", async () => {
    const r = await rig()
    const before = body(await r.run('lsp-settings', { project: 'p1' }))
    expect(before).toEqual({
      settings: { typescript: { enabled: true }, python: { enabled: true } },
      appAttached: false,
      project: { id: 'p1', interpreter: '/usr/bin/python3', venv: '/srv/web/.venv/bin/python', venvAllowed: false }
    })
    const a = await r.run('lsp-settings-set', { python: { enabled: true, interpreter: '/usr/bin/python3' }, venv: { project: 'web', allow: true } })
    expect([a.status, body(a)]).toEqual([200, { saved: true }])
    expect(r.manager.refresh).toHaveBeenCalledTimes(1)
    // Real check: pyright kept the interpreter it was opened with until the computer's sets were asked again, first
    expect(r.openSets.reinterpret).toHaveBeenCalledTimes(1)
    expect(r.openSets.reinterpret.mock.invocationCallOrder[0]).toBeLessThan(r.manager.refresh.mock.invocationCallOrder[0])
    const saved = JSON.parse(await fs.readFile(r.settingsFile, 'utf8')) as { languageServers: { python: { venvProjects: string[]; interpreter: string }; typescript: { enabled: boolean } } }
    expect(saved.languageServers.python.venvProjects).toEqual(['/srv/web'])
    expect(saved.languageServers.python.interpreter).toBe('/usr/bin/python3')
    expect(saved.languageServers.typescript.enabled).toBe(true)
    const after = body(await r.run('lsp-settings', { project: 'p1' }))
    expect((after.project as { venvAllowed: boolean }).venvAllowed).toBe(true)
    expect((after.settings as { python: Record<string, unknown> }).python).toEqual({ enabled: true, interpreter: '/usr/bin/python3' })
    await r.run('lsp-settings-set', { venv: { project: 'p1', allow: false } })
    const off = JSON.parse(await fs.readFile(r.settingsFile, 'utf8')) as { languageServers: { python: { venvProjects: string[]; interpreter: string } } }
    expect(off.languageServers.python).toEqual({ enabled: true, interpreter: '/usr/bin/python3', venvProjects: [] })
  })
})
