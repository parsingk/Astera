// Server language servers (design §5.2): the problems a paired computer reads with a waiting call, marked stale against
// the file on the server
import { describe, expect, it } from 'vitest'
import type { LspFileDiagnostics, LspServerStatus } from '../../core/lsp/model'
import { createLspProblemStore } from './problemStore'

const problem = { line: 1, column: 1, endLine: 1, endColumn: 2, severity: 'error' as const, message: 'x' }
const at = '2026-12-23T00:00:10.000Z'
const file = (path: string, root = '/p', problems = [problem]): LspFileDiagnostics => ({ root, path, server: 'typescript', producedAt: at, problems })
const running = (root: string): LspServerStatus => ({ server: 'typescript', root, status: 'running' })

function rig(stats: Record<string, { mtimeMs: number } | null> = {}) {
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const store = createLspProblemStore({
    stat: async (p) => (p in stats ? stats[p] : { mtimeMs: Date.parse(at) - 1000 }),
    platform: 'linux',
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false }
      timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    }
  })
  return { store, timers }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('createLspProblemStore', () => {
  it('answers at once for an unknown cursor with every file under the roots', async () => {
    const r = rig()
    r.store.files([file('/p/a.ts'), file('/q/b.ts', '/q')])
    r.store.servers([running('/p'), running('/q')])
    const a = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    expect(a.files.map((f) => f.path)).toEqual(['/p/a.ts'])
    expect(a.servers.map((s) => s.root)).toEqual(['/p'])
    expect(a.cursor).toBeGreaterThan(0)
    // A cursor from before a restart (past the store's own) is unknown too
    const b = await r.store.wait({ cursor: a.cursor + 100, roots: ['/p'], wait: 25_000 })
    expect(b.files).toHaveLength(1)
  })

  it('waits for a change under the roots and answers with it', async () => {
    const r = rig()
    r.store.files([file('/p/a.ts')])
    const first = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    let answered: Awaited<ReturnType<typeof r.store.wait>> | null = null
    void r.store.wait({ cursor: first.cursor, roots: ['/p'], wait: 25_000 }).then((a) => (answered = a))
    r.store.files([file('/q/b.ts', '/q')])
    await settle()
    expect(answered).toBeNull()
    r.store.files([file('/p/c.ts')])
    await settle()
    expect(answered).not.toBeNull()
    expect(answered!.cursor).toBeGreaterThan(first.cursor)
    expect(answered!.files.map((f) => f.path).sort()).toEqual(['/p/a.ts', '/p/c.ts'])
  })

  it('answers after the wait with nothing new', async () => {
    const r = rig()
    r.store.files([file('/p/a.ts')])
    const first = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    const later = r.store.wait({ cursor: first.cursor, roots: ['/p'], wait: 25_000 })
    expect(r.timers.at(-1)?.ms).toBe(25_000)
    r.timers.at(-1)!.fn()
    const a = await later
    expect(a.cursor).toBe(first.cursor)
    expect(a.files).toHaveLength(1)
  })

  it('ends early on its signal', async () => {
    const r = rig()
    r.store.files([file('/p/a.ts')])
    const first = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    const ac = new AbortController()
    const later = r.store.wait({ cursor: first.cursor, roots: ['/p'], wait: 25_000, signal: ac.signal })
    ac.abort()
    expect((await later).cursor).toBe(first.cursor)
    expect(r.timers.at(-1)?.cancelled).toBe(true)
  })

  it('marks a file missing when it is gone and changed when it is newer than its problems', async () => {
    const r = rig({ '/p/gone.ts': null, '/p/new.ts': { mtimeMs: Date.parse(at) + 5000 } })
    r.store.files([file('/p/gone.ts'), file('/p/new.ts'), file('/p/same.ts')])
    const a = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    const by = Object.fromEntries(a.files.map((f) => [f.path, f.stale]))
    expect(by).toEqual({ '/p/gone.ts': 'missing', '/p/new.ts': 'changed', '/p/same.ts': undefined })
  })

  it('keeps the latest report per file and forgets a file reported with no problems and no skip', async () => {
    const r = rig()
    r.store.files([file('/p/a.ts')])
    r.store.files([{ ...file('/p/a.ts'), problems: [problem, problem] }])
    expect((await r.store.wait({ roots: ['/p'], wait: 0 })).files[0].problems).toHaveLength(2)
    r.store.files([file('/p/a.ts', '/p', [])])
    expect((await r.store.wait({ roots: ['/p'], wait: 0 })).files).toEqual([])
    r.store.files([{ ...file('/p/big.ts', '/p', []), skipped: 'too-large' }])
    expect((await r.store.wait({ roots: ['/p'], wait: 0 })).files.map((f) => f.path)).toEqual(['/p/big.ts'])
  })

  it('a server state change under the roots answers a waiting read', async () => {
    const r = rig()
    r.store.servers([running('/p')])
    const first = await r.store.wait({ roots: ['/p'], wait: 25_000 })
    let answered = false
    void r.store.wait({ cursor: first.cursor, roots: ['/p'], wait: 25_000 }).then(() => (answered = true))
    r.store.servers([{ ...running('/p'), status: 'failed', why: 'crashed' }])
    await settle()
    expect(answered).toBe(true)
  })
})
