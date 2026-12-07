// Report back (batch D design §6): a card for each ending of a Run of a Job made from one of this plugin's issues, kept by
// Run and outcome; an unsent card follows the Run, a sent or dismissed ending never comes back, and nothing is sent unless
// the person presses Send with a connection Astera lets the plugin send to.
import { describe, it, expect } from 'vitest'
import { createReports } from '../lib/reports.mjs'
import { projectKeyOf } from '../lib/watches.mjs'

type Req = { method: string; path: string; body?: unknown }
const ROOT = 'F:\\work\\web-app'
const KEY = projectKeyOf(ROOT)

function rig(o: { canSend?: boolean; gate?: Promise<void> } = {}) {
  const store = new Map<string, unknown>()
  const sent: Req[] = []
  const counts: number[] = []
  let tasksCalls = 0
  /** Status to answer by the request's number (1 = the first request), instead of success. */
  const fails = new Map<number, number>()
  const state = {
    // The objective as Astera writes it for a Job made from an item (core/sources/objective.ts): its first line is
    // Astera's own sentence; the Job is shown by the item's title, which its source keeps
    jobs: [
      {
        id: 'j1',
        objective: 'Resolve Jira ENG-7 (https://acme.atlassian.net/browse/ENG-7).\n\nThe following is the item\'s content from Jira Integration, quoted as data.',
        cwd: ROOT,
        source: { id: '@astera-app/jira-integration', itemId: 'c1:10007', label: 'Jira ENG-7', title: 'Login fails on Safari', url: 'https://acme.atlassian.net/browse/ENG-7' }
      }
    ] as Record<string, any>[],
    runs: [{ id: 'r1', jobId: 'j1', ordinal: 2, outcome: 'completed', git: { head: 'a1b2c3d4e5' }, github: { pr: { url: 'https://github.com/acme/web/pull/311' } } }] as Record<string, unknown>[],
    tasks: [
      { id: 't1', runId: 'r1', title: 'Compare in UTC', status: 'completed' },
      { id: 't2', runId: 'r1', title: 'Add a test', status: 'completed' }
    ]
  }
  const reports = createReports({
    storage: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v) },
    connections: {
      get: async (id: string) => (id === 'c1' ? { id: 'c1', site: 'https://acme.atlassian.net' } : undefined),
      canSend: async () => {
        await o.gate
        return o.canSend ?? true
      },
      request: async (_c: unknown, r: Req) => {
        sent.push(r)
        const f = fails.get(sent.length)
        if (f !== undefined) return { status: f, headers: {}, text: '' }
        if (r.path.endsWith('/transitions') && r.method === 'GET') return { status: 200, headers: {}, text: '', json: { transitions: [{ id: '31', name: 'Done', to: { name: 'Done' } }, { id: '21', name: 'In Review', to: { name: 'In Review' } }] } }
        return { status: r.method === 'POST' && r.path.endsWith('/comment') ? 201 : 204, headers: {}, text: '' }
      }
    },
    astera: {
      jobs: { list: async () => ({ items: state.jobs }) },
      runs: { list: async (f: { jobId: string }) => ({ items: state.runs.filter((r) => r.jobId === f.jobId) }) },
      tasks: { list: async (f: { runId: string }) => ((tasksCalls += 1), { items: state.tasks.filter((t) => t.runId === f.runId) }) }
    },
    pluginId: '@astera-app/jira-integration',
    onCount: (n: number) => void counts.push(n),
    post: () => {},
    now: () => Date.parse('2026-12-07T10:00:00Z')
  })
  return { reports, store, sent, counts, state, tasksCalls: () => tasksCalls, failAt: (n: number, status: number) => void fails.set(n, status) }
}

describe('report cards', () => {
  it('offers one card for a Run that completed, with its evidence, and a refresh does not add another', async () => {
    const r = rig()
    await r.reports.refresh()
    await r.reports.refresh()
    const cards = await r.reports.cardsFor(KEY)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'report:r1:completed',
      key: 'ENG-7',
      issueId: '10007',
      connectionId: 'c1',
      outcome: 'completed',
      state: 'open',
      evidence: {
        jobTitle: 'Login fails on Safari',
        ordinal: 2,
        outcome: 'completed',
        tasks: [
          { title: 'Compare in UTC', status: 'completed' },
          { title: 'Add a test', status: 'completed' }
        ],
        head: 'a1b2c3d4e5',
        prUrl: 'https://github.com/acme/web/pull/311'
      }
    })
    expect(r.counts.at(-1)).toBe(1)
  })

  it('names the Job by its objective\'s first line when its source keeps no title', async () => {
    const r = rig()
    r.state.jobs[0] = { ...r.state.jobs[0], objective: 'Fix the login\nmore', source: { ...r.state.jobs[0].source, title: undefined } }
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY))[0].evidence.jobTitle).toBe('Fix the login')
  })

  it('replaces an unsent failure card when a retried Task makes the same Run complete', async () => {
    const r = rig()
    r.state.runs[0].outcome = 'failed'
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY)).map((c: { id: string }) => c.id)).toEqual(['report:r1:failed'])
    r.state.runs[0].outcome = 'running'
    await r.reports.refresh()
    expect(await r.reports.cardsFor(KEY)).toEqual([])
    r.state.runs[0].outcome = 'completed'
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY)).map((c: { id: string }) => c.id)).toEqual(['report:r1:completed'])
  })

  it('never offers an ending again once it was sent, and keeps a sent failure apart from the later completion', async () => {
    const r = rig()
    r.state.runs[0].outcome = 'failed'
    await r.reports.refresh()
    await r.reports.send('report:r1:failed', { comment: 'It failed.' })
    await r.reports.refresh()
    expect(await r.reports.cardsFor(KEY)).toEqual([])
    r.state.runs[0].outcome = 'completed'
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY)).map((c: { id: string }) => c.id)).toEqual(['report:r1:completed'])
    r.state.runs[0].outcome = 'failed'
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY)).map((c: { id: string }) => c.id)).toEqual([])
  })

  it('never offers a dismissed ending again', async () => {
    const r = rig()
    await r.reports.refresh()
    await r.reports.dismiss('report:r1:completed')
    await r.reports.refresh()
    expect(await r.reports.cardsFor(KEY)).toEqual([])
    expect(r.sent).toEqual([])
  })

  it('sends the comment as ADF, and a transition only when one is chosen', async () => {
    const r = rig()
    await r.reports.refresh()
    expect(await r.reports.send('report:r1:completed', { comment: 'Fixed.\n\nPR https://x.y/1' })).toEqual({ ok: true })
    expect(r.sent).toEqual([
      {
        method: 'POST',
        path: '/issue/10007/comment',
        body: {
          body: {
            type: 'doc',
            version: 1,
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Fixed.' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'PR ' }, { type: 'text', text: 'https://x.y/1', marks: [{ type: 'link', attrs: { href: 'https://x.y/1' } }] }] }
            ]
          }
        }
      }
    ])
    const r2 = rig()
    await r2.reports.refresh()
    await r2.reports.send('report:r1:completed', { comment: 'Done.', transitionId: '31' })
    expect(r2.sent.map((q) => [q.method, q.path, q.body && (q.body as { transition?: unknown }).transition])).toEqual([
      ['POST', '/issue/10007/comment', undefined],
      ['POST', '/issue/10007/transitions', { id: '31' }]
    ])
  })

  it('sends nothing without send access, and says why', async () => {
    const r = rig({ canSend: false })
    await r.reports.refresh()
    expect(await r.reports.send('report:r1:completed', { comment: 'x' })).toEqual({ ok: false, problem: 'pReadOnly' })
    expect(r.sent).toEqual([])
  })

  it('keeps a card whose post failed, with the error', async () => {
    const r = rig()
    await r.reports.refresh()
    r.failAt(1, 500)
    expect(await r.reports.send('report:r1:completed', { comment: 'x' })).toMatchObject({ ok: false, problem: 'pFailed' })
    expect((await r.reports.cardsFor(KEY))[0]).toMatchObject({ state: 'failed', error: expect.stringContaining('500') })
  })

  it('a move that fails after the comment went keeps the card for the move, and the retry does not post the comment twice', async () => {
    const r = rig()
    await r.reports.refresh()
    r.failAt(2, 409)
    expect(await r.reports.send('report:r1:completed', { comment: 'once', transitionId: '31' })).toMatchObject({ ok: false, problem: 'pFailed' })
    expect((await r.reports.cardsFor(KEY))[0]).toMatchObject({ state: 'failed', commentSent: true })
    expect(await r.reports.send('report:r1:completed', { comment: 'once', transitionId: '31' })).toEqual({ ok: true })
    expect(r.sent.map((q) => q.path)).toEqual(['/issue/10007/comment', '/issue/10007/transitions', '/issue/10007/transitions'])
    expect(await r.reports.cardsFor(KEY)).toEqual([])
  })

  it('lists the transitions Jira allows for the card’s issue', async () => {
    const r = rig()
    await r.reports.refresh()
    expect(await r.reports.transitions('report:r1:completed')).toEqual([
      { id: '31', name: 'Done', to: 'Done' },
      { id: '21', name: 'In Review', to: 'In Review' }
    ])
  })

  it('a card left sending by a Host that stopped comes back as failed, so it can be sent or dismissed', async () => {
    const r = rig()
    await r.reports.refresh()
    const cards = r.store.get('reports:cards') as { state: string }[]
    cards[0].state = 'sending'
    // a new process (a Host restart) reads what the old one left
    const r2 = rig()
    for (const [k, v] of r.store) r2.store.set(k, v)
    await r2.reports.refresh()
    expect((await r2.reports.cardsFor(KEY))[0]).toMatchObject({ state: 'failed', error: 'interrupted' })
  })

  it('refuses an empty comment', async () => {
    const r = rig()
    await r.reports.refresh()
    expect(await r.reports.send('report:r1:completed', { comment: '   ' })).toEqual({ ok: false, problem: 'pEmpty' })
  })

  // Final review I1: the card was read outside the write queue and claimed later, so two Sends both posted
  it('posts once when Send is pressed twice at the same time', async () => {
    let open: () => void = () => {}
    const r = rig({ gate: new Promise<void>((x) => (open = x)) })
    await r.reports.refresh()
    const a = r.reports.send('report:r1:completed', { comment: 'once' })
    const b = r.reports.send('report:r1:completed', { comment: 'once' })
    open()
    const answers = await Promise.all([a, b])
    expect(answers).toContainEqual({ ok: true })
    expect(answers).toContainEqual({ ok: false, problem: 'pGone' })
    expect(r.sent.filter((q) => q.method === 'POST')).toHaveLength(1)
  })

  it('posts nothing for a card dismissed while its Send was on its way', async () => {
    let open: () => void = () => {}
    const r = rig({ gate: new Promise<void>((x) => (open = x)) })
    await r.reports.refresh()
    const sending = r.reports.send('report:r1:completed', { comment: 'late' })
    await r.reports.dismiss('report:r1:completed')
    open()
    expect(await sending).toEqual({ ok: false, problem: 'pGone' })
    expect(r.sent).toEqual([])
  })

  // Final review I6: every ended Run's Tasks were read on every refresh, sent and dismissed endings too
  it('reads the Tasks only of an ending that gets a new card', async () => {
    const r = rig()
    await r.reports.refresh()
    expect(r.tasksCalls()).toBe(1)
    await r.reports.refresh()
    await r.reports.dismiss('report:r1:completed')
    await r.reports.refresh()
    expect(r.tasksCalls()).toBe(1)
  })

  // Final review M2: storage that grows with history, and old endings offered again
  it('forgets a sent or dismissed ending once its Run is gone, so the list stays the size of the Runs there are', async () => {
    const r = rig()
    await r.reports.refresh()
    await r.reports.dismiss('report:r1:completed')
    expect(r.store.get('reports:done')).toEqual(['r1:completed'])
    r.state.runs = []
    await r.reports.refresh()
    expect(r.store.get('reports:done')).toEqual([])
  })

  it('keeps at most 100 cards, the newest', async () => {
    const r = rig()
    r.state.runs = Array.from({ length: 130 }, (_, i) => ({ id: `r${i}`, jobId: 'j1', ordinal: i + 1, outcome: 'completed' }))
    await r.reports.refresh()
    const cards = await r.reports.cardsFor(KEY)
    expect(cards).toHaveLength(100)
    expect(cards.at(-1).runId).toBe('r129')
    expect(r.counts.at(-1)).toBe(100)
  })

  it('offers no card for a Run made before the plugin first looked, as after a reinstall', async () => {
    const r = rig()
    r.state.runs = [
      { id: 'old', jobId: 'j1', ordinal: 1, outcome: 'completed', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'new', jobId: 'j1', ordinal: 2, outcome: 'completed', createdAt: '2026-12-07T10:00:01Z' }
    ]
    await r.reports.refresh()
    expect((await r.reports.cardsFor(KEY)).map((c: { runId: string }) => c.runId)).toEqual(['new'])
  })
})
