// The driver of work on another computer. The other computer is a fake that answers as host/placements does; the two repositories,
// the commits and what carries them are real.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRemoteWorks, withBreak, type RemoteWorks } from './remoteWork'
import { makeBundle, reachableOf, sha256Of, takeBundle } from './commitBundle'
import { planCancel } from '../cancelTask'
import { handleCommand, type OrchServerDeps } from '../command'
import { NO_COORDINATOR_ANSWER, unattendedQuestions } from '../inbox'
import { stampRemoteWork } from '../remotePlacement'
import { createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from '../state'
import { BREAKS_KEPT, type Outcome, type PlacementEvidence, type PlacementState, type RemoteWork } from '../types'
import { HOST_CALLER } from '../../host/driver'
import { RemoteError } from '../../remote/client'
import { PIECE_BYTES, PLACEMENT_WAIT_MAX, type PlacementNews, type PlacementOrder } from '../../remote/placements'
import { gitSync, makeRepo, tempDir } from '../../worktrees/testRepo'
import { createPlacementFiles, type PlacementFiles } from '../../../host/placements/store'

const NOW = '2026-12-28T09:00:00.000Z'
const LATER = '2026-12-28T09:05:00.000Z'
const KEY = `plc_${'a'.repeat(32)}`
const BOX = 'rt_box'
type Reply = { status: number; body: unknown }

const unwrap = <T>(r: { ok: true; state: OrchState; value: T } | { ok: false; error: string }): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(r.error)
  return r
}
const head = (dir: string, ref = 'HEAD'): string => gitSync(dir, ['rev-parse', ref])
const commit = async (dir: string, file: string, body: string | Buffer = file): Promise<string> => {
  await fs.writeFile(path.join(dir, file), body)
  gitSync(dir, ['add', file])
  gitSync(dir, ['commit', '-q', '-m', file])
  return head(dir)
}
const refs = (dir: string): string => gitSync(dir, ['for-each-ref', '--format=%(refname)', 'refs/astera'])
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => unknown, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  for (;;) {
    try {
      const r = await f()
      if (r !== false) return
      if (Date.now() > end) throw new Error('not yet')
    } catch (e) {
      if (Date.now() > end) throw e
    }
    await sleep(10)
  }
}

/** Another computer with a clone of the repository, answering the commands as its Host does. */
function computer(clone: string, files: PlacementFiles) {
  const box = {
    clone,
    calls: [] as { cmd: string; args: Record<string, unknown> }[],
    /** The code its link fails with; null while it answers. */
    down: null as string | null,
    /** Fails the next call of a command: before it is carried out, or after. */
    cut: null as { cmd: string; after: boolean } | null,
    /** What the next calls of a command answer instead, in turn. */
    say: {} as Record<string, Reply[]>,
    work: null as { order: PlacementOrder; state: PlacementState; news: PlacementNews[]; result?: { bundle: Buffer; sha256: string } } | null,
    jobs: 0,
    /** What its clock says, with an answer to a wait. */
    clock: undefined as string | undefined,
    stopped: false,
    released: false,
    answers: [] as [questionId: string, answer: string, as: string | undefined][],
    names: (): string[] => box.calls.map((c) => c.cmd),
    async does(file: string | null, outcome: Outcome = 'succeeded', body: string | Buffer = 'work'): Promise<string> {
      const base = box.work!.order.base
      gitSync(clone, ['checkout', '-q', '--detach', base])
      const at = file === null ? base : await commit(clone, file, body)
      const evidence: PlacementEvidence = {
        runtimeId: BOX, projectId: 'prj_box', jobId: 'job_box', runId: 'run_box', taskId: 'tsk_box', revision: 1, base, head: at,
        report: outcome === 'succeeded' ? 'It works.\nAll of it.' : 'It does not build.', changedPaths: file === null ? [] : [file],
        checks: [{ configId: 'c1', name: 'npm test', status: outcome === 'succeeded' ? 'passed' : 'failed' }], startedAt: NOW, finishedAt: LATER, limitations: []
      }
      if (file !== null) {
        const out = path.join(await tempDir('astera-remote-out-'), 'result.bundle')
        await makeBundle({ root: clone, commit: at, known: [base], file: out })
        box.work!.result = { bundle: await fs.readFile(out), sha256: await sha256Of(out) }
      }
      box.work!.state = { at: 'done', outcome, evidence }
      return at
    }
  }
  const answer = async (cmd: string, args: Record<string, unknown>, as?: string): Promise<Reply> => {
    const ok = (body: unknown): Reply => ({ status: 200, body })
    const said = box.say[cmd]?.shift()
    if (said) return said
    switch (cmd) {
      case 'projects-list':
        return ok([])
      case 'placements-match': {
        const commits = await reachableOf(clone, args.commits as string[])
        return ok({ projects: commits.length > 0 ? [{ projectId: 'prj_box', name: 'app', commits }] : [] })
      }
      case 'placements-upload':
        return ok({ held: await files.put(args.key as string, args.sha256 as string, args.index as number, Buffer.from(args.data as string, 'base64')) })
      case 'placements-start': {
        const order = args.order as PlacementOrder
        if (!box.work) {
          if (order.bundle) {
            const { sha256, pieces } = order.bundle
            const file = await files.join(args.key as string, sha256, pieces)
            if (!file) return { status: 409, body: { error: 'pieces', code: 'PLACEMENT_PIECES', held: await files.held(args.key as string, sha256) } }
            await takeBundle({ root: clone, file, sha256, ref: 'refs/heads/base', head: order.base })
          }
          box.work = { order, state: { at: 'working' }, news: [] }
          box.jobs++
        }
        return ok({ jobId: 'job_box', runId: 'run_box', taskId: 'tsk_box' })
      }
      case 'placements-wait': {
        const end = Date.now() + Math.min(args.timeoutMs as number, 300)
        for (;;) {
          const w = box.work
          if (box.down !== null || Date.now() > end || !w) return ok({ changed: [] })
          const [ask] = args.keys as { key: string; seen?: string; after?: string }[]
          const news = w.news.slice(w.news.findIndex((n) => n.id === ask.after) + 1)
          const digest = JSON.stringify(w.state)
          if (digest !== ask.seen || news.length > 0) return ok({ changed: [{ key: ask.key, digest, state: w.state, jobId: 'job_box', runId: 'run_box', taskId: 'tsk_box', sessionId: 'ses_box', news }], now: box.clock ?? LATER })
          await sleep(5)
        }
      }
      case 'placements-fetch': {
        const r = box.work?.result
        if (!r) return ok({ total: 0 })
        const index = args.index as number
        const total = Math.ceil(r.bundle.length / PIECE_BYTES)
        return ok({ total, sha256: r.sha256, bytes: r.bundle.length, index, data: r.bundle.subarray(index * PIECE_BYTES, (index + 1) * PIECE_BYTES).toString('base64') })
      }
      case 'placements-answer':
        box.answers.push([args.questionId as string, args.answer as string, as])
        box.work!.state = { at: 'working' }
        return ok({ answered: true })
      case 'placements-stop':
        box.stopped = true
        return ok({ stopped: true })
      case 'placements-release':
        box.released = true
        return ok({ released: true })
      default:
        throw new Error(`the other computer knows no ${cmd}`)
    }
  }
  const call = async (_runtimeId: string, cmd: string, args: Record<string, unknown>, o?: { as?: 'person' }): Promise<Reply | RemoteError> => {
    box.calls.push({ cmd, args })
    const gone = (code = box.down ?? 'RUNTIME_OFFLINE'): RemoteError => new RemoteError(code, `no answer: ${code}`)
    if (box.down !== null) return gone()
    const cut = box.cut?.cmd === cmd ? box.cut : null
    if (cut) {
      box.cut = null
      if (cut.after) await answer(cmd, args)
      return gone('RUNTIME_OFFLINE')
    }
    const r = await answer(cmd, args, o?.as)
    return box.down !== null ? gone() : r
  }
  return Object.assign(box, { call })
}

let here: string, box: ReturnType<typeof computer>, state: OrchState, taskId: string, works: RemoteWorks, files: PlacementFiles
let logs: string[], answered: number, drives: boolean, room: number
/** When this computer last reached the remote before this Host started, as the pairing has it. */
let seen: string | null
const drivers: RemoteWorks[] = []

const commitState = async (next: OrchState): Promise<void> => void (state = stampRemoteWork(state, next, LATER))
const driver = (): RemoteWorks => {
  const deps = { getState: () => state, setState: commitState, now: () => LATER, lang: () => 'en' as const } as unknown as OrchServerDeps
  const w = createRemoteWorks({
    getState: () => state,
    setState: commitState,
    now: () => LATER,
    log: (m) => logs.push(m),
    lang: () => 'ko',
    handle: (cmd, args) => handleCommand(deps, { sessionId: HOST_CALLER }, cmd, args),
    call: box.call,
    versionOf: () => '1.5.12',
    seenAt: async () => seen,
    files,
    mayWork: () => drives,
    fits: async (bytes) => bytes <= room,
    onAnswer: () => void answered++,
    retryMs: 20
  })
  drivers.push(w)
  return w
}
const dispatch = () => state.dispatches[0]
const remote = (): RemoteWork => dispatch().remote!
const task = () => state.tasks.find((t) => t.id === taskId)!
const gate = (): string | undefined => state.gates.find((g) => g.status === 'open')?.question

let clone: string
beforeAll(async () => {
  here = await makeRepo('astera-remote-here-')
  await commit(here, 'shared.txt')
  clone = path.join(await tempDir('astera-remote-there-'), 'clone')
  gitSync(here, ['clone', '-q', here, clone])
  for (const k of ['user.name', 'user.email']) gitSync(clone, ['config', k, gitSync(here, ['config', k])])
  gitSync(here, ['checkout', '-q', '-b', 'run'])
  gitSync(here, ['config', 'branch.run.base', 'main'])
  await commit(here, 'before.txt')
}, 60_000)
const branches = (): string[] => gitSync(here, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/Test-User']).split('\n').filter((b) => b !== '')
/** Both repositories as they were before an attempt. */
const fresh = (): void => {
  if (branches().length > 0) gitSync(here, ['branch', '-q', '-D', ...branches()])
  for (const ref of refs(here).split('\n').filter((r) => r !== '')) gitSync(here, ['update-ref', '-d', ref])
  gitSync(clone, ['checkout', '-q', 'main'])
  gitSync(clone, ['update-ref', '-d', 'refs/heads/base'])
}
beforeEach(async () => {
  fresh()
  const made = path.join(await tempDir('astera-remote-files-'), 'f')
  files = createPlacementFiles(path.join(made, 'out'))
  box = computer(clone, createPlacementFiles(path.join(made, 'in')))
  logs = []
  answered = 0
  drives = true
  room = Infinity
  seen = null
  const job = unwrap(createJob(emptyState(), { objective: 'o', cwd: here, computers: { here: true, remotes: [{ runtimeId: BOX, projectId: 'prj_box' }] } }, NOW))
  const planned = unwrap(createTask(job.state, { jobId: job.value.id, title: 'Fix the parser', spec: 'Mend it.', deps: [], placement: { runtimeId: BOX, accountIds: ['acc_box'], checkIds: ['npm:test'], by: 'agent' } }, NOW))
  const run = unwrap(startJobRun(planned.state, job.value.id, NOW))
  taskId = run.state.tasks.find((t) => t.runId === run.value.id)!.id
  const opened = unwrap(openDispatch(run.state, { taskId, provider: 'claude', accountId: '', sessionId: `remote:${KEY}`, cwd: here, specPath: '' }, NOW))
  const placed: RemoteWork = { key: KEY, runtimeId: BOX, computer: 'build-box', base: head(here), phase: 'sending' }
  state = { ...opened.state, dispatches: opened.state.dispatches.map((d) => ({ ...d, remote: placed })) }
  works = driver()
})
afterEach(async () => {
  for (const w of drivers.splice(0)) {
    w.dispose()
    await w.idle()
  }
})

// Real git on temp repositories, a dozen processes a case
describe('a task’s work on another computer', { timeout: 60_000 }, () => {
  const begun = () => until(() => expect(remote().state).toBeDefined())
  const over = () => until(() => expect(dispatch().endedAt ?? dispatch().outcome).toBeDefined())
  const settled = async () => {
    await over()
    await until(async () => expect([state.owedStops ?? [], refs(here), box.released, await files.keys()]).toEqual([[], '', true, []]))
  }

  it('is sent with the commits it lacks, followed, and comes back as a branch', async () => {
    const base = head(here)
    works.start({ dispatchId: dispatch().id })
    await begun()
    expect(remote()).toMatchObject({ phase: 'placed', jobId: 'job_box', runId: 'run_box', taskId: 'tsk_box', sessionId: 'ses_box', state: { at: 'working' } })
    expect(box.work!.order).toEqual({ projectId: 'prj_box', base, title: 'Fix the parser', spec: 'Mend it.', accountIds: ['acc_box'], checkIds: ['npm:test'], bundle: { sha256: expect.any(String), pieces: 1 } })
    expect(refs(here)).toBe(`refs/astera/start/${dispatch().id}`)

    box.work!.news.push({ id: 'msg_box1', at: LATER, type: 'status', subject: 'halfway', body: 'the tokens are done' })
    await until(() => expect(state.messages).toMatchObject([{ id: 'msg_box1', type: 'status', taskId, dispatchId: dispatch().id, runId: task().runId, subject: 'halfway' }]))

    const made = await box.does('parser.txt')
    await settled()
    expect(dispatch()).toMatchObject({ outcome: 'succeeded', remote: { phase: 'fetching', branch: 'Test-User/Fix-the-parser' } })
    // Where a Task checked here has it, for everything that reads one
    expect(task().checks).toEqual([{ configId: 'c1', name: 'npm test', status: 'passed', endedAt: LATER }])
    expect(task()).toMatchObject({ status: 'completed' })
    const { branch, result } = remote()
    expect(head(here, branch)).toBe(made)
    expect(gitSync(here, ['config', `branch.${branch}.base`])).toBe('main')
    expect(result).toMatchObject({ head: made, base, sharedCommit: head(here, 'main'), bundleSha256: box.work!.result!.sha256, commits: 1, changedPaths: ['parser.txt'] })
    // The Run's own commit went there with it
    expect(remote()).toMatchObject({ sentCommits: 1 })
    expect(remote()).not.toHaveProperty('breaks')
    expect(remote()).not.toHaveProperty('state')
    expect(state.messages.filter((m) => m.type === 'worker_done')).toMatchObject([{ subject: 'It works.', body: 'It works.\nAll of it.' }])
    expect(box.stopped).toBe(false)
    expect(gate()).toBeUndefined()
  })

  it('sends no commits a remote has already', async () => {
    gitSync(clone, ['fetch', '-q', here, 'run:base'])
    works.start({ dispatchId: dispatch().id })
    await begun()
    expect(box.work!.order.bundle).toBeNull()
    expect(box.names()).not.toContain('placements-upload')
    expect(remote()).not.toHaveProperty('sentCommits')
  })

  // A call that was lost before it got there is the same call sent for the first time: one of those is enough
  it.each([
    ['placements-match', true],
    ['placements-upload', true],
    ['placements-start', false],
    ['placements-start', true],
    ['placements-wait', true],
    ['placements-fetch', true],
    ['placements-release', true]
  ])('goes on, once, after its link was lost at %s (carried out there: %s)', async (cmd, after) => {
    box.cut = { cmd, after }
    works.start({ dispatchId: dispatch().id })
    await begun()
    await box.does('parser.txt')
    await settled()
    expect([box.cut, box.jobs, dispatch().outcome, remote().lostAt]).toEqual([null, 1, 'succeeded', undefined])
  })

  it('goes on under a new Host from the step the last one was in', async () => {
    works.start({ dispatchId: dispatch().id })
    works.dispose()
    await works.idle()
    for (const phase of ['sending', 'placed', 'fetching'] as const) {
      const w = driver()
      w.resume()
      if (phase === 'sending') await until(() => remote().phase === 'placed')
      else if (phase === 'placed') {
        await begun()
        box.cut = { cmd: 'placements-fetch', after: true }
        await box.does('parser.txt')
        await until(() => box.names().includes('placements-fetch'))
      } else await settled()
      w.dispose()
      await w.idle()
    }
    expect([box.jobs, dispatch().outcome]).toEqual([1, 'succeeded'])
    expect(branches()).toEqual(['Test-User/Fix-the-parser'])
  })

  const waits = (): number[] => box.calls.flatMap((c) => (c.cmd === 'placements-wait' ? [c.args.timeoutMs as number] : []))
  it('is marked while its remote does not answer, with why when a wait will not mend it, and goes on when it does', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.down = 'RUNTIME_OFFLINE'
    await until(() => expect(remote()).toMatchObject({ lostAt: LATER, state: { at: 'working' } }))
    expect(remote()).not.toHaveProperty('lostWhy')
    box.down = 'RUNTIME_AUTH_FAILED'
    await until(() => expect(remote()).toMatchObject({ lostAt: LATER, lostWhy: 'RUNTIME_AUTH_FAILED' }))
    expect([dispatch().endedAt, gate()]).toEqual([undefined, undefined])
    box.down = null
    works.lookAgain(BOX)
    await until(() => expect(remote()).not.toHaveProperty('lostAt'))
    expect(remote()).not.toHaveProperty('lostWhy')
    // One break, from when it was last heard of to when it answered
    expect(remote().breaks).toEqual([{ at: LATER, backAt: LATER }])
    // It is asked for an answer at once while it is lost: a wait that says nothing for its whole length keeps it lost here
    await until(() => expect(waits().at(-1)).toBe(PLACEMENT_WAIT_MAX))
    const back = waits().lastIndexOf(0)
    expect(waits().slice(back + 1).every((ms) => ms === PLACEMENT_WAIT_MAX)).toBe(true)
    expect(back).toBeGreaterThan(0)
    await box.does('parser.txt')
    await settled()
    expect(box.jobs).toBe(1)
    expect(remote().breaks).toHaveLength(1)
  })

  it('keeps the last breaks and counts the ones before', () => {
    let r = { breaks: undefined as RemoteWork['breaks'], breaksDropped: undefined as number | undefined }
    for (let n = 0; n < BREAKS_KEPT + 3; n++) r = { ...r, ...withBreak(r, `t${n}`) }
    expect(r.breaks).toHaveLength(BREAKS_KEPT)
    expect(r.breaks?.at(-1)).toEqual({ at: `t${BREAKS_KEPT + 2}` })
    expect(r.breaksDropped).toBe(3)
    expect(withBreak({}, 't')).toEqual({ breaks: [{ at: 't' }] })
  })

  const no = (code: string): Reply => ({ status: 409, body: { error: code, code } })
  const denied: Reply = { status: 403, body: { error: 'not for a remote controller', code: 'RUNTIME_PERMISSION_DENIED' } }
  it.each<[string, string, Reply[], string]>([
    ['has no such repository', 'placements-match', [{ status: 200, body: { projects: [] } }], '같은 저장소가 없습니다. 클론한 뒤 프로젝트로 등록하세요.'],
    ['is too old', 'placements-match', [denied], 'Astera 업데이트가 필요합니다. (현재 1.5.12)'],
    ['lost the project', 'placements-start', [no('PLACEMENT_PROJECT')], '같은 저장소가 없습니다. 클론한 뒤 프로젝트로 등록하세요.'],
    ['has no such account', 'placements-start', [no('PLACEMENT_ACCOUNT')], '선택한 계정이 없거나 로그인되어 있지 않습니다.'],
    ['has no such check', 'placements-start', [no('PLACEMENT_CHECK')], '선택한 실행 구성이 없습니다.'],
    ['is paired for reading', 'placements-start', [denied], '읽기 전용 연결에서는 Task를 실행할 수 없습니다.'],
    ['has no room', 'placements-upload', [no('PLACEMENT_DISK')], '디스크 공간이 부족합니다.'],
    ['does not hold the commit twice', 'placements-start', [no('PLACEMENT_BUNDLE'), no('PLACEMENT_BASE')], '같은 저장소가 없습니다. 클론한 뒤 프로젝트로 등록하세요.'],
    ['fails three times', 'placements-start', Array.from({ length: 3 }, () => ({ status: 500, body: { error: 'git could not hold it' } })), 'git could not hold it']
  ])('is put to the person, in this app’s words, when the remote %s', async (_what, cmd, said, reason) => {
    box.say[cmd] = said
    works.start({ dispatchId: dispatch().id })
    await settled()
    expect(gate()).toBe(`build-box에서 Task를 시작하지 못했습니다. ${reason}`)
    expect([dispatch().outcome, task().status, box.stopped]).toEqual([undefined, 'blocked', true])
  })

  it.each<PlacementState>([{ at: 'stopped', by: 'runtime' }, { at: 'gone' }])('is put to the person when it is $at there', async (at) => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.work!.state = at
    await settled()
    expect(gate()).toBe('build-box에서 작업이 중지되었습니다. Task를 처음부터 다시 실행할까요?')
  })

  it('fails here with what it made there', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    const made = await box.does('half.txt', 'failed')
    await settled()
    expect([dispatch().outcome, task().status, head(here, remote().branch)]).toEqual(['failed', 'failed', made])
    expect(remote().result?.report).toBe('It does not build.')
  })

  it('has a branch at the commit it started from when it made none', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    await box.does(null)
    await settled()
    expect([dispatch().outcome, head(here, remote().branch)]).toEqual(['succeeded', remote().base])
    expect(remote().result).not.toHaveProperty('bundleSha256')
    expect(box.names()).not.toContain('placements-fetch')
  })

  it('comes back in pieces, and one that does not check is fetched once more', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    const noise = randomBytes(PIECE_BYTES + 50_000)
    box.say['placements-fetch'] = [{ status: 200, body: { total: 1, sha256: 'b'.repeat(64), bytes: 3, index: 0, data: Buffer.from('bad').toString('base64') } }]
    const made = await box.does('noise.bin', 'succeeded', noise)
    await settled()
    expect(head(here, remote().branch)).toBe(made)
    expect(box.calls.filter((c) => c.cmd === 'placements-fetch').map((c) => c.args.index)).toEqual([0, 0, 1])
  })

  it('is given up only after three failures with nothing brought in between', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    const failed = new Set<number>()
    const real = box.call
    // Each piece fails once before it comes
    const flaky: typeof real = async (id, cmd, args, o) => {
      const index = args.index as number
      if (cmd !== 'placements-fetch' || index === 0 || failed.has(index)) return await real(id, cmd, args, o)
      failed.add(index)
      return { status: 500, body: { error: 'the disk was busy' } }
    }
    works.dispose()
    box.call = flaky
    works = driver()
    works.resume()
    const made = await box.does('noise.bin', 'succeeded', randomBytes(PIECE_BYTES * 5))
    await settled()
    expect(failed.size).toBeGreaterThan(3)
    expect(gate()).toBeUndefined()
    expect(head(here, remote().branch)).toBe(made)
  })

  it('has what its worker said at the time it was here, whatever the clock there says', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    const ago = (ms: number): string => new Date(Date.parse(LATER) - ms).toISOString()
    // Its clock is a day behind; it said this a minute ago
    box.clock = ago(86_400_000)
    box.work!.news.push({ id: 'msg_slow', at: ago(86_460_000), type: 'status', subject: 'halfway', body: '' })
    await until(() => expect(state.messages.find((m) => m.id === 'msg_slow')?.createdAt).toBe(ago(60_000)))
    // Nothing is said later than now, whatever it says
    box.clock = LATER
    box.work!.news.push({ id: 'msg_ahead', at: ago(-60_000), type: 'status', subject: 'nearly', body: '' })
    await until(() => expect(state.messages.find((m) => m.id === 'msg_ahead')?.createdAt).toBe(LATER))
  })

  it.each<[string, number, number, string]>([
    ['does not check twice', 2, Infinity, 'the bytes that arrived are not the ones that were sent'],
    ['finds no room here', 0, 10, '디스크 공간이 부족합니다.']
  ])('is put to the person when its result %s', async (_what, bad, space, reason) => {
    room = space
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.say['placements-fetch'] = Array.from({ length: bad }, () => ({ status: 200, body: { total: 1, sha256: 'b'.repeat(64), bytes: 3, index: 0, data: Buffer.from('bad').toString('base64') } }))
    await box.does('parser.txt')
    await settled()
    expect(gate()).toBe(`build-box의 작업 결과를 가져오지 못했습니다. ${reason}`)
    expect(branches()).toEqual([])
  })

  it('ends without a word when it is stopped here, tells the remote first of all, and takes nothing of a late result', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.down = 'RUNTIME_OFFLINE'
    await until(() => remote().lostAt !== undefined)
    await commitState({ ...state, dispatches: state.dispatches.map((d) => ({ ...d, endedAt: LATER, closedBy: 'stop' as const })) })
    works.resume()
    expect(state.owedStops).toMatchObject([{ runtimeId: BOX, key: KEY }])
    await sleep(100)
    await box.does('late.txt')
    box.calls = []
    box.down = null
    await settled()
    expect(box.names().slice(0, 2)).toEqual(['placements-stop', 'placements-release'])
    expect(box.names()).not.toContain('placements-fetch')
    expect(branches()).toEqual([])
    expect([gate(), dispatch().outcome]).toEqual([undefined, undefined])
  })

  const asks = (who: 'person' | 'coordinator', id: string, more: object = {}): PlacementState => ({ at: 'question', questionId: id, text: 'Which parser?', who, ...more })
  const asked = (id: string) => until(() => expect(remote().state).toMatchObject({ questionId: id }))
  const say = (cmd: string, args: Record<string, unknown>, sessionId = '', role?: 'app' | 'cli') =>
    handleCommand({ getState: () => state, setState: commitState, now: () => LATER, lang: () => 'en' } as unknown as OrchServerDeps, { sessionId, ...(role ? { role } : {}) }, cmd, args)
  const question = (id: string) => state.messages.find((m) => m.id === id)
  const alone = () => unattendedQuestions(state, () => false, Date.parse(LATER))

  it('puts what its worker asks before the coordinator, and takes the answer back', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    await commitState({ ...state, runs: state.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord' })) })
    box.work!.state = asks('coordinator', 'msg_q1', { options: ['old', 'new'] })
    await asked('msg_q1')
    expect(question('msg_q1')).toMatchObject({ type: 'question', runId: task().runId, taskId, dispatchId: dispatch().id, body: 'Which parser?', options: ['old', 'new'], answered: false })
    expect(alone()).toEqual([])
    expect((await say('reply', { id: 'msg_q1', body: 'new' }, 'coord')).status).toBe(200)
    works.resume()
    await until(() => expect(remote().state).toEqual({ at: 'working' }))
    expect(box.answers).toEqual([['msg_q1', 'new', undefined]])
    expect(state.gates).toEqual([])
  })

  it('has the answer every such question gets where a Run has no coordinator', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.work!.state = asks('coordinator', 'msg_q1')
    await until(() => expect(alone()).toEqual(['msg_q1']))
    await say('reply', { id: 'msg_q1', body: NO_COORDINATOR_ANSWER }, HOST_CALLER)
    works.resume()
    await until(() => expect(box.answers).toEqual([['msg_q1', NO_COORDINATOR_ANSWER, undefined]]))
  })

  it('writes an answer down once: one given here is not told again by the remote, and one given there is', async () => {
    const answered = (id: string, replyTo: string, body: string): PlacementNews => ({ id, at: LATER, type: 'status', subject: 'the question was answered', body, replyTo })
    const told = () => state.messages.filter((m) => m.subject === 'the question was answered').map((m) => m.body)
    works.start({ dispatchId: dispatch().id })
    await begun()
    await commitState({ ...state, runs: state.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord' })) })
    box.work!.state = asks('coordinator', 'msg_q1')
    await asked('msg_q1')
    await say('reply', { id: 'msg_q1', body: 'new' }, 'coord')
    works.resume()
    await until(() => expect(box.answers).toHaveLength(1))
    box.work!.news = [answered('msg_a1', 'msg_q1', 'new')]
    box.work!.state = asks('coordinator', 'msg_q2')
    await asked('msg_q2')
    expect(told()).toEqual(['new'])
    box.work!.news = [...box.work!.news, answered('msg_a2', 'msg_q2', 'old')]
    box.work!.state = { at: 'working' }
    await until(() => expect(told()).toEqual(['new', 'old']))
  })

  it('puts a question for a person on the list of questions, which no agent answers', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.work!.state = asks('person', 'gat_far', { options: ['retry-once', 'mark-failed'], kind: 'convergence-exhausted' })
    await asked('gat_far')
    expect(state.gates).toMatchObject([{ id: 'gat_far', runId: task().runId, taskId, question: 'Which parser?', options: ['retry-once', 'mark-failed'], kind: 'convergence-exhausted', status: 'open' }])
    // Its worker is still that computer's: the Task goes on, and nothing answers for the person
    expect(task().status).toBe('dispatched')
    expect(alone()).toEqual([])
    const answer = { id: 'gat_far', answer: 'retry-once' }
    expect((await say('questions-answer', answer, 'coord', 'cli')).status).toBe(403)
    expect(await say('questions-answer', answer)).toMatchObject({ status: 200, body: { id: 'gat_far', status: 'resolved', resolution: 'retry-once' } })
    expect(task().status).toBe('dispatched')
    works.resume()
    await until(() => expect(remote().state).toEqual({ at: 'working' }))
    expect(box.answers).toEqual([['gat_far', 'retry-once', 'person']])
    expect(state.dispatches).toHaveLength(1)
  })

  it('has nothing more to ask here once it was answered there, or once the attempt is over', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.work!.state = asks('coordinator', 'msg_q1')
    await asked('msg_q1')
    box.work!.state = asks('person', 'gat_far')
    await asked('gat_far')
    expect(question('msg_q1')).toMatchObject({ answered: true, answerBody: '' })
    box.work!.state = { at: 'working' }
    await until(() => expect(state.gates).toMatchObject([{ id: 'gat_far', status: 'resolved', resolution: 'superseded' }]))
    box.work!.state = asks('person', 'gat_two')
    await asked('gat_two')
    await commitState({ ...state, dispatches: state.dispatches.map((d) => ({ ...d, endedAt: LATER, closedBy: 'stop' as const })) })
    expect(state.gates.map((g) => g.status)).toEqual(['resolved', 'resolved'])
    works.resume()
    await settled()
    expect(box.answers).toEqual([])
  })

  it('keeps an answer given while the remote is away, and asks again for one it does not take', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.work!.state = asks('person', 'gat_far', { options: ['skip', 'mark-failed'], kind: 'check-unavailable' })
    await asked('gat_far')
    expect((await say('questions-answer', { id: 'gat_far', answer: 'maybe' })).status).toBe(400)
    box.down = 'RUNTIME_OFFLINE'
    await say('questions-answer', { id: 'gat_far', answer: 'skip' })
    works.resume()
    await until(() => expect(remote().lostAt).toBeDefined())
    works.dispose()
    await works.idle()
    box.down = null
    box.say['placements-answer'] = [{ status: 409, body: { error: 'the checks cannot be run here' } }]
    works = driver()
    works.resume()
    await until(() => expect(state.gates).toMatchObject([{ status: 'open' }]))
    expect(state.gates[0]).not.toHaveProperty('resolution')
    expect(logs.join()).toContain('the checks cannot be run here')
    await say('questions-answer', { id: 'gat_far', answer: 'mark-failed' })
    works.resume()
    await until(() => expect(box.answers).toEqual([['gat_far', 'mark-failed', 'person']]))
  })

  it('has its cancel confirmed once the remote says it stopped, and not when a person there kept its session', async () => {
    const cancelled = async (): Promise<void> => {
      const plan = planCancel(state, taskId, 'person', undefined, LATER)
      expect(plan.ok).toBe(true)
      if (plan.ok) await commitState(plan.next)
      expect(task().cancelled).toMatchObject({ confirmed: false })
      works.resume()
      await settled()
    }
    const before = state
    works.start({ dispatchId: dispatch().id })
    await begun()
    await cancelled()
    expect(task().cancelled).toMatchObject({ confirmed: true })
    expect(dispatch().exitObserved).toBe(true)
    await commitState({ ...before, dispatches: before.dispatches.map((d) => ({ ...d, remote: { ...d.remote!, key: `plc_${'e'.repeat(32)}`, phase: 'placed' as const } })) })
    box.say['placements-stop'] = [{ status: 200, body: { stopped: true, sessionLeft: true } }]
    await cancelled()
    expect(state.owedStops).toEqual([])
    expect(task().cancelled).toMatchObject({ confirmed: false })
  })

  it('is owed no stop any more once the pairing is removed, and is told again when the remote was not ready', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    box.say['placements-stop'] = [{ status: 409, body: { error: 'still starting', code: 'PLACEMENT_BUSY' } }]
    const closed = state.dispatches.map((d) => ({ ...d, endedAt: LATER, closedBy: 'stop' as const }))
    await commitState({ ...state, dispatches: closed })
    works.resume()
    await settled()
    expect(box.names().filter((c) => c === 'placements-stop')).toHaveLength(2)
    state = { ...state, owedStops: [{ runtimeId: 'rt_gone', key: `plc_${'c'.repeat(32)}`, at: NOW }] }
    box.down = 'RUNTIME_NOT_FOUND'
    works.resume()
    await until(() => expect(state.owedStops).toEqual([]))
  })

  it('asks one that cannot end it yet less and less often, says so once, and says what stays there', async () => {
    works.start({ dispatchId: dispatch().id })
    await begun()
    const busy = { status: 409, body: { error: 'its folder is still in use', code: 'PLACEMENT_BUSY' } }
    box.say['placements-release'] = Array.from({ length: 100 }, () => busy)
    await commitState({ ...state, dispatches: state.dispatches.map((d) => ({ ...d, endedAt: LATER, closedBy: 'stop' as const })) })
    works.resume()
    // Other work of the same remote goes on meanwhile, and asks nothing of this one before its time
    for (let i = 0; i < 25; i++) (works.resume(), await sleep(20))
    const asked = box.names().filter((c) => c === 'placements-release').length
    expect(asked).toBeGreaterThan(2)
    expect(asked).toBeLessThan(8)
    expect(logs.filter((l) => l.includes('its folder is still in use'))).toHaveLength(1)
    box.say['placements-release'] = [{ status: 200, body: { released: true, kept: 'dirty' } }]
    await until(() => expect(state.owedStops).toEqual([]))
    expect(logs.some((l) => l.includes('build-box') && l.includes('was not removed: dirty'))).toBe(true)
  })

  it('does nothing while another process drives', async () => {
    drives = false
    works.start({ dispatchId: dispatch().id })
    await sleep(50)
    expect(box.calls).toEqual([])
    drives = true
    works.resume()
    await begun()
  })
})

describe('whether a remote answers', () => {
  it('is not known until it was asked, and one that does not is asked again after a while', async () => {
    state = emptyState()
    expect(works.answers(BOX)).toBe(false)
    await until(() => answered > 0)
    expect(works.answers(BOX)).toBe(true)
    expect(box.names()).toEqual(['projects-list'])

    const w = driver()
    box.down = 'RUNTIME_OFFLINE'
    expect(w.answers(BOX)).toBe(false)
    await until(() => box.calls.length === 2)
    await sleep(5)
    expect(w.answers(BOX)).toBe(false)
    await sleep(30)
    box.down = null
    expect(w.answers(BOX)).toBe(false)
    await until(() => w.answers(BOX))
    expect(box.calls).toHaveLength(3)
  })

  /** The Task ready to start, with no attempt yet. */
  const waiting = (): void => {
    state = { ...state, dispatches: [], tasks: state.tasks.map((t) => (t.id === taskId ? { ...t, status: 'ready' as const } : t)) }
  }

  it('is written down while a Task that is ready waits for it, and it is asked until it answers', async () => {
    waiting()
    box.down = 'RUNTIME_OFFLINE'
    expect(works.answers(BOX)).toBe(false)
    await until(() => expect(state.silentRemotes).toEqual([{ runtimeId: BOX, at: LATER }]))
    // Nothing else asks: the Task may have lost its place meanwhile
    box.down = 'RUNTIME_AUTH_FAILED'
    await until(() => expect(state.silentRemotes).toEqual([{ runtimeId: BOX, at: LATER, why: 'RUNTIME_AUTH_FAILED' }]))
    box.down = null
    await until(() => expect(state.silentRemotes ?? []).toEqual([]))
    expect(works.answers(BOX)).toBe(true)
  })

  it('was last heard when the pairing says, by a Host that has not reached it since it started', async () => {
    waiting()
    seen = NOW
    box.down = 'RUNTIME_OFFLINE'
    expect(works.answers(BOX)).toBe(false)
    await until(() => expect(state.silentRemotes).toEqual([{ runtimeId: BOX, at: NOW }]))
  })

  it('is asked on by the next Host, and no more once no Task waits for it', async () => {
    waiting()
    box.down = 'RUNTIME_OFFLINE'
    state = { ...state, silentRemotes: [{ runtimeId: BOX, at: NOW }] }
    works.resume()
    await until(() => expect(box.calls.length).toBeGreaterThan(1))
    expect(state.silentRemotes).toEqual([{ runtimeId: BOX, at: NOW }])
    state = { ...state, runs: state.runs.map((r) => ({ ...r, paused: true })) }
    await until(() => expect(state.silentRemotes ?? []).toEqual([]))
    const asked = box.calls.length
    await sleep(60)
    expect(box.calls).toHaveLength(asked)
  })

  it('is not written down when no Task waits for it', async () => {
    waiting()
    state = { ...state, runs: state.runs.map((r) => ({ ...r, paused: true })) }
    box.down = 'RUNTIME_OFFLINE'
    expect(works.answers(BOX)).toBe(false)
    await until(() => expect(logs.some((l) => l.includes('does not answer'))).toBe(true))
    expect(state).not.toHaveProperty('silentRemotes')
  })
})
