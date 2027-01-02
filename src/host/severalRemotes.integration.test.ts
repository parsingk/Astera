// One Job whose Tasks run on more than one computer (parent spec RW-45, RW-46; several-remotes design §18): three Hosts, paired,
// each over its own clone, with a real Gateway between them and real git. Only the workers and the checks' processes are not
// started: the test says what they did.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import type { Dispatch, Task } from '../core/orchestration/types'
import { removeFixture } from '../core/testFixtures'
import { gitSync, makeRepo, tempDir } from '../core/worktrees/testRepo'
import { commitFile, startTestHost, until, type Start, type TestHost } from './placements/testHost'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

let desk: TestHost, box: TestHost, studio: TestHost
/** The repository here, and its clone on each of the others. */
let repo: string, clones: Record<string, string>
const head = (dir: string, ref = 'HEAD'): string => gitSync(dir, ['rev-parse', ref])
const files = (dir: string, ref = 'HEAD'): string[] => gitSync(dir, ['ls-tree', '-r', '--name-only', ref]).split('\n').sort()

beforeEach(async () => {
  repo = await makeRepo('astera-several-desk-')
  await commitFile(repo, 'shared.txt')
  const dir = await tempDir('astera-several-boxes-')
  cleanups.push(async () => {
    for (const d of [repo, dir]) await removeFixture(d)
  })
  clones = {}
  const boxes: TestHost[] = []
  for (const name of ['build-box', 'studio']) {
    clones[name] = path.join(dir, name)
    gitSync(repo, ['clone', '-q', repo, clones[name]])
    for (const k of ['user.name', 'user.email']) gitSync(clones[name], ['config', k, gitSync(repo, ['config', k])])
    const host = await startTestHost({ name, gateway: {} }, cleanups)
    await host.addProject(clones[name])
    boxes.push(host)
  }
  ;[box, studio] = boxes
  // What the others do not have: a Task there starts from it all the same
  await commitFile(repo, 'since.txt')
  desk = await startTestHost({ name: 'desk', remotes: true }, cleanups)
  await desk.addProject(repo)
  await desk.pair(box)
  await desk.pair(studio)
}, 90_000)

/** A Job on all three, which Astera drives, with a Task on each named computer; started. Answers its Tasks by title. */
const begin = async (tasks: Array<{ title: string; on: string; deps?: string[]; validate?: string }>): Promise<{ runId: string; task(title: string): Task }> => {
  const job = (await desk.ok('jobs-create', { objective: 'one result', cwd: repo, concurrency: 4, computers: 'here,build-box,studio' })).id as string
  const ids: Record<string, string> = {}
  for (const { title, on, deps, validate } of tasks)
    ids[title] = (
      await desk.ok('tasks-add', {
        job, title, spec: `do ${title}`, account: 'acc_claude', on, ...(deps ? { deps: deps.map((d) => ids[d]) } : {}), ...(validate ? { validate } : {})
      })
    ).id as string
  const runId = (await desk.ok('jobs-run', { id: job })).id as string
  return { runId, task: (title) => desk.state().tasks.find((t) => t.runId === runId && t.title === title)! }
}
const attempts = (t: Task): Dispatch[] => desk.state().dispatches.filter((d) => d.taskId === t.id)
/** The worker a computer started for the Task of that title, once it has. */
const workerOn = (host: TestHost, title: string, n = 1): Promise<Start> =>
  until(() => {
    const mine = host.starts.filter((s) => host.state().tasks.find((t) => t.id === s.taskId)?.title === title)
    expect(mine.length, `${host.name}: ${title}\n${desk.logs.slice(-8).join('\n')}`).toBeGreaterThanOrEqual(n)
    return mine[n - 1]
  })
const remoteOf = (t: Task): NonNullable<Dispatch['remote']> => attempts(t).at(-1)!.remote!
/** The `n`th such call of the other computers is not answered before `release`. */
const hold = (host: TestHost, cmd: string, n: number): { came: Promise<void>; release(): void } => {
  const real = host.orch.call
  let left = n
  let arrive = (): void => {}
  let release = (): void => {}
  const came = new Promise<void>((r) => (arrive = r))
  const free = new Promise<void>((r) => (release = r))
  host.orch.call = async (c) => {
    if (c.cmd === cmd && --left === 0) {
      arrive()
      await free
    }
    return await real(c)
  }
  cleanups.push(() => release())
  return { came, release: () => release() }
}
/** The worker commits one file and says it is done. */
const finish = async (host: TestHost, s: Start, file: string, body = file): Promise<void> => {
  await commitFile(s.cwd, file, body)
  await host.reports(s)
}
const completed = (t: () => Task): Promise<void> => until(() => expect(t().status, desk.logs.slice(-8).join('\n')).toBe('completed'))

describe('one Job on more than one computer', { timeout: 120_000 }, () => {
  it('RW-45: a task here and one on each of two others start from the same commit and end in one result', async () => {
    const { runId, task } = await begin([
      { title: 'here', on: 'here' }, { title: 'there', on: 'build-box' }, { title: 'elsewhere', on: 'studio' },
      { title: 'last', on: 'studio', deps: ['here', 'there', 'elsewhere'] }
    ])
    const base = head(repo)
    const starts = [[desk, await workerOn(desk, 'here')], [box, await workerOn(box, 'there')], [studio, await workerOn(studio, 'elsewhere')]] as const
    for (const [host, s] of starts) expect(head(s.cwd), host.name).toBe(base)
    expect([box.starts.length, studio.starts.length]).toEqual([1, 1])
    for (const [i, [host, s]] of starts.entries()) await finish(host, s, `${['here', 'there', 'elsewhere'][i]}.txt`)
    // The one after them has the work of all three, two of which came from other computers
    const last = await workerOn(studio, 'last')
    expect(files(last.cwd)).toEqual(expect.arrayContaining(['elsewhere.txt', 'here.txt', 'since.txt', 'there.txt']))
    await finish(studio, last, 'last.txt')
    await completed(() => task('last'))
    for (const title of ['there', 'elsewhere', 'last']) {
      const [d, ...more] = attempts(task(title))
      expect(more).toEqual([])
      expect(d.remote?.result, title).toMatchObject({ head: expect.stringMatching(/^[0-9a-f]{40}$/), report: 'It is done.' })
      expect(head(repo, d.remote!.branch!), title).toBe(d.remote!.result!.head)
    }
    expect((await desk.cli('run-merge', { run: runId })).status).toBe(200)
    expect(files(repo)).toEqual(expect.arrayContaining(['elsewhere.txt', 'here.txt', 'last.txt', 'there.txt']))
  })

  it('shows what a Task rendered there after its folder went, also where the project ignores it, and names a computer that is off', async () => {
    const { task } = await begin([{ title: 'there', on: 'build-box' }])
    const s = await workerOn(box, 'there')
    await commitFile(s.cwd, '.gitignore', 'out/\n')
    await fs.mkdir(path.join(s.cwd, 'out'))
    await fs.writeFile(path.join(s.cwd, 'out', 'intro.mp4'), 'a film')
    await box.reports(s)
    await completed(() => task('there'))
    await until(async () => expect(await fs.stat(s.cwd).catch(() => null)).toBeNull())
    const { id } = task('there')
    expect(await desk.ok('tasks-media', { id })).toEqual({ total: 1, cut: false, files: [{ rel: 'out/intro.mp4', kind: 'video', size: 6, mtimeMs: expect.any(Number), kept: true }] })
    const piece = { id, file: 'out/intro.mp4', offset: 0, length: 100 }
    expect(Buffer.from((await desk.ok('tasks-media-chunk', piece)).base64 as string, 'base64').toString()).toBe('a film')
    await box.unplug()
    expect(await desk.cli('tasks-media', { id })).toMatchObject({ status: 503, body: { code: 'RUNTIME_OFFLINE', on: 'build-box' } })
  })

  it('RW-46: a computer lost in the middle keeps nothing else waiting, and its result is taken once when it is back', async () => {
    const { task } = await begin([{ title: 'there', on: 'build-box' }, { title: 'elsewhere', on: 'studio' }, { title: 'last', on: 'here', deps: ['there', 'elsewhere'] }])
    const s = await workerOn(box, 'there')
    await box.unplug()
    await until(() => expect(remoteOf(task('there'))).toMatchObject({ phase: 'placed', lostAt: expect.any(String) }))
    await finish(studio, await workerOn(studio, 'elsewhere'), 'elsewhere.txt')
    await completed(() => task('elsewhere'))
    // It goes on with its work, which nobody here hears of
    await finish(box, s, 'there.txt')
    await desk.settle()
    expect([task('there').status, task('last').status]).toEqual(['dispatched', 'pending'])
    await box.plug()
    await completed(() => task('there'))
    const last = await workerOn(desk, 'last')
    expect(files(last.cwd)).toEqual(expect.arrayContaining(['elsewhere.txt', 'there.txt']))
    expect(attempts(task('there'))).toHaveLength(1)
    expect(remoteOf(task('there'))).not.toHaveProperty('lostAt')
    expect(box.starts).toHaveLength(1)
  })

  it('RW-46: a task moved while its computer is away is done elsewhere, and what that computer made is not taken', async () => {
    const { runId, task } = await begin([{ title: 'there', on: 'build-box' }])
    const s = await workerOn(box, 'there')
    await box.unplug()
    await until(() => expect(remoteOf(task('there')).lostAt).toBeDefined())
    await finish(box, s, 'late.txt')
    await desk.ok('tasks-move', { task: task('there').id, on: 'studio', account: 'acc_claude' })
    await finish(studio, await workerOn(studio, 'there'), 'there.txt')
    await completed(() => task('there'))
    await box.plug()
    // It is told to stop, and to clear away what nobody will take
    await until(() => expect(desk.state().owedStops ?? []).toEqual([]))
    await desk.settle()
    const [lost, done, ...more] = attempts(task('there'))
    expect(more).toEqual([])
    expect(lost.remote).not.toHaveProperty('result')
    expect(done.outcome).toBe('succeeded')
    expect((await desk.cli('run-merge', { run: runId })).status).toBe(200)
    expect(files(repo)).toContain('there.txt')
    expect(files(repo)).not.toContain('late.txt')
    expect(gitSync(repo, ['log', '--all', '--format=%s']).split('\n')).not.toContain('late.txt')
  })

  it('goes on after that computer’s Astera ended between two pieces, and right after it took the work: one Job there', async () => {
    // More than one piece of 700 KiB, which nothing makes smaller
    await fs.writeFile(path.join(repo, 'film.bin'), randomBytes(1_600_000))
    gitSync(repo, ['add', 'film.bin'])
    gitSync(repo, ['commit', '-m', 'film.bin'])
    const restart = async (): Promise<void> => {
      await box.stop()
      box = await startTestHost({ name: 'build-box', gateway: { port: box.port }, at: box.folders }, cleanups)
    }
    const second = hold(box, 'placements-upload', 2)
    const { task } = await begin([{ title: 'there', on: 'build-box' }])
    await second.came
    await restart()
    const waits = hold(box, 'placements-wait', 1)
    await waits.came
    const { jobId } = remoteOf(task('there'))
    await restart()
    await until(() => expect(box.state().dispatches.filter((d) => !d.endedAt)).toHaveLength(1))
    const s = box.starts.at(-1) ?? (await workerOn(box, 'there'))
    expect(files(s.cwd)).toContain('film.bin')
    await finish(box, s, 'there.txt')
    await completed(() => task('there'))
    expect(box.state().jobs.map((j) => j.id)).toEqual([jobId])
    expect(attempts(task('there'))).toHaveLength(1)
  })

  it('goes on after this computer’s Astera ended while it sent, waited or fetched: one Job there, one result here', async () => {
    const restart = async (): Promise<void> => {
      await desk.stop()
      desk = await startTestHost({ name: 'desk', remotes: true, at: desk.folders }, cleanups)
      // Whoever starts it asks it something, which is when it reads its Jobs
      await desk.ok('jobs-list', {})
    }
    const sends = hold(box, 'placements-start', 1)
    const { task } = await begin([{ title: 'there', on: 'build-box' }])
    await sends.came
    expect(remoteOf(task('there')).phase).toBe('sending')
    await restart()
    sends.release()
    const s = await workerOn(box, 'there')
    await until(() => expect(remoteOf(task('there')).phase).toBe('placed'))
    await restart()
    const fetches = hold(box, 'placements-fetch', 1)
    await finish(box, s, 'there.txt')
    await fetches.came
    expect(remoteOf(task('there')).phase).toBe('fetching')
    await restart()
    fetches.release()
    await completed(() => task('there'))
    expect(files(repo, remoteOf(task('there')).branch)).toContain('there.txt')
    expect(attempts(task('there'))).toHaveLength(1)
    expect(box.state().jobs).toHaveLength(1)
    expect(box.starts).toHaveLength(1)
  })

  it('starts there whatever state its folder is in: a shallow clone, on no branch, with changes nobody committed', async () => {
    const dir = clones['build-box']
    await removeFixture(dir)
    gitSync(repo, ['clone', '-q', '--depth', '1', pathToFileURL(repo).href, dir])
    for (const k of ['user.name', 'user.email']) gitSync(dir, ['config', k, gitSync(repo, ['config', k])])
    gitSync(dir, ['checkout', '-q', '--detach'])
    await fs.writeFile(path.join(dir, 'shared.txt'), 'mine')
    await fs.writeFile(path.join(dir, 'left.txt'), 'mine')
    const base = await commitFile(repo, 'later.txt')
    const { task } = await begin([{ title: 'there', on: 'build-box' }])
    const s = await workerOn(box, 'there')
    expect(head(s.cwd)).toBe(base)
    expect(await fs.readFile(path.join(s.cwd, 'shared.txt'), 'utf8')).toBe('shared.txt')
    await finish(box, s, 'there.txt')
    await completed(() => task('there'))
    expect(files(repo, remoteOf(task('there')).branch)).not.toContain('left.txt')
    expect(await fs.readFile(path.join(dir, 'shared.txt'), 'utf8')).toBe('mine')
  })

  it('leaves the other Job of the same computer alone when one is deleted in the middle', async () => {
    const one = await begin([{ title: 'first', on: 'build-box' }])
    const two = await begin([{ title: 'second', on: 'build-box' }])
    const [first, s] = [await workerOn(box, 'first'), await workerOn(box, 'second')]
    await until(() => expect([remoteOf(one.task('first')).phase, remoteOf(two.task('second')).phase]).toEqual(['placed', 'placed']))
    await desk.ok('runs-stop', { id: one.runId })
    await desk.ok('run-delete', { id: one.runId })
    await until(() => expect(desk.state().owedStops ?? []).toEqual([]))
    // Its folder is gone from there; what is kept is the record that it was stopped
    const ends = ({ taskId }: Start): unknown => box.state().dispatches.filter((d) => d.taskId === taskId).map((d) => [d.closedBy, d.endedAt !== undefined])
    expect([ends(first), ends(s)]).toEqual([[['stop', true]], [[undefined, false]]])
    await expect(fs.stat(first.cwd)).rejects.toThrow()
    await finish(box, s, 'second.txt')
    await completed(() => two.task('second'))
    expect(files(repo, remoteOf(two.task('second')).branch)).toContain('second.txt')
  })
})
