import { describe, it, expect } from 'vitest'
import { LIMITS_CAPABILITY } from '../../core/remote/limits'
import { callTimeoutOf, createRemoteRuntimeClient } from './runtimeClient'
import { RemoteError } from '../../core/remote/client'
import type { RemoteLink } from '../../core/remote/link'
import type { HelloFrame } from '../../core/remote/frames'
import { createJob, createTask, emptyState, startJobRun, type OrchState } from '../../core/orchestration/state'

const NOW = '2026-10-08T00:00:00.000Z'
/** A Runtime state with one Job in /srv/repo and its started Run with one Task. */
const seeded = (objective = 'remote work'): { state: OrchState; runId: string; jobId: string; taskId: string } => {
  const job = createJob(emptyState(), { objective, cwd: '/srv/repo' }, NOW)
  if (!job.ok) throw new Error(job.error)
  const run = startJobRun(job.state, job.value.id, NOW)
  if (!run.ok) throw new Error(run.error)
  const task = createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [] }, NOW)
  if (!task.ok) throw new Error(task.error)
  return { state: task.state, runId: run.value.id, jobId: job.value.id, taskId: task.value.id }
}
const hello = (bootId: string): HelloFrame => ({
  t: 'hello', runtimeId: 'rt_a', displayName: 'Office', asteraVersion: '1.4.8', hostProtocol: 4, gatewayProtocol: 1, bootId,
  platform: 'linux', pathStyle: 'posix', permission: 'full-control', capabilities: []
})

/** A link whose answers the test scripts, recording each call. */
function fakeLink(answer: (cmd: string, args: Record<string, unknown>, o?: { request?: string }) => Promise<Awaited<ReturnType<RemoteLink['call']>>> | Awaited<ReturnType<RemoteLink['call']>>) {
  const calls: Array<{ cmd: string; args: Record<string, unknown>; request?: string; timeoutMs?: number }> = []
  let boot = 'boot1'
  const link: RemoteLink = {
    hello: () => hello(boot),
    call: async (cmd, args, o) => {
      calls.push({ cmd, args, ...(o?.request ? { request: o.request } : {}), ...(o?.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) })
      return answer(cmd, args, o)
    },
    subscribe: () => () => {}, close: () => {}
  }
  return { link, calls, reboot: (b: string) => void (boot = b) }
}

describe('createRemoteRuntimeClient (remote runtime design §2.7, §3.6)', () => {
  it('applies a newer state and keeps it against an older reply that lands later', async () => {
    const a = seeded('new')
    const b = seeded('old')
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let n = 0
    const f = fakeLink(async () => {
      n++
      if (n === 1) {
        await held
        return { status: 200, body: { state: b.state, version: 3 } }
      }
      return { status: 200, body: { state: a.state, version: 5 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const slow = c.refresh()
    await c.refresh()
    release()
    await slow
    expect(c.mirror().version).toBe(5)
    expect(JSON.stringify(c.mirror().state)).toContain('new')
  })

  it('a new boot replaces the mirror even with a lower version', async () => {
    const a = seeded('before')
    const b = seeded('after restart')
    let reply = { state: a.state, version: 9 }
    const f = fakeLink(() => ({ status: 200, body: reply }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.refresh()
    f.reboot('boot2')
    reply = { state: b.state, version: 1 }
    await c.refresh()
    expect(c.mirror()).toMatchObject({ version: 1, bootId: 'boot2' })
    expect(JSON.stringify(c.mirror().state)).toContain('after restart')
  })

  it('an unreachable Runtime is offline and keeps its last state, marked stale', async () => {
    const a = seeded()
    let up = true
    const f = fakeLink(() => (up ? { status: 200, body: { state: a.state, version: 2 } } : new RemoteError('RUNTIME_OFFLINE', 'down')))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.refresh()
    up = false
    const m = await c.refresh()
    expect(m).toMatchObject({ offline: true, stale: true, version: 2 })
    expect(m.state).not.toBeNull()
  })

  // Phase 6: the Runtime folds (jobs-view, X1-05); main keeps the last answer per project for when it is offline.
  it('list asks jobs-view for the project, and keeps the last answer stale while the Runtime is away', async () => {
    let up = true
    const f = fakeLink((cmd, args) => {
      if (!up) return new RemoteError('RUNTIME_OFFLINE', 'down')
      if (cmd === 'jobs-view') return { status: 200, body: { snapshot: { runs: [{ id: 'job_1', objective: `in ${String(args.project)}` }], projectFolderBusy: false } } }
      return { status: 200, body: { state: seeded().state, version: 2 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const snap = await c.list('p1')
    expect(f.calls.find((x) => x.cmd === 'jobs-view')?.args).toEqual({ project: 'p1' })
    expect(snap.runs).toEqual([{ id: 'job_1', objective: 'in p1' }])
    expect(snap.runtime).toMatchObject({ runtimeId: 'rt_a', offline: false, stale: false })
    up = false
    const later = await c.list('p1')
    expect(later.runs).toEqual([{ id: 'job_1', objective: 'in p1' }])
    expect(later.runtime).toMatchObject({ offline: true, stale: true })
    expect((await c.list('p2')).runs).toEqual([])
  })

  it('runDetail pages the Runtime timeline: one page, then more pages as asked, with older marked', async () => {
    const a = seeded()
    const asked: Array<Record<string, unknown>> = []
    const f = fakeLink((cmd, args) => {
      if (cmd === 'runs-timeline') {
        asked.push(args)
        return { status: 200, body: { runId: a.runId, events: [{ at: NOW, kind: 'note', text: 'x' }], nextCursor: 1 } }
      }
      return { status: 200, body: { state: a.state, version: 2 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const d = await c.runDetail(a.runId, { journalPages: 2 })
    expect(asked[0]).toEqual({ runId: a.runId, limit: 400 })
    expect(d.events).toHaveLength(1)
    expect(d.journal).toEqual({ busy: false, older: true, capped: false })
    expect(d.layers.flat()).toContain(a.taskId)
  })

  it("projects lists the Runtime's projects and then the unregistered entry", async () => {
    const f = fakeLink(() => ({ status: 200, body: [{ id: 'p1', name: 'repo', path: '/srv/repo', addedAt: NOW }] }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.projects()).toEqual([{ id: 'p1', name: 'repo', path: '/srv/repo' }, { id: 'unregistered', name: null, path: null }])
  })

  it('ping answers the hello, or the code', async () => {
    const ok = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fakeLink(() => ({ status: 200, body: [] })).link })
    expect(await ok.ping()).toMatchObject({ ok: true, hello: { runtimeId: 'rt_a', bootId: 'boot1' } })
    const down = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fakeLink(() => new RemoteError('RUNTIME_OFFLINE', 'down')).link })
    expect(await down.ping()).toEqual({ ok: false, code: 'RUNTIME_OFFLINE', message: 'down' })
  })

  // R3 gap 2 (2026-12-22 design): SSH reached the server but nothing listens on its Gateway, the case the app calls "the
  // server's Astera is off". The link already says it in `reason`; the client must not drop it.
  it("keeps the reason a link failure gives: in ping, in status and in a command's answer", async () => {
    let off = true
    const f = fakeLink(() => (off ? new RemoteError('RUNTIME_OFFLINE', 'refused', { reason: 'gateway-closed' }) : { status: 200, body: [] }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.ping()).toEqual({ ok: false, code: 'RUNTIME_OFFLINE', message: 'refused', reason: 'gateway-closed' })
    expect(c.status().offlineReason).toBe('gateway-closed')
    expect(await c.command('jobs-create', { objective: 'o' })).toMatchObject({ status: 503, body: { code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' } })
    off = false
    await c.ping()
    expect(c.status()).toMatchObject({ offline: false, offlineReason: null })
  })

  it('command passes the reply through, carries a request id only for a change, and refreshes after one', async () => {
    const a = seeded()
    const f = fakeLink((cmd) =>
      cmd === 'state-get' ? { status: 200, body: { state: a.state, version: 4 } } : cmd === 'runs-stop' ? { status: 403, body: { error: 'no', code: 'RUNTIME_PERMISSION_DENIED' } } : { status: 200, body: { ok: true } }
    )
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-x' })
    expect(await c.command('jobs-run', { id: 'job_1' })).toEqual({ status: 200, body: { ok: true } })
    expect(f.calls[0]).toEqual({ cmd: 'jobs-run', args: { id: 'job_1' }, request: 'req-x' })
    expect(f.calls[1].cmd).toBe('state-get')
    expect(await c.command('runs-stop', { id: 'r' })).toEqual({ status: 403, body: { error: 'no', code: 'RUNTIME_PERMISSION_DENIED' } })
    await c.command('dispatch-show', { task: 't' })
    expect(f.calls.find((x) => x.cmd === 'dispatch-show')?.request).toBeUndefined()
  })

  it('a lost link is its code as a reply, never a local retry', async () => {
    const f = fakeLink(() => new RemoteError('RUNTIME_OUTCOME_UNKNOWN', 'lost'))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('jobs-run', { id: 'j' })).toEqual({ status: 409, body: { error: 'lost', code: 'RUNTIME_OUTCOME_UNKNOWN' } })
    const off = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fakeLink(() => new RemoteError('RUNTIME_OFFLINE', 'down')).link })
    expect(await off.command('jobs-run', { id: 'j' })).toEqual({ status: 503, body: { error: 'down', code: 'RUNTIME_OFFLINE' } })
  })

  it('runDetail and completion read the mirror; an unknown run is empty', async () => {
    const a = seeded()
    const f = fakeLink(() => ({ status: 200, body: { state: a.state, version: 2 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const d = await c.runDetail(a.runId)
    expect(d.layers.flat()).toContain(a.taskId)
    expect(await c.runDetail('run_nope')).toMatchObject({ events: [], layers: [], deps: {}, cyclic: [] })
    expect(await c.completion('run_nope', a.taskId)).toBeNull()
  })

  // Phase 5 review I-2: an old refresh that fails after a newer one succeeded does not mark the fresh mirror offline.
  it('a failure that lands after a newer success leaves the mirror current', async () => {
    const a = seeded()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let n = 0
    const f = fakeLink(async () => {
      n++
      if (n === 1) {
        await held
        return new RemoteError('REMOTE_TIMEOUT', 'slow')
      }
      return { status: 200, body: { state: a.state, version: 7 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const slow = c.refresh()
    await c.refresh()
    release()
    await slow
    expect(c.mirror()).toMatchObject({ version: 7, offline: false, stale: false })
  })
  // Phase 5 review I-3: a refused state-get is never an empty, healthy Runtime.
  it('a refused state-get with no mirror is offline with the refusal named', async () => {
    const f = fakeLink(() => ({ status: 503, body: { error: 'the Host is down', code: 'RUNTIME_OFFLINE' } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const snap = await c.list('p1')
    expect(snap.runtime).toMatchObject({ offline: true, error: { status: 503, code: 'RUNTIME_OFFLINE' } })
  })
  // Phase 5 review M-2: a change that ran is reported as run even when the refresh after it fails.
  it('a 2xx change whose refresh fails still answers with its own reply', async () => {
    const f = fakeLink((cmd) => (cmd === 'state-get' ? { status: 200, body: null } : { status: 200, body: { id: 'job_1' } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('jobs-run', { id: 'job_1' })).toEqual({ status: 200, body: { id: 'job_1' } })
  })
  // Phase 5 review M-3: a slow read did not change anything, so it is not "may have run".
  it('a timeout on a read is 504, on a change 409', async () => {
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fakeLink(() => new RemoteError('REMOTE_TIMEOUT', 'slow')).link })
    expect((await c.command('dispatch-show', { task: 't' })).status).toBe(504)
    expect((await c.command('jobs-run', { id: 'j' })).status).toBe(409)
  })
  // Phase 5 review M-4: what a Runtime does not offer is refused here, as the CLI and MCP refuse it.
  it('a command the Runtime does not offer is RUNTIME_CAPABILITY_MISSING, sent nowhere', async () => {
    const f = fakeLink(() => ({ status: 200, body: {} }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('state-put', {})).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
  })

  // Phase 6 review I3: a Runtime that cannot list its projects says so, rather than answering an empty list.
  it('projects answers null when the Runtime cannot be asked', async () => {
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fakeLink(() => new RemoteError('RUNTIME_OFFLINE', 'down')).link })
    expect(await c.projects()).toBeNull()
  })
  // Phase 6 review I4: last seen is the last answer this app had, not the pairing time.
  it('the view carries when the Runtime last answered this app', async () => {
    let up = true
    let clock = 1_000_000
    const f = fakeLink(() => (up ? { status: 200, body: { snapshot: { runs: [], projectFolderBusy: false } } } : new RemoteError('RUNTIME_OFFLINE', 'down')))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, now: () => clock })
    await c.list('p1')
    clock += 60_000
    up = false
    const later = await c.list('p1')
    expect(later.runtime.lastSeenAt).toBe(new Date(1_000_000).toISOString())
  })
  // Phase 6 review I6: the Runtime renders its journal rows in this app's language.
  it("runDetail asks the Runtime's timeline in the language it is given", async () => {
    const a = seeded()
    const asked: Array<Record<string, unknown>> = []
    const f = fakeLink((cmd, args) => (cmd === 'runs-timeline' ? (asked.push(args), { status: 200, body: { events: [], nextCursor: null } }) : { status: 200, body: { state: a.state, version: 2 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, lang: () => 'ko' })
    await c.runDetail(a.runId)
    expect(asked[0]).toMatchObject({ lang: 'ko' })
  })
  // Phase 6 review minor: past the Runtime's page cap, the detail says it is capped instead of offering more.
  it('marks the timeline capped once the pages asked reach the Runtime cap', async () => {
    const a = seeded()
    const f = fakeLink((cmd) => (cmd === 'runs-timeline' ? { status: 200, body: { events: [], nextCursor: 1000 } } : { status: 200, body: { state: a.state, version: 2 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect((await c.runDetail(a.runId, { journalPages: 5 })).journal).toEqual({ busy: false, older: false, capped: true })
  })
  // Phase 6 review minor: of two overlapping reads of one project, the newer answer is the one kept.
  it("keeps a project's newer answer when an older one lands later", async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let n = 0
    let up = true
    const f = fakeLink(async () => {
      if (!up) return new RemoteError('RUNTIME_OFFLINE', 'down')
      const mine = ++n
      if (mine === 1) await held
      return { status: 200, body: { snapshot: { runs: [{ id: `answer ${mine}` }], projectFolderBusy: false }, version: mine } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const slow = c.list('p1')
    await c.list('p1')
    release()
    await slow
    up = false
    const kept = await c.list('p1')
    expect(kept.runs).toEqual([{ id: 'answer 2' }])
    expect(kept.runtime.version).toBe(2)
  })
  it("the view's version is the one the Runtime folded it from", async () => {
    const f = fakeLink(() => ({ status: 200, body: { snapshot: { runs: [], projectFolderBusy: false }, version: 41 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect((await c.list('p1')).runtime.version).toBe(41)
  })
  it("a busy journal on the Runtime is the detail's busy, so the app asks again", async () => {
    const a = seeded()
    const f = fakeLink((cmd) => (cmd === 'runs-timeline' ? { status: 200, body: { events: [], nextCursor: null, journalBusy: true } } : { status: 200, body: { state: a.state, version: 2 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect((await c.runDetail(a.runId)).journal?.busy).toBe(true)
  })
  it('a timeline the Runtime cannot give now keeps the rows it last gave', async () => {
    const a = seeded()
    const row = { at: NOW, kind: 'recovery', text: 'journal row' }
    let up = true
    const f = fakeLink((cmd) => {
      if (cmd === 'runs-timeline') return up ? { status: 200, body: { events: [row], nextCursor: null } } : new RemoteError('RUNTIME_OFFLINE', 'down')
      return { status: 200, body: { state: a.state, version: 2 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.runDetail(a.runId)
    up = false
    expect((await c.runDetail(a.runId)).events).toEqual([row])
  })
  it('status says whether the last call of any kind was answered, and when one last was', async () => {
    let up = true
    const f = fakeLink(() => (up ? { status: 200, body: [] } : new RemoteError('RUNTIME_OFFLINE', 'down')))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, now: () => 5_000 })
    expect(c.status()).toEqual({ offline: null, lastSeenAt: null, offlineReason: null })
    await c.projects()
    expect(c.status()).toEqual({ offline: false, lastSeenAt: new Date(5_000).toISOString(), offlineReason: null })
    up = false
    await c.list('p1')
    expect(c.status()).toEqual({ offline: true, lastSeenAt: new Date(5_000).toISOString(), offlineReason: null })
  })
})

// Phase 7 hand check: a Job made from the app has not run yet; its detail draws its definition Tasks, as the local one.
describe('runDetail of a Job that has not run', () => {
  it('draws the definition Tasks of a Job with no Run', async () => {
    const job = createJob(emptyState(), { objective: 'not run yet', cwd: '/srv/repo' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const task = createTask(job.state, { jobId: job.value.id, title: 't', spec: 's', deps: [] }, NOW)
    if (!task.ok) throw new Error(task.error)
    const f = fakeLink(() => ({ status: 200, body: { state: task.state, version: 2 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const d = await c.runDetail(job.value.id)
    expect(d.layers.flat()).toEqual([task.value.id])
    expect(d.events).toEqual([])
  })
})

// Phase 9b: a remote session tab's commands and its pty stream.
describe('remote sessions through the client', () => {
  it('a session command changes no orchestration state, so it reads no state after it', async () => {
    const f = fakeLink(() => ({ status: 200, body: { written: 1 } }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('sessions-input', { id: 's1', data: 'x' })).toEqual({ status: 200, body: { written: 1 } })
    expect(f.calls.map((x) => x.cmd)).toEqual(['sessions-input'])
    expect(f.calls[0].request).toMatch(/^desk_/)
  })
  // Server runs design §5.3: a Runtime whose hello lacks remote.run is asked for none of its commands; a watch waits its
  // wait plus 15 s; and none of them changes orchestration state, so none is followed by a state read
  it('asks a Runtime for the run commands only when its hello names remote.run', async () => {
    const all = ['run-configs-get', 'run-configs-helpers', 'consoles-watch', 'consoles-output', 'consoles-link', 'run-configs-set', 'consoles-start', 'consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize']
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.lsp'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of all) expect(await c.command(cmd, {}), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
  })
  // Server tests design §5.3: their own capability, so a Host that runs configurations but keeps no results is asked
  // neither; no state read after them
  it('asks a Runtime for the test commands only when its hello names remote.tests', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.run'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['tests-list', 'tests-rerun']) expect(await c.command(cmd, {}), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.run', 'remote.tests'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await d.command('tests-list', { root: 'p1' })
    await d.command('tests-rerun', { root: 'p1', config: 'user:a' })
    expect(f.calls.map((x) => x.cmd)).toEqual(['tests-list', 'tests-rerun'])
  })
  // Remote status design §7.1: an older Runtime has no overview, and is not asked for one
  it('asks a Runtime for its overview only when its hello names it, and with no request id', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.run'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('runtime-overview', { rows: true })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await d.command('runtime-overview', { rows: true })
    expect(f.calls.map((x) => [x.cmd, x.args, x.request])).toEqual([['runtime-overview', { rows: true }, undefined]])
  })
  // Remote logs and diagnosis design §5.3: an older Runtime has no logs to give; the diagnostic file is given a minute
  it('asks for the logs, the diagnostic file and the internet check only where the hello names them, as reads', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const cmds = ['runtime-logs', 'runtime-log', 'runtime-diagnose', 'runtime-network']
    for (const cmd of cmds) expect(await c.command(cmd, {}), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.diagnostics'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of cmds) await d.command(cmd, {})
    expect(f.calls.map((x) => [x.cmd, x.request])).toEqual(cmds.map((cmd) => [cmd, undefined]))
    expect(callTimeoutOf('runtime-diagnose', {})).toBe(60_000)
    // A page is one short read: a Host that hangs is not waited for longer than that, and its files are read over SSH
    for (const cmd of ['runtime-logs', 'runtime-log']) expect(callTimeoutOf(cmd, {}), cmd).toBe(15_000)
  })
  // Remote status design §7.9: stop-all waits up to ten seconds for a worker that is still starting, so its call is
  // given a minute; it is a change, so it carries a request id, and an older Runtime is not asked
  it('sends stop-all with a request id and a minute to answer, and only to a Runtime that offers the overview', async () => {
    const f = fakeLink(async () => ({ status: 200, body: { ended: {}, left: {} } }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('runtime-stop-all', {})).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-1' })
    await d.command('runtime-stop-all', {})
    expect(f.calls.find((x) => x.cmd === 'runtime-stop-all')).toEqual({ cmd: 'runtime-stop-all', args: {}, request: 'req-1', timeoutMs: 60_000 })
  })
  // Remote short resources design §5.5: a change, so it carries a request id, and a Runtime from before the limits is
  // not asked
  it('sends a change of the limits with a request id, and only to a Runtime that offers the limits', async () => {
    const f = fakeLink(async () => ({ status: 200, body: { limits: { jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 } } }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('runtime-limits-set', { jobWorkers: 4 })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview', LIMITS_CAPABILITY] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-1' })
    await d.command('runtime-limits-set', { jobWorkers: 4 })
    expect(f.calls.find((x) => x.cmd === 'runtime-limits-set')).toMatchObject({ cmd: 'runtime-limits-set', args: { jobWorkers: 4 }, request: 'req-1' })
    expect(LIMITS_CAPABILITY).toBe('remote.limits')
  })
  // Remote update design §5.3
  it('asks for a change of version only of a Runtime that offers it, with a request id', async () => {
    const f = fakeLink(async () => ({ status: 200, body: { state: 'waiting' } }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.overview', LIMITS_CAPABILITY] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('runtime-update', { when: 'idle' })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.update'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-1' })
    await d.command('runtime-update', { when: 'idle' })
    expect(f.calls.find((x) => x.cmd === 'runtime-update')).toMatchObject({ args: { when: 'idle' }, request: 'req-1' })
  })
  // Remote render and outputs design §7.5 (review focus 5): each behind its own capability, so an older Host is asked
  // for neither, and one that offers only one is asked for that one
  it('asks a Runtime for media-probe and files-link only when its hello names each', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-chunk', 'remote.run', 'remote.tests'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['media-probe', 'files-link']) expect(await c.command(cmd, {}), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.media-probe'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await d.command('media-probe', { root: 'p1', path: 'a.mp4' })
    expect(await d.command('files-link', { root: 'p1', target: 'a' })).toMatchObject({ status: 501 })
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files-link'] })
    const e = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await e.command('files-link', { root: 'p1', target: 'a' })
    expect(f.calls.map((x) => x.cmd)).toEqual(['media-probe', 'files-link'])
  })
  it('gives consoles-watch its wait plus 15 s, and reads no state after a run command', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.run'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.command('consoles-watch', { root: 'p1', wait: 25_000 })
    await c.command('consoles-watch', { root: 'p1', wait: 99_000 })
    await c.command('consoles-watch', { root: 'p1' })
    await c.command('consoles-start', { root: 'p1', config: 'user:a' })
    await c.command('run-configs-set', { root: 'p1', configs: [] })
    await c.command('consoles-input', { id: 'r1', data: 'y' })
    expect(f.calls.map((x) => [x.cmd, x.timeoutMs])).toEqual([
      ['consoles-watch', 40_000],
      ['consoles-watch', 40_000],
      ['consoles-watch', 15_000],
      ['consoles-start', undefined],
      ['run-configs-set', undefined],
      ['consoles-input', undefined]
    ])
  })

  // Final review I2: a keystroke in a server terminal cost a state read too
  it('a terminals command changes no orchestration state, so it reads no state after it', async () => {
    const f = fakeLink(() => ({ status: 200, body: { written: 1 } }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.terminal'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect(await c.command('terminals-input', { id: 'sh_1', data: 'x' })).toEqual({ status: 200, body: { written: 1 } })
    await c.command('terminals-resize', { id: 'sh_1', cols: 80, rows: 24 })
    expect(f.calls.map((x) => x.cmd)).toEqual(['terminals-input', 'terminals-resize'])
    expect(f.calls[0].request).toMatch(/^desk_/)
  })
  it('subscribes to a pty through its link and hands back the unsubscribe', () => {
    const f = fakeLink(() => ({ status: 200, body: null }))
    const subs: string[] = []
    let stopped = 0
    f.link.subscribe = (pty) => {
      subs.push(pty)
      return () => void stopped++
    }
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    const stop = c.subscribePty('pty-1', { onReset: () => {}, onEvents: () => {} })
    expect(subs).toEqual(['pty-1'])
    stop()
    expect(stopped).toBe(1)
  })

  // Phase 10 review: a Runtime from before changed files and diffs says so in its hello; the app does not send it the
  // command only to show its gate's refusal.
  it('a changed files or diff read is not sent to a Runtime whose hello does not offer it', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['runs-changed-files', 'runs-diff'])
      expect(await c.command(cmd, { runId: 'r' })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    const offered = fakeLink(async () => ({ status: 200, body: {} }))
    offered.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.changed-files', 'remote.diff'] })
    const c2 = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: offered.link })
    expect((await c2.command('runs-diff', { runId: 'r', fileId: 'f' })).status).toBe(200)
    // Not connected yet: nothing is known, so it is sent and the Runtime answers.
    const fresh = fakeLink(async () => ({ status: 200, body: {} }))
    fresh.link.hello = () => null
    expect((await createRemoteRuntimeClient({ runtimeId: 'rt_a', link: fresh.link }).command('runs-changed-files', { runId: 'r' })).status).toBe(200)
  })

  // Remote workspace screens design §2.1: the files commands are served by a Runtime whose hello says so; one from a
  // released build is told to update, before any call.
  it('a files command a Runtime does not offer is refused here, before any call', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.jobs'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['files-list', 'files-read', 'files-write', 'files-search', 'files-changes', 'files-diff', 'files-find', 'files-image'])
      expect(await c.command(cmd, { root: 'p1', query: 'a' }), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
  })
  it('remote.files without remote.files-find opens files and refuses only find', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect((await c.command('files-read', { root: 'p1', path: 'a.ts' })).status).toBe(200)
    expect(await c.command('files-find', { root: 'p1', query: 'a' })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls.map((x) => x.cmd)).toEqual(['files-read'])
  })
  it('remote.files without remote.files-image opens files and refuses only image', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-find'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    expect((await c.command('files-read', { root: 'p1', path: 'a.ts' })).status).toBe(200)
    expect(await c.command('files-image', { root: 'p1', path: 'a.png' })).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls.map((x) => x.cmd)).toEqual(['files-read'])
  })
  // Server terminal design 1.2: a Runtime whose hello lacks remote.terminal is asked for no shell
  it('terminals commands need remote.terminal', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-ops'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['terminals-open', 'terminals-list', 'terminals-input', 'terminals-resize', 'terminals-close'])
      expect(await c.command(cmd, { root: 'p1' }), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.terminal'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_b', link: f.link })
    expect((await d.command('terminals-list', {})).status).toBe(200)
  })
  // Server Git writes (design Part 2): a Runtime whose hello lacks remote.git-write is asked for no git command, read or
  // write: an older one keeps the read-only view files-changes gives
  it('the server Git commands need remote.git-write', async () => {
    const all = ['git-status', 'git-diff', 'git-amend-info', 'git-stage', 'git-unstage', 'git-discard', 'git-commit', 'git-fetch', 'git-pull', 'git-push']
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-ops', 'remote.terminal'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of all) expect(await c.command(cmd, { root: 'p1' }), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.git-write'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_b', link: f.link })
    expect((await d.command('git-status', { root: 'p1' })).status).toBe(200)
  })
  // Server language servers (design §5.2): a Runtime whose hello lacks remote.lsp is asked for no lsp command
  it('asks a Runtime for lsp only when its hello names remote.lsp', async () => {
    const all = ['lsp-open', 'lsp-problems', 'lsp-status', 'lsp-log', 'lsp-settings', 'lsp-install', 'lsp-remove', 'lsp-restart', 'lsp-settings-set']
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.git-write'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of all) expect(await c.command(cmd, {}), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.lsp'] })
    const d = createRemoteRuntimeClient({ runtimeId: 'rt_b', link: f.link })
    expect((await d.command('lsp-problems', { wait: 0 })).status).toBe(200)
  })
  it('gives lsp-problems its wait plus 15 s and an install ten minutes', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.lsp'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-x' })
    await c.command('lsp-problems', { wait: 25_000 })
    await c.command('lsp-problems', { wait: 99_000 })
    await c.command('lsp-problems', {})
    await c.command('lsp-install', { server: 'python' })
    await c.command('lsp-remove', { server: 'python' })
    await c.command('lsp-open', { files: [] })
    expect(f.calls.filter((x) => x.cmd.startsWith('lsp-')).map((x) => [x.cmd, x.timeoutMs])).toEqual([
      ['lsp-problems', 40_000],
      ['lsp-problems', 40_000],
      ['lsp-problems', 15_000],
      ['lsp-install', 600_000],
      ['lsp-remove', 600_000],
      ['lsp-open', undefined]
    ])
  })
  // Server file operations design: the new commands need the capability of the build that serves them
  it('says to update a Runtime without remote.files-ops, remote.files-watch or remote.files-chunk', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-find', 'remote.files-image'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const cmd of ['files-mkdir', 'files-rename', 'files-rm', 'files-history', 'files-restore', 'files-watch', 'files-chunk'])
      expect(await c.command(cmd, { root: 'p1', path: 'a' }), cmd).toMatchObject({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    expect(f.calls).toEqual([])
  })
  it('gives files-rm ten minutes and files-watch its wait plus 15 s', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-ops', 'remote.files-watch', 'remote.files-chunk'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-x' })
    await c.command('files-rm', { root: 'p1', path: 'big' })
    await c.command('files-watch', { root: 'p1', watch: 'w', dirs: [], files: [], wait: 25_000 })
    await c.command('files-read', { root: 'p1', path: 'a' })
    expect(f.calls.map((x) => [x.cmd, x.timeoutMs])).toEqual([
      ['files-rm', 600_000],
      ['files-watch', 40_000],
      ['files-read', undefined]
    ])
  })
  // Final review (Important): the Host lets a git write run ten minutes, the link gave it the default minute and then
  // said the server was gone while the push or the hook went on
  it('gives a git write ten minutes and a git read the default', async () => {
    const f = fakeLink(async () => ({ status: 200, body: { ok: true } }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.git-write'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-x' })
    const writes = ['git-stage', 'git-unstage', 'git-discard', 'git-commit', 'git-fetch', 'git-pull', 'git-push']
    for (const cmd of [...writes, 'git-status', 'git-diff', 'git-amend-info']) await c.command(cmd, { root: 'p1' })
    expect(f.calls.filter((x) => x.cmd.startsWith('git-')).map((x) => [x.cmd, x.timeoutMs])).toEqual([
      ...writes.map((w) => [w, 600_000]),
      ['git-status', undefined],
      ['git-diff', undefined],
      ['git-amend-info', undefined]
    ])
  })
  it('reads no state after a files command', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => ({ ...hello('boot1'), capabilities: ['remote.files', 'remote.files-ops'] })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, mintRequest: () => 'req-x' })
    await c.command('files-mkdir', { root: 'p1', path: 'd' })
    await c.command('files-write', { root: 'p1', path: 'a', text: '', create: true })
    expect(f.calls.map((x) => x.cmd)).toEqual(['files-mkdir', 'files-write'])
  })
  it('before any hello, the capabilities kept from the last one decide; with none kept the call is sent', async () => {
    const f = fakeLink(async () => ({ status: 200, body: {} }))
    f.link.hello = () => null
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link, known: () => ['remote.jobs'] })
    expect(await c.command('files-read', { root: 'p1', path: 'a.ts' })).toMatchObject({ status: 501 })
    expect(f.calls).toEqual([])
    const g = fakeLink(async () => ({ status: 200, body: {} }))
    g.link.hello = () => null
    expect((await createRemoteRuntimeClient({ runtimeId: 'rt_a', link: g.link, known: () => null }).command('files-read', { root: 'p1', path: 'a.ts' })).status).toBe(200)
  })

  // Performance audit M2: a Run detail read the Runtime's whole state on every open and every refetch. The second read
  // on the same boot says which version it holds, and an unchanged Runtime answers without the state.
  it('asks for the state only when it moved: the version it holds goes along on the same boot', async () => {
    const a = seeded()
    const asked: Array<Record<string, unknown>> = []
    let version = 2
    const f = fakeLink((cmd, args) => {
      if (cmd === 'state-get') {
        asked.push(args)
        if (args.since === version) return { status: 200, body: { unchanged: true, version } }
        return { status: 200, body: { state: a.state, version } }
      }
      return { status: 200, body: { runId: a.runId, events: [], nextCursor: null } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.runDetail(a.runId)
    const d = await c.runDetail(a.runId)
    expect(asked).toEqual([{}, { since: 2 }])
    expect(d.layers.flat()).toContain(a.taskId)
    expect(c.mirror()).toMatchObject({ version: 2, offline: false })
    version = 3
    await c.refresh()
    expect(asked[2]).toEqual({ since: 2 })
    expect(c.mirror().version).toBe(3)
    // A new boot starts its versions again: nothing it holds is quoted to it.
    f.reboot('boot2')
    await c.refresh()
    expect(asked[3]).toEqual({})
  })

  it('an unchanged answer from a Runtime that restarted meanwhile is not taken: it asks again in full', async () => {
    const a = seeded()
    const asked: Array<Record<string, unknown>> = []
    const f = fakeLink((cmd, args) => {
      asked.push(args)
      if (args.since !== undefined) {
        f.reboot('boot2')
        return { status: 200, body: { unchanged: true, version: 2 } }
      }
      return { status: 200, body: { state: a.state, version: 2 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    await c.refresh()
    await c.refresh()
    expect(asked).toEqual([{}, { since: 2 }, {}])
    expect(c.mirror()).toMatchObject({ bootId: 'boot2', version: 2 })
  })

  // Performance audit M5: the last timeline of every Run ever opened was kept for the life of the app.
  it('keeps the last timeline of the most recently opened Runs only', async () => {
    let s = seeded().state
    const jobId = s.jobs[0].id
    for (let i = 0; i < 20; i++) {
      const r = startJobRun(s, jobId, NOW)
      if (!r.ok) throw new Error(r.error)
      s = r.state
    }
    const ids = s.runs.map((r) => r.id)
    let up = true
    const f = fakeLink((cmd, args) => {
      if (!up && cmd === 'runs-timeline') return new RemoteError('RUNTIME_OFFLINE', 'down')
      if (cmd === 'runs-timeline') return { status: 200, body: { runId: args.runId, events: [{ at: NOW, kind: 'note', text: `kept ${String(args.runId)}` }], nextCursor: null } }
      return { status: 200, body: { state: s, version: 1 } }
    })
    const c = createRemoteRuntimeClient({ runtimeId: 'rt_a', link: f.link })
    for (const id of ids) await c.runDetail(id)
    up = false
    const newest = await c.runDetail(ids[ids.length - 1])
    expect(JSON.stringify(newest.events)).toContain('kept')
    const oldest = await c.runDetail(ids[0])
    expect(JSON.stringify(oldest.events)).not.toContain('kept')
  })
})
