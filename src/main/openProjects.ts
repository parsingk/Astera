// The projects a person opens in the window, registered as they are opened: what `projects list`, a paired phone and a
// controller are offered. Out of ipc.ts so its rules can be tested (ipc.ts imports electron).
//
// A project is registered by being opened, not by a screen of its own: nobody is asked to do again what they did already.
// It was the Jobs view's read that did it, so a project whose sessions alone were used was never registered, and no phone
// could be given it.
import { ensureProject } from '../core/orchestration/projects'
import type { OrchState } from '../core/orchestration/state'
import { OrchStateConflict } from './orchestration/mirrorStore'

/** How often one is tried while the Host saves something else each time. */
const TRIES = 3

export interface OpenProjectsDeps {
  /** Throws where the window may not name this folder. */
  allowed(projectPath: string): Promise<unknown>
  /** A worktree's repository, and any other folder as it is. */
  repoOf(projectPath: string): string
  /** Null until orchestration has started. */
  state(): OrchState | null
  save(state: OrchState): Promise<unknown>
  now(): string
  log(line: string): void
}

export interface OpenProjects {
  opened(projectPath: string): Promise<void>
  /** Orchestration has started: registers what was opened before it. Never rejects. */
  started(): Promise<void>
}

export function createOpenProjects(d: OpenProjectsDeps): OpenProjects {
  const waiting = new Set<string>()
  const register = async (projectPath: string, tries = TRIES): Promise<void> => {
    const before = d.state()
    if (before === null) return void waiting.add(projectPath)
    // The same state for a project already there, so each is saved once
    const { state } = ensureProject(before, { path: d.repoOf(projectPath), now: d.now() })
    if (state === before) return
    try {
      await d.save(state)
    } catch (err) {
      // `state()` is what the Host holds by now, and nobody decided this from the older one
      if (!(err instanceof OrchStateConflict) || tries <= 1) throw err
      await register(projectPath, tries - 1)
    }
  }
  return {
    opened: async (projectPath) => {
      await d.allowed(projectPath)
      await register(projectPath)
    },
    started: async () => {
      const before = [...waiting]
      waiting.clear()
      for (const p of before) await register(p).catch((err: unknown) => d.log(`project ${p} not registered: ${String(err)}`))
    }
  }
}
