// The completion check (batch C design §6): the pipeline GitLab ran for exactly the Task's HEAD decides, a pipeline of any
// other commit never answers for it, and what is not a pass or a failure goes to a person.
import { describe, it, expect } from 'vitest'
import { createCheck } from '../lib/check.mjs'

type Req = { method: string; path: string; query?: Record<string, unknown> }
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const T0 = Date.parse('2026-12-07T10:00:00Z')
const conn = { id: 'c1', origin: 'https://gitlab.example.com', basePath: '', tokenSecret: 'gitlab.a', label: 'GitLab', agents: { on: false } }
const input = (over: Record<string, unknown> = {}) => ({ jobId: 'j', runId: 'r', taskId: 't', task: { title: 'x' }, workspace: { root: 'F:\\w\\web', head: HEAD }, ...over })

function rig(o: { remote?: string | null; routes?: Record<string, unknown>; status?: Record<string, number>; branch?: string | null; now?: number } = {}) {
  const asked: Req[] = []
  const check = createCheck({
    connections: { list: async () => [conn], get: async () => conn, request: async (_c: unknown, r: Req) => {
      asked.push(r)
      const key = r.path
      const status = o.status?.[key] ?? (key in (o.routes ?? {}) ? 200 : 404)
      return { status, headers: {}, text: '', ...(status === 200 ? { json: (o.routes ?? {})[key] } : {}) }
    } },
    mapping: async () => null,
    git: {
      remote: async () => (o.remote === undefined ? 'https://gitlab.example.com/g/web.git' : o.remote),
      branch: async () => (o.branch === undefined ? 'fix/reset' : o.branch),
      mainRoot: async () => 'F:\\w\\web'
    },
    now: () => o.now ?? T0
  })
  return { check, asked }
}

const PROJECT = { '/projects/g%2Fweb': { id: 7 } }
const COMMIT = { [`/projects/7/repository/commits/${HEAD}`]: { id: HEAD } }
const pipelines = (status: string) => ({ '/projects/7/pipelines': [{ id: 9812, status, sha: HEAD, web_url: 'https://gitlab.example.com/g/web/-/pipelines/9812' }] })
const MR = { '/projects/7/merge_requests': [{ iid: 42, web_url: 'https://gitlab.example.com/g/web/-/merge_requests/42' }] }

describe('the completion check', () => {
  it('no HEAD -> unknown', async () => {
    const { check } = rig()
    expect(await check.runCheck(input({ workspace: { root: 'F:\\w\\web' } }))).toMatchObject({ status: 'unknown', summary: expect.stringContaining('no commit') })
  })

  it('no connection for the folder -> unknown naming the remote', async () => {
    const { check } = rig({ remote: 'https://github.com/g/web.git' })
    expect(await check.runCheck(input())).toMatchObject({ status: 'unknown', summary: expect.stringContaining('https://github.com/g/web.git') })
    const none = rig({ remote: null })
    expect(await none.check.runCheck(input())).toMatchObject({ status: 'unknown', summary: expect.stringContaining('no origin remote') })
  })

  // Final review I6: a remote that carries a user and a token is shown without them
  it('names a remote without the user and token it may carry', async () => {
    const { check } = rig({ remote: 'https://oauth2:glpat-secret123@github.com/g/web.git' })
    const r = await check.runCheck(input())
    expect(r.summary).toContain('https://github.com/g/web.git')
    expect(r.summary).not.toContain('glpat-secret123')
    expect(r.summary).not.toContain('oauth2')
  })

  it('commit not on GitLab (404) -> unknown asking to push', async () => {
    const { check } = rig({ routes: { ...PROJECT } })
    expect(await check.runCheck(input())).toMatchObject({ status: 'unknown', summary: expect.stringContaining('push the branch') })
  })

  it('no pipeline yet -> pending, then unknown after 10 minutes from the first ask', async () => {
    const routes = { ...PROJECT, ...COMMIT, '/projects/7/pipelines': [] }
    const first = await rig({ routes }).check.runCheck(input())
    expect(first).toMatchObject({ status: 'pending' })
    const state = JSON.parse(first.state)
    expect(state).toEqual({ noPipelineSince: new Date(T0).toISOString() })
    const later = await rig({ routes, now: T0 + 9 * 60_000 }).check.runCheck(input({ previous: { pending: 3, since: 'x', state: first.state } }))
    expect(later.status).toBe('pending')
    const gone = await rig({ routes, now: T0 + 10 * 60_000 + 1 }).check.runCheck(input({ previous: { pending: 9, since: 'x', state: first.state } }))
    expect(gone).toMatchObject({ status: 'unknown', summary: expect.stringContaining('no pipeline ran') })
  })

  it.each(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'])('%s -> pending with the link', async (s) => {
    const r = await rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines(s) } }).check.runCheck(input())
    expect(r).toMatchObject({ status: 'pending', externalUrl: 'https://gitlab.example.com/g/web/-/pipelines/9812' })
    expect(r.revision).toBeUndefined()
  })

  it('success -> passed naming revision HEAD, with the merge request of the branch', async () => {
    const r = await rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines('success'), ...MR } }).check.runCheck(input())
    expect(r).toMatchObject({ status: 'passed', revision: HEAD, externalUrl: 'https://gitlab.example.com/g/web/-/pipelines/9812' })
    expect(r.summary).toContain('!42')
  })

  it('failed -> failed with up to 20 failed jobs as diagnostics', async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: i, name: `job${i}`, stage: 'test', status: 'failed', web_url: `https://gitlab.example.com/g/web/-/jobs/${i}` }))
    const r = await rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines('failed'), '/projects/7/pipelines/9812/jobs': jobs } }).check.runCheck(input())
    expect(r).toMatchObject({ status: 'failed', revision: HEAD, diagnosticsTotal: 25 })
    expect(r.diagnostics).toHaveLength(20)
    expect(r.diagnostics[0]).toEqual({ message: 'job0 (test) failed: https://gitlab.example.com/g/web/-/jobs/0', severity: 'error' })
  })

  it('failed with no jobs -> failed with the failed commit statuses', async () => {
    const statuses = [
      { name: 'jenkins/build', status: 'failed', description: 'Build #12 broke', target_url: 'https://ci.example.com/12' },
      { name: 'lint', status: 'success', description: 'ok' }
    ]
    const r = await rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines('failed'), '/projects/7/pipelines/9812/jobs': [], [`/projects/7/repository/commits/${HEAD}/statuses`]: statuses } }).check.runCheck(input())
    expect(r.status).toBe('failed')
    expect(r.diagnostics).toEqual([{ message: 'jenkins/build failed: Build #12 broke https://ci.example.com/12', severity: 'error' }])
  })

  it.each(['canceled', 'skipped', 'manual'])('%s -> unknown naming the state', async (s) => {
    const r = await rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines(s) } }).check.runCheck(input())
    expect(r).toMatchObject({ status: 'unknown', summary: expect.stringContaining(s) })
    expect(r.revision).toBeUndefined()
  })

  it('looks pipelines up by the HEAD sha only', async () => {
    const { check, asked } = rig({ routes: { ...PROJECT, ...COMMIT, ...pipelines('success') } })
    await check.runCheck(input())
    expect(asked.find((q) => q.path === '/projects/7/pipelines')?.query).toMatchObject({ sha: HEAD, order_by: 'id', sort: 'desc' })
  })

  it('a refused token is an error a person sees, never a pass', async () => {
    const r = await rig({ routes: { ...PROJECT }, status: { '/projects/g%2Fweb': 401 } }).check.runCheck(input())
    expect(r).toMatchObject({ status: 'error', summary: expect.stringContaining('token') })
  })
})
