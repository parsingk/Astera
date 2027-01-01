import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { emptyState, type OrchState } from '../core/orchestration/state'
import { createOpenProjects } from './openProjects'
import { OrchStateConflict } from './orchestration/mirrorStore'

const abs = (...parts: string[]): string => path.resolve(path.sep, ...parts)
const ASTERA = abs('work', 'astera')
const STOCK = abs('work', 'stock')

/** `up`: orchestration has started. */
function setup({ up = true } = {}) {
  const it = { state: up ? emptyState() : (null as OrchState | null), saves: 0, refuse: new Set<string>(), fail: false, moved: [] as OrchState[] }
  const projects = createOpenProjects({
    allowed: async (p) => {
      if (it.refuse.has(p)) throw new Error('not allowed')
    },
    repoOf: (p) => (p === abs('worktrees', 'astera', 'task') ? ASTERA : p),
    state: () => it.state,
    save: async (s) => {
      if (it.fail) throw new Error('disk full')
      const moved = it.moved.shift()
      if (moved) {
        // As the mirror does: it is put onto the state the Host holds
        it.state = moved
        throw new OrchStateConflict(2, 1)
      }
      it.saves++
      it.state = s
    },
    now: () => 'T0',
    log: () => {}
  })
  return { it, projects, names: () => it.state?.projects.map((p) => p.name) }
}

describe('a project that is opened', () => {
  it('is registered, with no Job in it and once however often it is opened', async () => {
    const { it, projects, names } = setup()
    await projects.opened(ASTERA)
    await projects.opened(ASTERA)
    await projects.opened(STOCK)
    expect(names()).toEqual(['astera', 'stock'])
    expect(it.saves).toBe(2)
  })

  it('is registered once where two calls tell of it together', async () => {
    const { projects, names } = setup()
    await Promise.all([projects.opened(ASTERA), projects.opened(ASTERA)])
    expect(names()).toEqual(['astera'])
  })

  it('is registered on top of what the Host saved meanwhile', async () => {
    const { it, projects, names } = setup()
    it.moved = [{ ...emptyState(), projects: [{ id: 'proj_1', path: STOCK, name: 'stock', addedAt: 'T0' }] }]
    await projects.opened(ASTERA)
    expect(names()).toEqual(['stock', 'astera'])
  })

  it('is given up after a few tries where the Host never stands still', async () => {
    const { it, projects } = setup()
    it.moved = Array.from({ length: 9 }, () => emptyState())
    await expect(projects.opened(ASTERA)).rejects.toThrow(OrchStateConflict)
  })

  it('is its repository where a worktree is opened', async () => {
    const { projects, names } = setup()
    await projects.opened(abs('worktrees', 'astera', 'task'))
    expect(names()).toEqual(['astera'])
  })

  it('is not registered where the window may not name the folder', async () => {
    const { it, projects, names } = setup()
    it.refuse.add(ASTERA)
    await expect(projects.opened(ASTERA)).rejects.toThrow('not allowed')
    expect(names()).toEqual([])
  })

  it('is registered once orchestration starts, where it was opened before', async () => {
    const { it, projects, names } = setup({ up: false })
    await projects.opened(ASTERA)
    await projects.opened(STOCK)
    await projects.opened(ASTERA)
    it.state = emptyState()
    await projects.started()
    expect(names()).toEqual(['astera', 'stock'])
    await projects.started()
    expect(it.saves).toBe(2)
  })

  it('does not stop the start of orchestration where it cannot be saved', async () => {
    const { it, projects } = setup({ up: false })
    await projects.opened(ASTERA)
    it.state = emptyState()
    it.fail = true
    await expect(projects.started()).resolves.toBeUndefined()
  })
})

// registerIpc and App cannot run without Electron, so the wiring is guarded by its text
describe('opening a project in the window', () => {
  const read = (f: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', f), 'utf8')
  it('is told to main whether or not the Jobs view is open', () => {
    expect(read('renderer/src/App.tsx')).toMatch(/useEffect\(\(\) => \{\n\s+if \(currentProject\) void window\.api\.orch\.opened\(currentProject\)\.catch\(\(\) => \{\}\)\n\s+\}, \[currentProject\]\)/)
    expect(read('preload/index.ts')).toContain("opened: invoke('orch.opened')")
    const ipc = read('main/ipc.ts')
    expect(ipc).toContain("ipcMain.handle('orch.opened', (_e, projectPath: string) => openProjects.opened(projectPath))")
    expect(ipc).toMatch(/orch = \{ deps, cliPath, skillsPath, profileDir \}\n(\s+\/\/[^\n]*\n)*\s+await openProjects\.started\(\)/)
  })
})
