// Server terminal tabs in the bottom panel (server terminal and Git writes design, Part 1): one per shell this app opened
// on a paired server, app-wide like the Kubernetes shell tabs (kubeShellTabs.ts), whichever local project is current.
// An ended tab stays, with its screen, until it is closed. The servers with a live tab are remembered across a restart,
// so their tabs come back. Pure: App keeps the list and asks the Runtimes.
import { SERVER_SHELL_CAPABILITY, type ServerShellRow } from '../../../core/remote/serverShells'
import type { RemoteSessionRef } from '../../../core/remote/sessions'
import { remoteSessionKey } from '../../../core/panes/tabId'

/** How a shell ended: its exit (a code, or none), or `gone`, unknown to its server any more (its Astera restarted). */
export type ShellEnd = { kind: 'exit'; code: number | null } | { kind: 'gone' }

export interface ServerShellTab {
  key: string
  runtimeId: string
  serverName: string
  shellId: string
  ptyId: string
  projectId: string
  /** The project's name on the server. */
  title: string
  ended: ShellEnd | null
}

const PREFIX = 'servershell:'

export const serverShellTabKey = (runtimeId: string, shellId: string): string => `${PREFIX}${runtimeId}:${shellId}`

/** A server shell tab's key, as against the panel's 'run', terminal, logs and Kubernetes shell ids. */
export const isServerShellTabKey = (id: string): boolean => id.startsWith(PREFIX)

export const addServerShellTab = (tabs: readonly ServerShellTab[], tab: ServerShellTab): ServerShellTab[] => [...tabs, tab]

const isStr = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** A `terminals-open` answer's body, or null for one in a shape this app does not know. */
export function openedShellOf(body: unknown): { id: string; ptyId: string; projectId: string; title: string } | null {
  if (!isObj(body) || !isStr(body.id) || !isStr(body.ptyId) || !isStr(body.projectId) || !isStr(body.title)) return null
  return { id: body.id, ptyId: body.ptyId, projectId: body.projectId, title: body.title }
}

/** A `terminals-list` answer's rows, or null for a body in a shape this app does not know. */
export function shellRowsOf(body: unknown): ServerShellRow[] | null {
  if (!isObj(body) || !Array.isArray(body.shells)) return null
  const rows: ServerShellRow[] = []
  for (const r of body.shells as unknown[]) {
    if (!isObj(r) || !isStr(r.id) || !isStr(r.ptyId) || !isStr(r.projectId) || !isStr(r.title) || typeof r.alive !== 'boolean') return null
    if (r.exitCode !== null && typeof r.exitCode !== 'number') return null
    rows.push({ id: r.id, ptyId: r.ptyId, projectId: r.projectId, title: r.title, alive: r.alive, exitCode: r.exitCode })
  }
  return rows
}

const endOf = (r: ServerShellRow): ShellEnd | null => (r.alive ? null : { kind: 'exit', code: r.exitCode })

/** What one server's `terminals-list` says of its shells: each this list does not show is added as it stands (`added`
 *  counts them), a live tab whose shell is no longer there ended `gone`, and a live tab whose shell ended takes its
 *  exit. Another server's tabs, and tabs already ended, are left as they are. */
export function restoreServerShellTabs(
  tabs: readonly ServerShellTab[],
  runtimeId: string,
  serverName: string,
  rows: readonly ServerShellRow[]
): { tabs: ServerShellTab[]; added: number } {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const next = tabs.map((t): ServerShellTab => {
    if (t.runtimeId !== runtimeId || t.ended !== null) return t
    const r = byId.get(t.shellId)
    if (!r) return { ...t, ended: { kind: 'gone' } }
    const end = endOf(r)
    return end ? { ...t, ended: end } : t
  })
  const shown = new Set(tabs.filter((t) => t.runtimeId === runtimeId).map((t) => t.shellId))
  const fresh = rows
    .filter((r) => !shown.has(r.id))
    .map((r): ServerShellTab => ({ key: serverShellTabKey(runtimeId, r.id), runtimeId, serverName, shellId: r.id, ptyId: r.ptyId, projectId: r.projectId, title: r.title, ended: endOf(r) }))
  return { tabs: [...next, ...fresh], added: fresh.length }
}

/** The tabs by the name each server has now: a server paired again under another name keeps its id (real check 12-24).
 *  An ended tab keeps the name it ended under, as does one whose server the list does not have. The same list back
 *  when no name changed. */
export function shellTabsNamedNow(tabs: ServerShellTab[], paired: ReadonlyArray<{ runtimeId: string; name: string }>): ServerShellTab[] {
  const next = tabs.map((t) => {
    const now = t.ended === null ? paired.find((p) => p.runtimeId === t.runtimeId)?.name : undefined
    return now === undefined || now === t.serverName ? t : { ...t, serverName: now }
  })
  return next.every((t, i) => t === tabs[i]) ? tabs : next
}

export const endServerShellTab = (tabs: readonly ServerShellTab[], key: string, end: ShellEnd): ServerShellTab[] =>
  tabs.map((t) => (t.key === key ? { ...t, ended: end } : t))

export const closeServerShellTab = (tabs: readonly ServerShellTab[], key: string): ServerShellTab[] => tabs.filter((t) => t.key !== key)

/** The project's name, and from the second tab of the same project on the same server its number: `repo`, `repo 2`. */
export function serverShellLabel(tabs: readonly ServerShellTab[], tab: ServerShellTab): string {
  const same = tabs.filter((t) => t.runtimeId === tab.runtimeId && t.projectId === tab.projectId)
  const n = same.findIndex((t) => t.key === tab.key) + 1
  return n <= 1 ? tab.title : `${tab.title} ${n}`
}

/** The tab as the remote terminal view takes it: the shell's pty on its server's stream, under a key of its own. */
export const serverShellSession = (tab: ServerShellTab): RemoteSessionRef => ({
  runtimeId: tab.runtimeId,
  sessionId: tab.shellId,
  key: remoteSessionKey(tab.runtimeId, tab.shellId),
  kind: 'terminal',
  title: tab.title,
  accountId: null,
  cwd: null,
  alive: tab.ended === null,
  ptyId: tab.ptyId
})

/** Where the servers with a live tab are kept between runs. */
export const REMEMBERED_SERVERS_KEY = 'cm.serverTerminalRuntimes'

export function rememberedServers(tabs: readonly ServerShellTab[]): string[] {
  return [...new Set(tabs.filter((t) => t.ended === null).map((t) => t.runtimeId))]
}

/** The stored list, or none: only non-empty strings, each once. */
export function readRememberedServers(raw: string | null): string[] {
  if (raw === null) return []
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return []
  }
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))] : []
}

/** The remembered servers still paired: one removed meanwhile is not asked. */
export const serversToRestore = (remembered: readonly string[], paired: ReadonlyArray<{ runtimeId: string }>): string[] =>
  remembered.filter((id) => paired.some((p) => p.runtimeId === id))

/** Whether a server shell's stream ended because its server no longer has the pty, which is its Astera restarting (server
 *  terminal design 1.3). A pairing the server refuses, or another server answering at the address, is not that, and the tab
 *  says the reason as a session's tab does (real check: a removed pairing read as a restart). */
export function shellGoneByRestart(code: string): boolean {
  return code === 'RUNTIME_NOT_FOUND'
}

/** Why a server terminal cannot open on a Runtime, or null when it can: a read-only pairing, a link that is down, or a
 *  Runtime whose hello did not name `remote.terminal` (an older build, or one never heard). */
export type ServerTerminalOff = null | 'readOnly' | 'down' | 'update'

export function serverTerminalOff(r: { permission: string; capabilities?: string[] } | undefined, down: boolean): ServerTerminalOff {
  if (r === undefined) return 'update'
  if (r.permission !== 'full-control') return 'readOnly'
  if (down) return 'down'
  return r.capabilities?.includes(SERVER_SHELL_CAPABILITY) === true ? null : 'update'
}

/** What the rail's terminal button does with a server project in view: shows the project's live terminal (`live`), else
 *  opens one there. While the server is out of reach it opens nothing and says why: this computer's shell in its place
 *  could be taken for the server's, and what was meant for the server typed into it. A server that gives this pairing no
 *  terminal whatever its link does leaves this computer's. */
export function terminalButtonDoes(live: boolean, off: ServerTerminalOff): 'show' | 'server' | 'say' | 'local' {
  if (live) return 'show'
  return off === null ? 'server' : off === 'down' ? 'say' : 'local'
}

/** Tabs closed while their server could not be reached: each shell is ended when that link comes back (this run only). */
export class HeldCloses {
  private readonly held = new Map<string, string[]>()
  hold(runtimeId: string, shellId: string): void {
    const list = this.held.get(runtimeId) ?? []
    if (!list.includes(shellId)) list.push(shellId)
    this.held.set(runtimeId, list)
  }
  take(runtimeId: string): string[] {
    const list = this.held.get(runtimeId) ?? []
    this.held.delete(runtimeId)
    return list
  }
  /** The servers with a close held for them, in the order the first was held. */
  servers(): string[] {
    return [...this.held.keys()]
  }
}
