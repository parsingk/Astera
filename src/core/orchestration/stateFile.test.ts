import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answerFromFile, fileAnswerable, readStateFile } from './stateFile'
import { emptyState } from './state'
import { migrateLoadedState } from './store'

describe('fileAnswerable', () => {
  // 아무도 안 쓰는 파일은 기다려도 바뀌지 않는다 — 기다리는 명령은 여기서 답할 수 없다.
  it('기다리는 명령은 파일로 답할 수 없다', () => {
    expect(fileAnswerable('jobs-wait')).toBe(false)
    expect(fileAnswerable('runs-wait')).toBe(false)
    expect(fileAnswerable('runs-follow')).toBe(false)
    expect(fileAnswerable('check')).toBe(false)
    expect(fileAnswerable('ask')).toBe(false)
  })

  it('보기만 하는 명령은 파일로 답한다', () => {
    for (const cmd of ['jobs-list', 'jobs-get', 'runs-list', 'runs-get', 'tasks-list',
                       'questions-list', 'questions-get', 'projects-list', 'projects-get',
                       'projects-find', 'status', 'dispatch-show', 'inbox', 'run-configs', 'runs-checks'])
      expect(fileAnswerable(cmd)).toBe(true)
  })

  // 쓰는 명령은 물어볼 것도 없다. 파일을 고치는 것은 Host 의 일이다.
  it('쓰는 명령은 파일로 답하지 않는다', () => {
    expect(fileAnswerable('questions-answer')).toBe(false)
    expect(fileAnswerable('task-create')).toBe(false)
    expect(fileAnswerable('worker-start')).toBe(false)
  })

  // 목록에 없는 것은 전부 아니다 — 나중에 붙는 명령이 조용히 옛 답을 내지 않게.
  it('모르는 명령은 파일로 답하지 않는다', () => {
    expect(fileAnswerable('something-new')).toBe(false)
  })

  // **영수증은 이 파일에 없다**(요청 영수증 설계 §4·§8). Host 의 메모리에 있으므로 Host 가 없으면
  // 가지고 있을 영수증도 없다 — 그래서 3 이 옳은 답이고, 파일을 읽어 `absent` 라고 답하면 그것은
  // "이 Host 는 모른다" 가 아니라 "아무 Host 도 없었다" 를 영수증의 말투로 옮긴 거짓말이 된다.
  it('requests-show 는 파일로 답하지 않는다 — Host 가 없으면 영수증도 없다', () => {
    expect(fileAnswerable('requests-show')).toBe(false)
  })
})

describe('readStateFile', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-statefile-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('없는 파일은 빈 상태가 아니라 null 이다', () => {
    expect(readStateFile(path.join(dir, 'nope.json'))).toBeNull()
  })

  it('읽을 수 없는 파일도 null 이다 — 빈 Job 목록이 아니다', async () => {
    const p = path.join(dir, 'orchestration.json')
    await fs.writeFile(p, '{ not json', 'utf8')
    expect(readStateFile(p)).toBeNull()
  })

  it('상태가 아닌 것도 null 이다', async () => {
    const p = path.join(dir, 'orchestration.json')
    await fs.writeFile(p, JSON.stringify({ hello: 'world' }), 'utf8')
    expect(readStateFile(p)).toBeNull()
  })

  // F3: 맨 JSON.parse 면 Job 이 갈리기 전에 쓰인 파일이 CLI 에서만 빈 목록으로 보인다.
  // store.load() 가 쓰는 이행을 그대로 태워야 같은 파일이 두 프로세스에 같게 보인다.
  it('Job 이 갈리기 전에 쓰인 파일도 store 와 같은 이행을 거쳐 읽힌다', async () => {
    const p = path.join(dir, 'orchestration.json')
    await fs.writeFile(
      p,
      JSON.stringify({
        runs: [{ id: 'run_old', objective: '옛 회차', cwd: 'D:/p', createdAt: '2026-01-01T00:00:00.000Z' }],
        tasks: [],
        dispatches: [],
        messages: [],
        deliveries: [],
        gates: []
      }),
      'utf8'
    )
    const state = readStateFile(p)
    expect(state?.jobs).toHaveLength(1)
    expect(state?.jobs[0].objective).toBe('옛 회차')
    expect(state?.runs[0].id).toBe('run_old')
    // projects 도 같은 이행이 채운다 — 없으면 projects-list 가 터진다.
    expect(state?.projects).toEqual([])
  })

  // F42: 분리 이전 파일에는 `jobs` 칸이 없어서 읽을 때마다 이행이 Job 을 새로 만든다. 그 id 가
  // 매번 새로 지어지면 `jobs get --id` 는 다음 읽기에서 없는 id 가 되고(Host 재시작, 앱 재시작,
  // 그리고 CLI 는 호출 하나가 프로세스 하나라 매번), 사람은 같은 파일을 두 번 읽고 서로 다른 답을
  // 받는다. 세 번 불러 본 것은 실제로 그렇게 발견했기 때문이다.
  const writeLegacy = async (runs: unknown[]): Promise<string> => {
    const p = path.join(dir, 'orchestration.json')
    await fs.writeFile(
      p,
      JSON.stringify({ runs, tasks: [], dispatches: [], messages: [], deliveries: [], gates: [] }),
      'utf8'
    )
    return p
  }
  const legacyRun = (id: string): Record<string, unknown> => ({
    id,
    objective: `${id} 의 목표`,
    cwd: 'D:/p',
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('같은 파일을 여러 번 읽어도 Job id 가 같다', async () => {
    const p = await writeLegacy([legacyRun('run_a'), legacyRun('run_b')])
    const ids = (): (string | undefined)[] => readStateFile(p)?.jobs.map((j) => j.id) ?? []
    expect(ids()).toHaveLength(2)
    expect(ids()).toEqual(ids())
    expect(ids()).toEqual(ids())
  })

  // 결정적이라는 것이 "다 같다" 로 무너지면 두 Job 이 한 id 를 나눠 갖는다.
  it('서로 다른 옛 Run 은 서로 다른 Job id 를 받는다', async () => {
    const p = await writeLegacy([legacyRun('run_a'), legacyRun('run_b')])
    const jobs = readStateFile(p)?.jobs ?? []
    expect(new Set(jobs.map((j) => j.id)).size).toBe(2)
  })

  // 회차는 옛 id 를 물려받고 Job 만 새 id 를 받는다 — 그 Job id 가 어디서 왔는지 사람이 읽을 수
  // 있어야, 저널에 남은 runId 와 대조할 수 있다.
  it('Job id 는 그 Job 을 정의한 옛 Run 의 id 에서 나온다', async () => {
    const p = await writeLegacy([legacyRun('run_a')])
    const state = readStateFile(p)
    expect(state?.jobs[0].id).toBe('job_run_a')
    expect(state?.runs[0].id).toBe('run_a')
  })
})

describe('answerFromFile', () => {
  const call = (cmd: string, args: Record<string, unknown> = {}, state = emptyState()) =>
    answerFromFile({ state, cmd, args, sessionId: '' })

  it('읽기 명령을 Host 가 답하는 것과 같은 모양으로 답한다', async () => {
    const r = await call('jobs-list')
    expect(r.status).toBe(200)
    expect(r.body).toEqual([])
  })

  it('인자를 틀리면 그 명령 자신의 오류가 그대로 나온다', async () => {
    const r = await call('projects-get')
    expect(r.status).toBe(400)
  })

  // 이 답은 Host 가 없어서 파일에서 꺼낸 것이다. running: true 는 handleCommand 가 "여기 닿았으면
  // 앱이 있다"는 전제로 적은 값이고, 이 길에서는 그 전제가 거짓이다.
  it('status 는 Host 가 돌고 있다고 말하지 않는다', async () => {
    const r = await call('status')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ running: false, pid: null })
  })

  it('status 의 나머지 숫자는 파일에서 센 그대로다', async () => {
    const state = emptyState()
    state.projects = [
      { id: 'proj_1', path: 'D:/p', name: 'p', addedAt: '2026-01-01T00:00:00.000Z' }
    ]
    const r = await call('status', {}, state)
    expect(r.body).toMatchObject({ projects: 1, jobs: 0, questionsOpen: 0 })
  })
})

describe('Task and Dispatch fields for delegation, revisions, reviewers and cancels (state file load)', () => {
  const fixtureDir = path.join(__dirname, '__fixtures__')
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-sf7-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })

  const load = async (mutate: (s: any) => void): Promise<any> => {
    const s = JSON.parse(await fs.readFile(path.join(fixtureDir, 'state-c102087c.json'), 'utf8'))
    mutate(s)
    const f = path.join(dir, 'state.json')
    await fs.writeFile(f, JSON.stringify(s))
    return readStateFile(f)
  }

  it('a state file saved by c102087c loads deep-equal to itself', async () => {
    const raw = JSON.parse(await fs.readFile(path.join(fixtureDir, 'state-c102087c.json'), 'utf8'))
    const got = readStateFile(path.join(fixtureDir, 'state-c102087c.json'))
    expect(got).toEqual(raw)
  })

  it('each new field round-trips', async () => {
    const task = {
      acceptanceCriteria: ['a', 'b'], delegation: { by: 'sess_1', key: 'k', at: 'T' }, revision: 3,
      revisionRequests: [{ revision: 2, instruction: 'fix', by: 'person', at: 'T' }], hostPlaced: true,
      reviewer: { accountIds: ['a1'] }, cancelled: { by: 'person', at: 'T', reason: 'r', confirmed: true }
    }
    const s = await load((x) => { Object.assign(x.tasks[0], task); x.dispatches[0].revision = 2; x.dispatches[0].report = 'body' })
    const { id, runId, title, spec, deps, status, result, filesModified, externalAgentId, validateConfigIds, checks, reviewIssues, reviewRequested, consecutiveFailures, createdAt, updatedAt, ...extra } = s.tasks[0]
    expect(extra).toEqual(task)
    expect({ revision: s.dispatches[0].revision, report: s.dispatches[0].report }).toEqual({ revision: 2, report: 'body' })
    const s2 = await load((x) => { x.tasks[0].reviewer = { agentId: 'ext_0a1b2c3d' } })
    expect(s2.tasks[0].reviewer).toEqual({ agentId: 'ext_0a1b2c3d' })
    const s3 = await load((x) => { x.tasks[0].reviewer = { agentId: 'ext_0a1b2c3d', accountIds: 5 } })
    expect(s3.tasks[0].reviewer).toEqual({ agentId: 'ext_0a1b2c3d' })
  })

  // Model profiles fix round 1 (a Task 8 bug): the model profile a Task's chosen reviewer reviews on outlives a restart.
  // Only a model profile id is kept; anything else is dropped and the reviewer stays.
  it("a Task's chosen reviewer keeps its model profile across a load, and loses one that is not a profile id", async () => {
    const kept = await load((x) => { x.tasks[0].reviewer = { agentId: 'ext_0a1b2c3d', modelProfileId: 'mp_0123456789ab' } })
    expect(kept.tasks[0].reviewer).toEqual({ agentId: 'ext_0a1b2c3d', modelProfileId: 'mp_0123456789ab' })
    for (const bad of ['gpt', 'mp_0123', 'MP_0123456789AB', 7, null]) {
      const s = await load((x) => { x.tasks[0].reviewer = { agentId: 'ext_0a1b2c3d', modelProfileId: bad } })
      expect(s.tasks[0].reviewer, String(bad)).toEqual({ agentId: 'ext_0a1b2c3d' })
    }
    // The Host's own load takes the same path (migrateLoadedState)
    const st = emptyState()
    st.tasks = [{ id: 'tsk_a', runId: 'r', title: 't', spec: 's', deps: [], status: 'pending', consecutiveFailures: 0, createdAt: 'T', updatedAt: 'T', reviewer: { agentId: 'ext_0a1b2c3d', modelProfileId: 'mp_0123456789ab' } }]
    expect(migrateLoadedState(st).tasks[0].reviewer).toEqual({ agentId: 'ext_0a1b2c3d', modelProfileId: 'mp_0123456789ab' })
  })

  it('malformed values are dropped on load, the Task is kept', async () => {
    const s = await load((x) => {
      Object.assign(x.tasks[0], {
        revision: 0, acceptanceCriteria: 'x', delegation: { by: '', at: 'T' }, revisionRequests: [{ revision: 1, instruction: 'x', by: 'b', at: 'T' }],
        hostPlaced: 'yes', reviewer: { agentId: '' }, cancelled: { by: 'p', at: 'T', confirmed: 'true' }
      })
      x.dispatches[0].revision = 0
      x.dispatches[0].report = 5
    })
    const t = s.tasks[0]
    for (const k of ['revision', 'acceptanceCriteria', 'delegation', 'revisionRequests', 'hostPlaced', 'reviewer', 'cancelled'])
      expect(t).not.toHaveProperty(k)
    expect(t.id).toBe('tsk_a')
    expect(t.externalAgentId).toBe('ext_0a1b2c3d')
    expect(s.dispatches[0]).not.toHaveProperty('revision')
    expect(s.dispatches[0]).not.toHaveProperty('report')
  })

  it('21 criteria, an over-long criterion and an empty one drop the whole list', async () => {
    for (const bad of [Array.from({ length: 21 }, () => 'c'), ['a'.repeat(501)], ['ok', ''], []]) {
      const s = await load((x) => { x.tasks[0].acceptanceCriteria = bad })
      expect(s.tasks[0]).not.toHaveProperty('acceptanceCriteria')
    }
    const ok = await load((x) => { x.tasks[0].acceptanceCriteria = Array.from({ length: 20 }, () => 'a'.repeat(500)) })
    expect(ok.tasks[0].acceptanceCriteria).toHaveLength(20)
  })

  it('revisionRequests keeps only the well-formed items', async () => {
    const good = { revision: 2, instruction: 'i', by: 'b', at: 'T' }
    const s = await load((x) => { x.tasks[0].revisionRequests = [good, { ...good, revision: 1 }, { ...good, instruction: '' }, 7] })
    expect(s.tasks[0].revisionRequests).toEqual([good])
  })

  // Universal agents Task 12: a revision's idempotency key rides on its request; a bad one is dropped, its request kept
  it('a revision request keeps a good key, and loses only a bad one', async () => {
    const good = { revision: 2, instruction: 'i', by: 'b', at: 'T' }
    const keyed = { ...good, revision: 3, key: 'k'.repeat(200) }
    const s = await load((x) => {
      x.tasks[0].revisionRequests = [keyed, { ...good, revision: 4, key: '' }, { ...good, revision: 5, key: 7 }, { ...good, revision: 6, key: 'k'.repeat(201) }]
    })
    expect(s.tasks[0].revisionRequests).toEqual([keyed, { ...good, revision: 4 }, { ...good, revision: 5 }, { ...good, revision: 6 }])
  })

  // The controller's rulings round, C3: run-merge's stamp, which a completed Task's revision reads, is a text or nothing
  it('a Run keeps a merge stamp that is a text, and loses one that is not', async () => {
    const s = await load((x) => { x.runs[0].mergedAt = '2026-12-10T00:00:00.000Z' })
    expect(s.runs[0].mergedAt).toBe('2026-12-10T00:00:00.000Z')
    const bad = await load((x) => { x.runs[0].mergedAt = 7 })
    expect(bad.runs[0]).not.toHaveProperty('mergedAt')
    expect(bad.runs[0].id).toBe(s.runs[0].id)
  })

  // Universal agents Task 13: a review Dispatch's independence label, which tasks-result shows, is one of the two or nothing
  it("a review Dispatch keeps an independence label it knows, and loses any other", async () => {
    for (const label of ['cross-agent', 'same-agent-separate-session']) {
      const s = await load((x) => { x.dispatches[0].independence = label })
      expect(s.dispatches[0].independence).toBe(label)
    }
    for (const bad of ['independent', 7, null]) {
      const s = await load((x) => { x.dispatches[0].independence = bad })
      expect(s.dispatches[0]).not.toHaveProperty('independence')
      expect(s.dispatches[0].id).toBeDefined()
    }
  })

  // Model profiles design 3.11: a review Dispatch's model independence is one of the three or nothing, and a Task's ask
  // for a different model is true or nothing
  it('a review Dispatch keeps a model independence it knows and a Task keeps requireDifferentModel only as true', async () => {
    for (const m of ['same-model', 'different-model', 'model-unknown']) {
      const s = await load((x) => { x.dispatches[0].modelIndependence = m })
      expect(s.dispatches[0].modelIndependence).toBe(m)
    }
    for (const bad of ['independent', 7, null]) {
      const s = await load((x) => { x.dispatches[0].modelIndependence = bad })
      expect(s.dispatches[0]).not.toHaveProperty('modelIndependence')
      expect(s.dispatches[0].id).toBeDefined()
    }
    expect((await load((x) => { x.tasks[0].requireDifferentModel = true })).tasks[0].requireDifferentModel).toBe(true)
    for (const bad of [false, 'true', 1]) {
      const s = await load((x) => { x.tasks[0].requireDifferentModel = bad })
      expect(s.tasks[0]).not.toHaveProperty('requireDifferentModel')
      expect(s.tasks[0].id).toBeDefined()
    }
  })

  // Final review M2: a Task's model profile is a profile id or nothing, and a Dispatch's binding a whole binding or nothing,
  // so a damaged or hand-edited file never reaches the timeline as "undefined · undefined" or a profile lookup as a number
  it('a Task keeps a model profile id and a Dispatch a whole model binding; anything else is dropped, the record kept', async () => {
    const binding = { profileId: 'mp_0123456789ab', revision: 2, name: 'GPT OSS', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local', authKind: 'local-no-auth' }
    const kept = await load((x) => { x.tasks[0].modelProfileId = 'mp_0123456789ab'; x.dispatches[0].modelBinding = binding })
    expect(kept.tasks[0].modelProfileId).toBe('mp_0123456789ab')
    expect(kept.dispatches[0].modelBinding).toEqual(binding)
    for (const bad of ['gpt', 'mp_0123', 'MP_0123456789AB', 7, null, {}]) {
      const s = await load((x) => { x.tasks[0].modelProfileId = bad })
      expect(s.tasks[0], String(bad)).not.toHaveProperty('modelProfileId')
      expect(s.tasks[0].id).toBe('tsk_a')
    }
    for (const bad of [{}, { ...binding, modelId: 7 }, { ...binding, revision: '2' }, 'mp_0123456789ab', 7, null]) {
      const s = await load((x) => { x.dispatches[0].modelBinding = bad })
      expect(s.dispatches[0], JSON.stringify(bad)).not.toHaveProperty('modelBinding')
      expect(s.dispatches[0].id).toBeDefined()
    }
    // A binding with a field of its own beyond the binding's keeps only the binding's; an unknown billing reads as unknown
    const extra = await load((x) => { x.dispatches[0].modelBinding = { ...binding, billingKind: 'free', secret: 'x' } })
    expect(extra.dispatches[0].modelBinding).toEqual({ ...binding, billingKind: 'unknown' })
    // The Host's own load takes the same path (migrateLoadedState)
    const st = emptyState()
    st.tasks = [{ id: 'tsk_a', runId: 'r', title: 't', spec: 's', deps: [], status: 'pending', consecutiveFailures: 0, createdAt: 'T', updatedAt: 'T', modelProfileId: 7 as unknown as string }]
    expect(migrateLoadedState(st).tasks[0]).not.toHaveProperty('modelProfileId')
  })

  // Universal agents Task 14: whether the end of a Dispatch a cancel stopped was seen, which confirms the cancel, is a
  // boolean or nothing
  it('a Dispatch keeps whether the end of the process a cancel stopped was seen, and loses any other value', async () => {
    for (const seen of [true, false]) {
      const s = await load((x) => { x.dispatches[0].exitObserved = seen })
      expect(s.dispatches[0].exitObserved).toBe(seen)
    }
    for (const bad of ['true', 1, null]) {
      const s = await load((x) => { x.dispatches[0].exitObserved = bad })
      expect(s.dispatches[0]).not.toHaveProperty('exitObserved')
      expect(s.dispatches[0].id).toBeDefined()
    }
  })

  it('a report over 20 000 characters is cut to its last 20 000', async () => {
    const long = 'x'.repeat(5) + 'y'.repeat(20_000)
    const s = await load((x) => { x.dispatches[0].report = long })
    expect(s.dispatches[0].report).toBe('y'.repeat(20_000))
  })

  // Universal agents Task 14, fix round 3: the ends of removed review Dispatches not seen yet; a bad entry is lost alone
  it('reviewEndsUnseen keeps its good entries and drops the rest, and the field when none is left', async () => {
    const s = await load((x) => {
      x.tasks[0].reviewEndsUnseen = [{ dispatchId: 'dsp_r1', sessionId: 's1' }, { dispatchId: 'dsp_r2' }, { dispatchId: 5 }, { dispatchId: 'dsp_r3', sessionId: 7 }, 'x']
    })
    expect(s.tasks[0].reviewEndsUnseen).toEqual([{ dispatchId: 'dsp_r1', sessionId: 's1' }, { dispatchId: 'dsp_r2' }])
    for (const bad of [[], 'x', [{ sessionId: 's' }]]) {
      const t = await load((x) => { x.tasks[0].reviewEndsUnseen = bad })
      expect(t.tasks[0]).not.toHaveProperty('reviewEndsUnseen')
    }
  })

  // Universal agents Task 15: the outcomes already told to a delegated Task's coordinator; a bad entry is lost alone, so
  // a reload never tells a good one twice
  it('resultsDelivered keeps its well-formed keys and drops the rest, and the field when none is left', async () => {
    const s = await load((x) => {
      x.tasks[0].resultsDelivered = ['1:succeeded', '2:unknown', '2:cancelled', '0:failed', '1:done', 'x', 3, '1:blocked ']
    })
    expect(s.tasks[0].resultsDelivered).toEqual(['1:succeeded', '2:unknown', '2:cancelled'])
    for (const bad of [[], 'x', ['1:maybe'], 7]) {
      const t = await load((x) => { x.tasks[0].resultsDelivered = bad })
      expect(t.tasks[0]).not.toHaveProperty('resultsDelivered')
      expect(t.tasks[0].id).toBe('tsk_a')
    }
  })

  it('delegation without key and a cancelled without reason are kept', async () => {
    const s = await load((x) => { x.tasks[0].delegation = { by: 'person', at: 'T' }; x.tasks[0].cancelled = { by: 'p', at: 'T', confirmed: false } })
    expect(s.tasks[0].delegation).toEqual({ by: 'person', at: 'T' })
    expect(s.tasks[0].cancelled).toEqual({ by: 'p', at: 'T', confirmed: false })
  })
})
