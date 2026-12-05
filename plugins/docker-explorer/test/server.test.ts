// Docker Explorer's message server (PE-04): what the panel sends through `window.astera.host.send` and what the Host code
// answers. It never throws: a message it cannot read is an answer saying so, and no answer passes 60,000 bytes.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { fakeRunner, lines, VERSION, CONTEXTS, PS, COMPOSE_LS } from './fakeRunner'

const { createServer } = await import('../lib/server.mjs')

const ID = PS[0].ID
const VIEW = 'view0123456789ab'
const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})

function rig(extra: Array<[RegExp, object | ((args: string[]) => object)]> = []) {
  const run = fakeRunner([
    ...(extra as Array<[RegExp, object]>),
    [/^version /, { stdout: JSON.stringify(VERSION) }],
    [/^context ls /, { stdout: lines(CONTEXTS) }],
    [/^ps /, { stdout: lines(PS) }],
    [/^compose ls /, { stdout: JSON.stringify(COMPOSE_LS) }]
  ])
  let n = 0
  const posted: unknown[] = []
  const server = createServer({
    version: '0.1.0',
    hostname: 'pc',
    platform: process.platform,
    post: async (m: unknown) => void posted.push(m),
    now: () => 0,
    runner: run,
    fs,
    env: {},
    newId: () => `id-${++n}`,
    emptyDir: async () => 'EMPTY-FOLDER',
    setInterval: (() => 1) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval
  })
  const ask = (m: unknown) => server.handle(m, { panel: 'explorer' }) as Promise<Record<string, any>>
  return { run, server, ask, posted }
}

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const { ask, posted } = rig()
    expect(await ask({ v: 1, type: 'hello' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: process.platform })
    expect(posted).toEqual([])
  })

  it('refuses what is not a message, and never throws', async () => {
    const { ask } = rig()
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, [1]]) expect(await ask(m), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await ask({ v: 1, type: 'nope' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
    expect(await ask({ v: 1, type: 'toString' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })

  it('answers status with the computer and the project’s Compose files', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'astera-docker-server-'))
    made.push(root)
    writeFileSync(path.join(root, 'compose.yaml'), 'services: {}\n')
    const { ask } = rig()
    expect(await ask({ v: 1, type: 'status', root })).toMatchObject({
      v: 1,
      ok: true,
      client: '27.5.1',
      context: { name: 'desktop-linux', local: true },
      hostname: 'pc',
      projectHere: true,
      composeFiles: [path.join(root, 'compose.yaml')]
    })
    expect(await ask({ v: 1, type: 'status' })).toMatchObject({ ok: true, projectHere: null, composeFiles: [] })
  })

  it('says a project folder is not on this computer', async () => {
    const { ask } = rig()
    expect(await ask({ v: 1, type: 'status', root: path.join(os.tmpdir(), 'astera-no-such-project-folder') })).toMatchObject({ ok: true, projectHere: false, composeFiles: [] })
  })

  it('says what keeps Docker from answering, still naming the computer', async () => {
    const { ask } = rig([[/./, { code: null, failure: 'not-found' }]])
    expect(await ask({ v: 1, type: 'status' })).toMatchObject({ v: 1, ok: false, problem: 'not-found', hostname: 'pc' })
  })

  it('pages a long list to fit one message', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...PS[0], ID: i.toString(16).padStart(64, '0'), Names: `c-${i}` }))
    const { ask } = rig([[/^ps /, { stdout: lines(many) }]])
    const ids = new Set<string>()
    let offset: number | null = 0
    let pages = 0
    let snapshot: string | undefined
    while (offset !== null) {
      const page: Record<string, any> = await ask({ v: 1, type: 'list', what: 'containers', offset, snapshot })
      expect(page.ok).toBe(true)
      expect(page.total).toBe(1000)
      expect(page.offset).toBe(offset)
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(60_000)
      for (const c of page.items) ids.add(c.id)
      snapshot = page.snapshot
      offset = page.next
      pages++
    }
    expect(ids.size).toBe(1000)
    expect(pages).toBeGreaterThan(1)
    expect(await ask({ v: 1, type: 'list', what: 'volumes' })).toMatchObject({ ok: false, problem: 'bad-message' })
  })

  // Final review M4: two views of the panel read the list in turn; one view's later page must come from the list its own
  // first page was cut from
  it('cuts a later page from its own first page’s list, and starts over when that list is gone', async () => {
    let version = 0
    const listOf = (n: number) => Array.from({ length: 600 }, (_, i) => ({ ...PS[0], ID: (n * 10_000 + i).toString(16).padStart(64, '0'), Names: `v${n}-${i}` }))
    const { ask } = rig([[/^ps /, () => ({ stdout: lines(listOf(++version)) })]])
    const a0 = await ask({ v: 1, type: 'list', what: 'containers', offset: 0 })
    const b0 = await ask({ v: 1, type: 'list', what: 'containers', offset: 0 })
    expect(typeof a0.snapshot).toBe('string')
    expect(b0.snapshot).not.toBe(a0.snapshot)
    const a1 = await ask({ v: 1, type: 'list', what: 'containers', offset: a0.next, snapshot: a0.snapshot })
    expect(a1).toMatchObject({ ok: true, offset: a0.next, snapshot: a0.snapshot })
    expect(a1.items[0].name).toBe(`v1-${a0.items.length}`)
    const gone = await ask({ v: 1, type: 'list', what: 'containers', offset: a0.next, snapshot: 'not-a-snapshot' })
    expect(gone).toMatchObject({ ok: true, offset: 0 })
    expect(gone.items[0].name).toBe('v3-0')
  })

  it('marks the Compose projects in the open project', async () => {
    const { ask } = rig()
    const page = await ask({ v: 1, type: 'list', what: 'projects', root: null })
    expect(page).toMatchObject({ ok: true, total: 1, next: null, items: [{ name: 'shop', inProject: false }] })
  })

  it('starts logs and an approved action as runs', async () => {
    const { ask, run } = rig()
    const logs = await ask({ v: 1, type: 'logs', view: VIEW, id: ID, follow: true })
    expect(logs).toMatchObject({ v: 1, ok: true })
    expect(typeof logs.runId).toBe('string')
    expect(run.streams[0].args).toEqual(['logs', '--tail', '500', '--timestamps', '--follow', ID])
    const plan = await ask({ v: 1, type: 'plan', action: 'stop', target: { kind: 'container', id: ID, name: 'shop-cache-1' }, root: null })
    expect(plan).toMatchObject({ v: 1, ok: true, plan: { command: `docker --context desktop-linux stop ${ID}`, remote: false, effect: 'stop', context: { name: 'desktop-linux' } } })
    expect(plan.plan.args).toBeUndefined()
    const act = await ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })
    expect(act).toMatchObject({ v: 1, ok: true })
    expect(run.streams[1].args).toEqual(['--context', 'desktop-linux', 'stop', ID])
    expect(run.streams[1].timeoutMs).toBe(120_000)
    expect(await ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await ask({ v: 1, type: 'renew', view: VIEW, runIds: [logs.runId, act.runId], hidden: true })).toEqual({ v: 1, ok: true, alive: [logs.runId, act.runId] })
    expect(await ask({ v: 1, type: 'cancel', runId: logs.runId })).toEqual({ v: 1, ok: true, cancelled: true })
    expect(run.streams[0].stopped).toBe(true)
  })

  it('runs an approved down of a project whose files are gone in an empty folder', async () => {
    const { ask, run } = rig()
    const plan = await ask({ v: 1, type: 'plan', action: 'down', target: { kind: 'project', name: 'shop', configFiles: [] }, root: null })
    const act = await ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })
    expect(act.ok).toBe(true)
    expect(run.streams[0]).toMatchObject({ args: ['--context', 'desktop-linux', 'compose', '-p', 'shop', 'down'], cwd: 'EMPTY-FOLDER' })
  })

  it('refuses a view id or a container id that is not one, before running anything', async () => {
    const { ask, run } = rig()
    expect(await ask({ v: 1, type: 'logs', view: 'x', id: ID, follow: false })).toMatchObject({ ok: false, problem: 'bad-message' })
    expect(await ask({ v: 1, type: 'act', view: 'no spaces allowed', planId: 'p' })).toMatchObject({ ok: false, problem: 'bad-message' })
    expect(await ask({ v: 1, type: 'renew', view: VIEW, runIds: 'r1' })).toMatchObject({ ok: false, problem: 'bad-message' })
    for (const type of ['logs', 'inspect', 'stats']) expect(await ask({ v: 1, type, view: VIEW, id: '--all', follow: false }), type).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(run.calls).toEqual([])
    expect(run.streams).toEqual([])
  })

  it('keeps every answer under 60,000 bytes', async () => {
    const labels = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`l${i}`, 'a "quoted" value\nwith a line']))
    const { ask } = rig([[/^inspect /, { stdout: JSON.stringify([{ Id: ID, Config: { Labels: labels } }]) }]])
    const r = await ask({ v: 1, type: 'inspect', id: ID })
    expect(r).toMatchObject({ v: 1, ok: true, truncated: true })
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(60_000)
  })

  it('stops every run when it stops', async () => {
    const { ask, run, server } = rig()
    await ask({ v: 1, type: 'logs', view: VIEW, id: ID, follow: true })
    server.stop()
    expect(run.streams[0].stopped).toBe(true)
  })
})
