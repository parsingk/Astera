// The client against a real Host, its registry on disk and a real Gateway on loopback (Mobile M2 design §11): what "done"
// means. The connection cut at every step of a change is in realHost.cuts.test.ts.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commitFile, until } from '../../../src/host/placements/testHost'
import { furnished, pair, phone, titles } from '../test/realHost'
import { diffRead, filesRead, outputRead, taskResult, type Talk, type View } from './index'

describe('a phone and a computer', () => {
  it('pair, show what the phone was given, and stay current through a cut', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await until(() => expect(p.of(c.h).sessions.value?.map((s) => s.id)).toEqual(['ses_studio']))
    expect(titles(p, c.h)).toEqual(['studio job'])
    expect(p.of(c.h).projects.value?.map((x) => x.id)).toEqual([c.project])
    expect(p.of(c.h).state).toMatchObject({ at: 'live', ready: { displayName: 'studio', bootId: 'b1b1b1b1b1b1' } })

    await c.h.ok('jobs-create', { objective: 'made at the desk', cwd: c.mine })
    await until(() => expect(titles(p, c.h)).toContain('made at the desk'))

    await c.h.unplug()
    await until(() => expect(p.of(c.h).state.at).not.toBe('live'))
    expect(titles(p, c.h)).toHaveLength(2)
    await c.h.ok('jobs-create', { objective: 'made meanwhile', cwd: c.mine })
    await c.h.plug()
    await until(() => expect(titles(p, c.h)).toContain('made meanwhile'))
    expect(p.of(c.h).state.at).toBe('live')
  })

  it('read a conversation, and a message is typed once', async () => {
    const c = await furnished('studio')
    const file = path.join(c.mine, 'talk.jsonl')
    const line = (n: number, role: 'user' | 'assistant', text: string): string =>
      `${JSON.stringify({ type: role, uuid: `u${n}`, timestamp: '2026-12-30T00:00:00.000Z', message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })}\n`
    await fs.writeFile(file, line(1, 'user', 'hello') + line(2, 'assistant', 'hi there'))
    c.sessions.transcript = file
    const p = phone()
    await pair(p, c)
    const views: Array<View<Talk>> = []
    const said = (): string[] => (views.at(-1)?.value?.turns ?? []).flatMap((t) => t.parts.map((x) => (x.kind === 'text' ? `${t.role}: ${x.text}` : x.kind)))
    const talk = p.of(c.h).conversation('ses_studio', (v) => views.push(v))
    await until(() => expect(said()).toEqual(['user: hello', 'assistant: hi there']))
    await until(() => expect(views.at(-1)).toMatchObject({ problem: null, value: { available: true, more: false, facts: { alive: true, status: 'waiting', prompt: null, requests: [] } } }))
    await fs.appendFile(file, line(3, 'user', 'go on'))
    expect(await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'go on' }).end).toMatchObject({ at: 'done' })
    await until(() => expect(said().at(-1)).toBe('user: go on'))
    expect(c.sessions.typed).toEqual(['go on'])
    talk.close()
    // It works now: nothing is typed over it
    c.sessions.rows[0].state = 'working'
    expect(await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'again' }).end).toMatchObject({ at: 'refused', said: { say: 'not-waiting', reason: 'working' } })
    expect(c.sessions.typed).toEqual(['go on'])
  })

  it('is not typed into while it asks for something, and left without its Enter when it began to meanwhile', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    const send = () => p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'yes' }).end
    c.sessions.prompt = 'permission'
    expect(await send()).toMatchObject({ at: 'refused', said: { say: 'not-waiting', reason: 'prompt' } })
    c.sessions.prompt = null
    c.sessions.typing = () => void (c.sessions.prompt = 'permission')
    expect(await send()).toMatchObject({ at: 'refused', said: { say: 'left-in-input' } })
    expect(c.sessions.typed).toEqual([])
  })

  it('removed on the computer, ends there and keeps nothing', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await until(() => expect([...p.node.kept.keys()]).toContain(`names:${c.h.runtimeId}`))
    await c.h.ok('phones-revoke', { id: c.h.phones!.list()[0].id })
    await until(() => expect(p.of(c.h).state).toEqual({ at: 'ended', why: 'not-paired' }))
    await until(() => expect([...p.node.kept.keys()]).toEqual(['computers']))
    expect([p.node.keys.size, p.of(c.h).jobs.value]).toEqual([0, null])
  })

  it('removed on the phone, is not on the computer’s list either', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    expect(await c.h.ok('phones-status', {})).toMatchObject({ phones: [{ name: 'Pixel' }] })
    expect(await p.client.remove(c.h.runtimeId)).toEqual({ told: true })
    expect(await c.h.ok('phones-status', {})).toMatchObject({ phones: [] })
    expect([p.client.computers(), p.node.keys.size, [...p.node.kept.keys()]]).toEqual([[], 0, ['computers']])
  })

  it('given less while it is live, signs in again and shows less', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await c.h.ok('phones-set', { id: c.h.phones!.list()[0].id, grant: { actions: [], projects: [c.project], namesOnly: true } })
    await until(() => expect(p.of(c.h)).toMatchObject({ state: { at: 'live' }, grant: { actions: [], namesOnly: true } }))
    expect(p.of(c.h).may('sessions-send')).not.toBeNull()
    expect((await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'x' }).end).at).toBe('refused')
    expect(c.sessions.typed).toEqual([])
  })
})

describe('finished work', () => {
  it('is read as the computer has it: its checks, its review, its files and their diffs', async () => {
    const c = await furnished('studio')
    await fs.writeFile(path.join(c.mine, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e ""' } }))
    await commitFile(c.mine, 'kept.txt', 'one\ntwo\n')
    await c.h.ok('tasks-add', { job: c.job, title: 'Smaller pictures', spec: 'do it', account: 'acc_claude', validate: 'seed:npm:test' })
    await c.h.ok('jobs-run', { id: c.job })
    const s = await until(() => {
      expect(c.h.starts).toHaveLength(1)
      return c.h.starts[0]
    })
    // The commit it began at is read once it has begun, and no agent is as quick as this one
    await until(() => expect(c.h.state().dispatches.find((d) => d.id === s.dispatchId)?.git?.base).toBeDefined())
    await commitFile(s.cwd, 'new file.txt', 'fresh\n')
    const head = await commitFile(s.cwd, 'kept.txt', 'one\nthree\n')
    await c.h.reports(s, 'succeeded', 'All tests pass.')
    await until(() => expect(c.h.checks()).toBe(1))
    c.h.endCheck(1)
    await until(() => expect(c.h.state().tasks.find((t) => t.id === s.taskId)?.status).toBe('failed'))
    await c.h.settle()
    // What a test report and a reviewer add to it
    const [task, did] = [c.h.state().tasks.find((t) => t.id === s.taskId)!, c.h.state().dispatches.find((d) => d.id === s.dispatchId)!]
    Object.assign(task.checks![0], { tests: { passed: 4, failed: 1, skipped: 0 }, outputTail: 'it broke\n', diagnostics: [{ file: 'a.test.ts', line: 3, message: 'keeps a picture', detail: 'expected 1 to be 2' }] })
    Object.assign(task, { reviewIssues: [{ id: 'i1', severity: 'high', blocking: true, title: 'Used twice', description: 'Two at once.', file: 'kept.txt', line: 2 }] })
    c.h.state().dispatches.push({ ...did, id: 'dsp_review', review: true, provider: 'codex', accountId: 'acc_codex' })

    const p = phone()
    await pair(p, c)
    const there = p.of(c.h)
    const got = await there.read('tasks-result', { id: s.taskId }, taskResult)
    if (!('value' in got)) throw new Error(JSON.stringify(got))
    expect(got.value).toEqual({
      runId: task.runId, projectId: c.project, title: 'Smaller pictures', status: 'failed', revision: 1, agent: 'claude', startedAt: expect.any(String), endedAt: expect.any(String),
      checks: [{ id: 'seed:npm:test', name: expect.stringContaining('test'), status: 'failed', exitCode: 1, tests: { passed: 4, failed: 1, skipped: 0 }, output: true, more: 0, failures: [{ file: 'a.test.ts', line: 3, name: 'keeps a picture', detail: 'expected 1 to be 2' }] }],
      review: { agent: 'codex', verdict: 'changes-requested', blocking: 1 },
      findings: [{ id: 'i1', severity: 'high', blocking: true, title: 'Used twice', text: 'Two at once.', file: 'kept.txt', line: 2 }],
      report: 'All tests pass.', commit: expect.objectContaining({ checked: head, changed: false }), next: { ask: true, recheck: true }
    })
    const { runId } = got.value
    const files = await there.read('runs-changed-files', { id: runId, taskId: s.taskId }, filesRead)
    expect(files).toEqual({ value: { total: 2, files: [expect.objectContaining({ path: 'kept.txt', status: 'modified', added: 1, removed: 1, binary: false }), expect.objectContaining({ path: 'new file.txt', status: 'added', added: 1 })] } })
    if (!('value' in files)) throw new Error('no files')
    const diff = await there.read('runs-diff', { id: runId, taskId: s.taskId, file: files.value.files[0].id }, diffRead)
    expect(diff).toMatchObject({ value: { file: { path: 'kept.txt' }, cut: false, patch: expect.stringContaining('-two\n+three') } })
    expect(await there.read('tasks-check-output', { id: s.taskId, check: 'seed:npm:test' }, outputRead)).toEqual({ value: 'it broke\n' })
    expect([...p.node.kept.values()].join()).not.toMatch(/All tests pass|it broke|Used twice/)
    await c.h.unplug()
    expect(await there.read('tasks-result', { id: s.taskId }, taskResult)).toEqual({ problem: { say: 'not-reached' } })
  })
})

describe('two computers', () => {
  it('show and change each their own', async () => {
    const [a, b] = [await furnished('studio'), await furnished('laptop')]
    const p = phone()
    await pair(p, a)
    await pair(p, b)
    expect([titles(p, a.h), titles(p, b.h)]).toEqual([['studio job'], ['laptop job']])
    await b.h.ok('jobs-create', { objective: 'only here', cwd: b.mine })
    await until(() => expect(titles(p, b.h)).toContain('only here'))
    expect(titles(p, a.h)).toEqual(['studio job'])
    expect(await p.of(a.h).run('sessions-send', { id: 'ses_studio', text: 'to the studio' }).end).toMatchObject({ at: 'done' })
    // A session of the one is none on the other
    expect(await p.of(b.h).run('sessions-send', { id: 'ses_studio', text: 'nowhere' }).end).toMatchObject({ at: 'refused', said: { say: 'gone' } })
    expect([a.sessions.typed, b.sessions.typed]).toEqual([['to the studio'], []])
    await a.h.unplug()
    await until(() => expect(p.of(a.h).state.at).not.toBe('live'))
    expect(p.of(b.h).state.at).toBe('live')
  })

  it('an event reaches a phone at rest at once, and what it missed is there when it is back', async () => {
    const c = await furnished('studio')
    const one = (await c.h.ok('tasks-add', { job: c.job, title: 'one', spec: 'do it', account: 'acc_claude' })).id as string
    await c.h.ok('tasks-add', { job: c.job, title: 'two', spec: 'then this', account: 'acc_claude', deps: [one] })
    const run = (await c.h.ok('jobs-run', { id: c.job })).id as string
    const task = c.h.state().tasks.find((t) => t.runId === run && t.title === 'two')!.id
    const p = phone()
    await pair(p, c)
    p.node.at.held = true
    const sent: string[] = []
    let resting = false
    p.node.at.cut = (way, f) => {
      if (way !== 'out') return false
      sent.push(String(f.cmd ?? `${f.t} ${f.on}`))
      if (f.cmd === 'events-poll') resting = (f.args as { types?: string }).types !== undefined
      return false
    }
    p.node.at.show(false)
    await until(() => expect(sent).toContain('phone-rest true'))
    // A question asked before the screen went off is let finish: this ends it, and the next is one of a phone at rest
    await c.h.ok('jobs-create', { objective: 'another', cwd: c.mine })
    await until(() => expect([sent.at(-1), resting]).toEqual(['events-poll', true]))
    sent.length = 0
    const from = Date.now()
    await c.h.ok('gate-create', { task, question: 'Go on?' })
    await until(() => expect(p.of(c.h).activity.value?.[0]).toMatchObject({ what: 'asks', stands: 'open', job: { id: c.job, ask: 'Go on?' } }))
    expect(Date.now() - from).toBeLessThan(5_000)
    expect([new Set(sent), p.of(c.h).questions.value]).toEqual([new Set(['events-poll', 'activity-list']), []])
    p.node.at.show(true)
    await until(() => expect(p.of(c.h).questions.value?.map((q) => q.question)).toEqual(['Go on?']))
    expect(p.node.at.connects).toBe(2)
  })

  it('a question answered at the desk first is told with that answer (AMC-34)', async () => {
    const c = await furnished('studio')
    const task = (await c.h.ok('tasks-add', { job: c.job, title: 'one', spec: 'do it', account: 'acc_claude' })).id as string
    const run = (await c.h.ok('jobs-run', { id: c.job })).id as string
    const mine = c.h.state().tasks.find((t) => t.runId === run && t.id !== task)!.id
    const gate = (await c.h.ok('gate-create', { task: mine, question: 'Go on?' })).id as string
    const p = phone()
    await pair(p, c)
    // The Task it holds cannot start, which is a question of its own
    const open = (): string[] => (p.of(c.h).questions.value ?? []).map((q) => q.id)
    await until(() => expect(p.of(c.h).questions.value?.find((q) => q.id === gate)).toMatchObject({ question: 'Go on?' }))
    await c.h.ok('questions-answer', { id: gate, answer: 'no' })
    expect(await p.of(c.h).run('questions-answer', { id: gate, answer: 'yes' }).end).toEqual({ at: 'answered-before', answer: 'no' })
    await until(() => expect(open()).not.toContain(gate))
  })
})
