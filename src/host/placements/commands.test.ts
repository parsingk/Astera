// A paired computer's work orders, asked of a real Host over real repositories (several-remotes design §8). Only the workers
// and the checks' processes are not started: the test says what they did.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { makeBundle, takeBundle } from '../../core/orchestration/exec/commitBundle'
import { NO_COORDINATOR_ANSWER } from '../../core/orchestration/inbox'
import { LEASE_MS, UNHEARD_MS } from '../../core/orchestration/remotePlacement'
import type { PlacementEvidence } from '../../core/orchestration/types'
import { BUNDLE_MAX, PIECE_BYTES, type PlacementReport } from '../../core/remote/placements'
import { removeFixture } from '../../core/testFixtures'
import { keptDirOf } from '../../core/worktrees/keepOutputs'
import { gitSync, makeRepo, tempDir } from '../../core/worktrees/testRepo'
import { shownPath } from './commands'
import { commitFile, startTestHost, until, type Answer, type TestHost } from './testHost'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const newKey = (): string => `plc_${randomBytes(16).toString('hex')}`
const head = (dir: string, ref = 'HEAD'): string => gitSync(dir, ['rev-parse', ref])
const refs = (dir: string): string => gitSync(dir, ['for-each-ref', '--format=%(refname)', 'refs/astera'])

/** The repository here, its clone on the remote, and a commit made here since, which the remote lacks. */
let here: string, there: string, base: string, shared: string
let host: TestHost, projectId: string
let laptop: ReturnType<TestHost['as']>
beforeEach(async () => {
  here = await makeRepo('astera-placed-here-')
  await fs.writeFile(path.join(here, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e ""' } }))
  gitSync(here, ['add', 'package.json'])
  gitSync(here, ['commit', '-m', 'package.json'])
  shared = head(here)
  const dir = await tempDir('astera-placed-there-')
  there = path.join(dir, 'clone')
  gitSync(here, ['clone', '-q', here, there])
  for (const k of ['user.name', 'user.email']) gitSync(there, ['config', k, gitSync(here, ['config', k])])
  base = await commitFile(here, 'since.txt')
  cleanups.push(async () => {
    for (const d of [here, dir]) await removeFixture(d)
  })
  host = await startTestHost({ name: 'box' }, cleanups)
  projectId = await host.addProject(there)
  laptop = host.as('laptop')
}, 60_000)

/** The commits the remote lacks, in pieces of `size`. */
const packed = async (size = PIECE_BYTES): Promise<{ sha256: string; pieces: Buffer[] }> => {
  const file = path.join(await tempDir('astera-placed-out-'), 'b')
  cleanups.push(() => removeFixture(path.dirname(file)))
  const made = await makeBundle({ root: here, commit: base, known: [shared], file })
  const bytes = await fs.readFile(file)
  const pieces: Buffer[] = []
  for (let i = 0; i < bytes.length; i += size) pieces.push(bytes.subarray(i, i + size))
  return { sha256: made!.sha256, pieces }
}
type Order = Record<string, unknown>
const orderOf = (bundle: { sha256: string; pieces: Buffer[] } | null, over: Order = {}): Order => ({
  projectId, base, title: 'Fix the parser', spec: 'Make it read tabs.', accountIds: ['acc_claude'],
  bundle: bundle && { sha256: bundle.sha256, pieces: bundle.pieces.length }, ...over
})
const upload = (key: string, b: { sha256: string; pieces: Buffer[] }, index: number, ask = laptop): Promise<Answer> =>
  ask('placements-upload', { key, sha256: b.sha256, index, total: b.pieces.length, data: b.pieces[index].toString('base64') })
/** Hands the work over, whole. Answers what `placements-start` did. */
const hand = async (key: string, over: Order = {}): Promise<Answer> => {
  const b = await packed()
  for (let i = 0; i < b.pieces.length; i++) await upload(key, b, i)
  return await laptop('placements-start', { key, order: orderOf(b, over) })
}
/** The same on a computer that has just run short, so that no worker has it yet. */
const handHeld = async (key: string): Promise<Answer> => {
  const b = await packed()
  await upload(key, b, 0)
  host.short.disk = true
  return await laptop('placements-start', { key, order: orderOf(b) })
}
const reportOf = async (key: string, seen?: string, after?: string): Promise<PlacementReport> => {
  const r = await laptop('placements-wait', { keys: [{ key, ...(seen ? { seen } : {}), ...(after ? { after } : {}) }], timeoutMs: 5_000 })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return (r.body.changed as PlacementReport[])[0]
}
const evidence = async (key: string): Promise<PlacementEvidence> => {
  const { state } = await reportOf(key)
  if (state.at !== 'done') throw new Error(`it is ${state.at}`)
  return state.evidence
}
const code = (r: Answer): unknown => [r.status, r.body.code]

describe('a computer that is handed work', { timeout: 60_000 }, () => {
  it('says which of its projects have which commits, in the order they were registered', async () => {
    const other = path.join(path.dirname(there), 'other')
    gitSync(here, ['clone', '-q', here, other]) // has everything
    const plain = path.join(path.dirname(there), 'plain')
    await fs.mkdir(plain)
    const second = await host.addProject(other)
    await host.addProject(plain)
    const gone = path.join(path.dirname(there), 'gone')
    await fs.mkdir(gone)
    await host.addProject(gone)
    await fs.rmdir(gone)
    const r = await laptop('placements-match', { commits: [base, shared, 'f'.repeat(40)] })
    expect(r).toEqual({
      status: 200,
      body: { projects: [{ projectId, name: 'clone', path: shownPath(there), commits: [shared] }, { projectId: second, name: 'other', path: shownPath(other), commits: [base, shared] }] }
    })
    expect((await laptop('placements-match', { commits: ['main'] })).status).toBe(400)
    // With what a Task there may name, once somebody is choosing
    const { projects, accounts } = (await laptop('placements-match', { commits: [shared], choices: true })).body as { projects: { checks: unknown[] }[]; accounts: unknown[] }
    expect(projects.map((p) => p.checks)).toEqual([[expect.objectContaining({ id: 'seed:npm:test', name: expect.any(String), type: 'npm' })], [expect.objectContaining({ id: 'seed:npm:test' })]])
    expect(accounts).toContainEqual({ id: 'acc_claude', label: expect.any(String), provider: 'claude', signedIn: true })
  })

  it('shows a folder of the home folder from there', () => {
    const home = path.resolve('/home/kim')
    expect(shownPath(path.join(home, 'work', 'app'), home)).toBe(path.join('~', 'work', 'app'))
    expect(shownPath(home, home)).toBe('~')
    expect(shownPath(path.resolve('/home/kimchi/app'), home)).toBe(path.resolve('/home/kimchi/app'))
  })

  it('starts the work at the commit that was named, whatever its own folder stands on, and tells its worker to push nothing', async () => {
    gitSync(there, ['checkout', '-q', '--detach'])
    const edited = JSON.stringify({ name: 'being edited', scripts: { test: 'node -e ""' } })
    await fs.writeFile(path.join(there, 'package.json'), edited)
    const key = newKey()
    const r = await hand(key, { checkIds: ['seed:npm:test'], convergence: { maxFixAttempts: 2 } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    expect(s).toMatchObject({ accountId: 'acc_claude', placed: true })
    expect(s.cwd).not.toBe(there)
    expect(head(s.cwd)).toBe(base)
    const state = host.state()
    const job = state.jobs.find((j) => j.id === r.body.jobId)!
    expect(job).toMatchObject({ cwd: there, projectId, objective: 'Fix the parser', concurrency: 1, placed: { key, from: 'laptop', base }, convergence: { maxFixAttempts: 2 }, createdBy: { kind: 'controller', name: 'laptop' } })
    expect(state.tasks.find((t) => t.id === r.body.taskId)).toMatchObject({ runId: r.body.runId, title: 'Fix the parser', spec: 'Make it read tabs.', accountIds: ['acc_claude'], validateConfigIds: ['seed:npm:test'] })
    // The pieces are used up, and its own folder is as the person left it
    expect(await fs.readdir(path.join(host.folders.profileDir, 'placements', key))).not.toContainEqual(expect.stringMatching(/^in-/))
    expect(await fs.readFile(path.join(there, 'package.json'), 'utf8')).toBe(edited)
    expect(await reportOf(key)).toMatchObject({ key, state: { at: 'working' }, jobId: r.body.jobId, runId: r.body.runId, taskId: r.body.taskId, sessionId: s.sessionId })
  })

  it('refuses an order for the first thing wrong with it, each by its own code, and makes nothing', async () => {
    await fs.rm(path.join(host.folders.home, 'cfg', 'acc_codex', 'auth.json'))
    const plain = path.join(path.dirname(there), 'plain')
    await fs.mkdir(plain)
    const notARepo = await host.addProject(plain)
    const b = await packed(64)
    expect(b.pieces.length).toBeGreaterThan(2)
    const key = newKey()
    const before = host.state()
    const ask = (over: Order) => laptop('placements-start', { key, order: orderOf(b, over) })
    const all = { projectId: 'prj_x', accountIds: ['acc_x'], checkIds: ['nope'] }
    expect(code(await ask(all))).toEqual([409, 'PLACEMENT_PROJECT'])
    expect(code(await ask({ ...all, projectId: notARepo }))).toEqual([409, 'PLACEMENT_PROJECT'])
    expect(code(await ask({ ...all, projectId }))).toEqual([409, 'PLACEMENT_ACCOUNT'])
    expect(code(await ask({ checkIds: ['nope'], accountIds: ['acc_codex'] }))).toEqual([409, 'PLACEMENT_ACCOUNT'])
    expect(code(await ask({ checkIds: ['nope'], accountIds: ['acc_claude', 'acc_codex'] }))).toEqual([409, 'PLACEMENT_ACCOUNT'])
    expect(await ask({ checkIds: ['seed:npm:test', 'nope'] })).toMatchObject({ status: 409, body: { code: 'PLACEMENT_CHECK', missing: ['nope'] } })
    await upload(key, b, 1)
    expect(await ask({})).toMatchObject({ status: 409, body: { code: 'PLACEMENT_PIECES', held: [1] } })
    for (let i = 0; i < b.pieces.length; i++) await upload(key, b, i)
    // The bundle ends at another commit than the order starts from
    expect(code(await ask({ base: 'f'.repeat(40) }))).toEqual([409, 'PLACEMENT_BASE'])
    expect(code(await laptop('placements-start', { key, order: orderOf(null) }))).toEqual([409, 'PLACEMENT_BASE'])
    expect(host.state().jobs).toEqual(before.jobs)
    expect(host.state().placements ?? []).toEqual([])
    expect(refs(there)).toBe('')
    expect((await laptop('placements-start', { key, order: { ...orderOf(b), title: '' } })).status).toBe(400)
    expect((await laptop('placements-start', { key: '../x', order: orderOf(b) })).status).toBe(400)
  })

  it('takes the pieces in any order and more than once, and asks again for ones that are not what was named', async () => {
    const b = await packed(64)
    const key = newKey()
    const last = b.pieces.length - 1
    expect((await upload(key, b, last)).body).toEqual({ held: [last] })
    for (const i of [0, 0, ...b.pieces.keys()]) await upload(key, b, i)
    const spoiled = { sha256: b.sha256, pieces: b.pieces.map((p, i) => (i === 1 ? Buffer.alloc(p.length) : p)) }
    await upload(key, spoiled, 1)
    expect(code(await laptop('placements-start', { key, order: orderOf(b) }))).toEqual([409, 'PLACEMENT_BUNDLE'])
    // None of them can be told apart from the spoiled one, so all are asked for again
    expect((await laptop('placements-start', { key, order: orderOf(b) })).body).toMatchObject({ code: 'PLACEMENT_PIECES', held: [] })
    for (let i = 0; i <= last; i++) await upload(key, b, i)
    expect((await laptop('placements-start', { key, order: orderOf(b) })).status).toBe(200)
    expect((await upload(key, b, 0)).body).toEqual({ started: true, held: [] })
    for (const wrong of [{ index: -1 }, { index: 3, total: 3 }, { data: 7 }, { data: '' }, { sha256: 'x' }, { total: Math.ceil(BUNDLE_MAX / PIECE_BYTES) + 1 }, { data: 'A'.repeat(PIECE_BYTES * 2) }])
      expect((await laptop('placements-upload', { key: newKey(), sha256: b.sha256, index: 0, total: 3, data: 'QQ==', ...wrong })).status, JSON.stringify(wrong).slice(0, 40)).toBe(400)
  })

  it('takes no piece that would leave its disk with less than it keeps free', async () => {
    const b = await packed()
    host.short.disk = true
    expect(code(await upload(newKey(), b, 0))).toEqual([409, 'PLACEMENT_DISK'])
    host.short.disk = false
    expect((await upload(newKey(), b, 0)).status).toBe(200)
  })

  it('starts one Job for one key, however often it is asked, also after it started again and after the Job was deleted', async () => {
    const key = newKey()
    const b = await packed(64)
    // Half the pieces arrive before the Host ends, and the work goes on with them
    await upload(key, b, 0)
    await host.stop()
    host = await startTestHost({ name: 'box', at: host.folders }, cleanups)
    laptop = host.as('laptop')
    expect((await laptop('placements-start', { key, order: orderOf(b) })).body).toMatchObject({ code: 'PLACEMENT_PIECES', held: [0] })
    for (let i = 1; i < b.pieces.length; i++) await upload(key, b, i)
    const [first, twin] = await Promise.all([1, 2].map(() => laptop('placements-start', { key, order: orderOf(b) })))
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(twin).toEqual(first)
    await until(() => expect(host.starts).toHaveLength(1))
    await host.stop()
    host = await startTestHost({ name: 'box', at: host.folders }, cleanups)
    laptop = host.as('laptop')
    expect(await laptop('placements-start', { key, order: orderOf(b) })).toEqual(first)
    await host.ok('runs-stop', { id: first.body.runId })
    await host.ok('run-delete', { id: first.body.jobId })
    const after = await laptop('placements-start', { key, order: orderOf(b) })
    expect(after).toMatchObject({ status: 200, body: { jobId: first.body.jobId } })
    expect(host.state().jobs).toEqual([])
    expect((await reportOf(key)).state).toEqual({ at: 'gone' })
  })

  it('never starts a key that was told to stop before it came', async () => {
    const key = newKey()
    expect((await laptop('placements-stop', { key })).status).toBe(200)
    expect(code(await hand(key))).toEqual([409, 'PLACEMENT_STOPPED'])
    expect(host.state().jobs).toEqual([])
    expect(refs(there)).toBe('')
    expect((await reportOf(key)).state).toEqual({ at: 'stopped', by: 'controller' })
  })

  it('stops what it was handed, and says so to one who asks later', async () => {
    const key = newKey()
    const made = await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    expect((await laptop('placements-stop', { key })).status).toBe(200)
    expect(host.registry.list().filter((e) => e.alive)).toEqual([])
    expect(host.state().runs.find((r) => r.id === made.body.runId)).toMatchObject({ paused: true })
    expect((await reportOf(key)).state).toEqual({ at: 'stopped', by: 'controller' })
    expect((await laptop('placements-stop', { key })).status).toBe(200)
  })

  it('takes orders from a pairing with full control, a person’s or an agent’s, and lets one that only reads look', async () => {
    const reader = host.as('reader', { permission: 'read-only' })
    const key = newKey()
    for (const cmd of ['placements-upload', 'placements-start', 'placements-answer', 'placements-fetch', 'placements-stop', 'placements-release'])
      expect(code(await reader(cmd, { key })), cmd).toEqual([403, 'RUNTIME_PERMISSION_DENIED'])
    expect((await reader('placements-match', { commits: [shared] })).status).toBe(200)
    expect((await reader('placements-wait', { keys: [{ key }], timeoutMs: 1 })).body.changed).toMatchObject([{ key, state: { at: 'gone' } }])
    laptop = host.as('laptop', { kind: 'agent' })
    expect((await hand(key)).status).toBe(200)
    // Nobody on this computer hands itself work
    expect((await host.cli('placements-match', { commits: [shared] })).status).toBe(400)
  })

  it('answers a computer that was paired again by the key, which no other computer is told', async () => {
    const key = newKey()
    await hand(key)
    laptop = host.as('laptop', { clientId: 'cli_laptop_paired_again' })
    expect((await reportOf(key)).state).toMatchObject({ at: 'working' })
    const other = host.as('other')
    for (const [cmd, args] of [['state-get', {}], ['jobs-list', {}], ['jobs-view', { project: there }], ['runs-list', {}], ['tasks-list', {}]] as const)
      expect(JSON.stringify((await other(cmd, args)).body), cmd).not.toContain(key)
  })
})

describe('what became of work that was handed over', { timeout: 60_000 }, () => {
  it('is answered when it changes, and with nothing when the time is up', async () => {
    const key = newKey()
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    const first = await reportOf(key)
    const quiet = await laptop('placements-wait', { keys: [{ key, seen: first.digest }], timeoutMs: 60 })
    expect(quiet).toEqual({ status: 200, body: { changed: [], now: expect.any(String) } })
    const next = reportOf(key, first.digest)
    await host.says(host.starts[0], { type: 'status', subject: 'reading', body: 'the grammar' })
    const told = await next
    expect(told).toMatchObject({ state: { at: 'working' }, news: [{ type: 'status', subject: 'reading', body: 'the grammar' }] })
    // Heard once
    expect((await laptop('placements-wait', { keys: [{ key, seen: told.digest, after: told.news[0].id }], timeoutMs: 60 })).body.changed).toEqual([])
    host.blocked.add(host.starts[0].sessionId)
    expect((await reportOf(key, told.digest, told.news[0].id)).state).toEqual({ at: 'working', blocked: true })
    for (const wrong of [{ keys: [] }, { keys: [{ key: 'x' }] }, { keys: 'x' }, { keys: [{ key }], timeoutMs: 'soon' }]) expect((await laptop('placements-wait', wrong)).status).toBe(400)
  })

  it('is held back with the reason while this computer is short, and starts when it is not', async () => {
    host.short.disk = true
    const key = newKey()
    const b = await packed()
    host.short.disk = false
    await upload(key, b, 0)
    host.short.disk = true
    await laptop('placements-start', { key, order: orderOf(b) })
    await host.settle()
    const held = await reportOf(key)
    expect(held.state).toMatchObject({ at: 'held', hold: { why: 'disk' } })
    expect(host.starts).toEqual([])
    host.short.disk = false
    const next = reportOf(key, held.digest)
    void host.wiring.driving.tick()
    expect((await next).state).toEqual({ at: 'working' })
  })

  it('comes back with its commits, its checks and the worker’s words, and is cleared away once it was taken', async () => {
    const key = newKey()
    await hand(key, { checkIds: ['seed:npm:test'] })
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    expect(code(await laptop('placements-fetch', { key, index: 0 }))).toEqual([409, 'PLACEMENT_RUNNING'])
    expect(code(await laptop('placements-release', { key }))).toEqual([409, 'PLACEMENT_RUNNING'])
    const result = await commitFile(s.cwd, 'made-there.txt')
    await host.reports(s)
    await until(() => expect(host.checks()).toBe(1))
    expect((await reportOf(key)).state).toEqual({ at: 'checking', done: 0, of: 1 })
    host.endCheck(0)
    await until(async () => expect((await reportOf(key)).state.at).toBe('done'))
    const e = await evidence(key)
    expect(e).toMatchObject({ runtimeId: 'rt_box', projectId, revision: 1, base, head: result, report: 'It is done.', changedPaths: ['made-there.txt'], checks: [{ configId: 'seed:npm:test', status: 'passed', exitCode: 0 }], limitations: [] })
    const first = await laptop('placements-fetch', { key, index: 0 })
    expect(first.body).toMatchObject({ index: 0, total: 1 })
    expect(await laptop('placements-fetch', { key, index: 0 })).toEqual(first)
    expect((await laptop('placements-fetch', { key, index: 1 })).status).toBe(400)
    const file = path.join(path.dirname(there), 'back')
    await fs.writeFile(file, Buffer.from(first.body.data as string, 'base64'))
    await takeBundle({ root: here, file, sha256: first.body.sha256 as string, ref: 'refs/astera/placed/d', head: e.head, base })
    expect(gitSync(here, ['show', 'refs/astera/placed/d:made-there.txt'])).toBe('made-there.txt')

    const branch = gitSync(s.cwd, ['symbolic-ref', '--short', 'HEAD'])
    expect(await laptop('placements-release', { key })).toEqual({ status: 200, body: { released: true } })
    await expect(fs.stat(s.cwd)).rejects.toThrow()
    await expect(fs.stat(path.join(host.folders.profileDir, 'placements', key))).rejects.toThrow()
    expect(refs(there)).toBe('')
    // The person there keeps the branch
    expect(head(there, branch)).toBe(result)
    expect(await laptop('placements-release', { key })).toEqual({ status: 200, body: { released: true } })
    expect((await reportOf(key)).state).toEqual({ at: 'gone' })
  })

  it('is not cleared away while something holds its folder, and is once nothing does', async () => {
    const key = newKey()
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    await commitFile(s.cwd, 'made-there.txt')
    await host.reports(s)
    await until(async () => expect((await reportOf(key)).state.at).toBe('done'))
    host.short.folders = true
    expect(code(await laptop('placements-release', { key }))).toEqual([409, 'PLACEMENT_BUSY'])
    // Nothing of it is let go: the result can still be asked for
    expect((await laptop('placements-fetch', { key, index: 0 })).status).toBe(200)
    host.short.folders = false
    expect(await laptop('placements-release', { key })).toEqual({ status: 200, body: { released: true } })
    await expect(fs.stat(s.cwd)).rejects.toThrow()
  })

  it('is told though it could not be written down here, and with what the clock here says', async () => {
    const key = newKey()
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    // Its file cannot be replaced: a folder is in its place
    const at = path.join(host.folders.profileDir, 'placements', key, 'result.json')
    await fs.mkdir(path.join(at, 'x'), { recursive: true })
    await commitFile(host.starts[0].cwd, 'made-there.txt')
    await host.reports(host.starts[0])
    await until(async () => expect((await reportOf(key)).state.at).toBe('done'))
    expect((await laptop('placements-fetch', { key, index: 0 })).status).toBe(200)
    expect(host.logs.some((l) => l.includes(key.slice(0, 12)) && l.includes('was not written'))).toBe(true)
    const waited = await laptop('placements-wait', { keys: [{ key }], timeoutMs: 0 })
    expect(Math.abs(Date.parse(waited.body.now as string) - Date.now())).toBeLessThan(60_000)
  })

  it('keeps a render the project ignores when its folder is let go', async () => {
    const key = newKey()
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    await commitFile(s.cwd, '.gitignore', 'out/\n')
    await fs.mkdir(path.join(s.cwd, 'out'))
    await fs.writeFile(path.join(s.cwd, 'out', 'intro.mp4'), 'a film')
    await host.reports(s)
    await until(async () => expect((await reportOf(key)).state.at).toBe('done'))
    expect((await laptop('placements-fetch', { key, index: 0 })).status).toBe(200)
    expect(await laptop('placements-release', { key })).toEqual({ status: 200, body: { released: true } })
    await expect(fs.stat(s.cwd)).rejects.toThrow()
    expect(await fs.readFile(path.join(keptDirOf(s.cwd), 'out', 'intro.mp4'), 'utf8')).toBe('a film')
    // The computer that handed it over reads it by the work's key, and is told no folder of this one
    const listed = await laptop('placements-media', { key })
    expect(listed).toEqual({ status: 200, body: { total: 1, cut: false, files: [{ rel: 'out/intro.mp4', kind: 'video', size: 6, mtimeMs: expect.any(Number), kept: true }] } })
    const piece = { key, file: 'out/intro.mp4', offset: 2, length: 100 }
    const r = await laptop('placements-media-chunk', piece)
    expect(Buffer.from(r.body.base64 as string, 'base64').toString()).toBe('film')
    expect(r.body).toMatchObject({ size: 6, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(code(await laptop('placements-media-chunk', { ...piece, since: { identity: 'other', size: 6 } }))).toEqual([409, 'FILE_REPLACED'])
    expect(code(await laptop('placements-media-chunk', { ...piece, file: '.gitignore' }))).toEqual([400, 'NOT_MEDIA'])
    for (const cmd of ['placements-media', 'placements-media-chunk']) {
      expect(code(await laptop(cmd, { ...piece, key: newKey() })), cmd).toEqual([404, 'PLACEMENT_UNKNOWN'])
      expect((await laptop(cmd, { ...piece, key: '../x' })).status, cmd).toBe(400)
    }
    // It goes with the Run's record, which says so first
    const { jobId } = host.orch.internalDeps().getState().runs[0]
    expect(await host.ok('runs-kept', { id: jobId })).toEqual({ files: 1, bytes: 6 })
    await host.ok('run-delete', { id: jobId })
    await until(async () => expect(await fs.stat(keptDirOf(s.cwd)).catch(() => null)).toBeNull())
  })

  it('of a failed task comes back the same way, and one that made no commit has no bundle', async () => {
    const failed = newKey()
    await hand(failed)
    await until(() => expect(host.starts).toHaveLength(1))
    const half = await commitFile(host.starts[0].cwd, 'half.txt')
    await fs.writeFile(path.join(host.starts[0].cwd, 'since.txt'), 'not committed')
    await host.reports(host.starts[0], 'failed', 'It does not build.')
    const { state } = await reportOf(failed)
    expect(state).toMatchObject({ at: 'done', outcome: 'failed', evidence: { head: half, report: 'It does not build.', limitations: ['1 changed file was left uncommitted there'] } })
    expect((await laptop('placements-fetch', { key: failed, index: 0 })).body).toMatchObject({ total: 1 })
    // Its folder holds what nobody committed, so it stays
    expect(await laptop('placements-release', { key: failed })).toEqual({ status: 200, body: { released: true, kept: 'dirty' } })
    await fs.stat(host.starts[0].cwd)

    const none = newKey()
    const n = host.starts.length
    await hand(none)
    await until(() => expect(host.starts).toHaveLength(n + 1))
    await host.reports(host.starts[n])
    await until(async () => expect((await reportOf(none)).state.at).toBe('done'))
    expect(await evidence(none)).toMatchObject({ head: base, changedPaths: [] })
    expect((await laptop('placements-fetch', { key: none, index: 0 })).body).toEqual({ total: 0 })
  })

  it('waits for an answer, which comes from the computer that handed it over', async () => {
    const key = newKey()
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    const asked = await host.ok('ask', { taskId: s.taskId, dispatchId: s.dispatchId, question: 'Tabs or spaces?', options: 'tabs,spaces', timeoutMs: 1 }, s.sessionId)
    const { state } = await reportOf(key)
    expect(state).toMatchObject({ at: 'question', text: 'Tabs or spaces?', options: ['tabs', 'spaces'], who: 'coordinator' })
    const questionId = state.at === 'question' ? state.questionId : ''
    expect(asked).toMatchObject({ questionId })
    expect(code(await laptop('placements-answer', { key, questionId: 'msg_x', answer: 'tabs' }))).toEqual([404, 'PLACEMENT_UNKNOWN'])
    expect((await laptop('placements-answer', { key, questionId, answer: 'tabs' })).status).toBe(200)
    expect(host.state().messages.find((m) => m.id === questionId)).toMatchObject({ answerBody: 'tabs' })
    // The answer was lost on the way and is sent again; another one comes too late
    expect((await laptop('placements-answer', { key, questionId, answer: 'tabs' })).status).toBe(200)
    expect(code(await laptop('placements-answer', { key, questionId, answer: 'spaces' }))).toEqual([409, 'PLACEMENT_ANSWERED'])

    const next = newKey()
    const made = await handHeld(next)
    const gate = await host.ok('gate-create', { task: made.body.taskId, question: 'Go on?' })
    expect((await reportOf(next)).state).toMatchObject({ at: 'question', questionId: gate.id, text: 'Go on?', who: 'person' })
    // Not the other one's to answer
    expect(code(await laptop('placements-answer', { key, questionId: gate.id, answer: 'yes' }))).toEqual([404, 'PLACEMENT_UNKNOWN'])
    expect((await laptop('placements-answer', { key: next, questionId: gate.id, answer: 'yes' })).status).toBe(200)
    expect((await laptop('placements-answer', { key: next, questionId: gate.id, answer: 'yes' })).status).toBe(200)
    expect(code(await laptop('placements-answer', { key: next, questionId: gate.id, answer: 'no' }))).toEqual([409, 'PLACEMENT_ANSWERED'])
  })

  it('leaves the other work of the same repository alone when one is deleted', async () => {
    const [one, two] = [newKey(), newKey()]
    const a = await hand(one)
    await hand(two)
    await until(() => expect(host.starts).toHaveLength(2))
    await host.ok('runs-stop', { id: a.body.runId })
    await host.ok('run-delete', { id: a.body.jobId })
    expect((await reportOf(one)).state).toEqual({ at: 'gone' })
    expect((await reportOf(two)).state).toEqual({ at: 'working' })
    // Its commit is let go when the one who sent it hears of it
    expect(await laptop('placements-release', { key: one })).toEqual({ status: 200, body: { released: true } })
    expect(refs(there)).toBe(`refs/astera/placed/${two}/base`)
  })
})

describe('work whose computer does not ask for it any more', { timeout: 60_000 }, () => {
  /** As if `ago` ms had passed since it was last asked for. */
  const silentFor = async (key: string, ago: number): Promise<void> => {
    const deps = host.orch.internalDeps()
    const s = deps.getState()
    const at = new Date(Date.now() - ago).toISOString()
    await deps.setState({ ...s, placements: s.placements!.map((p) => (p.key === key ? { ...p, at, askedAt: at } : p)) })
  }

  it('is finished as far as it is, and nothing more is started of it until it is asked for again', async () => {
    const key = newKey()
    await hand(key, { checkIds: ['seed:npm:test'], convergence: { maxFixAttempts: 2 } })
    await until(() => expect(host.starts).toHaveLength(1))
    await silentFor(key, LEASE_MS + 1)
    await host.reports(host.starts[0])
    await until(() => expect(host.checks()).toBe(1))
    host.endCheck(1)
    await until(() => expect(host.state().dispatches.at(-1)).toMatchObject({ repair: 'check-failure' }))
    await host.settle()
    await host.wiring.driving.tick()
    expect(host.starts).toHaveLength(1)
    expect((await host.orch.internalDeps().gateFigures?.()) ?? null).not.toBeNull()
    await reportOf(key)
    await host.wiring.driving.tick()
    await until(() => expect(host.starts).toHaveLength(2))
    expect((await reportOf(key)).state).toMatchObject({ at: 'repairing', n: 1, of: 2 })
  })

  it('has its worker decide for itself, and still asks a person what a person must say', async () => {
    const [key, next] = [newKey(), newKey()]
    await hand(key)
    await until(() => expect(host.starts).toHaveLength(1))
    const [s] = host.starts
    await host.ok('ask', { taskId: s.taskId, dispatchId: s.dispatchId, question: 'Tabs or spaces?', timeoutMs: 1 }, s.sessionId)
    const made = await handHeld(next)
    await host.ok('gate-create', { task: made.body.taskId, question: 'Go on?' })
    await host.wiring.driving.tick()
    expect((await reportOf(key)).state).toMatchObject({ at: 'question', text: 'Tabs or spaces?' })
    const asked = host.state().messages.find((m) => m.type === 'question')!
    const deps = host.orch.internalDeps()
    const long = new Date(Date.now() - UNHEARD_MS - 1).toISOString()
    await deps.setState({ ...deps.getState(), messages: deps.getState().messages.map((m) => (m.id === asked.id ? { ...m, createdAt: long } : m)) })
    await silentFor(key, UNHEARD_MS + 1)
    await silentFor(next, UNHEARD_MS + 1)
    await host.wiring.driving.tick()
    await until(() => expect(host.state().messages.find((m) => m.id === asked.id)).toMatchObject({ answerBody: NO_COORDINATOR_ANSWER }))
    expect((await reportOf(next)).state).toMatchObject({ at: 'question', text: 'Go on?' })
  })
})

describe('what a Host clears away when it starts', { timeout: 60_000 }, () => {
  it('is the files of work it was never told to start, once they are a day old, and of work that is over', async () => {
    const root = path.join(host.folders.profileDir, 'placements')
    const [running, fresh, old] = [newKey(), newKey(), newKey()]
    await hand(running)
    const b = await packed()
    await upload(fresh, b, 0)
    await upload(old, b, 0)
    const longAgo = new Date(Date.now() - 25 * 3_600_000)
    await fs.utimes(path.join(root, old), longAgo, longAgo)
    await host.stop()
    host = await startTestHost({ name: 'box', at: host.folders }, cleanups)
    await host.orch.sweepPlacements()
    expect((await fs.readdir(root)).sort()).toEqual([running, fresh].sort())
    expect(refs(there)).toBe(`refs/astera/placed/${running}/base`)
  })
})
