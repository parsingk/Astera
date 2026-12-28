import { describe, expect, it } from 'vitest'
import { buildChatHandoverPrompt } from './chatHandover'
import { buildHandoverPrompt } from './handover'

const base = { runId: 'run_1', objective: 'Fix login', concurrency: 3, taskCount: 0, jobId: 'job_1', coordinator: 'agent' as const, workerAccountId: 'acc_w' }

describe('buildChatHandoverPrompt', () => {
  it('names tools, never an astera shell command', () => {
    const t = buildChatHandoverPrompt(base)
    for (const s of [
      'list_tasks runId=run_1',
      'delegate_task runId=run_1',
      'create_task runId=run_1',
      'start_worker',
      'get_task_result',
      'request_revision',
      'request_review',
      'cancel_task',
      'reply_to_worker',
      'ask_person',
      'list_run_configs jobId=job_1'
    ])
      expect(t).toContain(s)
    expect(t).not.toMatch(/`astera |astera (check|tasks|task-create|reply|gate-create|worker-start|dispatch-show)/)
  })

  it('says Astera brings the news and the turn may end while waiting', () => {
    const t = buildChatHandoverPrompt(base)
    expect(t).toContain('Astera sends news about this Run into this chat')
    expect(t).toContain('You may end your turn while you wait')
  })

  it("keeps the shell brief's branches", () => {
    const headings = ['PLAN THIS JOB FIRST', 'THE PLAN IS ALREADY MADE', 'COMPLETION CONVERGENCE IS ON', 'GITHUB LIFECYCLE IS ON']
    const inputs = [
      { ...base, taskCount: 0 },
      { ...base, taskCount: 2 },
      { ...base, taskCount: 2, convergence: true },
      { ...base, taskCount: 2, githubLifecycle: true },
      { ...base, taskCount: 0, convergence: true, githubLifecycle: true }
    ]
    for (const i of inputs)
      for (const h of headings) expect(buildChatHandoverPrompt(i).includes(h), `${h} ${JSON.stringify(i)}`).toBe(buildHandoverPrompt(i).includes(h))
    expect(buildChatHandoverPrompt({ ...base, taskCount: 0 })).toContain('PLAN THIS JOB FIRST')
    expect(buildChatHandoverPrompt({ ...base, taskCount: 2 })).toContain('THE PLAN IS ALREADY MADE')
    expect(buildChatHandoverPrompt({ ...base, convergence: true })).toContain('COMPLETION CONVERGENCE IS ON')
    expect(buildChatHandoverPrompt({ ...base, githubLifecycle: true })).toContain('GITHUB LIFECYCLE IS ON')
  })

  it('says which computers the Tasks may run on, in the words of its own tools', () => {
    const t = buildChatHandoverPrompt({ ...base, taskCount: 0, computers: { here: true, remotes: [{ name: 'build-box', state: 'ready', accounts: [{ id: 'acc_9', label: 'Work', provider: 'claude', signedIn: true }], checks: [] }] } })
    expect(t).toContain('- build-box: accounts acc_9 (Work, claude); no run configurations')
    expect(t).toContain('`on=<name>`')
    expect(t).not.toContain('astera jobs computers')
    expect(buildChatHandoverPrompt(base)).not.toContain('COMPUTERS')
  })

  it('an agent with a worker account may use that one account; without one it delegates only', () => {
    const withAcc = buildChatHandoverPrompt(base)
    expect(withAcc).toContain('accountId=acc_w')
    expect(withAcc).toContain('the only Claude or Codex account you may use')
    const without = buildChatHandoverPrompt({ ...base, workerAccountId: undefined })
    expect(without).toContain('delegate_task')
    expect(without).not.toContain('create_task')
    expect(without).not.toContain('start_worker')
    // convergence and a parallel Run must not bring them back either
    const parallel = buildChatHandoverPrompt({ ...base, workerAccountId: '', convergence: true, githubLifecycle: false, taskCount: 2 })
    expect(parallel).not.toContain('start_worker')
  })

  it('spells out the calls with the argument names of the real schemas', () => {
    const t = buildChatHandoverPrompt({ ...base, taskCount: 2 })
    expect(t).toContain('`start_worker task=<tsk> agent=<claude|codex> account=<first accountId>`')
    expect(t).toMatch(/reply_to_worker id=<msg> body=/)
    expect(t).toMatch(/ask_person task=<tsk> question=/)
  })

  it('a delegate-only brief with the GitHub lifecycle names neither create_task nor start_worker', () => {
    const t = buildChatHandoverPrompt({ ...base, workerAccountId: undefined, githubLifecycle: true })
    expect(t).toContain('GITHUB LIFECYCLE IS ON')
    expect(t).not.toContain('create_task')
    expect(t).not.toContain('start_worker')
  })

  it('points a new Run at start_run, not create_job', () => {
    const t = buildChatHandoverPrompt(base)
    expect(t).toContain('start_run')
    expect(t).toContain('not create_job')
  })

  it('is English and one block of text, with no file path', () => {
    const t = buildChatHandoverPrompt({ ...base, convergence: true, githubLifecycle: true })
    expect(t).not.toMatch(/[가-힣]/)
    expect(t).not.toMatch(/^Read \S+/m)
  })
})
