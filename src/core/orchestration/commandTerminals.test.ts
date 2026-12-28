// The `terminals` commands on the command path (server terminal design 1.1): a shell on this machine for a person at a
// paired computer with full control, in a registered project, and nobody else's.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { SERVER_SHELL_COMMANDS, type ServerShellsPort } from '../remote/serverShells'
import { SESSION_INPUT_MAX } from '../remote/sessions'

const NOW = '2026-12-22T00:00:00.000Z'
let roots: string[] = []
afterEach(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true })
  roots = []
})

type Caller = Parameters<typeof handleCommand>[1]
const controller = (o: { kind?: 'person' | 'agent' | 'unsaid'; permission?: 'full-control' | 'read-only'; surface?: 'desktop' | 'cli' | 'mcp'; clientId?: string } = {}): Caller =>
  ({
    sessionId: '',
    role: 'controller',
    principal: {
      clientId: o.clientId ?? 'c1',
      name: 'laptop',
      permission: o.permission ?? 'full-control',
      ...(o.kind ? { kind: o.kind } : {}),
      ...(o.surface ? { surface: o.surface } : {})
    }
  }) as Caller
const person = controller({ kind: 'person' })

const fakePort = (over: Partial<ServerShellsPort> = {}) => {
  const calls: Array<[string, unknown[]]> = []
  const rec =
    <A extends unknown[], R>(name: string, f: (...a: A) => R) =>
    (...a: A): R => {
      calls.push([name, a])
      return f(...a)
    }
  const port: ServerShellsPort = {
    open: rec('open', async (o) => ({ ok: true as const, row: { id: 'sh_1', ptyId: 'shell-1', projectId: o.projectId, title: o.title, alive: true, exitCode: null } })),
    list: rec('list', () => [{ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo', alive: true, exitCode: null }]),
    input: rec('input', () => 'ok' as const),
    resize: rec('resize', () => 'ok' as const),
    close: rec('close', () => true),
    endAllOf: rec('endAllOf', () => 0),
    ...over
  }
  return { port, calls }
}

const setup = async (port: ServerShellsPort | undefined) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-cmdterm-'))
  roots.push(root)
  const state: OrchState = { ...emptyState(), projects: [{ id: 'p1', path: root, name: 'repo', addedAt: NOW }] }
  const log = vi.fn()
  const deps = {
    getState: () => state,
    setState: async () => {},
    startWorker: async () => ({ sessionId: 's', cwd: root, specPath: 'S' }),
    releaseWorker: async () => {},
    listAccounts: () => [],
    readWorker: async () => '',
    now: () => NOW,
    ...(port ? { serverShells: port } : {}),
    log
  } as OrchServerDeps
  return { root, deps, log }
}
const body = (r: { body: unknown }) => r.body as Record<string, unknown> & { error?: string; code?: string }
const ARGS: Record<(typeof SERVER_SHELL_COMMANDS)[number], Record<string, unknown>> = {
  'terminals-open': { root: 'p1', cols: 80, rows: 24 },
  'terminals-list': {},
  'terminals-input': { id: 'sh_1', data: 'ls\r' },
  'terminals-resize': { id: 'sh_1', cols: 100, rows: 30 },
  'terminals-close': { id: 'sh_1' }
}

describe('terminals commands', () => {
  it('a person at a full-control pairing opens a shell in a project by its key', async () => {
    const { port, calls } = fakePort()
    const { root, deps } = await setup(port)
    const r = await handleCommand(deps, person, 'terminals-open', { root: 'repo', cols: 80, rows: 24 })
    expect(r.status).toBe(200)
    expect(body(r)).toEqual({ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo' })
    expect(calls).toEqual([['open', [{ owner: 'c1', projectId: 'p1', root, title: 'repo', cols: 80, rows: 24 }]]])
    const list = await handleCommand(deps, person, 'terminals-list', {})
    expect(body(list)).toEqual({ shells: [{ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo', alive: true, exitCode: null }] })
    expect(body(await handleCommand(deps, person, 'terminals-input', { id: 'sh_1', data: 'ls\r' }))).toEqual({ written: 3 })
    expect(body(await handleCommand(deps, person, 'terminals-resize', { id: 'sh_1', cols: 100, rows: 30 }))).toEqual({ applied: true })
    expect(body(await handleCommand(deps, person, 'terminals-close', { id: 'sh_1' }))).toEqual({ closed: true })
    expect(calls.slice(1).map(([n, a]) => [n, a[0]])).toEqual([
      ['list', 'c1'],
      ['input', 'c1'],
      ['resize', 'c1'],
      ['list', 'c1'],
      ['close', 'c1']
    ])
  })

  it('refuses every terminals command to anyone else', async () => {
    const { port, calls } = fakePort()
    const { deps } = await setup(port)
    const others: Caller[] = [
      controller({ kind: 'agent' }),
      controller({ kind: 'unsaid' }),
      controller(),
      controller({ kind: 'agent', surface: 'mcp' }),
      controller({ kind: 'person', permission: 'read-only' }),
      { sessionId: '', role: 'app' } as Caller,
      { sessionId: '', role: 'cli' },
      { sessionId: 's1', role: 'cli' },
      { sessionId: '', role: 'mcp' }
    ]
    for (const caller of others)
      for (const cmd of SERVER_SHELL_COMMANDS) {
        const r = await handleCommand(deps, caller, cmd, ARGS[cmd])
        expect([cmd, r.status, body(r).code]).toEqual([cmd, 403, 'RUNTIME_PERMISSION_DENIED'])
      }
    expect(calls).toEqual([])
  })

  it("answers another pairing's shell as not found and an ended one as ended", async () => {
    const { port } = fakePort({ input: () => 'not-found', resize: () => 'ended', close: () => false, list: () => [] })
    const { deps } = await setup(port)
    const input = await handleCommand(deps, person, 'terminals-input', { id: 'sh_9', data: 'x' })
    expect([input.status, body(input).code]).toEqual([404, 'SHELL_NOT_FOUND'])
    const resize = await handleCommand(deps, person, 'terminals-resize', { id: 'sh_1', cols: 10, rows: 10 })
    expect([resize.status, body(resize).code]).toEqual([409, 'SHELL_ENDED'])
    const close = await handleCommand(deps, person, 'terminals-close', { id: 'sh_9' })
    expect([close.status, body(close).code]).toEqual([404, 'SHELL_NOT_FOUND'])
  })

  it('checks what it is given', async () => {
    const { port, calls } = fakePort()
    const { deps } = await setup(port)
    for (const [cmd, args] of [
      ['terminals-input', { id: 'sh_1', data: '' }],
      ['terminals-input', { id: 'sh_1', data: 'x'.repeat(SESSION_INPUT_MAX + 1) }],
      ['terminals-input', { data: 'x' }],
      ['terminals-open', { root: 'p1', cols: 0, rows: 24 }],
      ['terminals-open', { root: 'p1', cols: 80, rows: 1.5 }],
      ['terminals-open', { cols: 80, rows: 24 }],
      ['terminals-resize', { id: 'sh_1', cols: 80 }],
      ['terminals-close', {}]
    ] as const) {
      const r = await handleCommand(deps, person, cmd, args)
      expect([cmd, r.status]).toEqual([cmd, 400])
    }
    const unknown = await handleCommand(deps, person, 'terminals-open', { root: 'nope', cols: 80, rows: 24 })
    expect([unknown.status, body(unknown).code]).toEqual([404, 'ROOT_NOT_FOUND'])
    expect(calls).toEqual([])
    const busy = fakePort({ open: async () => ({ ok: false, code: 'RUNTIME_BUSY', message: 'at most 8' }) })
    const b = await handleCommand((await setup(busy.port)).deps, person, 'terminals-open', { root: 'p1', cols: 80, rows: 24 })
    expect([b.status, body(b).code]).toEqual([429, 'RUNTIME_BUSY'])
    const failed = fakePort({ open: async () => ({ ok: false, code: 'SPAWN_FAILED', message: 'no /bin/zsh' }) })
    const f = await handleCommand((await setup(failed.port)).deps, person, 'terminals-open', { root: 'p1', cols: 80, rows: 24 })
    expect([f.status, body(f).code, body(f).error]).toEqual([500, 'SPAWN_FAILED', 'no /bin/zsh'])
  })

  it('a project whose folder is gone is not found', async () => {
    const { port, calls } = fakePort()
    const { root, deps } = await setup(port)
    await fs.rm(root, { recursive: true, force: true })
    const r = await handleCommand(deps, person, 'terminals-open', { root: 'p1', cols: 80, rows: 24 })
    expect([r.status, body(r).code]).toEqual([404, 'ROOT_NOT_FOUND'])
    expect(calls).toEqual([])
  })

  it('a Host without server shells does not offer them', async () => {
    const { deps } = await setup(undefined)
    const r = await handleCommand(deps, person, 'terminals-list', {})
    expect([r.status, body(r).code]).toEqual([501, 'NOT_OFFERED'])
  })

  it('logs who opened and closed which shell, and never what was typed', async () => {
    const { port } = fakePort()
    const { deps, log } = await setup(port)
    await handleCommand(deps, person, 'terminals-open', { root: 'p1', cols: 80, rows: 24 })
    await handleCommand(deps, person, 'terminals-input', { id: 'sh_1', data: 'export TOKEN=hunter2\r' })
    await handleCommand(deps, person, 'terminals-close', { id: 'sh_1' })
    const lines = log.mock.calls.map((c) => String(c[0]))
    expect(lines).toContain('terminals-open controller:laptop:person p1 sh_1')
    expect(lines).toContain('terminals-close controller:laptop:person p1 sh_1')
    expect(lines.join('\n')).not.toContain('hunter2')
  })
})
