// Server language servers (design §5.1): the Host's open set is the local app's and one per paired computer, and a
// computer that stops asking lets its files go after 90 s
import { describe, expect, it, vi } from 'vitest'
import type { LspOpenFile } from '../../core/lsp/model'
import { LSP_CONTROLLER_LAPSE_MS, createLspOpenSets } from './openSets'

function rig(platform = 'linux') {
  const syncs: Array<{ open: LspOpenFile[]; interpreters: Record<string, string | null> }> = []
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const interpreterFor = vi.fn(async (root: string) => `${root}/../usr/bin/python3`)
  const sets = createLspOpenSets({
    sync: (open, interpreters) => syncs.push({ open, interpreters }),
    interpreterFor,
    platform,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false }
      timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    }
  })
  const last = () => syncs.at(-1) as { open: LspOpenFile[]; interpreters: Record<string, string | null> }
  const paths = () => last().open.map((f) => f.path).sort()
  const live = () => timers.filter((t) => !t.cancelled)
  return { sets, syncs, last, paths, timers, live, interpreterFor }
}

const f = (path: string, root = '/p'): LspOpenFile => ({ path, root })

describe('createLspOpenSets', () => {
  it("syncs the union of the app's files and each controller's", async () => {
    const r = rig()
    r.sets.app([f('/p/a.ts')], {})
    await r.sets.controller('c1', [f('/p/b.ts')])
    await r.sets.controller('c2', [f('/p/c.ts'), f('/p/a.ts')])
    expect(r.paths()).toEqual(['/p/a.ts', '/p/b.ts', '/p/c.ts'])
  })

  it('folds case where the platform does', async () => {
    const r = rig('win32')
    r.sets.app([f('C:\\p\\A.ts', 'C:\\p')], {})
    await r.sets.controller('c1', [f('c:\\p\\a.ts', 'C:\\p')])
    expect(r.last().open).toHaveLength(1)
  })

  it('one desktop closing its tabs keeps the other’s files open', async () => {
    const r = rig()
    await r.sets.controller('c1', [f('/p/b.ts')])
    await r.sets.controller('c2', [f('/p/c.ts')])
    await r.sets.controller('c1', [])
    expect(r.paths()).toEqual(['/p/c.ts'])
    expect(r.sets.rootsOf('c1')).toEqual([])
    expect(r.sets.rootsOf('c2')).toEqual(['/p'])
  })

  it('names the roots any paired computer has open, not the app’s', async () => {
    const r = rig()
    r.sets.app([f('/a/x.ts', '/a')], {})
    await r.sets.controller('c1', [f('/p/b.ts')])
    await r.sets.controller('c2', [f('/q/c.ts', '/q'), f('/p/d.ts')])
    expect(r.sets.controllerRoots().sort()).toEqual(['/p', '/q'])
  })

  it("a controller's set lapses 90 s after its last call", async () => {
    const r = rig()
    await r.sets.controller('c1', [f('/p/b.ts')])
    expect(r.live().map((t) => t.ms)).toEqual([LSP_CONTROLLER_LAPSE_MS])
    expect(LSP_CONTROLLER_LAPSE_MS).toBe(90_000)
    // A problems call keeps it: the old timer is cancelled and a new one set
    r.sets.touch('c1')
    expect(r.timers).toHaveLength(2)
    expect(r.timers[0].cancelled).toBe(true)
    r.live()[0].fn()
    expect(r.paths()).toEqual([])
    expect(r.sets.rootsOf('c1')).toEqual([])
    // Touching a set that lapsed brings nothing back
    r.sets.touch('c1')
    expect(r.paths()).toEqual([])
  })

  it('asks the server’s interpreter for each controller root with a Python file open, the app’s winning where both name one', async () => {
    const r = rig()
    await r.sets.controller('c1', [f('/p/x.py'), f('/q/y.ts', '/q')])
    expect(r.last().interpreters).toEqual({ '/p': '/p/../usr/bin/python3' })
    expect(r.interpreterFor).toHaveBeenCalledTimes(1)
    r.sets.app([f('/p/z.py')], { '/p': '/home/u/.venv/bin/python' })
    expect(r.last().interpreters).toEqual({ '/p': '/home/u/.venv/bin/python' })
  })

  it('asks each computer’s Python roots for their interpreter again when the settings change (real check: a venv allowed kept /usr/bin/python3)', async () => {
    const r = rig()
    await r.sets.controller('c1', [f('/p/job.py'), f('/q/a.ts', '/q')])
    expect(r.last().interpreters).toEqual({ '/p': '/p/../usr/bin/python3' })
    r.interpreterFor.mockImplementation(async (root: string) => `${root}/.venv/bin/python`)
    const before = r.syncs.length
    await r.sets.reinterpret()
    expect(r.syncs.length).toBe(before + 1)
    expect(r.last().interpreters).toEqual({ '/p': '/p/.venv/bin/python' })
    expect(r.paths()).toEqual(['/p/job.py', '/q/a.ts'])
  })

  it("appGone drops the app's set only", async () => {
    const r = rig()
    r.sets.app([f('/p/a.ts')], {})
    await r.sets.controller('c1', [f('/p/b.ts')])
    r.sets.appGone()
    expect(r.paths()).toEqual(['/p/b.ts'])
    expect(r.sets.all().map((x) => x.path)).toEqual(['/p/b.ts'])
  })

  it('dispose cancels every lapse', async () => {
    const r = rig()
    await r.sets.controller('c1', [f('/p/b.ts')])
    r.sets.dispose()
    expect(r.live()).toEqual([])
  })
})
