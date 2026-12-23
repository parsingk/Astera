// Server language servers (design §5.4, §5.5): the server files open in the editor go to each server's language servers,
// one waiting request per server reads their problems back, and the answer becomes rows of the Problems list
import { describe, expect, it } from 'vitest'
import { createServerLspLoop, serverFixStep, serverLspFiles, serverProblemRows, type ServerLspAnswer, type ServerLspFile } from './serverLsp'
import type { ServerFileTab } from './serverFile'
import { relativeTo } from '../../../core/context/contextRef'

const tab = (runtimeId: string, projectId: string, rel: string, outside = false): ServerFileTab => ({
  id: `${runtimeId}:${projectId}:${rel}:${Math.random()}`,
  runtimeId,
  runtimeName: runtimeId,
  projectId,
  projectName: projectId,
  projectPath: `/srv/${projectId}`,
  rel,
  serverPath: `/srv/${projectId}/${rel}`,
  title: rel,
  outside
})

describe('serverLspFiles', () => {
  it('takes only the TS/JS/Python server tabs, once each, per Runtime', () => {
    const m = serverLspFiles([
      tab('rt1', 'p1', 'src/a.ts'),
      tab('rt1', 'p1', 'src/a.ts'),
      tab('rt1', 'p1', 'README.md'),
      tab('rt1', 'p1', 'x.py'),
      tab('rt2', 'p2', 'b.JS'),
      tab('rt1', 'p1', '../etc/x.ts', true)
    ])
    expect(Object.fromEntries(m)).toEqual({
      rt1: [
        { project: 'p1', path: 'src/a.ts' },
        { project: 'p1', path: 'x.py' }
      ],
      rt2: [{ project: 'p2', path: 'b.JS' }]
    })
  })
})

const answer = (cursor: number): ServerLspAnswer => ({ cursor, files: [], servers: [] })

/** A loop driven by fakes: sleeps return at once and move the clock; after `rounds` sleeps the loop stops. */
function drive(o: { files: (round: number) => ServerLspFile[]; problems?: (n: number) => ServerLspAnswer | null; open?: () => boolean; linkUp?: (round: number) => boolean; paused?: (round: number) => boolean; rounds?: number }) {
  const opens: ServerLspFile[][] = []
  const asks: Array<number | undefined> = []
  const answers: Array<ServerLspAnswer | null> = []
  const sleeps: number[] = []
  let clock = 0
  let round = 0
  const loop = createServerLspLoop({
    open: async (files) => {
      opens.push(files)
      return o.open?.() ?? true
    },
    problems: async (cursor) => {
      asks.push(cursor)
      round += 1
      return o.problems ? o.problems(asks.length) : answer(asks.length)
    },
    files: () => o.files(round),
    linkUp: () => o.linkUp?.(sleeps.length) ?? true,
    paused: () => o.paused?.(sleeps.length) ?? false,
    onAnswer: (a) => answers.push(a),
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
      if (sleeps.length >= (o.rounds ?? 12)) loop.stop()
    },
    now: () => clock
  })
  return { loop, opens, asks, answers, sleeps, settle: () => new Promise((r) => setTimeout(r, 30)) }
}

const A = [{ project: 'p1', path: 'a.ts' }]
const B = [{ project: 'p1', path: 'a.ts' }, { project: 'p1', path: 'b.py' }]

describe('createServerLspLoop', () => {
  it('sends the open set first and again only when it changed', async () => {
    const d = drive({ files: (round) => (round < 3 ? A : B), rounds: 10 })
    await d.settle()
    expect(d.opens).toEqual([A, B])
    // A new set starts the cursor over, so its projects' problems come at once
    expect(d.asks.slice(0, 5)).toEqual([undefined, 1, 2, undefined, 4])
    expect(d.answers.slice(0, 2)).toEqual([answer(1), answer(2)])
    // Rounds at least 1.5 s apart
    expect(d.sleeps.every((ms) => ms <= 1_500)).toBe(true)
  })

  it('sends an empty set once and stops asking', async () => {
    const d = drive({ files: () => [], rounds: 8 })
    await d.settle()
    expect(d.opens).toEqual([[]])
    expect(d.asks).toEqual([])
    expect(d.answers).toEqual([null])
  })

  it('waits 10 s after a failure and sends the set again', async () => {
    const d = drive({ files: () => A, problems: (n) => (n === 1 ? null : answer(n)), rounds: 6 })
    await d.settle()
    expect(d.sleeps).toContain(10_000)
    expect(d.opens).toEqual([A, A])
    // After the failure the next ask starts again with no cursor
    expect(d.asks.slice(0, 2)).toEqual([undefined, undefined])
  })

  it('waits 10 s when the open set cannot be sent, then tries again', async () => {
    let n = 0
    const d = drive({ files: () => A, open: () => (n += 1) > 1, rounds: 4 })
    await d.settle()
    expect(d.sleeps[0]).toBe(10_000)
    expect(d.opens.length).toBeGreaterThanOrEqual(2)
    expect(d.asks[0]).toBeUndefined()
  })

  it('sends nothing while paused or the link is down, and the set again when it comes back', async () => {
    const d = drive({ files: () => A, paused: (s) => s < 3, linkUp: (s) => s < 1 || s > 2, rounds: 6 })
    await d.settle()
    expect(d.sleeps.slice(0, 3)).toEqual([1_500, 1_500, 1_500])
    expect(d.opens[0]).toEqual(A)
    expect(d.asks.length).toBeGreaterThan(0)
    const e = drive({ files: () => A, paused: () => true, rounds: 5 })
    await e.settle()
    expect([e.opens, e.asks]).toEqual([[], []])
  })

  it('sends a changed set at once, without waiting for the round', async () => {
    let files = A
    const opens: ServerLspFile[][] = []
    let release: () => void = () => {}
    const loop = createServerLspLoop({
      open: async (f) => {
        opens.push(f)
        return true
      },
      problems: () => new Promise((r) => (release = () => r(answer(9)))),
      files: () => files,
      linkUp: () => true,
      paused: () => false,
      onAnswer: () => {},
      sleep: async () => {},
      now: () => 0
    })
    await new Promise((r) => setTimeout(r, 10))
    files = B
    loop.changed()
    await new Promise((r) => setTimeout(r, 10))
    expect(opens).toEqual([A, B])
    loop.stop()
    release()
  })

  it('does not take the cursor back from an answer to a request made before a new set (final review M8)', async () => {
    let files = A
    const asks: Array<number | undefined> = []
    const pending: Array<(a: ServerLspAnswer) => void> = []
    let clock = 0
    const loop = createServerLspLoop({
      open: async () => true,
      problems: (cursor) => {
        asks.push(cursor)
        return new Promise((r) => pending.push(r))
      },
      files: () => files,
      linkUp: () => true,
      paused: () => false,
      onAnswer: () => {},
      sleep: async (ms) => void (clock += ms),
      now: () => clock
    })
    const tick = () => new Promise((r) => setTimeout(r, 10))
    await tick()
    pending[0](answer(1))
    await tick()
    expect(asks).toEqual([undefined, 1])
    // A tab opened in another project while the second request waits; then that request answers
    files = B
    loop.changed()
    await tick()
    pending[1](answer(2))
    await tick()
    expect(asks).toEqual([undefined, 1, undefined])
    loop.stop()
    pending[2](answer(3))
  })

  it('reads again at once on refresh, while a waiting request is still open (final review M7)', async () => {
    const opens: ServerLspFile[][] = []
    const asks: Array<number | undefined> = []
    const answers: Array<ServerLspAnswer | null> = []
    let release: () => void = () => {}
    let up = true
    const loop = createServerLspLoop({
      open: async (f) => {
        opens.push(f)
        return true
      },
      problems: (cursor) => {
        asks.push(cursor)
        if (asks.length === 1) return new Promise((r) => (release = () => r(answer(1))))
        return Promise.resolve(answer(asks.length))
      },
      files: () => A,
      linkUp: () => up,
      paused: () => false,
      onAnswer: (a) => answers.push(a),
      sleep: async () => {},
      now: () => 0
    })
    await new Promise((r) => setTimeout(r, 10))
    loop.refresh()
    await new Promise((r) => setTimeout(r, 10))
    // The set goes again (the server may have let it lapse) and the rows come without waiting
    expect(opens).toEqual([A, A])
    expect(asks).toEqual([undefined, undefined])
    expect(answers).toEqual([answer(2)])
    // Not while the link is down
    up = false
    loop.refresh()
    await new Promise((r) => setTimeout(r, 10))
    expect(opens).toHaveLength(2)
    loop.stop()
    release()
  })
})

describe('serverProblemRows', () => {
  const project = { id: 'p1', path: '/home/u/repo' }
  const problem = { line: 2, column: 3, endLine: 2, endColumn: 5, severity: 'error' as const, message: 'x is not defined', code: '2304' }
  const a: ServerLspAnswer = {
    cursor: 4,
    files: [
      { project: 'p1', path: 'src/a.ts', server: 'typescript', producedAt: 'T', problems: [problem], stale: 'changed' },
      { project: 'p1', path: 'big.py', server: 'python', producedAt: 'T', problems: [], skipped: 'too-large' },
      { project: 'p2', path: 'other.ts', server: 'typescript', producedAt: 'T', problems: [problem] }
    ],
    servers: [
      { project: 'p1', server: 'python', root: '/home/u/repo', status: 'stopped', why: 'not-installed', reason: 'pyright is not installed' },
      { project: 'p1', server: 'typescript', root: '/home/u/repo', status: 'running', notes: ['watch-unavailable'] }
    ]
  }

  it('rows show the path relative to the project', () => {
    const rows = serverProblemRows(a, project)
    const row = rows.find((r) => r.line === 2)!
    expect(row.path).toBe('/home/u/repo/src/a.ts')
    expect(relativeTo(project.path, row.path!)).toBe('src/a.ts')
    expect(row).toMatchObject({ root: '/home/u/repo', column: 3, endColumn: 5, code: '2304', severity: 'error', source: { kind: 'lsp', id: 'typescript' } })
    expect(rows.every((r) => r.id.startsWith('lsp:server:'))).toBe(true)
    expect(rows.some((r) => r.path?.endsWith('other.ts'))).toBe(false)
  })

  it('marks stale rows as the Host said', () => {
    expect(serverProblemRows(a, project).find((r) => r.line === 2)?.stale).toBe('changed')
  })

  it('a not-checked server, a file too large and a watch-unavailable note become info rows', () => {
    const rows = serverProblemRows(a, project)
    expect(rows.filter((r) => r.unchecked !== undefined).map((r) => [r.unchecked, r.severity, r.source.id])).toEqual([
      ['not-installed', 'info', 'python'],
      ['watch-unavailable', 'info', 'typescript'],
      ['too-large', 'info', 'python']
    ])
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
  })
})

// Real check (12-23): 고치기 pointed the Jobs view at the server, and the view's own reset of its project when the Runtime
// changes closed the form a moment after it opened
describe('serverFixStep', () => {
  const fix = { runtimeId: 'rt1', projectId: 'p1' }
  const v = (o: Partial<Parameters<typeof serverFixStep>[1]>): Parameters<typeof serverFixStep>[1] => ({
    runtime: 'rt1',
    project: null,
    projectFor: null,
    projects: null,
    reached: true,
    ...o
  })
  it('waits for the server’s projects before it picks one, and opens the form only on that server and project', () => {
    // Chosen, but the view resets its project for a new Runtime: nothing is opened on a project about to go
    expect(serverFixStep(fix, v({ project: 'p1' }))).toBe('wait')
    expect(serverFixStep(fix, v({}))).toBe('wait')
    expect(serverFixStep(fix, v({ project: 'p0', projectFor: 'rt1', projects: ['p0', 'p1', 'unregistered'] }))).toBe('pick')
    expect(serverFixStep(fix, v({ project: 'p1', projectFor: 'rt1', projects: ['p0', 'p1', 'unregistered'] }))).toBe('open')
    // The projects of the server before do not count for this one
    expect(serverFixStep(fix, v({ project: 'p1', projectFor: 'rt0', projects: ['p1'] }))).toBe('wait')
  })

  it('lets a draft go when the Jobs view moves to another Runtime, the server has no such project, or it did not answer (final review M4)', () => {
    // The person pointed the Jobs view elsewhere before the projects came: the draft does not open later
    expect(serverFixStep(fix, v({ runtime: 'local' }))).toBe('drop')
    expect(serverFixStep(fix, v({ runtime: 'rt2', projectFor: 'rt2', projects: ['p1'] }))).toBe('drop')
    expect(serverFixStep(fix, v({ project: 'p0', projectFor: 'rt1', projects: ['p0', 'unregistered'] }))).toBe('drop')
    // The view's stand-in list for a server that did not answer: no form for a Job it could not make
    expect(serverFixStep(fix, v({ project: 'unregistered', projectFor: 'rt1', projects: ['unregistered'], reached: false }))).toBe('unreachable')
  })
})
