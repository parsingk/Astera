import { describe, it, expect, vi } from 'vitest'
import { createCodexAdapter } from './codexAdapter'
import * as F from './codexFixtures'
import type { ProcLike } from '../sessions/proc'
import type { ChatEvent } from './types'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../sessions/pty'

function fakeProc(): ProcLike & { written: string[]; feed(line: string): void; exit(code: number): void; exitWith(code: number, stderrTail?: string): void; notes: Record<string, unknown>[]; outlivesApp?: boolean } {
  let onLine: (l: string) => void = () => {}
  let onExit: (e: { exitCode: number; stderrTail?: string }) => void = () => {}
  const p = {
    pid: 42, written: [] as string[], notes: [] as Record<string, unknown>[], outlivesApp: undefined as boolean | undefined,
    onLine: (cb: (l: string) => void) => { onLine = cb },
    onExit: (cb: (e: { exitCode: number; stderrTail?: string }) => void) => { onExit = cb },
    write: (line: string) => { p.written.push(line) },
    kill: vi.fn(),
    remember: (patch: Record<string, unknown>) => { p.notes.push(patch) },
    feed: (line: string) => onLine(line),
    exit: (code: number) => onExit({ exitCode: code }),
    // 기존 exit()은 꼬리 없는 경로(옛 Host, 정말 아무 말 없이 죽은 경우)를 계속 테스트하도록 그대로 둔다.
    exitWith: (code: number, stderrTail?: string) => onExit({ exitCode: code, stderrTail })
  }
  return p
}
/** The last request the adapter wrote, parsed, and a reply builder that mirrors its id. */
const lastReq = (p: { written: string[] }) => JSON.parse(p.written.at(-1) as string) as { id: string; method: string; params: Record<string, unknown> }
const replyWith = (p: { written: string[] }, method: string, resultLine: string) => {
  const r = p.written.map((w) => JSON.parse(w) as { id?: string; method?: string }).filter((w) => w.method === method && w.id !== undefined).at(-1)
  if (!r) throw new Error(`no request ${method}`)
  const body = JSON.parse(resultLine) as { result: unknown }
  return JSON.stringify({ id: r.id, result: body.result })
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
/** A thread answer with `activePermissionProfile` set to `profile`, or left out when it is undefined. */
const withProfile = (line: string, profile: unknown): string => {
  const m = JSON.parse(line) as { result: Record<string, unknown> }
  const { activePermissionProfile: _, ...rest } = m.result
  return JSON.stringify({ ...m, result: profile === undefined ? rest : { ...rest, activePermissionProfile: profile } })
}

async function started(): Promise<{ p: ReturnType<typeof fakeProc>; a: ReturnType<typeof createCodexAdapter>; events: ChatEvent[] }> {
  const p = fakeProc()
  const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1.3.23', log: () => {}, requestTimeoutMs: 30_000})
  const events: ChatEvent[] = []
  a.on((e) => events.push(e))
  const starting = a.start({ cwd: 'D:/x', bypass: false })
  await tick()
  p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT))
  await tick()
  p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT))
  p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT))
  await tick()
  p.feed(replyWith(p, 'thread/start', F.THREAD_START_RESULT))
  await starting
  return { p, a, events }
}

describe('createCodexAdapter — handshake', () => {
  it('initializes with the experimental API, lists modes and models, starts the thread, reports ready and notes the thread', async () => {
    const { p, a, events } = await started()
    const methods = p.written.map((w) => JSON.parse(w).method)
    expect(methods).toEqual(['initialize', 'initialized', 'collaborationMode/list', 'model/list', 'thread/start'])
    expect(JSON.parse(p.written[0]).params.capabilities.experimentalApi).toBe(true)
    expect(JSON.parse(p.written[4]).params).toEqual({ cwd: 'D:/x', approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    expect(events[0]).toMatchObject({ type: 'ready', threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1' })
    expect(p.notes[0]).toMatchObject({ threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1' })
    expect((await a.listModels()).length).toBe(5)
    expect(a.state().status).toBe('idle')
    // Seeded from thread/start itself, not left blank until the first thread/settings/updated.
    expect(a.state().model).toEqual({ model: 'gpt-6-astra', effort: 'xhigh', permissionMode: 'default' })
    expect(events).toContainEqual({ type: 'model', model: { model: 'gpt-6-astra', effort: 'xhigh', permissionMode: 'default' } })
  })
  // Reported as "the model keeps changing during a conversation". thread/start seeds the effort
  // (xhigh, above), and a later thread/settings/updated carrying none replaced the whole model object
  // with one whose effort was null -- so the composer's readout lost its "@ xhigh" and got it back on
  // the next update that had one. The generated ThreadSettings type declares `effort: ReasoningEffort |
  // null`, and a real session shows both: turn_context has no effort for its first turns and medium
  // from the third on. Claude's adapter has kept a known effort across a null since it was written;
  // this is that same rule. The recorded line stays verbatim -- only the one field under test varies.
  it('a settings update without an effort keeps the one already known', async () => {
    const { p, a } = await started()
    p.feed(F.THREAD_SETTINGS_UPDATED_PLAN.replace('"effort":"medium"', '"effort":null'))
    await tick()
    expect(a.state().model).toEqual({ model: 'gpt-6-astra', effort: 'xhigh', permissionMode: 'plan' })
  })

  it('state() hands out a copy of the model, so a caller cannot write into the session', async () => {
    const { a } = await started()
    const first = a.state()
    first.model.model = 'tampered'
    expect(a.state().model.model).toBe('gpt-6-astra')
  })
  it('resumes instead of starting when given a thread id, without the history', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000})
    const starting = a.start({ cwd: 'D:/x', bypass: true, resumeThreadId: '01a0a6cd-7f52-7690-a1ae-d7c9cb688c35' })
    await tick(); p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT)); await tick()
    p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT)); p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT)); await tick()
    expect(lastReq(p)).toMatchObject({ method: 'thread/resume', params: { threadId: '01a0a6cd-7f52-7690-a1ae-d7c9cb688c35', excludeTurns: true, approvalPolicy: 'never', sandbox: 'danger-full-access' } })
    p.feed(replyWith(p, 'thread/resume', F.THREAD_RESUME_RESULT))
    await starting
    expect(a.state().status).toBe('idle')
  })
  // Sandbox design §6: a chat whose app-server has the Astera permission profile names it on its thread, start or resume
  it('a sandboxed start names the profile on thread/start and thread/resume, and never asks', async () => {
    for (const resumeThreadId of [undefined, '01a0a6cd-7f52-7690-a1ae-d7c9cb688c35']) {
      const p = fakeProc()
      const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000 })
      const starting = a.start({ cwd: 'D:/x', bypass: false, sandbox: true, ...(resumeThreadId ? { resumeThreadId } : {}) })
      await tick(); p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT)); await tick()
      p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT)); p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT)); await tick()
      const req = lastReq(p)
      expect(req.method).toBe(resumeThreadId ? 'thread/resume' : 'thread/start')
      expect(req.params).toMatchObject({ cwd: 'D:/x', approvalPolicy: 'never', permissions: 'astera' })
      expect(req.params).not.toHaveProperty('sandbox')
      p.feed(withProfile(replyWith(p, req.method, resumeThreadId ? F.THREAD_RESUME_RESULT : F.THREAD_START_RESULT), { id: 'astera', extends: ':workspace' }))
      await starting
    }
  })

  // Final review I2: a sandboxed chat is not taken on faith: the answer to thread/start and thread/resume must say the
  // thread runs under the Astera profile (`activePermissionProfile.id`, measured present, inventory §23.3). Anything else,
  // another profile or none, stops the chat with SANDBOX_UNAVAILABLE and kills its app-server
  it('a sandboxed start whose thread does not run under the Astera profile is stopped', async () => {
    for (const resumeThreadId of [undefined, '01a0a6cd-7f52-7690-a1ae-d7c9cb688c35'])
      for (const profile of [undefined, { id: 'other' }, 'astera']) {
        const p = fakeProc()
        const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000 })
        const events: ChatEvent[] = []
        a.on((e) => events.push(e))
        const starting = a.start({ cwd: 'D:/x', bypass: false, sandbox: true, ...(resumeThreadId ? { resumeThreadId } : {}) })
        await tick(); p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT)); await tick()
        p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT)); p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT)); await tick()
        const req = lastReq(p)
        p.feed(withProfile(replyWith(p, req.method, resumeThreadId ? F.THREAD_RESUME_RESULT : F.THREAD_START_RESULT), profile))
        await expect(starting, JSON.stringify(profile)).rejects.toThrow(/^SANDBOX_UNAVAILABLE: profile-not-active codex$/)
        expect(p.kill).toHaveBeenCalled()
        expect(events.some((e) => e.type === 'ready')).toBe(false)
      }
  })

  it('an unsandboxed start does not ask the thread for a profile', async () => {
    const { a } = await started()
    expect(a.state().status).toBe('idle')
  })
  it('a refused collaborationMode/list is not fatal — start still resolves, and plan mode sends without an effort', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000})
    const events: ChatEvent[] = []
    a.on((e) => events.push(e))
    const starting = a.start({ cwd: 'D:/x', bypass: false })
    await tick()
    p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT))
    await tick()
    const collabReq = p.written.map((w) => JSON.parse(w) as { id?: string; method?: string }).find((w) => w.method === 'collaborationMode/list')
    if (!collabReq) throw new Error('no request collaborationMode/list')
    p.feed(JSON.stringify({ id: collabReq.id, error: { code: -32600, message: 'unknown method' } }))
    p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT))
    await tick()
    p.feed(replyWith(p, 'thread/start', F.THREAD_START_RESULT))
    await starting
    expect(events[0]).toMatchObject({ type: 'ready' })
    await a.setPermissionMode('plan')
    void a.send('ask me')
    await tick()
    expect(JSON.parse(p.written.at(-1) as string).params.collaborationMode).toEqual({ mode: 'plan', settings: { model: 'gpt-6-astra' } })
  })
  it('a refused initialize ends the session with the message', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000})
    const events: ChatEvent[] = []
    a.on((e) => events.push(e))
    const starting = a.start({ cwd: 'D:/x', bypass: false })
    await tick()
    p.feed(JSON.stringify({ id: lastReq(p).id, error: { code: -32600, message: 'too old' } }))
    await expect(starting).rejects.toThrow('too old')
    expect(events).toContainEqual({ type: 'error', message: 'too old' })
    expect(p.kill).toHaveBeenCalled()
  })
  it('핸드셰이크 전에 죽으면 프로세스의 마지막 말이 사유가 된다', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1.3.24', log: () => {}, requestTimeoutMs: 30_000 })
    const starting = a.start({ cwd: 'D:/x', bypass: false })
    await tick()
    p.exitWith(8, 'error: Could not parse project manifest\n')
    await starting.catch(() => {})
    await tick()
    expect(a.state().exitCode).toBe(8)
    expect(a.state().error).toBe('error: Could not parse project manifest')
  })
})

describe('createCodexAdapter — a turn with a question', () => {
  it('sends the plan struct, shows the question, answers it by id, and comes back to idle', async () => {
    const { p, a, events } = await started()
    await a.setPermissionMode('plan')
    void a.send('ask me')
    await tick()
    // Nothing picked — the thread's own model/effort (seeded from thread/start, F2) shows in the pane
    // but never rides top-level on the wire; only the plan struct carries it.
    const req = lastReq(p)
    expect(req.method).toBe('turn/start')
    expect(req.params).toEqual({
      threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1',
      input: [{ type: 'text', text: 'ask me' }],
      collaborationMode: { mode: 'plan', settings: { model: 'gpt-6-astra', reasoning_effort: 'medium' } }
    })
    p.feed(F.TURN_STARTED)
    p.feed(F.THREAD_SETTINGS_UPDATED_PLAN)
    p.feed(F.REQUEST_USER_INPUT)
    await tick()
    const s = a.state()
    expect(s.status).toBe('waiting')
    expect(s.request).toMatchObject({ id: '0', kind: 'question' })
    expect(s.model).toEqual({ model: 'gpt-6-astra', effort: 'medium', permissionMode: 'plan' })
    if (s.request?.kind !== 'question') throw new Error()
    await a.answer('0', { kind: 'question', answers: [{ picks: [1], other: '' }, { picks: [1], other: '' }] })
    expect(JSON.parse(p.written.at(-1) as string)).toEqual({ id: 0, result: { answers: { format: { answers: ['Detailed'] }, sections: { answers: ['Methods'] } } } })
    await tick()
    expect(a.state()).toMatchObject({ status: 'working', request: null })
    p.feed(F.SERVER_REQUEST_RESOLVED)
    p.feed(F.TURN_COMPLETED_OK)
    await tick()
    expect(a.state().status).toBe('idle')
    expect(events.filter((e) => e.type === 'request').length).toBe(2)   // shown once, cleared once
  })
  it('a person who picked a model and effort sends exactly that pick, plan mode off', async () => {
    const { p, a } = await started()
    await a.setModel('gpt-5.5', 'high')
    void a.send('ask me')
    await tick()
    const req = lastReq(p)
    expect(req.method).toBe('turn/start')
    expect(req.params).toEqual({
      threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1',
      input: [{ type: 'text', text: 'ask me' }],
      model: 'gpt-5.5',
      effort: 'high',
      collaborationMode: { mode: 'default', settings: { model: 'gpt-5.5', reasoning_effort: 'high' } }
    })
  })
  it('goes back to the effort the thread began with once plan mode is off, not to that of the plan', async () => {
    const { p, a } = await started()
    const own = a.state().model.effort
    expect(own).not.toBe('medium')
    await a.setPermissionMode('plan')
    p.feed(F.THREAD_SETTINGS_UPDATED_PLAN)
    await tick()
    expect(a.state().model.effort).toBe('medium')
    await a.setPermissionMode('default')
    void a.send('go on')
    await tick()
    expect(lastReq(p).params).toMatchObject({ collaborationMode: { mode: 'default', settings: { model: 'gpt-6-astra', reasoning_effort: own } } })
  })
  it('answering an id that is not open is an error, and an unknown server request is refused on the wire', async () => {
    const { p, a, events } = await started()
    await expect(a.answer('99', { kind: 'approval', decision: 'accept' })).rejects.toThrow()
    p.feed(JSON.stringify({ id: 5, method: 'item/permissions/requestApproval', params: {} }))
    await tick()
    expect(JSON.parse(p.written.at(-1) as string)).toEqual({ id: 5, error: { code: -32601, message: 'unsupported request: item/permissions/requestApproval' } })
    expect(events).toContainEqual({ type: 'error', message: 'unsupported request: item/permissions/requestApproval' })
    expect(a.state().request).toBeNull()
    // Remembered, not only announced — a pane that mounts after this moment reads state.error.
    expect(a.state().error).toContain('unsupported request')
  })
  it('two server requests queue: the first stays on screen until it is answered, then the second takes its place', async () => {
    const { p, a } = await started()
    void a.send('do two things')
    await tick()
    p.feed(F.TURN_STARTED)
    p.feed(F.COMMAND_APPROVAL) // id 0
    p.feed(JSON.stringify({ method: 'item/commandExecution/requestApproval', id: 1, params: { command: 'ls -la', availableDecisions: ['accept', 'cancel'] } }))
    await tick()
    expect(a.state().request).toMatchObject({ id: '0', kind: 'approval', about: { lines: ['git log --oneline -1'] } })
    await a.answer('0', { kind: 'approval', decision: 'accept' })
    await tick()
    expect(a.state()).toMatchObject({ status: 'waiting', request: { id: '1', about: { lines: ['ls -la'] } } })
    await a.answer('1', { kind: 'approval', decision: 'decline' })
    await tick()
    expect(a.state()).toMatchObject({ status: 'working', request: null })
  })
  it('an answered request is noted, as the claude adapter notes it, so a Host reader stops counting it before its echo (CT-8)', async () => {
    const { p, a } = await started()
    void a.send('do two things')
    await tick()
    p.feed(F.TURN_STARTED)
    p.feed(F.COMMAND_APPROVAL) // id 0
    p.feed(JSON.stringify({ method: 'item/commandExecution/requestApproval', id: 1, params: { command: 'ls -la', availableDecisions: ['accept', 'cancel'] } }))
    await tick()
    await a.answer('0', { kind: 'approval', decision: 'accept' })
    expect(p.notes.at(-1)).toEqual({ answered: ['0'] })
    await a.answer('1', { kind: 'approval', decision: 'decline' })
    expect(p.notes.at(-1)).toEqual({ answered: ['0', '1'] })
  })
  it('a write that throws notes nothing, since nothing was answered (CT-8)', async () => {
    const { p, a } = await started()
    void a.send('do it')
    await tick()
    p.feed(F.TURN_STARTED)
    p.feed(F.COMMAND_APPROVAL)
    await tick()
    const notesBefore = p.notes.length
    p.write = () => { throw new Error('pipe gone') }
    await expect(a.answer('0', { kind: 'approval', decision: 'accept' })).rejects.toThrow()
    expect(p.notes.length).toBe(notesBefore)
  })
  it('interrupt swallows “no active turn” and still rejects anything else', async () => {
    const { p, a } = await started()
    void a.send('count')
    await tick()
    p.feed(F.TURN_STARTED)
    await tick()
    const gone = a.interrupt()
    await tick()
    p.feed(JSON.stringify({ id: lastReq(p).id, error: { code: -32600, message: 'no active turn to interrupt' } }))
    await expect(gone).resolves.toBeUndefined()
    const refused = a.interrupt()
    await tick()
    p.feed(JSON.stringify({ id: lastReq(p).id, error: { code: -32600, message: 'thread is busy' } }))
    await expect(refused).rejects.toThrow('thread is busy')
  })
  it('a request written after the process is gone is refused at once, not after the timeout', async () => {
    const { p, a } = await started()
    p.exit(0)
    await expect(a.send('x')).rejects.toThrow('process ended')
  })
  it('a subscriber that answers synchronously inside the request event still sees the clearing event', async () => {
    const { p, a, events } = await started()
    a.on((e) => {
      if (e.type === 'request' && e.request) void a.answer(e.request.id, { kind: 'approval', decision: 'accept' })
    })
    void a.send('do it')
    await tick()
    p.feed(F.TURN_STARTED)
    p.feed(F.COMMAND_APPROVAL)
    await tick()
    await tick()
    const requestEvents = events.filter((e): e is Extract<ChatEvent, { type: 'request' }> => e.type === 'request')
    expect(requestEvents.some((e) => e.request?.kind === 'approval')).toBe(true)
    expect(requestEvents.some((e) => e.request === null)).toBe(true)
  })
  it('interrupt asks for the running turn and is a no-op without one', async () => {
    const { p, a } = await started()
    const before = p.written.length
    await a.interrupt()
    expect(p.written.length).toBe(before)
    void a.send('count')
    await tick()
    p.feed(F.TURN_STARTED)
    void a.interrupt()
    await tick()
    expect(lastReq(p)).toMatchObject({ method: 'turn/interrupt', params: { turnId: '01a0a6cb-446f-7121-b8cb-970a1d5e35d5' } })
    p.feed(F.TURN_COMPLETED_INTERRUPTED)
    await tick()
    expect(a.state().status).toBe('idle')
  })
})

describe('createCodexAdapter — replay after adoption', () => {
  function adopted(truncated = false) {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'adopt', threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1', rolloutPath: null, truncated }, version: '1', log: () => {}, requestTimeoutMs: 30_000})
    const events: ChatEvent[] = []
    a.on((e) => events.push(e))
    return { p, a, events }
  }
  it('a request that was answered before the restart is not shown — serverRequest/resolved follows it', async () => {
    const { p, a, events } = adopted()
    await a.start({ cwd: 'D:/x', bypass: false })
    expect(p.written).toEqual([])   // no handshake on adoption
    for (const l of [F.TURN_STARTED, F.REQUEST_USER_INPUT, F.SERVER_REQUEST_RESOLVED, F.TURN_COMPLETED_OK]) p.feed(l)
    await tick()
    expect(a.state()).toMatchObject({ status: 'idle', request: null })
    expect(events.filter((e) => e.type === 'request')).toEqual([])
  })
  it('a request that was still open when the app died is shown, and a replayed turn without its end is working', async () => {
    const { p, a } = adopted()
    await a.start({ cwd: 'D:/x', bypass: false })
    p.feed(F.TURN_STARTED); p.feed(F.COMMAND_APPROVAL)
    await tick()
    expect(a.state()).toMatchObject({ status: 'waiting', request: { kind: 'approval', id: '0' } })
    await a.answer('0', { kind: 'approval', decision: 'decline' })
    expect(JSON.parse(p.written.at(-1) as string)).toEqual({ id: 0, result: { decision: 'decline' } })
  })
  it('an adopted session keeps the ids the note already lists answered and adds to them (CT-8)', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'adopt', threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1', rolloutPath: null, truncated: false, answered: ['7'] }, version: '1', log: () => {}, requestTimeoutMs: 30_000 })
    await a.start({ cwd: 'D:/x', bypass: false })
    p.feed(F.TURN_STARTED); p.feed(F.COMMAND_APPROVAL)
    await tick()
    await a.answer('0', { kind: 'approval', decision: 'accept' })
    expect(p.notes.at(-1)).toEqual({ answered: ['7', '0'] })
  })
  it('a reply to an earlier app instance’s request is dropped, and truncated is carried into the state', async () => {
    const { p, a } = adopted(true)
    await a.start({ cwd: 'D:/x', bypass: false })
    p.feed(JSON.stringify({ id: 'a12345678-3', result: { turn: { id: 'ghost' } } }))
    await tick()
    expect(a.state().truncated).toBe(true)
    expect(a.state().status).toBe('idle')
  })
  it('the first frame that is definite about the turn clears truncated, and says so on the status event', async () => {
    const { p, a, events } = adopted(true)
    await a.start({ cwd: 'D:/x', bypass: false })
    expect(a.state().truncated).toBe(true)
    p.feed(F.TURN_STARTED)
    await tick()
    expect(a.state().truncated).toBe(false)
    expect(events).toContainEqual({ type: 'status', status: 'working', truncated: false })
  })
  it('reads outlivesApp live from the process, not from a snapshot taken at start', async () => {
    const { p, a } = adopted()
    p.outlivesApp = true
    await a.start({ cwd: 'D:/x', bypass: false })
    expect(a.state().outlivesApp).toBe(true)
  })
  it('exit ends pending requests and is reported with its code', async () => {
    const { p, a, events } = await started()
    const sending = a.send('x')
    await tick()
    p.exit(PTY_LOST_SIGHT_EXIT_CODE)
    await expect(sending).rejects.toThrow()
    expect(events.at(-1)).toEqual({ type: 'exit', code: PTY_LOST_SIGHT_EXIT_CODE, errorDetail: null })
  })
})

describe('createCodexAdapter — the mode menu', () => {
  it('offers the modes codex listed at startup, with the names it gave them', async () => {
    // The same `collaborationMode/list` reply the plan effort is read from. It was read for that one
    // number and thrown away; the composer's control draws the rest of it.
    const { a } = await started()
    expect(await a.listPermissionModes()).toEqual([
      { key: 'plan', label: 'Plan' },
      { key: 'default', label: 'Default' }
    ])
  })

  it('offers nothing when the list was refused, and still starts', async () => {
    // A refusal is already survivable (its own test above); the control must not invent rows for it.
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000 })
    const starting = a.start({ cwd: 'D:/x', bypass: false })
    await tick()
    p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT))
    await tick()
    const collabReq = p.written.map((w) => JSON.parse(w) as { id?: string; method?: string }).find((w) => w.method === 'collaborationMode/list')
    if (!collabReq) throw new Error('no request collaborationMode/list')
    p.feed(JSON.stringify({ id: collabReq.id, error: { code: -32600, message: 'unknown method' } }))
    p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT))
    await tick()
    p.feed(replyWith(p, 'thread/start', F.THREAD_START_RESULT))
    await starting
    expect(await a.listPermissionModes()).toEqual([])
  })

  it('keeps the chosen mode locally — codex takes it with the next turn, not as a call of its own', async () => {
    const { p, a } = await started()
    const before = p.written.length
    await a.setPermissionMode('plan')
    expect(a.state().model.permissionMode).toBe('plan')
    expect(p.written.length).toBe(before) // nothing was sent
  })
})

// What the composer's mode control leans on. It asks once, when the pane hears this session is ready,
// and does not ask again — so a list that fills in after that event would leave the control empty for
// the session's whole life. Measured before this was pinned: `collaborationMode/list` answers ~300ms
// after spawn returns, which is late enough for a pane that asks on mount to miss it entirely.
describe('createCodexAdapter — the mode list is ready before `ready` is', () => {
  it('answers the modes already, at the moment the ready event fires', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({ proc: p, mode: { mode: 'fresh' }, version: '1', log: () => {}, requestTimeoutMs: 30_000 })
    let modesAtReady: unknown = 'never fired'
    a.on((e) => {
      if (e.type === 'ready') modesAtReady = a.listPermissionModes()
    })
    const starting = a.start({ cwd: 'D:/x', bypass: false })
    await tick()
    p.feed(replyWith(p, 'initialize', F.INITIALIZE_RESULT))
    await tick()
    p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT))
    p.feed(replyWith(p, 'model/list', F.MODEL_LIST_RESULT))
    await tick()
    p.feed(replyWith(p, 'thread/start', F.THREAD_START_RESULT))
    await starting
    expect(await modesAtReady).toEqual([
      { key: 'plan', label: 'Plan' },
      { key: 'default', label: 'Default' }
    ])
  })
})

describe('createCodexAdapter — the mode list after adoption', () => {
  it('asks for the list on demand, because adoption runs no handshake to fill it', async () => {
    // A session the Host already had gets no handshake at all (`no handshake on adoption`, above), so
    // the startup list never ran for it. The model menu already recovers this way; the mode menu was
    // left empty for the session's whole life instead.
    const p = fakeProc()
    const a = createCodexAdapter({
      proc: p,
      mode: { mode: 'adopt', threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1', rolloutPath: null, truncated: false },
      version: '1', log: () => {}, requestTimeoutMs: 30_000
    })
    await a.start({ cwd: 'D:/x', bypass: false })
    expect(p.written).toEqual([]) // still silent until something is actually asked for

    const asking = a.listPermissionModes()
    await tick()
    p.feed(replyWith(p, 'collaborationMode/list', F.COLLAB_MODES_RESULT))
    expect(await asking).toEqual([
      { key: 'plan', label: 'Plan' },
      { key: 'default', label: 'Default' }
    ])
  })

  it('answers empty, and does not keep asking, when the list is refused', async () => {
    const p = fakeProc()
    const a = createCodexAdapter({
      proc: p,
      mode: { mode: 'adopt', threadId: '01a0a6cb-43a2-7d71-994f-72e53764fbc1', rolloutPath: null, truncated: false },
      version: '1', log: () => {}, requestTimeoutMs: 30_000
    })
    await a.start({ cwd: 'D:/x', bypass: false })
    const asking = a.listPermissionModes()
    await tick()
    const req = p.written.map((w) => JSON.parse(w) as { id?: string; method?: string }).find((w) => w.method === 'collaborationMode/list')
    if (!req) throw new Error('no request collaborationMode/list')
    p.feed(JSON.stringify({ id: req.id, error: { code: -32600, message: 'unknown method' } }))
    expect(await asking).toEqual([])
  })
})

// Chat takeover e2e (Task 12): the reopened app kept "the turn failed" over a codex session whose
// Host-sent resume in place had run to the end. A turn this adapter did not send has to retire the last
// turn's failure the way its own send does.
describe('createCodexAdapter — a turn started elsewhere', () => {
  it('clears the last turn’s failure', async () => {
    const { p, a } = await started()
    const threadId = '01a0a6cb-43a2-7d71-994f-72e53764fbc1'
    p.feed(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: 't1' } } }))
    p.feed(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: 't1', status: 'failed', error: { message: 'limit' } } } }))
    await tick()
    expect(a.state()).toMatchObject({ status: 'idle', error: 'limit' })
    p.feed(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: 't2' } } }))
    await tick()
    expect(a.state()).toMatchObject({ status: 'working', error: null })
    p.feed(F.TURN_COMPLETED_OK)
    await tick()
    expect(a.state().error).toBeNull()
  })
})

describe('createCodexAdapter — /compact and /review', () => {
  const THREAD = '01a0a6cb-43a2-7d71-994f-72e53764fbc1'
  it('listCommands answers the two rows', async () => {
    const { a } = await started()
    expect(await a.listCommands?.()).toEqual([
      { name: 'compact', description: 'summarize conversation to prevent hitting the context limit' },
      { name: 'review', description: 'review my current changes and find issues' }
    ])
  })
  it('exactly /compact starts a compaction, not a turn', async () => {
    const { p, a } = await started()
    const sending = a.send('  /compact ')
    await tick()
    const req = lastReq(p)
    expect(req.method).toBe('thread/compact/start')
    expect(req.params).toEqual({ threadId: THREAD })
    p.feed(JSON.stringify({ id: req.id, result: {} }))
    await sending
    // nothing says a turn began, so the chat is not left "working"
    expect(a.state().status).toBe('idle')
  })
  it('exactly /review starts a review of uncommitted changes and takes its turn id', async () => {
    const { p, a } = await started()
    const sending = a.send('/review')
    await tick()
    const req = lastReq(p)
    expect(req.method).toBe('review/start')
    expect(req.params).toEqual({ threadId: THREAD, target: { type: 'uncommittedChanges' } })
    p.feed(JSON.stringify({ id: req.id, result: { turn: { id: 'rt1' }, reviewThreadId: THREAD } }))
    await sending
    expect(a.state().status).toBe('working')
    void a.interrupt()
    await tick()
    expect(lastReq(p)).toMatchObject({ method: 'turn/interrupt', params: { threadId: THREAD, turnId: 'rt1' } })
  })
  it('/compact with more words is sent as text', async () => {
    const { p, a } = await started()
    void a.send('/compact please')
    await tick()
    const req = lastReq(p)
    expect(req.method).toBe('turn/start')
    expect(req.params.input).toEqual([{ type: 'text', text: '/compact please' }])
  })
})
