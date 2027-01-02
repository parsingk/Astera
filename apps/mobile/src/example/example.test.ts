import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createMobileClient, diffRead, filesRead, jobDetail, loadOf, outputPiece, outputRead, sessionModels, taskOutputs, taskResult, usageRows, type Talk } from '../../../../packages/mobile-client/src'
import { fakePlatform } from '../../../../packages/mobile-client/test/fakes'
import { PHONE_COMMANDS } from '../../../../src/core/host/phoneGate'
import type { Language } from '../words'
import { ANSWERS, codeOfPc, createExample, EXAMPLE, EXAMPLE_CODE, isExample, UNANSWERED, withExample } from './index'
import { SAYS, type ExampleKey } from './says'

async function open(first: Language = 'ko') {
  const p = fakePlatform()
  let language = first
  const example = createExample({ language: () => language, now: p.clock.now, after: p.clock.after })
  const client = createMobileClient({ platform: withExample(p.platform, example), version: '1.0.0', os: 'android' })
  await client.load()
  const paired = client.pair(EXAMPLE_CODE, 'my phone', () => {})
  await p.clock.pass(100)
  const pc = () => client.computers()[0]
  const read = async <T>(cmd: string, args: Record<string, unknown>, of: (b: unknown) => T | null): Promise<T> => {
    const r = pc().read(cmd, args, of)
    await p.clock.pass(10)
    const got = await r
    if ('problem' in got) throw new Error(`${cmd}: ${JSON.stringify(got.problem)}`)
    return got.value
  }
  const send = async (cmd: string, args: Record<string, unknown>) => {
    const { end } = pc().run(cmd, args)
    await p.clock.pass(10)
    return end
  }
  const job = (id: string) => pc().jobs.value!.find((j) => j.id === id)!
  const session = (id: string) => pc().sessions.value!.find((s) => s.id === id)!
  const talk = async (id: string) => {
    const seen: { last: Talk | null } = { last: null }
    const c = pc().conversation(id, (v) => void (seen.last = v.value))
    await p.clock.pass(10)
    return { seen, close: c.close, said: () => seen.last!.turns.flatMap((t) => t.parts.flatMap((x) => (x.kind === 'text' ? [x.text] : []))) }
  }
  return { p, client, pc, read, send, job, session, talk, paired, speak: (l: Language) => ((language = l), example.tell()) }
}

describe('the example computer', () => {
  it('is paired and signed in to with no socket', async () => {
    const { p, pc, paired } = await open()
    expect((await paired.done).at).toBe('paired')
    expect(isExample(pc())).toBe(true)
    expect([pc().runtimeId, pc().state.at, pc().name]).toEqual([EXAMPLE, 'live', SAYS.ko['pc']])
    expect(p.did.filter((d) => d.startsWith('connect'))).toEqual([])
    expect(pc().grant).toMatchObject({ actions: ['reply', 'approve', 'control', 'start'], namesOnly: false })
    expect(p.broken).toEqual([])
  })
  it('leaves every other address to the phone', async () => {
    const p = fakePlatform()
    const both = withExample(p.platform, createExample({ language: () => 'ko', now: p.clock.now, after: p.clock.after }))
    await both.connect({ address: '192.0.2.10', port: 1, pin: 'x' })
    expect(p.did).toEqual(['connect 192.0.2.10'])
  })
  it('fills every list', async () => {
    const { pc } = await open()
    const { jobs, sessions, questions, projects, activity } = pc()
    expect(jobs.value!.map((j) => [j.id, j.outcome, j.needs ?? null])).toEqual([
      ['job_ask', 'running', 'answer'],
      ['job_may', 'running', 'permission'],
      ['job_run', 'running', null],
      ['job_failed', 'failed', null],
      ['job_film', 'completed', null]
    ])
    expect(sessions.value!.map((s) => [s.id, s.state, s.needs ?? null])).toEqual([['s_cancel', 'working', null], ['s_logs', 'waiting', 'permission'], ['s_deploy', 'waiting', null]])
    expect([questions.value!.length, projects.value!.length]).toEqual([1, 2])
    expect(activity.value!.map((r) => [r.job?.id, r.what, r.stands])).toEqual([['job_may', 'asks', 'open'], ['job_ask', 'asks', 'open'], ['job_failed', 'failed', 'open'], ['job_film', 'done', 'open']])
    for (const v of [jobs, sessions, questions, projects, activity]) expect(v.problem).toBeNull()
  })
  it.each(['ko', 'en', 'ja', 'es'] as const)('says the last words of a session with no marks around them, as a PC does: %s', async (l) => {
    const { pc } = await open(l)
    expect(pc().sessions.value!.map((s) => s.last ?? '').filter((said) => said === '' || /[`*#|]/.test(said))).toEqual([])
  })
  it('has all of what a screen reads of it', async () => {
    const { read, pc } = await open()
    for (const j of pc().jobs.value!) {
      const d = await read('jobs-get', { id: j.id }, jobDetail)
      expect([j.id, d.tasks!.length, d.done]).toEqual([j.id, j.total, j.done])
    }
    expect((await read('runtime-overview', {}, loadOf)).cpu).toBeGreaterThan(0)
    expect((await read('accounts-usage', {}, usageRows)).map((a) => a.provider)).toEqual(['claude', 'codex'])
    for (const [cmd, args] of [['sessions-models', { id: 's_deploy' }], ['accounts-models', { account: 'a_claude' }], ['accounts-models', { account: 'a_codex' }]] as const) expect((await read(cmd, args, sessionModels)).models.length).toBeGreaterThan(1)
  })
  it('has results that hold together', async () => {
    const { read, job } = await open()
    const failed = await read('tasks-result', { id: 'task_failed_1' }, taskResult)
    expect([failed.status, failed.checks[0].tests, failed.checks[0].failures.length, failed.next]).toEqual(['failed', { passed: 7, failed: 2, skipped: 0 }, 2, { ask: true, recheck: true }])
    expect(await read('tasks-check-output', { id: 'task_failed_1', check: failed.checks[0].id }, outputRead)).toContain('2 failed, 7 passed')
    const film = await read('tasks-result', { id: 'task_film_1' }, taskResult)
    expect([film.status, film.review?.verdict, film.checks.every((c) => c.status === 'passed'), film.report]).toEqual(['completed', 'approved', true, SAYS.ko['film.report']])
    expect(job('job_film').checks).toEqual({ passed: 2, total: 2 })
    for (const task of ['task_failed_1', 'task_film_1']) {
      const { files, total } = await read('runs-changed-files', { id: 'run', taskId: task }, filesRead)
      expect(files.length).toBe(total)
      for (const f of files) {
        const { patch } = await read('runs-diff', { id: 'run', taskId: task, file: f.id }, diffRead)
        const count = (c: string) => patch.split('\n').filter((l) => l[0] === c && !l.startsWith(c.repeat(3))).length
        expect([f.path, count('+'), count('-')]).toEqual([f.path, f.added, f.removed])
      }
    }
    // A Task that is not over has none of it
    expect((await read('tasks-result', { id: 'task_run_2' }, taskResult)).next).toEqual({ ask: 'not-over', recheck: 'not-over' })
  })
  it('has a picture and a film that are what they are said to be', async () => {
    const { read } = await open()
    const { files } = await read('tasks-media', { id: 'task_film_1' }, taskOutputs)
    expect(files.map((f) => f.kind).sort()).toEqual(['image', 'video'])
    for (const f of files) {
      const piece = await read('tasks-media-chunk', { id: 'task_film_1', file: f.rel, offset: 0, length: f.size }, outputPiece)
      const bytes = Buffer.from(piece.base64, 'base64')
      expect([f.rel, bytes.length, createHash('sha256').update(bytes).digest('hex'), piece.changing]).toEqual([f.rel, f.size, piece.sha256, false])
      expect(bytes.subarray(...(f.kind === 'image' ? [0, 3] : [4, 8])).toString('latin1')).toBe(f.kind === 'image' ? '\u00ff\u00d8\u00ff' : 'ftyp')
      // The app asks for no more at a time than this (lib/film.ts PIECE), and gets all of it
      expect(f.size).toBeLessThan(524_288)
    }
  })
})

describe('what a person does there', () => {
  it('a message is answered, and that it is an example is said', async () => {
    const { p, send, talk, session, pc } = await open()
    const { said } = await talk('s_deploy')
    const before = said().length
    expect((await send('sessions-send', { id: 's_deploy', text: '<b>안녕</b>' })).at).toBe('done')
    expect([said().slice(before), session('s_deploy').state]).toEqual([['<b>안녕</b>'], 'working'])
    await p.clock.pass(1_600)
    expect([said().slice(before), session('s_deploy').state]).toEqual([['<b>안녕</b>', SAYS.ko['reply']], 'waiting'])
    expect(pc().activity.value!.find((r) => r.session?.id === 's_deploy')?.what).toBe('replied')
  })
  it('one at work takes a message as on a PC, answers all it was sent, and is at work still', async () => {
    const { p, send, talk, session } = await open()
    const { said } = await talk('s_cancel')
    const before = said().length
    for (const text of ['하나', '둘']) expect((await send('sessions-send', { id: 's_cancel', text })).at).toBe('done')
    await p.clock.pass(1_600)
    expect([said().slice(before), session('s_cancel').state]).toEqual([['하나', '둘', SAYS.ko['reply']], 'working'])
  })
  it('one whose Job ends while it answers waits once it has answered', async () => {
    const { p, send, talk, session, job } = await open()
    const { seen } = await talk('s_logs')
    await send('sessions-answer', { id: 's_logs', request: seen.last!.facts!.requests[0].id, proc: seen.last!.facts!.proc, answer: { kind: 'approval', decision: 'accept' } })
    await p.clock.pass(2_500)
    expect((await send('sessions-send', { id: 's_logs', text: '하나' })).at).toBe('done')
    await p.clock.pass(700)
    expect([job('job_may').outcome, session('s_logs').state]).toEqual(['completed', 'working'])
    await p.clock.pass(1_600)
    expect(session('s_logs').state).toBe('waiting')
  })
  it('one that asks, and one that was ended take no message', async () => {
    const { send } = await open()
    const why = async (id: string) => {
      const e = await send('sessions-send', { id, text: 'x' })
      return e.at === 'refused' ? [e.said.say, e.said.reason] : [e.at]
    }
    expect(await why('s_logs')).toEqual(['not-waiting', 'prompt'])
    expect((await send('sessions-stop', { id: 's_deploy' })).at).toBe('done')
    expect(await why('s_deploy')).toEqual(['not-waiting', 'unknown'])
    expect(await why('nobody')).toEqual(['gone', undefined])
  })
  it('what is at work can be stopped, and takes a message then', async () => {
    const { p, send, session, talk } = await open()
    const { seen, said } = await talk('s_cancel')
    await send('sessions-cancel', { id: 's_cancel' })
    expect(session('s_cancel').state).toBe('waiting')
    expect(seen.last!.turns.flatMap((t) => t.parts).every((x) => x.kind !== 'tool' || x.outcome !== null)).toBe(true)
    await send('sessions-send', { id: 's_cancel', text: '하나' })
    await send('sessions-cancel', { id: 's_cancel' })
    await p.clock.pass(5_000)
    expect(said().at(-1)).toBe('하나')
  })
  it.each([['accept', 'logs.done'], ['decline', 'logs.declined']] as const)('a permission that is answered with %s goes on, and its Job is done', async (decision, last) => {
    const { p, send, job, session, talk, pc } = await open()
    const { seen, said } = await talk('s_logs')
    const card = seen.last!.facts!.requests[0]
    expect(card.kind).toBe('approval')
    const args = { id: 's_logs', request: card.id, proc: seen.last!.facts!.proc, answer: { kind: 'approval', decision } }
    expect((await send('sessions-answer', args)).at).toBe('done')
    expect([seen.last!.facts!.requests, session('s_logs').needs, job('job_may').needs]).toEqual([[], undefined, undefined])
    expect(pc().activity.value!.find((r) => r.job?.id === 'job_may')?.stands).toBe('answered')
    // It takes one answer
    expect((await send('sessions-answer', { ...args, answer: { kind: 'approval', decision: 'acceptForSession' } })).at).toBe('answered-before')
    await p.clock.pass(3_100)
    expect([said().at(-1), job('job_may').outcome]).toEqual([SAYS.ko[last], 'completed'])
    expect(pc().activity.value!.find((r) => r.job?.id === 'job_may')?.what).toBe('done')
  })
  it('a question that is answered lets its Job go on', async () => {
    const { p, send, job, pc } = await open()
    const [q] = pc().questions.value!
    expect(q.options).toEqual([SAYS.ko['ask.sheet'], SAYS.ko['ask.inline'], SAYS.ko['ask.both']])
    expect((await send('questions-answer', { id: q.id, answer: q.options![0] })).at).toBe('done')
    expect([pc().questions.value, job('job_ask').needs, job('job_ask').now]).toEqual([[], undefined, SAYS.ko['ask.task']])
    expect(await send('questions-answer', { id: q.id, answer: '딴것' })).toEqual({ at: 'answered-before', answer: q.options![0] })
    await p.clock.pass(6_100)
    expect(job('job_ask').outcome).toBe('completed')
  })
  it('a Job is paused, and goes on from there', async () => {
    const { p, send, job, session, pc } = await open()
    const [q] = pc().questions.value!
    await send('questions-answer', { id: q.id, answer: 'x' })
    for (const id of ['job_ask', 'job_run']) await send('runs-stop', { id: job(id).runId })
    await p.clock.pass(20_000)
    expect([job('job_ask').outcome, job('job_run').outcome, session('s_cancel').state]).toEqual(['paused', 'paused', 'waiting'])
    for (const id of ['job_ask', 'job_run']) await send('runs-resume', { id: job(id).runId })
    expect([job('job_ask').outcome, job('job_run').outcome, session('s_cancel').state]).toEqual(['running', 'running', 'working'])
    await p.clock.pass(6_100)
    expect([job('job_ask').outcome, job('job_run').outcome]).toEqual(['completed', 'running'])
  })
  it('what a paused Job asks is asked again once it goes on', async () => {
    const { p, send, job, session, pc } = await open()
    const at = () => pc().activity.value!.find((r) => r.job?.id === 'job_may')?.stands
    await send('runs-stop', { id: job('job_may').runId })
    expect([job('job_may').needs, session('s_logs').needs, at()]).toEqual([undefined, undefined, 'over'])
    await send('runs-resume', { id: job('job_may').runId })
    expect([job('job_may').needs, session('s_logs').needs, at()]).toEqual(['permission', 'permission', 'open'])
    // Paused in the middle of what was allowed, it is taken up from there
    await send('sessions-answer', { id: 's_logs', request: 'r_logs', proc: '1', answer: { kind: 'approval', decision: 'accept' } })
    await send('runs-stop', { id: job('job_may').runId })
    await p.clock.pass(10_000)
    expect(job('job_may').outcome).toBe('paused')
    await send('runs-resume', { id: job('job_may').runId })
    await p.clock.pass(3_100)
    expect(job('job_may').outcome).toBe('completed')
  })
  it('checks that run again pass', async () => {
    const { p, send, read, job } = await open()
    await send('tasks-recheck', { task: 'task_failed_1' })
    const now = await read('tasks-result', { id: 'task_failed_1' }, taskResult)
    expect([now.recheck !== undefined, now.next.recheck]).toEqual([true, 'busy'])
    await p.clock.pass(4_100)
    const then = await read('tasks-result', { id: 'task_failed_1' }, taskResult)
    expect([then.status, then.recheck, then.checks.map((c) => c.status), then.checks[0].tests]).toEqual(['completed', undefined, ['passed', 'passed'], { passed: 9, failed: 0, skipped: 0 }])
    expect(job('job_failed').outcome).toBe('completed')
  })
  it('work that is sent back is done again', async () => {
    const { p, send, read, job } = await open()
    await send('tasks-revise', { task: 'task_film_1', instruction: '더 밝게' })
    expect([job('job_film').outcome, (await read('tasks-result', { id: 'task_film_1' }, taskResult)).revision]).toEqual(['running', 2])
    const again = await send('tasks-revise', { task: 'task_film_1', instruction: '더' })
    expect(again).toMatchObject({ at: 'refused', said: { say: 'not-now', why: 'busy' } })
    await p.clock.pass(6_100)
    expect(job('job_film').outcome).toBe('completed')
  })
  it('a session that is started here is one of the list, and is answered', async () => {
    const { p, send, session, talk } = await open()
    const end = await send('sessions-create', { project: 'p_shop', account: 'a_codex', prompt: '테스트를 추가해 줘' })
    const { id } = (end as { body: { id: string } }).body
    expect([session(id).provider, session(id).state]).toEqual(['codex', 'working'])
    const { said } = await talk(id)
    await p.clock.pass(1_600)
    expect(said()).toEqual(['테스트를 추가해 줘', SAYS.ko['reply']])
  })
  it('another model is kept', async () => {
    const { send, read } = await open()
    const before = await read('sessions-models', { id: 's_deploy' }, sessionModels)
    const other = before.models.find((m) => m.id !== before.model)!
    await send('sessions-model', { id: 's_deploy', model: other.id })
    expect((await read('sessions-models', { id: 's_deploy' }, sessionModels)).model).toBe(other.id)
  })
  it('stays as it was left over a connection that went', async () => {
    const { p, client, pc, job } = await open()
    const { end } = pc().run('questions-answer', { id: 'q_sheet', answer: 'x' })
    p.show(false)
    await p.clock.pass(60_000)
    expect(pc().state.at).toBe('off')
    p.show(true)
    await p.clock.pass(100)
    expect([pc().state.at, (await end).at, job('job_ask').outcome, client.computers().length]).toEqual(['live', 'done', 'completed', 1])
  })
  it('is not left for the language it speaks already', async () => {
    const p = fakePlatform()
    let language: Language = 'ko'
    const example = createExample({ language: () => language, now: p.clock.now, after: p.clock.after })
    const said: string[] = []
    example.connect().onLine((l) => void said.push(l))
    example.tell()
    await p.clock.pass(10)
    expect(said).toEqual([])
    language = 'en'
    example.tell()
    await p.clock.pass(10)
    expect(said).toHaveLength(1)
  })
  it('names what happens as it did at no earlier start: what was read then is kept', async () => {
    const happened = async (now: number): Promise<string[]> => {
      const p = fakePlatform()
      const wire = createExample({ language: () => 'ko', now: () => now, after: p.clock.after }).connect()
      const said: { id: string; body: { rows?: { id: string }[] } }[] = []
      wire.onLine((l) => void said.push(JSON.parse(l)))
      wire.send(JSON.stringify({ t: 'call', id: '1', cmd: 'sessions-send', args: { id: 's_deploy', text: 'x' } }))
      await p.clock.pass(1_600)
      wire.send(JSON.stringify({ t: 'call', id: '2', cmd: 'activity-list', args: {} }))
      await p.clock.pass(10)
      return said.find((s) => s.id === '2')!.body.rows!.map((r) => r.id)
    }
    const [first, second] = [await happened(1_000_000_000), await happened(1_000_060_000)]
    expect(first[0]).not.toBe(second[0])
    // What was there from the start is what it was
    expect(first.slice(1)).toEqual(second.slice(1))
  })
  it('is no computer a code can name: that one would be taken for it', () => {
    const real = `astera-phone:v1:192.0.2.10:47831:${'o'.repeat(22)}:${'f'.repeat(43)}:rt_0011223344556677:1-2`
    expect(codeOfPc(real)).toBe(real)
    expect(codeOfPc(real.replace('rt_0011223344556677', EXAMPLE))).toBe('')
    expect(codeOfPc(EXAMPLE_CODE)).toBe('')
    expect(codeOfPc('hello')).toBe('hello')
  })
  it('speaks another language at once, what is open too', async () => {
    const { p, pc, talk, speak, job } = await open('ko')
    const { said } = await talk('s_deploy')
    speak('en')
    await p.clock.pass(100)
    expect([pc().name, job('job_run').title, said()[0]]).toEqual([SAYS.en['pc'], SAYS.en['run.title'], SAYS.en['deploy.me']])
  })
  it('lets the phone go when it is removed', async () => {
    const { p, client } = await open()
    const gone = client.remove(EXAMPLE)
    await p.clock.pass(100)
    expect([await gone, client.computers(), [...p.keys]]).toEqual([{ told: true }, [], []])
  })
})

it('answers every command of a phone, or says which it does not', () => {
  const all = Object.keys(PHONE_COMMANDS)
  expect([...Object.keys(ANSWERS), ...UNANSWERED].sort()).toEqual([...all].sort())
})

describe('the words of the example', () => {
  const LANGUAGES = Object.keys(SAYS) as Language[]
  const keys = Object.keys(SAYS.ko) as ExampleKey[]
  it.each(LANGUAGES)('are all there in %s', (l) => {
    expect(Object.keys(SAYS[l]).sort()).toEqual([...keys].sort())
    for (const k of keys) expect([l, k, SAYS[l][k].trim() === SAYS[l][k] && SAYS[l][k] !== '', /[–—]| - /.test(SAYS[l][k])]).toEqual([l, k, true, false])
  })
  it('call the device 모바일', () => expect(keys.filter((k) => /휴대폰|핸드폰|스마트폰|폰/.test(SAYS.ko[k]))).toEqual([]))
  it('name no real address or folder', () => expect(LANGUAGES.flatMap((l) => keys.filter((k) => /https?:|[A-Z]:\\|\/home\/|\/Users\/|\d+\.\d+\.\d+\.\d+/.test(SAYS[l][k])))).toEqual([]))
})
