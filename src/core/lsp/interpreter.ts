// pyright's interpreter for a root (Phase 3 Part 3, the person's decision), shared by main for this PC and by a server
// Host for its own projects (server language servers design §5.3): nothing inside a project runs to find one, and a
// server finds its own Python on PATH by looking at the folders, never by running anything.
import path from 'node:path'
import { isUnder } from '../context/contextRef'
import type { LanguageServerSettings } from './model'
import { venvInterpreterPaths, type PythonInterpreter } from '../run/python'

const batch = (p: string): boolean => /\.(?:bat|cmd)$/i.test(p)

/** The virtual environment's interpreter inside a project, found by looking whether its file is there (fs.access), never
 *  by running it: the person has not allowed it yet (final review C1). */
export async function venvInterpreterFor(root: string, exists: (p: string) => Promise<boolean>, platform: string): Promise<string | null> {
  for (const candidate of venvInterpreterPaths(root, platform)) if (!batch(candidate) && (await exists(candidate))) return candidate
  return null
}

/** pyright's interpreter for a root (design §5 Part 3, the person's decision): the project's own virtual environment once
 *  the person allowed it for that project, else the interpreter the person picked, else the first one found outside the
 *  project, else none; none at all while Python is off. A batch file is never one (pyright would run it through a
 *  shell). Nothing inside the project runs to find it (final review C1): an allowed venv is only checked to exist, and the
 *  search outside skips every candidate inside the project. */
export function createInterpreterLookup(d: {
  exists(p: string): Promise<boolean>
  listOutside(root: string): Promise<PythonInterpreter[]>
  platform: string
}): (root: string, settings: LanguageServerSettings) => Promise<string | null> {
  return async (root, settings) => {
    if (!settings.python.enabled) return null
    if (settings.python.venvProjects.some((p) => isUnder(p, root) && isUnder(root, p))) {
      const venv = await venvInterpreterFor(root, d.exists, d.platform)
      if (venv !== null) return venv
    }
    if (settings.python.interpreter !== undefined && !batch(settings.python.interpreter)) return settings.python.interpreter
    return (await d.listOutside(root)).find((i) => !batch(i.path) && !isUnder(root, i.path))?.path ?? null
  }
}

/** The interpreters on PATH (server language servers design §5.3): `python3` in every PATH folder before `python`
 *  (`python.exe` on Windows), absolute folders only, found by looking whether the file is there. Their version is not
 *  known, since nothing runs: `version` is empty. */
export async function pathInterpreters(d: { env: NodeJS.ProcessEnv; exists(p: string): Promise<boolean>; platform: string }): Promise<PythonInterpreter[]> {
  const win = d.platform === 'win32'
  const p = win ? path.win32 : path.posix
  const raw = d.env.PATH ?? (win ? d.env.Path : undefined) ?? ''
  const dirs = raw.split(win ? ';' : ':').filter((x) => x !== '' && p.isAbsolute(x))
  const names = win ? ['python.exe'] : ['python3', 'python']
  const seen = new Set<string>()
  const out: PythonInterpreter[] = []
  for (const name of names)
    for (const dir of dirs) {
      const full = p.join(dir, name)
      if (seen.has(full)) continue
      seen.add(full)
      if (await d.exists(full)) out.push({ path: full, version: '' })
    }
  return out
}
