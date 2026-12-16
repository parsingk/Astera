// The in-use verdict before a worktree is removed or a project's history is deleted, settled from everything the app
// can see in a folder: running sessions, active runs, agent terminals (mirrored in main), and the Host's agent sessions
// (only the Host holds them; main asks for their rows). The reason travels as a tag plus a value; the renderer
// translates it (worktreeErrors.ts), and a bare UNKNOWN reads as the generic "in use" text.
import { isPathWithin } from '../core/files/tree'
import { defaultSessionTitle } from '../core/sessions/title'

export interface PathUsers {
  sessions: ReadonlyArray<{ status: string; cwd: string; title: string }>
  runs: ReadonlyArray<{ projectPath: string; configName: string }>
  // `title` is its tab's name (main/agentTerminals.ts agentTerminalNameOf), resolved by the caller to keep this pure
  agentTerminals: ReadonlyArray<{ cwd: string; title: string | null; agentId: string }>
  acpSessions: ReadonlyArray<{ cwd: string; title: string; alive: boolean }> | 'unknown'
}

export function pathInUseVerdict(p: string, u: PathUsers): string | null {
  const s = u.sessions.find((x) => x.status === 'running' && isPathWithin(p, x.cwd))
  if (s) return `SESSION:${s.title}`
  // A stopping run still holds the path (its process tree is being torn down), so it is not filtered out here.
  const r = u.runs.find((x) => isPathWithin(p, x.projectPath))
  if (r) return `RUN:${r.configName}`
  const t = u.agentTerminals.find((x) => isPathWithin(p, x.cwd))
  if (t) return `SESSION:${t.title ?? t.agentId}`
  if (u.acpSessions === 'unknown') return 'UNKNOWN'
  const a = u.acpSessions.find((x) => x.alive && isPathWithin(p, x.cwd))
  if (a) return `SESSION:${a.title}`
  return null
}

/** The Host's agent sessions as rows, from `sessions-list --acp` (a bare array of session rows), each titled as its tab is
 *  (its row's title, which is the name a person gave it while one is set, else its folder). No Host means none are
 *  running; a Host that did not answer, or answered something else, means we cannot tell. */
export async function acpSessionsForInUse(
  list: () => Promise<{ status: number; body: unknown }>
): Promise<PathUsers['acpSessions']> {
  try {
    const r = await list()
    if (r.status === 409 && (r.body as { code?: unknown } | null)?.code === 'HOST_NOT_RUNNING') return []
    if (r.status !== 200 || !Array.isArray(r.body)) return 'unknown'
    const rows: Array<{ cwd: string; title: string; alive: boolean }> = []
    for (const x of r.body as Array<Record<string, unknown>>) {
      if (!x || typeof x.cwd !== 'string') continue
      rows.push({ cwd: x.cwd, title: typeof x.title === 'string' && x.title !== '' ? x.title : defaultSessionTitle(x.cwd), alive: x.alive === true })
    }
    return rows
  } catch {
    return 'unknown'
  }
}

/** The agent sessions running now, each by its tab's name and the registration it runs on: what keeps an Antigravity
 *  account in the list (agentAccounts.ts). Read as acpSessionsForInUse reads them. */
export async function agentUsers(list: () => Promise<{ status: number; body: unknown }>): Promise<Array<{ agentId: string; title: string }> | 'unknown'> {
  let body: unknown = null
  const rows = await acpSessionsForInUse(async () => {
    const r = await list()
    body = r.body
    return r
  })
  if (rows === 'unknown') return rows
  if (rows.length === 0) return []
  return (body as Array<Record<string, unknown>>).flatMap((x) => {
    const agentId = (x?.agent as { instanceId?: unknown } | undefined)?.instanceId
    if (x?.alive !== true || typeof agentId !== 'string' || typeof x.cwd !== 'string') return []
    return [{ agentId, title: typeof x.title === 'string' && x.title !== '' ? x.title : defaultSessionTitle(x.cwd) }]
  })
}

/** The folder of the Host's agent session, chat or terminal, live or ended, that `p` is in; null for none, and when the
 *  Host is not there or did not answer. main's folder check allows it as it does a session's of its own (ipc.ts
 *  assertAllowedPath): an agent session lives in the Host, so a session started in a folder nothing in main knows would
 *  otherwise have every call after its start refused, and its tab come back dead after a restart. */
export async function acpSessionRoot(p: string, list: () => Promise<{ status: number; body: unknown }>): Promise<string | null> {
  const rows = await acpSessionsForInUse(list)
  if (rows === 'unknown') return null
  return rows.find((r) => isPathWithin(r.cwd, p))?.cwd ?? null
}

/** The main-side reap's `beforeRemove`: asks the Host for its agent sessions (the reap kills only what main holds) and
 *  answers the verdict, null when the folder is free. A Host that did not answer keeps the folder (UNKNOWN). */
export function reapBeforeRemove(
  list: () => Promise<{ status: number; body: unknown }>,
  mainUsers: () => Omit<PathUsers, 'acpSessions'>
): (p: string) => Promise<string | null> {
  return async (p) => pathInUseVerdict(p, { ...mainUsers(), acpSessions: await acpSessionsForInUse(list) })
}
