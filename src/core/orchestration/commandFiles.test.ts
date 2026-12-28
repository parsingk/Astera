// The `files` commands on the command path (remote files design): list, read, write, search, changes and diff inside a
// registered project, with the permission table's rules applied before the file service is asked.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { findFiles, listFiles, readFile, readImage, searchFiles, writeFile } from '../files/remoteFiles'
import { createFileIndex } from '../files/fileIndex'
import { createFilesPort } from '../files/filesPort'
import { LocalHistoryStore } from '../localHistory/store'
import { readProjectChanges, readProjectFileDiff } from '../git/projectChanges'
import { gitSync, makeRepo } from '../worktrees/testRepo'

const NOW = '2026-12-20T00:00:00.000Z'
const COMMANDS = [
  'files-list',
  'files-read',
  'files-write',
  'files-search',
  'files-find',
  'files-changes',
  'files-diff',
  'files-image',
  'files-mkdir',
  'files-rename',
  'files-rm',
  'files-history',
  'files-restore',
  'files-watch',
  'files-chunk'
] as const

let roots: string[] = []
afterEach(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true })
  roots = []
})

const port = (): NonNullable<OrchServerDeps['files']> => {
  const index = createFileIndex()
  return {
  list: listFiles,
  read: readFile,
  image: readImage,
  write: writeFile,
  search: (root, query, o) => searchFiles(root, query, { ...o, index }),
  find: (root, query, o) => findFiles(root, query, { ...o, index }),
  changes: readProjectChanges,
  diff: readProjectFileDiff
  }
}

const setup = async (extra: Partial<OrchServerDeps> = {}) => {
  const root = await makeRepo('astera-cmdfiles-')
  roots.push(root)
  await fs.mkdir(path.join(root, 'src'))
  await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const needle = 1\n')
  await fs.writeFile(path.join(root, '.env'), 'TOKEN=needle\n')
  const state: OrchState = {
    ...emptyState(),
    projects: [
      { id: 'p1', path: root, name: 'web', addedAt: NOW },
      { id: 'p2', path: path.join(root, 'x'), name: 'dup', addedAt: NOW },
      { id: 'p3', path: path.join(root, 'y'), name: 'dup', addedAt: NOW }
    ]
  }
  const log = vi.fn()
  const deps = {
    getState: () => state,
    setState: async () => {},
    startWorker: async () => ({ sessionId: 's', cwd: root, specPath: 'S' }),
    releaseWorker: async () => {},
    listAccounts: () => [],
    readWorker: async () => '',
    now: () => NOW,
    files: port(),
    log,
    ...extra
  } as OrchServerDeps
  return { root, deps, log }
}

type Caller = Parameters<typeof handleCommand>[1]
const person: Caller = { sessionId: '', role: 'cli' }
const agentSession: Caller = { sessionId: 's1', role: 'cli' }
const mcp: Caller = { sessionId: '', role: 'mcp' }
const plugin: Caller = { sessionId: '', role: 'plugin' }
const controller = (kind?: 'person' | 'agent' | 'unsaid'): Caller =>
  ({
    sessionId: '',
    role: 'controller',
    principal: { clientId: 'c1', name: 'laptop', permission: 'full-control', ...(kind ? { kind } : {}) }
  }) as Caller

const sha = (t: string): string => createHash('sha256').update(t).digest('hex')
const body = (r: { body: unknown }) => r.body as Record<string, unknown> & { error?: string; code?: string }

describe('files commands: through the port', { timeout: 30_000 }, () => {
  it('lists, reads, writes, searches, and reads the project’s changes and one diff, for a person’s shell', async () => {
    const { root, deps } = await setup()
    const list = await handleCommand(deps, person, 'files-list', { root: 'web' })
    expect(list.status).toBe(200)
    expect((body(list).entries as Array<{ name: string }>).map((e) => e.name)).toEqual(['src', '.env', 'f.txt'])

    const read = await handleCommand(deps, person, 'files-read', { root: 'p1', path: 'src/a.ts' })
    expect(body(read)).toMatchObject({ content: 'export const needle = 1\n', revision: sha('export const needle = 1\n') })

    const write = await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/a.ts', text: 'changed\n', expect: sha('export const needle = 1\n') })
    expect(write.status).toBe(200)
    expect(body(write)).toEqual({ revision: sha('changed\n'), size: 8 })
    expect(await fs.readFile(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('changed\n')

    const search = await handleCommand(deps, person, 'files-search', { root: 'web', query: 'changed' })
    expect((body(search).matches as Array<{ path: string }>).map((m) => m.path)).toEqual(['src/a.ts'])

    const changes = await handleCommand(deps, person, 'files-changes', { root: 'web' })
    expect(changes.status).toBe(200)
    const files = (body(changes).git as { files: Array<{ id: string; path: string }> }).files
    const a = files.find((f) => f.path === 'src/a.ts')!
    const diff = await handleCommand(deps, person, 'files-diff', { root: 'web', file: a.id })
    expect(diff.status).toBe(200)
    expect(body(diff).diff).toContain('+changed')
  })

  it('files-find answers relative paths with /, best first, at most 50', async () => {
    const { deps, root } = await setup()
    for (let i = 0; i < 60; i++) await fs.writeFile(path.join(root, 'src', `needle${i}.ts`), '')
    const r = await handleCommand(deps, person, 'files-find', { root: 'web', query: 'needle', refresh: true })
    expect(r.status).toBe(200)
    const b = body(r) as unknown as { paths: string[]; indexing: boolean }
    expect(b.paths.length).toBeGreaterThan(0)
    expect(b.paths.length).toBeLessThanOrEqual(50)
    expect(b.paths.every((p) => p.startsWith('src/') && !p.includes('\\'))).toBe(true)
  })

  it('files-find shows a person credential files by name, and an agent none', async () => {
    const { deps } = await setup()
    const asked = async (c: Caller) =>
      (body(await handleCommand(deps, c, 'files-find', { root: 'web', query: 'env', refresh: true })) as unknown as { paths: string[] }).paths
    expect(await asked(person)).toContain('.env')
    expect(await asked(agentSession)).not.toContain('.env')
  })

  it('files-find with refresh finds a file added after the first ask', async () => {
    const { deps, root } = await setup()
    await handleCommand(deps, person, 'files-find', { root: 'web', query: 'late', refresh: true })
    await fs.writeFile(path.join(root, 'src', 'late.ts'), '')
    const again = async () => (body(await handleCommand(deps, person, 'files-find', { root: 'web', query: 'late', refresh: true })) as unknown as { paths: string[]; indexing: boolean; refreshing?: true })
    let b = await again()
    for (let i = 0; i < 50 && (b.indexing || b.refreshing); i++) {
      await new Promise((r) => setTimeout(r, 50))
      b = (body(await handleCommand(deps, person, 'files-find', { root: 'web', query: 'late' })) as unknown as typeof b)
    }
    expect(b.paths).toContain('src/late.ts')
  })

  it('files-find refuses an empty or 257-character query', async () => {
    const { deps } = await setup()
    for (const query of ['', '   ', 'x'.repeat(257)]) {
      const r = await handleCommand(deps, person, 'files-find', { root: 'web', query })
      expect(r.status, JSON.stringify(query)).toBe(400)
      expect(body(r).code).toBe('QUERY_REFUSED')
    }
  })

  it('answers 404 FILE_NOT_CHANGED for an id no longer listed', async () => {
    const { deps } = await setup()
    const r = await handleCommand(deps, person, 'files-diff', { root: 'web', file: 'nope' })
    expect(r.status).toBe(404)
    expect(body(r).code).toBe('FILE_NOT_CHANGED')
  })

  it('answers files-changes with git: null and files-diff with 409 NOT_A_REPOSITORY outside a repository', async () => {
    const { root, deps } = await setup()
    await fs.rm(path.join(root, '.git'), { recursive: true, force: true })
    const changes = await handleCommand(deps, person, 'files-changes', { root: 'web' })
    expect(changes.status).toBe(200)
    expect(body(changes)).toEqual({ git: null, reason: 'not-a-repository' })
    const diff = await handleCommand(deps, person, 'files-diff', { root: 'web', file: 'x' })
    expect(diff.status).toBe(409)
    expect(body(diff).code).toBe('NOT_A_REPOSITORY')
  })

  it('passes a file service refusal on with its status, code and current revision', async () => {
    const { deps } = await setup()
    const r = await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/a.ts', text: 'x', expect: sha('stale') })
    expect(r.status).toBe(409)
    expect(body(r)).toMatchObject({ code: 'REVISION_CONFLICT', current: sha('export const needle = 1\n') })
  })
})

describe('files commands: the root and the arguments', () => {
  it('refuses a name two projects share with 400 AMBIGUOUS_ROOT naming both ids', async () => {
    const { deps } = await setup()
    const r = await handleCommand(deps, person, 'files-list', { root: 'dup' })
    expect(r.status).toBe(400)
    expect(body(r)).toMatchObject({ code: 'AMBIGUOUS_ROOT', ids: ['p2', 'p3'] })
  })

  it('answers 404 ROOT_NOT_FOUND for a root nobody has, and 400 without --root', async () => {
    const { deps } = await setup()
    expect(body(await handleCommand(deps, person, 'files-list', { root: 'nope' })).code).toBe('ROOT_NOT_FOUND')
    expect((await handleCommand(deps, person, 'files-list', {})).status).toBe(400)
  })

  it('answers 404 ROOT_NOT_FOUND on changes and diff when the project folder is gone', async () => {
    const { root, deps } = await setup()
    await fs.rm(root, { recursive: true, force: true })
    for (const cmd of ['files-changes', 'files-diff'] as const) {
      const r = await handleCommand(deps, person, cmd, { root: 'web', file: 'f' })
      expect(r.status, cmd).toBe(404)
      expect(body(r).code, cmd).toBe('ROOT_NOT_FOUND')
    }
  })

  it('files-image answers a picture inside the project as base64 with its type', async () => {
    const { root, deps } = await setup()
    const bytes = Buffer.from([0x89, 0x50, 0x4e])
    await fs.writeFile(path.join(root, 'a.png'), bytes)
    const r = await handleCommand(deps, person, 'files-image', { root: 'web', path: 'a.png' })
    expect(r.status).toBe(200)
    expect(body(r)).toEqual({ mime: 'image/png', size: 3, base64: bytes.toString('base64') })
  })

  it('files-image refuses what is not a picture, a file over 5 MB, and anything files-read refuses', async () => {
    const { root, deps } = await setup()
    await fs.writeFile(path.join(root, 'big.png'), Buffer.alloc(5 * 1024 * 1024 + 1))
    await fs.mkdir(path.join(root, '.aws'))
    await fs.writeFile(path.join(root, '.aws', 'x.png'), 'k')
    const outside = await fs.mkdtemp(path.join(path.dirname(root), 'astera-img-out-'))
    roots.push(outside)
    await fs.writeFile(path.join(outside, 'x.png'), 'p')
    await fs.symlink(outside, path.join(root, 'away'), 'junction')
    const code = async (caller: Caller, p: string): Promise<[number, unknown]> => {
      const r = await handleCommand(deps, caller, 'files-image', { root: 'web', path: p })
      return [r.status, body(r).code]
    }
    expect(await code(person, 'src/a.ts')).toEqual([400, 'UNSUPPORTED_TYPE'])
    expect(await code(person, 'big.png')).toEqual([409, 'FILE_TOO_LARGE'])
    expect((await code(agentSession, '.aws/x.png'))[1]).toBe('CREDENTIAL_FILE')
    expect((await code(person, 'away/x.png'))[1]).toBe('OUTSIDE_ROOT')
    expect(await code(person, '../x.png')).toEqual([400, 'PATH_REFUSED'])
    expect((await code(person, 'missing.png'))[1]).toBe('FILE_NOT_FOUND')
  })

  it('refuses a path the lexical rules refuse before the file service', async () => {
    const { deps } = await setup()
    const r = await handleCommand(deps, person, 'files-read', { root: 'web', path: '../x' })
    expect(r.status).toBe(400)
    expect(body(r).code).toBe('PATH_REFUSED')
  })

  it('needs exactly one of --expect and --create on a write', async () => {
    const { deps } = await setup()
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'n.txt', text: 'x' })).status).toBe(400)
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'n.txt', text: 'x', expect: 'a', create: true })).status).toBe(400)
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'n.txt', create: true })).status).toBe(400)
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'n.txt', text: '', create: true })).status).toBe(200)
  })

  it('answers 409 on every command where no file service is wired', async () => {
    const { deps } = await setup({ files: undefined })
    for (const cmd of COMMANDS) expect((await handleCommand(deps, person, cmd, { root: 'web', path: 'a', query: 'q', file: 'f', text: '', create: true })).status, cmd).toBe(409)
  })
})

describe('files commands: who may', { timeout: 30_000 }, () => {
  it('lets an agent session read src but not .env, keeps .env out of its list, search and changes, and refuses it .env writes and diffs', async () => {
    const { root, deps } = await setup()
    expect((await handleCommand(deps, agentSession, 'files-read', { root: 'web', path: 'src/a.ts' })).status).toBe(200)
    expect(body(await handleCommand(deps, agentSession, 'files-read', { root: 'web', path: '.env' })).code).toBe('CREDENTIAL_FILE')
    expect(body(await handleCommand(deps, agentSession, 'files-write', { root: 'web', path: '.env', text: 'x', create: true })).code).toBe('CREDENTIAL_FILE')
    const list = body(await handleCommand(deps, agentSession, 'files-list', { root: 'web' }))
    expect((list.entries as Array<{ name: string }>).map((e) => e.name)).not.toContain('.env')
    const search = body(await handleCommand(deps, agentSession, 'files-search', { root: 'web', query: 'needle' }))
    expect((search.matches as Array<{ path: string }>).map((m) => m.path)).toEqual(['src/a.ts'])
    // .env is untracked, so it is a change a person sees and an agent does not
    const seen = (c: Caller) =>
      handleCommand(deps, c, 'files-changes', { root: 'web' }).then((r) => (body(r).git as { files: Array<{ id: string; path: string }>; total: number }))
    const forPerson = await seen(person)
    const env = forPerson.files.find((f) => f.path === '.env')!
    expect(env).toBeDefined()
    const forAgent = await seen(agentSession)
    expect(forAgent.files.map((f) => f.path)).not.toContain('.env')
    expect(forAgent.total).toBe(forPerson.total - 1)
    expect(body(await handleCommand(deps, agentSession, 'files-diff', { root: 'web', file: env.id })).code).toBe('CREDENTIAL_FILE')
    expect((await handleCommand(deps, person, 'files-diff', { root: 'web', file: env.id })).status).toBe(200)
    expect(await fs.readFile(path.join(root, '.env'), 'utf8')).toBe('TOKEN=needle\n')
  })

  // Final review M6: a project registered at a credential folder is closed to an agent whole, its changes included
  it('keeps the changes of a project registered at .aws itself from an agent', async () => {
    const { root, deps } = await setup()
    await fs.mkdir(path.join(root, '.aws'))
    await fs.writeFile(path.join(root, '.aws', 'config'), 'k = v\n')
    deps.getState().projects.push({ id: 'p4', path: path.join(root, '.aws'), name: 'aws', addedAt: NOW })
    const forAgent = body(await handleCommand(deps, agentSession, 'files-changes', { root: 'aws' }))
    expect((forAgent.git as { files: unknown[]; total: number }).files).toEqual([])
    expect((forAgent.git as { total: number }).total).toBe(0)
    const found = body(await handleCommand(deps, agentSession, 'files-find', { root: 'aws', query: 'config', refresh: true }))
    expect((found as unknown as { paths: string[] }).paths).toEqual([])
    const forPerson = body(await handleCommand(deps, person, 'files-changes', { root: 'aws' }))
    expect((forPerson.git as { files: Array<{ path: string }> }).files.map((f) => f.path)).toEqual(['config'])
  })

  it('lets a person’s shell read and write .env', async () => {
    const { deps } = await setup()
    const read = await handleCommand(deps, person, 'files-read', { root: 'web', path: '.env' })
    expect(body(read).content).toBe('TOKEN=needle\n')
    const write = await handleCommand(deps, person, 'files-write', { root: 'web', path: '.env', text: 'T=2\n', expect: body(read).revision })
    expect(write.status).toBe(200)
  })

  it('treats an MCP client and a plugin as agents', async () => {
    const { deps } = await setup()
    for (const c of [mcp, plugin]) expect(body(await handleCommand(deps, c, 'files-read', { root: 'web', path: '.env' })).code).toBe('CREDENTIAL_FILE')
  })

  it('lets a controller that is a person read .env, and refuses one that is an agent or did not say', async () => {
    const { deps } = await setup()
    expect((await handleCommand(deps, controller('person'), 'files-read', { root: 'web', path: '.env' })).status).toBe(200)
    for (const kind of ['agent', 'unsaid', undefined] as const)
      expect(body(await handleCommand(deps, controller(kind), 'files-read', { root: 'web', path: '.env' })).code, String(kind)).toBe('CREDENTIAL_FILE')
  })

  it('refuses all six to a sandboxed session with 403', async () => {
    const { deps } = await setup({ sessionSandboxed: async () => true })
    for (const cmd of COMMANDS) {
      const r = await handleCommand(deps, agentSession, cmd, { root: 'web', path: 'src/a.ts', query: 'q', file: 'f', text: '', create: true })
      expect(r.status, cmd).toBe(403)
      expect(body(r).error, cmd).toContain('sandbox')
    }
  })
})

describe('files commands: the write record', { timeout: 30_000 }, () => {
  it('logs one line for a write, naming who, the project, the path and the revision and none of the content', async () => {
    const { deps, log } = await setup()
    await handleCommand(deps, agentSession, 'files-write', { root: 'web', path: 'src/new.ts', text: 'SECRET_CONTENT', create: true })
    expect(log).toHaveBeenCalledTimes(1)
    const line = String(log.mock.calls[0][0])
    expect(line).toBe(`files-write session:s1 p1 src/new.ts ${sha('SECRET_CONTENT')}`)
    expect(line).not.toContain('SECRET_CONTENT')
    await handleCommand(deps, controller('person'), 'files-write', { root: 'web', path: 'src/other.ts', text: 'x', create: true })
    expect(String(log.mock.calls[1][0])).toBe(`files-write controller:laptop:person p1 src/other.ts ${sha('x')}`)
    await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/third.ts', text: 'y', create: true })
    expect(String(log.mock.calls[2][0])).toBe(`files-write person p1 src/third.ts ${sha('y')}`)
  })

  it('logs nothing for a refused write or a read', async () => {
    const { deps, log } = await setup()
    await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/a.ts', text: 'x', expect: sha('stale') })
    await handleCommand(deps, person, 'files-read', { root: 'web', path: 'src/a.ts' })
    expect(log).not.toHaveBeenCalled()
  })
})

// Server file operations design: make, rename, delete with a snapshot, history, restore, watch and pieces, on the port the
// Host and the app build (createFilesPort with a history store)
describe('files commands: changes to the tree, the watch and pieces', { timeout: 30_000 }, () => {
  const withHistory = async (): Promise<{ root: string; deps: OrchServerDeps; log: ReturnType<typeof vi.fn> }> => {
    const historyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-cmdhist-'))
    roots.push(historyDir)
    const history = new LocalHistoryStore(historyDir, process.platform)
    await history.load()
    return setup({ files: createFilesPort(createFileIndex(), { history }) })
  }

  it('files-mkdir, files-rename, files-rm and files-restore each leave one log line without content', async () => {
    const { root, deps, log } = await withHistory()
    expect((await handleCommand(deps, person, 'files-mkdir', { root: 'web', path: 'docs' })).status).toBe(200)
    expect((await handleCommand(deps, person, 'files-rename', { root: 'web', path: 'src/a.ts', to: 'src/b.ts' })).status).toBe(200)
    const rm = await handleCommand(deps, person, 'files-rm', { root: 'web', path: 'src/b.ts' })
    expect(rm.status).toBe(200)
    const id = (body(rm).history as { id: string }).id
    const restored = await handleCommand(deps, person, 'files-restore', { root: 'web', id })
    expect(body(restored)).toEqual({ path: 'src/b.ts' })
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      'files-mkdir person p1 docs',
      'files-rename person p1 src/a.ts src/b.ts',
      'files-rm person p1 src/b.ts',
      'files-restore person p1 src/b.ts'
    ])
    expect(log.mock.calls.join('\n')).not.toContain('needle')
    expect(await fs.readFile(path.join(root, 'src', 'b.ts'), 'utf8')).toBe('export const needle = 1\n')
  })

  // Server language servers (design §5.1): the Host's own writes reach its language servers at once
  it('tells the language servers about a file the person wrote, renamed, removed and restored, and nothing about a refusal', async () => {
    const lspChanged = vi.fn()
    const { root, deps } = await withHistory()
    deps.lspChanged = lspChanged
    const read = await handleCommand(deps, person, 'files-read', { root: 'web', path: 'src/a.ts' })
    const revision = body(read).revision as string
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/a.ts', text: 'x\n', expect: revision })).status).toBe(200)
    expect(lspChanged).toHaveBeenLastCalledWith({ root, paths: [path.join(root, 'src', 'a.ts')], deleted: [] })
    expect((await handleCommand(deps, person, 'files-rename', { root: 'web', path: 'src/a.ts', to: 'src/b.ts' })).status).toBe(200)
    expect(lspChanged).toHaveBeenLastCalledWith({ root, paths: [path.join(root, 'src', 'b.ts')], deleted: [path.join(root, 'src', 'a.ts')], all: true })
    const rm = await handleCommand(deps, person, 'files-rm', { root: 'web', path: 'src/b.ts' })
    expect(lspChanged).toHaveBeenLastCalledWith({ root, paths: [], deleted: [path.join(root, 'src', 'b.ts')], all: true })
    await handleCommand(deps, person, 'files-restore', { root: 'web', id: (body(rm).history as { id: string }).id })
    expect(lspChanged).toHaveBeenLastCalledWith({ root, paths: [path.join(root, 'src', 'b.ts')], deleted: [], all: true })
    const calls = lspChanged.mock.calls.length
    expect((await handleCommand(deps, person, 'files-write', { root: 'web', path: 'src/b.ts', text: 'y', expect: 'stale' })).status).toBe(409)
    expect(lspChanged.mock.calls.length).toBe(calls)
  })

  it('an agent cannot remove a folder (403 FOLDER_REFUSED)', async () => {
    const { deps } = await withHistory()
    const r = await handleCommand(deps, agentSession, 'files-rm', { root: 'web', path: 'src' })
    expect(r.status).toBe(403)
    expect(body(r).code).toBe('FOLDER_REFUSED')
  })

  it('files-rename without --to is 400', async () => {
    const { deps } = await withHistory()
    expect((await handleCommand(deps, person, 'files-rename', { root: 'web', path: 'src/a.ts' })).status).toBe(400)
  })

  it('files-restore without --id is 400', async () => {
    const { deps } = await withHistory()
    expect((await handleCommand(deps, person, 'files-restore', { root: 'web' })).status).toBe(400)
  })

  it("files-history answers the project's entries", async () => {
    const { deps } = await withHistory()
    await handleCommand(deps, person, 'files-rm', { root: 'web', path: 'src/a.ts' })
    const r = await handleCommand(deps, person, 'files-history', { root: 'web' })
    expect(r.status).toBe(200)
    expect((body(r).entries as Array<{ path: string }>).map((e) => e.path)).toEqual(['src/a.ts'])
  })

  it('files-watch with a changed stamp answers at once', async () => {
    const { deps } = await withHistory()
    const r = await handleCommand(deps, person, 'files-watch', { root: 'web', watch: 'w1', dirs: [{ path: 'src', stamp: 'old' }], files: [], wait: 1000 })
    expect(r.status).toBe(200)
    expect(body(r)).toEqual({ dirs: ['src'], files: [], timedOut: false })
  })

  it('files-chunk answers a piece', async () => {
    const { deps } = await withHistory()
    const r = await handleCommand(deps, person, 'files-chunk', { root: 'web', path: 'src/a.ts', offset: 7, length: 5 })
    expect(r.status).toBe(200)
    expect(Buffer.from(String(body(r).base64), 'base64').toString()).toBe('const')
    // Its hash without its bytes, for a download that compares what it has (remote verification design F1)
    const hash = await handleCommand(deps, person, 'files-chunk', { root: 'web', path: 'src/a.ts', offset: 7, length: 5, bytes: false })
    expect([hash.status, body(hash).base64, body(hash).sha256]).toEqual([200, '', body(r).sha256])
    expect((await handleCommand(deps, person, 'files-chunk', { root: 'web', path: 'src/a.ts', offset: 7, length: 5, bytes: 'no' })).status).toBe(400)
  })

  it('a port without rm answers 409 NOT_OFFERED', async () => {
    const { deps } = await setup()
    const r = await handleCommand(deps, person, 'files-rm', { root: 'web', path: 'src/a.ts' })
    expect(r.status).toBe(409)
    expect(body(r).code).toBe('NOT_OFFERED')
  })
})

// The repository top is the project here; a subfolder project is projectChanges.test.ts's (Review Focus 5)
void gitSync
