// The Host's open files for its language servers (server language servers design §5.1): the local app's set, sent whole
// with `lsp-sync` as before, and one set per paired computer, sent whole with `lsp-open`. The manager is given their
// union, so one computer closing its tabs never closes another's. A computer's set lapses 90 s after its last `lsp-open`
// or `lsp-problems` (its waiting read renews it every 25 s at most), so a computer that went away stops costing the
// server; its servers then stop after their own idle wait. pyright's interpreter for a computer's root is the server's own
// (the lookup the caller gives), asked for each root with a Python file open; the app's interpreters win where both name
// a root, since the app is this machine's person.
import { foldPathCase } from '../../core/files/paths'
import { languageOf } from '../../core/lsp/languages'
import type { LspOpenFile } from '../../core/lsp/model'

export const LSP_CONTROLLER_LAPSE_MS = 90_000

export interface LspOpenSets {
  app(open: readonly LspOpenFile[], interpreters: Readonly<Record<string, string | null>>): void
  appGone(): void
  /** A controller's whole set (absolute paths, root = its project's folder). */
  controller(id: string, open: readonly LspOpenFile[]): Promise<void>
  /** An `lsp-problems` call: the set lives on. */
  touch(id: string): void
  /** The roots of a controller's open files. */
  rootsOf(id: string): string[]
  /** Every open file now, the union. */
  all(): LspOpenFile[]
  /** The roots any paired computer has a file open in (the ones the Host watches itself). */
  controllerRoots(): string[]
  /** The Host's settings changed (a venv allowed, an interpreter set): each computer's Python roots are asked for their
   *  interpreter again and the union is synced, so the refresh that follows restarts pyright with the new one. */
  reinterpret(): Promise<void>
  dispose(): void
}

type Timer = { cancel(): void }

export function createLspOpenSets(d: {
  sync(open: LspOpenFile[], interpreters: Record<string, string | null>): void
  /** The server's own interpreter for a controller's root (Task 1's lookup with the Host's settings). */
  interpreterFor(root: string): Promise<string | null>
  platform: string
  lapseMs?: number
  setTimer?: (fn: () => void, ms: number) => Timer
}): LspOpenSets {
  const lapseMs = d.lapseMs ?? LSP_CONTROLLER_LAPSE_MS
  const setTimer =
    d.setTimer ??
    ((fn: () => void, ms: number): Timer => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { cancel: () => clearTimeout(t) }
    })
  let appOpen: LspOpenFile[] = []
  let appInterpreters: Record<string, string | null> = {}
  const controllers = new Map<string, { open: LspOpenFile[]; interpreters: Record<string, string | null>; lapse: Timer }>()

  const union = (): LspOpenFile[] => {
    const seen = new Set<string>()
    const out: LspOpenFile[] = []
    for (const f of [...appOpen, ...[...controllers.values()].flatMap((c) => c.open)]) {
      const k = foldPathCase(f.path, d.platform)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(f)
    }
    return out
  }
  const push = (): void => {
    const interpreters: Record<string, string | null> = {}
    for (const c of controllers.values()) Object.assign(interpreters, c.interpreters)
    Object.assign(interpreters, appInterpreters)
    d.sync(union(), interpreters)
  }
  const interpretersOf = async (files: readonly LspOpenFile[]): Promise<Record<string, string | null>> => {
    const interpreters: Record<string, string | null> = {}
    for (const root of new Set(files.filter((f) => languageOf(f.path) === 'python').map((f) => f.root))) interpreters[root] = await d.interpreterFor(root)
    return interpreters
  }
  const arm = (id: string): Timer =>
    setTimer(() => {
      if (!controllers.has(id)) return
      controllers.delete(id)
      push()
    }, lapseMs)

  return {
    app(open, interpreters) {
      appOpen = [...open]
      appInterpreters = { ...interpreters }
      push()
    },
    appGone() {
      appOpen = []
      appInterpreters = {}
      push()
    },
    async controller(id, open) {
      const files = [...open]
      const interpreters = await interpretersOf(files)
      controllers.get(id)?.lapse.cancel()
      if (files.length === 0) controllers.delete(id)
      else controllers.set(id, { open: files, interpreters, lapse: arm(id) })
      push()
    },
    touch(id) {
      const c = controllers.get(id)
      if (!c) return
      c.lapse.cancel()
      c.lapse = arm(id)
    },
    rootsOf(id) {
      return [...new Set((controllers.get(id)?.open ?? []).map((f) => f.root))]
    },
    all: union,
    controllerRoots() {
      return [...new Set([...controllers.values()].flatMap((c) => c.open.map((f) => f.root)))]
    },
    async reinterpret() {
      for (const c of [...controllers.values()]) c.interpreters = await interpretersOf(c.open)
      push()
    },
    dispose() {
      for (const c of controllers.values()) c.lapse.cancel()
      controllers.clear()
    }
  }
}
