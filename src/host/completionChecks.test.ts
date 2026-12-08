// The Host's completion check plugins (plugin Phase 5 C1, C2, C5, C7): which there are, and a check asked of one through
// the runtime's request with CHECK_TIMEOUT_MS, its answer checked and cut, every failure an `error` answer saying why.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hostCompletionChecks, PLUGIN_START_WAIT_MS } from './completionChecks'
import { FOLDER_READ_MS } from './folderCommit'
import { createPluginManager } from './plugins/manager'
import { removeFixture } from '../core/testFixtures'
import { PluginRequestFailed } from './plugins/runtime'
import { CHECK_TIMEOUT_MS } from '../core/orchestration/types'
import { CHECK_ASK_OVERHEAD_MS, type CompletionCheckInput } from '../core/orchestration/pluginChecks'

const view = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  displayName: `${id} display`,
  enabled: true,
  status: 'running',
  capabilities: ['completion-check'],
  ...over
})
const VIEWS = [view('ok'), view('notifier', { capabilities: ['notification'] }), view('off', { enabled: false, status: 'disabled' })]
/** No folder to read (PE-B part 2): a test about the plugin list or its start wait spawns no git, whose time would count
 *  against it (CI on macOS took 80 ms for two reads where a test allows 15). */
const NO_FOLDER = { readHead: async () => null, readClean: async () => null }
const INPUT: CompletionCheckInput = { jobId: 'job1', runId: 'run1', taskId: 't1', task: { title: 'T' }, workspace: { root: '/w' } }

/** The folder as the fake git reads it (PE-B part 2): its HEAD and whether it holds changes in no commit, each read counted. */
type Folder = { head?: string | null; clean?: boolean | null }
const make = (
  answer: () => Promise<unknown>,
  list: () => Promise<{ status: number; body: unknown }> = async () => ({ status: 200, body: { plugins: VIEWS } }),
  folder: Folder = {}
) => {
  const asked: unknown[][] = []
  const reads = { head: 0, clean: 0 }
  const checks = hostCompletionChecks({
    manager: { listNow: list } as never,
    runtime: {
      request: async (...a: unknown[]) => {
        asked.push(a)
        return answer()
      }
    } as never,
    readHead: async () => (reads.head++, folder.head ?? null),
    readClean: async () => (reads.clean++, folder.clean ?? null)
  })
  return { checks, asked, reads }
}

// 5a final review M9: the views it reads are the plugin manager's own, as a person's install leaves them
describe('the Host’s completion check plugins over the real plugin manager', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeFixture(d)
  })
  /** A plugin folder: its manifest names `capabilities`. */
  const folder = async (root: string, name: string, displayName: string, capabilities: string[]): Promise<string> => {
    const at = path.join(root, name.replace(/[@/]/g, '_'))
    await fs.mkdir(path.join(at, 'dist'), { recursive: true })
    const pkg = { name, version: '1.0.0', displayName, astera: { apiVersion: '1', entry: './dist/plugin.js', permissions: [], capabilities } }
    await fs.writeFile(path.join(at, 'package.json'), JSON.stringify(pkg))
    await fs.writeFile(path.join(at, 'dist', 'plugin.js'), 'export default {}')
    return at
  }

  it('reads whether each installed plugin checks and is enabled, by its display name', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-checks-'))
    dirs.push(root)
    const manager = createPluginManager({ profileDir: path.join(root, 'profile'), hostVersion: '9.9.9' })
    expect((await manager.install({ path: await folder(root, '@acme/astera-leftovers', 'Debug leftovers', ['completion-check']), grant: [] })).status).toBe(200)
    expect((await manager.install({ path: await folder(root, '@acme/astera-quiet', 'Quiet', []), grant: [] })).status).toBe(200)
    await manager.setEnabled('@acme/astera-quiet', false)
    const asked: unknown[] = []
    const checks = hostCompletionChecks({ manager, runtime: { request: async (...a: unknown[]) => (asked.push(a), { status: 'passed' }) }, startWaitMs: 0, ...NO_FOLDER })
    expect(await checks.plugins()).toEqual([
      { id: '@acme/astera-leftovers', displayName: 'Debug leftovers', check: true, enabled: true },
      { id: '@acme/astera-quiet', displayName: 'Quiet', check: false, enabled: false }
    ])
    expect(await checks.run('@acme/astera-leftovers', INPUT)).toEqual({ name: 'Debug leftovers', status: 'passed', summary: 'passed' })
    expect(await checks.run('@acme/astera-quiet', INPUT)).toEqual({ name: 'Quiet', status: 'error', summary: '@acme/astera-quiet does not offer completion checks' })
    expect(asked).toHaveLength(1)
  })
})

describe('the Host’s completion check plugins', () => {
  it('lists every installed plugin with whether it checks and whether it is enabled', async () => {
    const { checks } = make(async () => null)
    expect(await checks.plugins()).toEqual([
      { id: 'ok', displayName: 'ok display', check: true, enabled: true },
      { id: 'notifier', displayName: 'notifier display', check: false, enabled: true },
      { id: 'off', displayName: 'off display', check: true, enabled: false }
    ])
  })

  it('answers null when the list cannot be read', async () => {
    const { checks } = make(async () => null, async () => ({ status: 500, body: { error: 'broken registry' } }))
    expect(await checks.plugins()).toBeNull()
  })

  it('asks the plugin with completionCheck.run and the check’s time limit, and checks and cuts its answer', async () => {
    const { checks, asked } = make(async () => ({ status: 'failed', summary: 'x'.repeat(3000), diagnostics: [{ message: 'm', line: 0 }] }))
    const r = await checks.run('ok', INPUT)
    expect(asked).toEqual([['ok', 'completionCheck.run', { input: INPUT }, CHECK_TIMEOUT_MS]])
    expect(r.name).toBe('ok display')
    expect(r.status).toBe('failed')
    expect(r.summary.length).toBeLessThanOrEqual(1000)
    expect(r.diagnostics).toEqual([{ message: 'm' }])
  })

  it('answers error for a plugin that is not installed, does not check, or is disabled, without asking it', async () => {
    const { checks, asked } = make(async () => ({ status: 'passed' }))
    expect(await checks.run('gone', INPUT)).toEqual({ name: 'gone', status: 'error', summary: 'no plugin gone is installed' })
    expect(await checks.run('notifier', INPUT)).toEqual({ name: 'notifier display', status: 'error', summary: 'notifier does not offer completion checks' })
    expect(await checks.run('off', INPUT)).toEqual({ name: 'off display', status: 'error', summary: 'off is disabled' })
    expect(asked).toEqual([])
  })

  it('answers error with the runtime’s reason when the plugin does not run, threw, or did not answer in time', async () => {
    const stopped = make(async () => Promise.reject(new PluginRequestFailed(503, 'ok is stopped')))
    expect(await stopped.checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'error', summary: 'ok is stopped' })
    const threw = make(async () => Promise.reject(new PluginRequestFailed(502, 'runCheck threw: git is not installed')))
    expect(await threw.checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'error', summary: 'runCheck threw: git is not installed' })
    const late = make(async () => Promise.reject(new PluginRequestFailed(504, `ok did not answer within ${CHECK_TIMEOUT_MS / 1000} s`)))
    expect(await late.checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'error', summary: 'ok did not answer within 30 minutes' })
    const odd = make(async () => Promise.reject(new Error('socket hang up')))
    expect(await odd.checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'error', summary: 'socket hang up' })
  })

  it('answers error for an answer of the wrong shape', async () => {
    const { checks } = make(async () => ({ status: 'great' }))
    expect(await checks.run('ok', INPUT)).toMatchObject({ status: 'error', summary: expect.stringMatching(/^the plugin answered with something that is not a check result: /) })
  })

  // 5a final review M1: a Host that just started is still starting its plugins; their checks wait for them, a while
  it('waits for a plugin that is coming up, then asks it', async () => {
    const states = ['stopped', 'starting', 'running']
    let n = 0
    const asked: unknown[] = []
    const checks = hostCompletionChecks({
      manager: { listNow: async () => ({ status: 200, body: { plugins: [view('ok', { status: states[Math.min(n++, 2)] })] } }) } as never,
      runtime: { request: async (...a: unknown[]) => (asked.push(a), { status: 'passed' }) } as never,
      startWaitMs: 5_000,
      pollMs: 1,
      ...NO_FOLDER
    })
    expect(await checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'passed', summary: 'passed' })
    expect(n).toBe(3)
    expect(asked).toHaveLength(1)
  })

  it('asks a plugin that stays starting once the wait is over, and does not wait for one held back or failed', async () => {
    const asked: string[] = []
    const make2 = (status: string, reason?: string) =>
      hostCompletionChecks({
        manager: { listNow: async () => ({ status: 200, body: { plugins: [view('ok', { status, ...(reason ? { reason } : {}) })] } }) } as never,
        runtime: { request: async () => (asked.push(status), Promise.reject(new PluginRequestFailed(503, `ok is ${status}`))) } as never,
        startWaitMs: 20,
        pollMs: 1,
        ...NO_FOLDER
      })
    const t0 = Date.now()
    expect(await make2('starting').run('ok', INPUT)).toMatchObject({ status: 'error', summary: 'ok is starting' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15)
    const t1 = Date.now()
    expect(await make2('stopped', 'waiting for its settings').run('ok', INPUT)).toMatchObject({ status: 'error' })
    expect(await make2('failed').run('ok', INPUT)).toMatchObject({ status: 'error' })
    expect(Date.now() - t1).toBeLessThan(15)
    expect(asked).toEqual(['starting', 'stopped', 'failed'])
  })

  // 5a final review M7: an app that leaves mid-check, and the Host's sweep asking again for the same Task, ask once
  it('joins a check of the same Task already being asked, and asks again once it has answered', async () => {
    const pending: Array<(v: unknown) => void> = []
    const { checks, asked } = make(() => new Promise((r) => pending.push(r)))
    const first = checks.run('ok', INPUT)
    const second = checks.run('ok', INPUT)
    const otherTask = checks.run('ok', { ...INPUT, taskId: 't2' })
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(asked.map((a) => (a[2] as { input: CompletionCheckInput }).input.taskId)).toEqual(['t1', 't2'])
    pending[0]({ status: 'passed', summary: 'joined' })
    expect(await first).toEqual({ name: 'ok display', status: 'passed', summary: 'joined' })
    expect(await second).toEqual({ name: 'ok display', status: 'passed', summary: 'joined' })
    pending[1]({ status: 'passed' })
    await otherTask
    // Answered: the next ask (a retry, a new round) is a new question
    const again = checks.run('ok', INPUT)
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    pending[2]({ status: 'passed' })
    await again
  })

  it('asks a plugin it could not look up, rather than refuse a check the list could not judge', async () => {
    const { checks, asked } = make(async () => ({ status: 'passed' }), async () => ({ status: 500, body: { error: 'broken' } }))
    expect(await checks.run('ok', INPUT)).toEqual({ name: 'ok', status: 'passed', summary: 'passed' })
    expect(asked).toHaveLength(1)
  })
})

// PE-B part 2: the folder's commit is read when Astera asks, handed to the plugin, and an answer's revision judged by it
describe('the folder’s commit at each ask', () => {
  const H = 'def5678' + '0'.repeat(33)
  const OLD = 'aaaaaaa' + '0'.repeat(33)
  const R = 'abc1234' + '0'.repeat(33)
  const inputOf = (asked: unknown[][], i = 0) => (asked[i][2] as { input: CompletionCheckInput }).input

  it('asks with the HEAD read now, also when none or an older one was recorded, and keeps the base', async () => {
    const { checks, asked } = make(async () => ({ status: 'passed' }), undefined, { head: H })
    await checks.run('ok', INPUT)
    expect(inputOf(asked).workspace).toEqual({ root: '/w', head: H })
    await checks.run('ok', { ...INPUT, workspace: { root: '/w', base: 'b'.repeat(40), head: OLD } })
    expect(inputOf(asked, 1).workspace).toEqual({ root: '/w', base: 'b'.repeat(40), head: H })
  })

  it('leaves head out when it could not be read, rather than send the one recorded', async () => {
    const { checks, asked } = make(async () => ({ status: 'passed' }), undefined, { head: null })
    await checks.run('ok', { ...INPUT, workspace: { root: '/w', head: OLD } })
    expect(inputOf(asked).workspace).toEqual({ root: '/w' })
  })

  it('reads HEAD again at every ask', async () => {
    const { checks, reads } = make(async () => ({ status: 'passed' }), undefined, { head: H })
    await checks.run('ok', INPUT)
    await checks.run('ok', INPUT)
    expect(reads.head).toBe(2)
  })

  it('lets a result for the clean HEAD stand, and makes one for another commit or a folder with changes unknown', async () => {
    const same = make(async () => ({ status: 'passed', revision: H }), undefined, { head: H, clean: true })
    expect(await same.checks.run('ok', INPUT)).toEqual({ name: 'ok display', status: 'passed', summary: 'passed', revision: H })
    const dirty = make(async () => ({ status: 'passed', revision: H }), undefined, { head: H, clean: false })
    expect(await dirty.checks.run('ok', INPUT)).toMatchObject({ status: 'unknown', summary: expect.stringMatching(/^the folder holds changes that are in no commit/) })
    const other = make(async () => ({ status: 'failed', revision: R }), undefined, { head: H, clean: true })
    expect(await other.checks.run('ok', INPUT)).toMatchObject({ status: 'unknown', summary: expect.stringMatching(/^the result is for abc1234, and this Task's work is at def5678/) })
  })

  it('reads whether the folder holds changes only for a pass or a failure naming its HEAD', async () => {
    for (const [answer, expected] of [
      [{ status: 'passed' }, 0],
      [{ status: 'pending', revision: H }, 0],
      [{ status: 'passed', revision: R }, 0],
      [{ status: 'failed', revision: 'DEF5678' }, 1]
    ] as const) {
      const { checks, reads } = make(async () => answer, undefined, { head: H, clean: true })
      await checks.run('ok', INPUT)
      expect(reads.clean, JSON.stringify(answer)).toBe(expected)
    }
  })

  it('asks within the limit it is given, never past the check’s own, and says so when the plugin is late', async () => {
    const { checks, asked } = make(async () => ({ status: 'passed' }))
    await checks.run('ok', INPUT, { timeoutMs: 90_000 })
    await checks.run('ok', INPUT)
    await checks.run('ok', INPUT, { timeoutMs: CHECK_TIMEOUT_MS * 2 })
    expect(asked.map((a) => a[3])).toEqual([90_000, CHECK_TIMEOUT_MS, CHECK_TIMEOUT_MS])
    const late = make(async () => Promise.reject(new PluginRequestFailed(504, 'late')))
    expect(await late.checks.run('ok', INPUT, { timeoutMs: 90_000 })).toEqual({ name: 'ok display', status: 'error', summary: 'ok did not answer within 90 s' })
  })
})

// PE-B part 2 final review m3: a commit that lands in the folder while the plugin is asked is not the one it judged
describe('the folder’s commit read again before a judgement', () => {
  it('makes a result for the HEAD read before the call unknown when the folder moved on meanwhile', async () => {
    const H = 'def5678' + '0'.repeat(33)
    const H2 = '1234567' + '0'.repeat(33)
    const heads = [H, H2]
    let reads = 0
    const checks = hostCompletionChecks({
      manager: { listNow: async () => ({ status: 200, body: { plugins: VIEWS } }) } as never,
      runtime: { request: async () => ({ status: 'passed', revision: H }) } as never,
      readHead: async () => heads[Math.min(reads++, 1)],
      readClean: async () => true
    })
    expect(await checks.run('ok', INPUT)).toMatchObject({ status: 'unknown', summary: expect.stringMatching(/^the result is for def5678, and this Task's work is at 1234567/) })
    expect(reads).toBe(2)
  })
})

// PE-B part 2 final review m4: the app waits the call's limit and this, so the Host's own words reach the person
describe('the time an ask takes outside the plugin’s call', () => {
  it('is within what the app adds to a call’s limit', () => {
    expect(PLUGIN_START_WAIT_MS + 2 * FOLDER_READ_MS).toBeLessThanOrEqual(CHECK_ASK_OVERHEAD_MS)
  })
})
