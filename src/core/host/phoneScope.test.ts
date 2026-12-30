import { describe, expect, it } from 'vitest'
import type { HostSession } from '../orchestration/command'
import type { PhoneGrant } from '../remote/phoneGrant'
import { phoneHears, phoneSessionRow, phoneTargetIn, phoneWorld } from './phoneScope'
import { checksForRun } from '../orchestration/runChecks'
import { sessionProjectId } from '../orchestration/sessionProject'
import { CONTENT, MINE, NESTED, phoneTestState, SECRET, THEIRS } from './phoneTestState'

const grant: PhoneGrant = { actions: [], projects: [MINE.project], namesOnly: false }
const session = (id: string, cwd: string | null, over: Partial<HostSession> = {}): HostSession => ({ id, kind: 'terminal', title: 't', accountId: 'acc_1', cwd, alive: true, state: 'waiting', ...over })

describe('phoneWorld', () => {
  it('holds the records of the projects the phone may see and of no other', () => {
    const w = phoneWorld(phoneTestState(), grant)
    expect(w.projects.map((p) => p.id)).toEqual([MINE.project])
    expect(w.jobs.map((j) => j.id)).toEqual([MINE.job])
    expect([w.runs[0].id, w.tasks[0].id, w.dispatches[0].id, w.gates[0].id]).toEqual([MINE.run, MINE.task, MINE.dispatch, MINE.question])
    expect([w.runs, w.tasks, w.dispatches, w.messages, w.deliveries, w.gates].map((x) => x.length)).toEqual([1, 1, 1, 1, 1, 1])
  })
  it('leaves out the Host’s own records about other computers', () => {
    const w = phoneWorld(phoneTestState(), grant)
    for (const k of ['placements', 'owedStops', 'silentRemotes']) expect(w, k).not.toHaveProperty(k)
  })
  it('gives a Job in a folder of a project inside the one it may see to that project', () => {
    // Judged on the whole state: once the inner project is gone from it, its folder would read as the outer one's
    expect(JSON.stringify(phoneWorld(phoneTestState(), grant).jobs)).not.toContain(NESTED.job)
    expect(phoneWorld(phoneTestState(), { ...grant, projects: [NESTED.project] }).jobs.map((j) => j.id)).toEqual([NESTED.job])
  })
  it('a project that is gone gives nothing', () => {
    const w = phoneWorld(phoneTestState(), { ...grant, projects: ['prj_gone'] })
    expect([w.projects, w.jobs, w.runs, w.tasks, w.gates].map((x) => x.length)).toEqual([0, 0, 0, 0, 0])
  })
  it('never touches the state it was given', () => {
    const s = phoneTestState()
    const before = JSON.stringify(s)
    phoneWorld(s, { ...grant, namesOnly: true })
    expect(JSON.stringify(s)).toBe(before)
  })
  it('names and states only: names stay, every text is gone', () => {
    const w = phoneWorld(phoneTestState(), { ...grant, namesOnly: true })
    const said = JSON.stringify(w)
    expect(said).not.toContain(CONTENT)
    expect(said).not.toContain(SECRET)
    expect(w.jobs[0].objective).toBe('NAME-A job')
    expect(w.tasks[0]).toMatchObject({ title: 'NAME-A task', status: 'dispatched', checks: [{ name: 'NAME-A check', status: 'failed' }] })
    // How many findings a review left and which of them block is a state, and what makes it one that was turned down
    expect(w.tasks[0].reviewIssues).toEqual([{ id: 'i1', severity: 'major', blocking: true, title: '', description: '' }])
    expect(w.gates[0]).toMatchObject({ id: MINE.question, status: 'open', question: '' })
    expect(w.dispatches[0]).toMatchObject({ sessionId: MINE.worker, workerState: 'running' })
    // That a usage limit stopped it is a state
    const stop = { stoppedAt: 'a', reason: 'waiting' as const, resetsAt: 'b', fromAccountId: 'acc_1' }
    const s = phoneTestState()
    const stopped = { ...s, dispatches: s.dispatches.map((d) => ({ ...d, resumes: [{ ...stop, said: `${CONTENT} limit` }] })) }
    expect(phoneWorld(stopped, { ...grant, namesOnly: true }).dispatches[0].resumes).toEqual([stop])
  })
})

describe('a review that turned the work down', () => {
  it('reads as one to a phone of names only too', () => {
    const s = phoneTestState()
    // The reviewer's own attempt ends well: what it found is what turns the work down, by the Job's policy
    const review = { ...s.dispatches[0], id: 'dsp_review', review: true as const, outcome: 'succeeded' as const, startedAt: '2099', endedAt: '2099' }
    const reviewed = { ...s, jobs: s.jobs.map((j) => ({ ...j, convergence: {} })), dispatches: [...s.dispatches, review] }
    for (const namesOnly of [false, true])
      expect(checksForRun(phoneWorld(reviewed, { ...grant, namesOnly }), MINE.run)!.tasks[0].review, String(namesOnly)).toMatchObject({ status: 'failed', verdict: 'rejected' })
  })
})

describe('the project of a session', () => {
  const s = phoneTestState()
  const at = (x: HostSession, worktrees: { path: string; repoPath: string }[] = []): string | undefined => sessionProjectId(s, x, worktrees)
  it('a worker’s and a coordinator’s by their Job, wherever they run', () => {
    expect(at(session(MINE.worker, 'E:/wt/one'))).toBe(MINE.project)
    expect(at(session(THEIRS.coordinator, 'D:/a'))).toBe(THEIRS.project)
  })
  it('any other’s by the nearest root that holds its folder', () => {
    expect(at(session('term_x', 'D:/a/src'))).toBe(MINE.project)
    expect(at(session('term_x', `D:/a/${SECRET}-inner/src`))).toBe(NESTED.project)
    expect(at(session('term_x', 'D:/elsewhere'))).toBeUndefined()
    expect(at(session('term_x', null))).toBeUndefined()
  })
  it('one in a worktree by the repository the worktree is of', () => {
    expect(at(session('term_x', 'E:/wt/two'), [{ path: 'E:/wt/two', repoPath: 'D:/a' }])).toBe(MINE.project)
    expect(at(session('term_x', 'E:/wt/two/src'), [{ path: 'E:/wt/two', repoPath: 'D:/a' }])).toBe(MINE.project)
    // Made inside the folder of the project the phone may see, of a repository it may not
    expect(at(session('term_x', 'D:/a/trees/three'), [{ path: 'D:/a/trees/three', repoPath: `D:/${SECRET}` }])).toBe(THEIRS.project)
    // A project registered inside a worktree is nearer
    expect(at(session('term_x', `D:/a/${SECRET}-inner/src`), [{ path: 'D:/a', repoPath: `D:/${SECRET}` }])).toBe(NESTED.project)
  })
})

describe('a session’s row', () => {
  it('says which project it is in, and nothing of how this computer holds it', () => {
    const row = phoneSessionRow(session(MINE.worker, 'D:/a', { ptyId: 'pty_1', procId: 'proc_1', slackThread: { channel: 'C', ts: '1' } as never, rolledFrom: 'term_0', provider: 'claude' }), MINE.project)
    expect(row).toMatchObject({ id: MINE.worker, projectId: MINE.project, kind: 'terminal', alive: true, state: 'waiting', provider: 'claude' })
    for (const k of ['ptyId', 'procId', 'slackThread', 'rolledFrom']) expect(row, k).not.toHaveProperty(k)
  })
})

describe('phoneTargetIn', () => {
  const s = phoneTestState()
  const world = phoneWorld(s, grant)
  const rows = new Map([
    [MINE.worker, session(MINE.worker, 'D:/a')],
    [THEIRS.worker, session(THEIRS.worker, `D:/${SECRET}`)]
  ])
  const projectOf = async (id: string): Promise<string | undefined> => {
    const row = rows.get(id)
    return row && sessionProjectId(s, row, [])
  }
  const cases = [
    ['session', { id: MINE.worker }, { id: THEIRS.worker }],
    ['project', { project: MINE.project }, { project: THEIRS.project }],
    ['job', { id: MINE.job }, { id: THEIRS.job }],
    ['run', { id: MINE.run }, { id: THEIRS.run }],
    ['task', { task: MINE.task }, { task: THEIRS.task }],
    ['question', { id: MINE.question }, { id: THEIRS.question }]
  ] as const
  it.each(cases)('a %s of its project is there, another’s is not, and neither is one named by no id', async (target, mine, theirs) => {
    expect(await phoneTargetIn(target, mine, world, projectOf)).toBe(true)
    expect(await phoneTargetIn(target, theirs, world, projectOf)).toBe(false)
    expect(await phoneTargetIn(target, {}, world, projectOf)).toBe(false)
    expect(await phoneTargetIn(target, { id: 7, project: 7, task: 7 }, world, projectOf)).toBe(false)
  })
})

describe('phoneHears', () => {
  const s = phoneTestState()
  const inner = { ...grant, projects: [NESTED.project] }
  it('hears what happens to its projects’ Jobs, also of one that is in a project by its folder alone', () => {
    expect(phoneHears(s, { jobId: MINE.job, projectId: MINE.project }, grant)).toBe(true)
    expect(phoneHears(s, { jobId: NESTED.job }, inner)).toBe(true)
    expect(phoneHears(s, { jobId: NESTED.job }, grant)).toBe(false)
    expect(phoneHears(s, { jobId: THEIRS.job, projectId: THEIRS.project }, grant)).toBe(false)
  })
  it('hears of a session by its project, and of one in no project not at all', () => {
    expect(phoneHears(s, { projectId: MINE.project }, grant)).toBe(true)
    expect(phoneHears(s, { projectId: THEIRS.project }, grant)).toBe(false)
    expect(phoneHears(s, {}, grant)).toBe(false)
  })
  it('of a Job or a project that is gone, nothing', () => {
    expect(phoneHears(s, { jobId: 'job_gone', projectId: MINE.project }, grant)).toBe(false)
    expect(phoneHears(s, { projectId: 'prj_gone' }, { ...grant, projects: ['prj_gone'] })).toBe(false)
  })
})
