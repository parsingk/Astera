/** Which root the workspace's views show (remote workspace screens design §2.2): a folder on this computer, or a project
 *  on a paired Runtime. A server root's `path` is the server's own absolute path, for display only: what is read is
 *  the Runtime's project id and paths relative to it, and a server path never goes through this computer's path rules. */

export type LocalRoot = { kind: 'local'; path: string }
export type RemoteRoot = { kind: 'remote'; runtimeId: string; runtimeName: string; projectId: string; projectName: string; path: string }
export type WorkspaceRoot = LocalRoot | RemoteRoot

/** A server project as `remote.projects` lists it; `unregistered` and a project with no path hold no session folder. */
export type ServerProjectRow = { id: string; name: string | null; path: string | null }

const KEY = 'cm.workspaceRoot'

/** Two roots are one when they are the same local folder as given, or the same project on the same Runtime (its names
 *  may have changed since). */
export function sameRoot(a: WorkspaceRoot | null, b: WorkspaceRoot | null): boolean {
  if (a === null || b === null) return false
  if (a.kind === 'local' || b.kind === 'local') return a.kind === b.kind && a.path === b.path
  return a.runtimeId === b.runtimeId && a.projectId === b.projectId
}

/** One spelling of a server path for comparing, by the server's own rules: a Windows Runtime folds case and takes either
 *  separator; any other keeps case and has only `/`, a backslash being part of a name there. No trailing separator. */
function serverKey(p: string, platform: string | undefined): string {
  const s = platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p
  return s.length > 1 ? s.replace(/\/+$/, '') : s
}

/** The server project a server session's folder lies in: the one whose path is the longest that holds `cwd` at a
 *  separator, none when no project holds it. */
export function serverProjectOfCwd(
  cwd: string,
  projects: ReadonlyArray<ServerProjectRow>,
  platform: string | undefined
): { id: string; name: string; path: string } | null {
  const at = serverKey(cwd, platform)
  let best: { id: string; name: string; path: string; len: number } | null = null
  for (const p of projects) {
    if (p.id === 'unregistered' || p.path === null || p.path === '') continue
    const key = serverKey(p.path, platform)
    const holds = at === key || at.startsWith(key.endsWith('/') ? key : `${key}/`)
    if (holds && (best === null || key.length > best.len)) best = { id: p.id, name: p.name ?? p.id, path: p.path, len: key.length }
  }
  return best && { id: best.id, name: best.name, path: best.path }
}

/** The server root held for the views while no tab gives one: an active server root becomes it, an active local root
 *  clears it (local work then behaves exactly as before), no active root keeps it. */
export function heldRemoteAfter(held: RemoteRoot | null, active: WorkspaceRoot | null): RemoteRoot | null {
  if (active === null) return held
  return active.kind === 'remote' ? active : null
}

/** The workspace root: the active tab's, else the held server root, else the local project kept as today. */
export function workspaceRootOf(active: WorkspaceRoot | null, held: RemoteRoot | null, stickyLocal: string | null): WorkspaceRoot | null {
  return active ?? held ?? (stickyLocal !== null ? { kind: 'local', path: stickyLocal } : null)
}

/** A server root whose Runtime is still paired; null once it is not. */
export function stillPaired(r: RemoteRoot | null, paired: ReadonlyArray<{ runtimeId: string }>): RemoteRoot | null {
  return r !== null && paired.some((p) => p.runtimeId === r.runtimeId) ? r : null
}

/** Anything that names its Runtime, by the name that Runtime has now: a Runtime paired again under another name keeps
 *  its id, and what was opened before would go on saying the old name (real check 12-24). One the list does not have
 *  keeps the name it was last known by. The same object back when nothing changed. */
export function namedNow<T extends { runtimeId: string; runtimeName: string }>(x: T, paired: ReadonlyArray<{ runtimeId: string; name: string }>): T {
  const now = paired.find((p) => p.runtimeId === x.runtimeId)?.name
  return now === undefined || now === x.runtimeName ? x : { ...x, runtimeName: now }
}

/** A list with each item mapped; the same list back when no item changed, so a state set to it draws nothing again. */
export function mappedOrSame<T>(xs: T[], f: (x: T) => T): T[] {
  const next = xs.map(f)
  return next.every((x, i) => x === xs[i]) ? xs : next
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== ''

/** A stored server root, or null for anything else: the six fields, each a string, the ids and the path not empty. */
export function parseRemoteRoot(raw: string): RemoteRoot | null {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (o.kind !== 'remote' || !nonEmpty(o.runtimeId) || !nonEmpty(o.projectId) || !nonEmpty(o.path)) return null
  if (typeof o.runtimeName !== 'string' || typeof o.projectName !== 'string') return null
  return { kind: 'remote', runtimeId: o.runtimeId, runtimeName: o.runtimeName, projectId: o.projectId, projectName: o.projectName, path: o.path }
}

export function readHeldRemote(): RemoteRoot | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? parseRemoteRoot(raw) : null
  } catch {
    return null
  }
}

export function writeHeldRemote(r: RemoteRoot | null): void {
  try {
    if (r === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    // The state in memory still holds it for this run; only a restart forgets it.
  }
}
