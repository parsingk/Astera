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
    await target.save({ typescript: { enabled: true, path: '/opt/tsc' }, python: { enabled: true, venvProjects: ['ignored'] } }, { project: 'p1', allow: false })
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
    expect(installFailureKey('PLUGIN_NPM_FETCH_FAILED', 'python')).toBe('lsp.server.offline')
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'typescript')).toBe('lsp.server.offline')
    // Real check: TypeScript 5 has no path field to point to
    expect(installFailureKey('PLUGIN_NPM_FAILED', 'typescript5')).toBe('lsp.server.offline.noPath')
    expect(installFailureKey('LSP_INTEGRITY', 'python')).toBeNull()
    expect(installFailureKey(undefined, 'python')).toBeNull()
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
    await target.save({ typescript: { enabled: true }, python: { enabled: true, venvProjects: ['C:\\p'] } }, { project: 'C:\\p', allow: false })
    expect(saved).toEqual({ typescript: { enabled: true }, python: { enabled: true, venvProjects: [] } })
    await target.restart('python', { server: 'python', root: 'C:\\p', status: 'failed' })
    expect(api.lsp.restart).toHaveBeenCalledWith('python', 'C:\\p')
    expect(await target.log('python', { server: 'python', root: 'C:\\p', status: 'running' })).toEqual(['x'])
  })
})
