// Server language servers (design §5.5): Settings › 언어 서버 manages this PC's servers through main and a paired server's
// through its lsp-* commands, by the same calls
import { describe, expect, it, vi } from 'vitest'
import { installFailureKey, localLspTarget, serverLspTarget } from './lspTarget'

const ok = (body: unknown) => ({ status: 200, body })

describe('serverLspTarget', () => {
  it('the server target speaks lsp-* with the project ids', async () => {
    const calls: Array<[string, string, Record<string, unknown>]> = []
    const answers: Record<string, unknown> = {
      'lsp-status': { installed: [], servers: [{ server: 'python', root: '/srv/web', status: 'running', project: 'p1' }] },
      'lsp-log': { lines: ['a', 'b'] },
      'lsp-settings': { settings: { typescript: { enabled: true }, python: { enabled: false, interpreter: '/usr/bin/python3' } }, appAttached: true, project: { id: 'p1', interpreter: null, venv: '/srv/web/.venv/bin/python', venvAllowed: true } }
    }
    const call = vi.fn(async (runtimeId: string, cmd: string, args: Record<string, unknown>) => {
      calls.push([runtimeId, cmd, args])
      return ok(answers[cmd] ?? {})
    })
    const target = serverLspTarget('rt1', call)
    const row = { server: 'python' as const, root: '/srv/web', status: 'running' as const, project: 'p1' }
    expect((await target.status()).servers[0].project).toBe('p1')
    await target.install('python')
    await target.remove('typescript')
    await target.restart('python', row)
    expect(await target.log('python', row)).toEqual(['a', 'b'])
    expect(await target.settings('p1')).toEqual({
      settings: { typescript: { enabled: true }, python: { enabled: false, interpreter: '/usr/bin/python3', venvProjects: [] } },
      venv: '/srv/web/.venv/bin/python',
      venvAllowed: true,
      appAttached: true
    })
    // What it wrote is what it answers; the server keeps its own venv list, so the one here stays as given
    const sent = { typescript: { enabled: true, path: '/opt/tsc' }, python: { enabled: true, venvProjects: ['ignored'] } }
    expect(await target.save(sent, { project: 'p1', allow: false })).toEqual(sent)
    expect(calls.map(([rt, cmd, args]) => [rt, cmd, args])).toEqual([
      ['rt1', 'lsp-status', {}],
      ['rt1', 'lsp-install', { server: 'python' }],
      ['rt1', 'lsp-remove', { server: 'typescript' }],
      ['rt1', 'lsp-restart', { server: 'python', project: 'p1' }],
      ['rt1', 'lsp-log', { server: 'python', project: 'p1' }],
      ['rt1', 'lsp-settings', { project: 'p1' }],
      ['rt1', 'lsp-settings-set', { typescript: { enabled: true, path: '/opt/tsc' }, python: { enabled: true }, venv: { project: 'p1', allow: false } }]
    ])
  })

  it('throws a refusal with its code and words', async () => {
    const target = serverLspTarget('rt1', async () => ({ status: 502, body: { code: 'PLUGIN_NPM_FETCH_FAILED', error: 'fetch failed' } }))
    await expect(target.install('python')).rejects.toMatchObject({ code: 'PLUGIN_NPM_FETCH_FAILED', message: 'fetch failed' })
  })

  it('an install that could not fetch says the server is offline and points to the path setting', () => {
    // Astera's own npm could not reach the registry; npm itself could not (the real check: a registry nothing answers)
    expect(installFailureKey('PLUGIN_NPM_BLOCKED', 'registry.npmjs.org could not be reached or refused it (fetch failed)', 'python')).toBe('lsp.server.offline')
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm could not fetch pyright@1.1.414: npm error code ECONNREFUSED', 'python')).toBe('lsp.server.offline')
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm error code ENOTFOUND\nnpm error network request failed', 'typescript')).toBe('lsp.server.offline')
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm error code EAI_AGAIN', 'typescript')).toBe('lsp.server.offline')
    // Real check: TypeScript 5 has no path field to point to
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm error code ETIMEDOUT', 'typescript5')).toBe('lsp.server.offline.noPath')
    // Not the internet: a full disk, a refused folder, Astera's npm that could not be set up say their reason (final
    // review M3), through lsp.installFailed
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm could not fetch pyright@1.1.414: npm error code ENOSPC', 'python')).toBeNull()
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'npm error code EACCES', 'python')).toBeNull()
    expect(installFailureKey('PLUGIN_NPM_FETCH_FAILED', 'Astera could not set up its own npm 11.21.0: EACCES: permission denied', 'python')).toBeNull()
    expect(installFailureKey('LSP_INTEGRITY', 'not the bytes pinned', 'python')).toBeNull()
    expect(installFailureKey(undefined, 'ECONNREFUSED', 'python')).toBeNull()
  })
})

describe('localLspTarget', () => {
  it('reads and keeps this PC’s venv choice in venvProjects', async () => {
    let saved: unknown = null
    const api = {
      lsp: {
        status: async () => ({ installed: [], servers: [] }),
        install: async () => {},
        remove: async () => {},
        restart: vi.fn(async () => {}),
        log: async () => ({ lines: ['x'] }),
        venvFor: async () => 'C:\\p\\.venv\\Scripts\\python.exe'
      },
      settings: {
        getLanguageServers: async () => ({ typescript: { enabled: true }, python: { enabled: true, venvProjects: ['C:\\p'] } }),
        setLanguageServers: async (s: unknown) => void (saved = s)
      }
    }
    const target = localLspTarget(() => api as never)
    expect(await target.settings('C:\\p')).toMatchObject({ venv: 'C:\\p\\.venv\\Scripts\\python.exe', venvAllowed: true, appAttached: false })
    const refused = await target.save({ typescript: { enabled: true }, python: { enabled: true, venvProjects: ['C:\\p'] } }, { project: 'C:\\p', allow: false })
    expect(saved).toEqual({ typescript: { enabled: true }, python: { enabled: true, venvProjects: [] } })
    // It answers what it wrote, so the next save starts from the venv list as changed (final review I1): a language
    // turned off after a venv was refused does not give it back, and one after it was allowed does not take it away
    expect(refused).toEqual(saved)
    await target.save({ ...refused, typescript: { enabled: false } })
    expect(saved).toEqual({ typescript: { enabled: false }, python: { enabled: true, venvProjects: [] } })
    const allowed = await target.save(refused, { project: 'C:\\p', allow: true })
    await target.save({ ...allowed, typescript: { enabled: false } })
    expect(saved).toEqual({ typescript: { enabled: false }, python: { enabled: true, venvProjects: ['C:\\p'] } })
    await target.restart('python', { server: 'python', root: 'C:\\p', status: 'failed' })
    expect(api.lsp.restart).toHaveBeenCalledWith('python', 'C:\\p')
    expect(await target.log('python', { server: 'python', root: 'C:\\p', status: 'running' })).toEqual(['x'])
  })
})
