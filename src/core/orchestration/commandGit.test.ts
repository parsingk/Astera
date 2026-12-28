// The `git-*` commands on the command path (server terminal and Git writes design, Part 2): a project's Git read by
// whoever may read its files, written only by a person at a paired computer with full control, its paths checked as the
// file commands check them, each refusal with its code, and one log line per write with no message or path in it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { SERVER_GIT_READS, SERVER_GIT_WRITES, type ServerGitPort, type ServerGitStatus } from '../remote/serverGit'

const NOW = '2026-12-22T00:00:00.000Z'
let roots: string[] = []
afterEach(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true })
  roots = []
})

type Caller = Parameters<typeof handleCommand>[1]
const controller = (o: { kind?: 'person' | 'agent' | 'unsaid'; permission?: 'full-control' | 'read-only'; surface?: 'desktop' | 'cli' | 'mcp' } = {}): Caller =>
  ({
    sessionId: '',
    role: 'controller',
    principal: { clientId: 'c1', name: 'laptop', permission: o.permission ?? 'full-control', ...(o.kind ? { kind: o.kind } : {}), ...(o.surface ? { surface: o.surface } : {}) },
  }) as Caller
const person = controller({ kind: 'person' })
const agent = controller({ kind: 'agent' })

const STATUS: ServerGitStatus = {
  branch: 'main',
  head: 'a'.repeat(40),
  upstream: 'origin/main',
  ahead: 1,
  behind: 0,
  entries: [
    { path: 'src/a.js', index: 'modified', worktree: null },
    { path: '.env', index: null, worktree: 'modified' },
  ],
  total: 2,
  operation: null,
  remotes: ['origin'],
  subfolder: false,
  outsideStaged: 0,
  outsideConflicts: 0,
}

const fakePort = (over: Partial<ServerGitPort> = {}) => {
  const calls: Array<[string, unknown[]]> = []
  const rec =
    <A extends unknown[], R>(name: string, f: (...a: A) => R) =>
    (...a: A): R => {
      calls.push([name, a])
      return f(...a)
    }
  const ok = async () => ({ ok: true as const })
  const port: ServerGitPort = {
    status: rec('status', async () => ({ status: STATUS })),
    diff: rec('diff', async () => ({ diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false, binary: false })),
    amendInfo: rec('amendInfo', async () => ({ info: { message: 'm', upstream: 'origin/main', pushed: false } })),
    stage: rec('stage', ok),
    unstage: rec('unstage', ok),
    discard: rec('discard', ok),
    commit: rec('commit', ok),
    fetch: rec('fetch', ok),
    pull: rec('pull', ok),
    push: rec('push', ok),
    ...over,
  }
  return { port, calls }
}

const setup = async (port: ServerGitPort | undefined, o: { sandboxed?: boolean } = {}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-cmdgit-'))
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
    ...(port ? { serverGit: port } : {}),
    ...(o.sandboxed ? { sessionSandboxed: async () => true } : {}),
    log,
  } as OrchServerDeps
  return { root, deps, log }
}
const body = (r: { body: unknown }) => r.body as Record<string, unknown> & { error?: string; code?: string }
const ARGS: Record<(typeof SERVER_GIT_WRITES)[number] | (typeof SERVER_GIT_READS)[number], Record<string, unknown>> = {
  'git-status': { root: 'p1' },
  'git-diff': { root: 'p1', path: 'src/a.js', side: 'staged' },
  'git-amend-info': { root: 'p1' },
  'git-stage': { root: 'p1', paths: ['src/a.js'] },
  'git-unstage': { root: 'p1', paths: 'all' },
  'git-discard': { root: 'p1', paths: ['src/a.js'] },
  'git-commit': { root: 'p1', message: 'm', amend: false },
  'git-fetch': { root: 'p1' },
  'git-pull': { root: 'p1' },
  'git-push': { root: 'p1' },
}

describe('git commands', { timeout: 30_000 }, () => {
  it('a person at a full-control pairing stages, commits and pushes in a project by its key', async () => {
    const { port, calls } = fakePort()
    const { root, deps } = await setup(port)
    const st = await handleCommand(deps, person, 'git-stage', { root: 'repo', paths: ['a.txt'] })
    expect([st.status, body(st)]).toEqual([200, { ok: true }])
    expect(calls[0]).toEqual(['stage', [root, ['a.txt']]])
    expect((await handleCommand(deps, person, 'git-commit', { root: 'repo', message: 'm', amend: false })).status).toBe(200)
    expect(calls[1]).toEqual(['commit', [root, { message: 'm', amend: false }]])
    expect((await handleCommand(deps, person, 'git-push', { root: 'repo' })).status).toBe(200)
    expect(calls[2]).toEqual(['push', [root]])
    expect(body(await handleCommand(deps, person, 'git-status', { root: 'repo' }))).toEqual({ status: STATUS })
    expect(body(await handleCommand(deps, person, 'git-amend-info', { root: 'repo' }))).toEqual({ info: { message: 'm', upstream: 'origin/main', pushed: false } })
  })

  // Server language servers (design §5.1): a discard or a pull changes files under the project, so its open files are read again
  it('tells the language servers to read the project again after a discard or a pull, and not after a refused one', async () => {
    const lspChanged = vi.fn()
    const { root, deps } = await setup(fakePort().port)
    deps.lspChanged = lspChanged
    expect((await handleCommand(deps, person, 'git-discard', { root: 'p1', paths: ['src/a.js'] })).status).toBe(200)
    expect(lspChanged).toHaveBeenLastCalledWith({ root, paths: [], deleted: [], all: true })
    expect((await handleCommand(deps, person, 'git-pull', { root: 'p1' })).status).toBe(200)
    expect(lspChanged).toHaveBeenCalledTimes(2)
    expect((await handleCommand(deps, person, 'git-commit', { root: 'p1', message: 'm', amend: false })).status).toBe(200)
    expect(lspChanged).toHaveBeenCalledTimes(2)
    const refused = await setup(fakePort({ discard: async () => ({ refused: 'too-large' as const, path: 'big.bin' }) }).port)
    refused.deps.lspChanged = lspChanged
    expect((await handleCommand(refused.deps, person, 'git-discard', { root: 'p1', paths: ['big.bin'] })).status).toBe(413)
    expect(lspChanged).toHaveBeenCalledTimes(2)
  })

  it('refuses every write to anyone else', async () => {
    const { port, calls } = fakePort()
    const { deps } = await setup(port)
    const others: Caller[] = [
      agent,
      controller({ kind: 'unsaid' }),
      controller(),
      controller({ kind: 'agent', surface: 'mcp' }),
      controller({ kind: 'person', permission: 'read-only' }),
      { sessionId: '', role: 'app' } as Caller,
      { sessionId: '', role: 'cli' },
      { sessionId: 's1', role: 'cli' },
      { sessionId: '', role: 'mcp' },
    ]
    for (const caller of others)
      for (const cmd of SERVER_GIT_WRITES) {
        const r = await handleCommand(deps, caller, cmd, ARGS[cmd])
        expect([cmd, r.status, body(r).code]).toEqual([cmd, 403, 'RUNTIME_PERMISSION_DENIED'])
      }
    expect(calls).toEqual([])
  })

  it('answers reads to a read-only pairing, without credential files for an agent', async () => {
    const { port } = fakePort()
    const { deps } = await setup(port)
    expect((await handleCommand(deps, controller({ kind: 'person', permission: 'read-only' }), 'git-status', { root: 'p1' })).status).toBe(200)
    const st = body(await handleCommand(deps, agent, 'git-status', { root: 'p1' })) as { status: ServerGitStatus }
    expect(st.status.entries.map((e) => e.path)).toEqual(['src/a.js'])
    expect(st.status.total).toBe(1)
    const d = await handleCommand(deps, agent, 'git-diff', { root: 'p1', path: '.env', side: 'working' })
    expect([d.status, body(d).code]).toEqual([403, 'CREDENTIAL_FILE'])
  })

  it('checks what it is given', async () => {
    const { port, calls } = fakePort()
    const { deps } = await setup(port)
    const cases: Array<[string, Record<string, unknown>]> = [
      ['git-stage', { root: 'p1', paths: [] }],
      ['git-stage', { root: 'p1', paths: Array.from({ length: 5001 }, (_, i) => `f${i}`) }],
      ['git-stage', { root: 'p1', paths: [3] }],
      ['git-stage', { root: 'p1' }],
      ['git-discard', { root: 'p1', paths: 'all' }],
      ['git-stage', { root: 'p1', paths: ['../x'] }],
      ['git-unstage', { root: 'p1', paths: ['.git/config'] }],
      ['git-discard', { root: 'p1', paths: ['/etc/passwd'] }],
      ['git-commit', { root: 'p1', message: '  ', amend: false }],
      ['git-commit', { root: 'p1', message: 'x'.repeat(64 * 1024 + 1), amend: false }],
      ['git-commit', { root: 'p1', message: 'm', amend: 'yes' }],
      ['git-diff', { root: 'p1', path: 'src/a.js', side: 'head' }],
      ['git-diff', { root: 'p1', path: '', side: 'staged' }],
    ]
    for (const [cmd, args] of cases) {
      const r = await handleCommand(deps, person, cmd, args)
      expect([cmd, JSON.stringify(args).slice(0, 60), r.status === 400 || r.status === 403]).toEqual([cmd, JSON.stringify(args).slice(0, 60), true])
    }
    const unknown = await handleCommand(deps, person, 'git-status', { root: 'nope' })
    expect([unknown.status, body(unknown).code]).toEqual([404, 'ROOT_NOT_FOUND'])
    expect(calls).toEqual([])
  })

  it('says each refusal with its code', async () => {
    const cases: Array<[Partial<ServerGitPort>, string, number, string]> = [
      [{ discard: async () => ({ refused: 'too-large' as const, path: 'big.bin' }) }, 'git-discard', 413, 'TOO_LARGE'],
      [{ commit: async () => ({ refused: 'staged-outside' as const }) }, 'git-commit', 409, 'STAGED_OUTSIDE_FOLDER'],
      [{ commit: async () => ({ refused: 'operation' as const }) }, 'git-commit', 409, 'OPERATION_IN_PROGRESS'],
      [{ pull: async () => ({ refused: 'pull-subfolder' as const }) }, 'git-pull', 409, 'PULL_OUTSIDE_FOLDER'],
      [{ push: async () => ({ refused: 'no-upstream' as const }) }, 'git-push', 409, 'NO_UPSTREAM'],
      [{ pull: async () => ({ refused: 'detached' as const }) }, 'git-pull', 409, 'DETACHED_HEAD'],
      [{ status: async () => ({ git: null, reason: 'not-a-repository' as const }) }, 'git-status', 409, 'NOT_A_REPOSITORY'],
      [{ stage: async () => ({ git: null, reason: 'git-failed' as const }) }, 'git-stage', 409, 'GIT_FAILED'],
    ]
    for (const [over, cmd, status, code] of cases) {
      const { deps } = await setup(fakePort(over).port)
      const r = await handleCommand(deps, person, cmd, ARGS[cmd as keyof typeof ARGS])
      expect([cmd, r.status, body(r).code]).toEqual([cmd, status, code])
    }
    const { deps } = await setup(fakePort({ discard: async () => ({ refused: 'too-large' as const, path: 'big.bin' }) }).port)
    expect(body(await handleCommand(deps, person, 'git-discard', ARGS['git-discard'])).path).toBe('big.bin')
    const failed = await setup(fakePort({ push: async () => ({ ok: false as const, reason: 'rejected' as const, output: 'rejected' }) }).port)
    const r = await handleCommand(failed.deps, person, 'git-push', { root: 'p1' })
    expect([r.status, body(r)]).toEqual([200, { ok: false, reason: 'rejected', output: 'rejected' }])
  })

  it('logs who ran which write, never the message', async () => {
    const { port } = fakePort()
    const { deps, log } = await setup(port)
    await handleCommand(deps, person, 'git-commit', { root: 'p1', message: 'secret plan', amend: false })
    await handleCommand(deps, person, 'git-stage', { root: 'p1', paths: ['hidden/name.txt'] })
    await handleCommand(deps, person, 'git-status', { root: 'p1' })
    const lines = log.mock.calls.map((c) => String(c[0]))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^git-commit \S+ p1$/)
    expect(lines[1]).toMatch(/^git-stage \S+ p1$/)
    expect(lines.join('\n')).not.toMatch(/secret plan|hidden/)
  })

  it('a sandboxed session gets no git command', async () => {
    const { port, calls } = fakePort()
    const { deps } = await setup(port, { sandboxed: true })
    for (const cmd of [...SERVER_GIT_READS, ...SERVER_GIT_WRITES]) {
      const r = await handleCommand(deps, { sessionId: 's1', role: 'cli' }, cmd, ARGS[cmd])
      expect([cmd, r.status]).toEqual([cmd, 403])
    }
    expect(calls).toEqual([])
  })

  it('a Host without server Git does not offer it', async () => {
    const { deps } = await setup(undefined)
    const r = await handleCommand(deps, person, 'git-status', { root: 'p1' })
    expect([r.status, body(r).code]).toEqual([501, 'NOT_OFFERED'])
  })
})
