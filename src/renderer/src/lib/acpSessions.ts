// The app's side of the Host's ACP agent sessions (S5 Task 11). The Host owns each one (host/acpSessions.ts): the app
// reads it and drives it through the Host's commands only, on one of two routes: this computer's Host, through main's
// orchestration router (main/ipc.ts sends every command of an `acp_` id there, core/orchestration/hostAcpSessions.ts), or
// a paired Runtime's Host (`remoteCall`). The pane, its header, its tab and the New Session dialog's Agent kind read what
// they offer from here. What a refusal says is the app's own words, from its code or its reason: the Host's `error` and
// a card's `detail` are the CLI's English sentences and are never shown (Tasks 8 and 9).
import { isAcpSessionId } from '../../../core/acpSessions/ids'
import { CHECKPOINT_FROM, NATIVE_RESUME_FROM, type AcpLifecycle } from '../../../core/acpSessions/lifecycle'
import type { Message, MessageKey } from '../../../core/i18n'
import type { ChatAnswer } from '../../../core/chat/types'
import { createFactsReader, factsStatus, factsTransition, readFacts, remoteCall, type RemoteFacts } from './remoteSessions'
import { acpStartRefusalMessage } from './spawnErrors'

/** One Host command of an ACP session, on the route its tab was opened from. */
export type AcpCall = (cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

/** host/acpSessions.ts `AcpFacts`, as `sessions-facts` carries it in `acp` (the renderer cannot import the Host's
 *  module, which is node's). */
export interface AcpFacts {
  lifecycle: AcpLifecycle
  /** The connection went during a turn: its outcome is unknown, and nothing was sent again (spec 3.5). */
  uncertain: boolean
  agentName: string
  /** What the agent offered at initialize: session/resume, session/load. */
  resume: boolean
  load: boolean
  restartOf?: string
  trimmed: boolean
  incomplete: boolean
  exitObserved?: boolean
}

/** `sessions-facts` of an ACP session: a chat's facts, with `acp` beside them. */
export type AcpFactsReply = RemoteFacts & { acp?: AcpFacts }

/** main checks the folder a local call names before it routes anything (ipc.ts orchLocalCommand, assertAllowedPath: a
 *  session's folder, a worktree, a project in the history) and throws for one it does not know; every other answer of
 *  an ACP command is a reply. The throw is said as a code, which the app words. */
export const FOLDER_UNKNOWN = { status: 403, body: { code: 'FOLDER_UNKNOWN' } } as const
const localCommand = (cwd: string, cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> =>
  window.api.orch.command(cwd, cmd, args).catch(() => FOLDER_UNKNOWN)

/** Facts read through this app's Host, shared by everything that shows one session (its pane, its header, its tab's
 *  watch), as `readFacts` is for a Runtime's: a read in flight is joined, an answer younger than a second reused. */
const readLocalFacts = createFactsReader(localCommand)

/** An ACP session on this computer's Host. `cwd` is the folder main's router checks the call against (the session's
 *  own); main sends the command on to the Host. */
export function localAcpCall(cwd: string): AcpCall {
  return (cmd, args) => (cmd === 'sessions-facts' && typeof args.id === 'string' ? readLocalFacts(cwd, args.id) : localCommand(cwd, cmd, args))
}

/** An ACP session on a paired Runtime: its Host's commands, as every remote session's (`remoteCall`). */
export function remoteAcpCall(runtimeId: string): AcpCall {
  return (cmd, args) => (cmd === 'sessions-facts' && typeof args.id === 'string' ? readFacts(runtimeId, args.id) : remoteCall(runtimeId, cmd, args))
}

export function lifecycleLabelKey(l: AcpLifecycle): MessageKey {
  return `acp.lifecycle.${l}` as MessageKey
}

export interface AcpActions {
  /** A prompt: only while ready (a second one is refused BUSY, never queued). */
  send: boolean
  /** The running turn's cancel. */
  cancel: boolean
  /** The same conversation again (session/resume, else session/load). */
  resume: boolean
  /** A new session briefed from this one's record. */
  checkpoint: boolean
  /** The end of the session. */
  close: boolean
}

/** What a lifecycle lets the person do (spec 3.3, the plan's Task 11): only what the agent offered is offered. */
export function actionsOf(f: Pick<AcpFacts, 'lifecycle' | 'resume' | 'load'>): AcpActions {
  const l = f.lifecycle
  return {
    send: l === 'ready',
    cancel: l === 'running' || l === 'awaitingApproval',
    resume: NATIVE_RESUME_FROM.includes(l) && (f.resume || f.load),
    checkpoint: CHECKPOINT_FROM.includes(l),
    close: l !== 'closing' && l !== 'closed'
  }
}

/** The pane header's buttons. A read-only pairing changes nothing. Restart from record is offered where the session
 *  cannot go on as itself: where no native resume is offered, or after one was refused or failed. Only there are its
 *  words (acp.session.checkpointBody, "This agent cannot continue the same conversation") true. */
export function headerActionsOf(f: Pick<AcpFacts, 'lifecycle' | 'resume' | 'load'>, o: { readOnly: boolean; resumeFailed: boolean }): AcpActions {
  if (o.readOnly) return { send: false, cancel: false, resume: false, checkpoint: false, close: false }
  const a = actionsOf(f)
  return { ...a, checkpoint: a.checkpoint && (!a.resume || o.resumeFailed) }
}

/** `sessions-create --agent` as the New Session dialog sends it: the registration's `ext_` id and the folder, a title
 *  and a first prompt only when given. Nothing a start with --agent refuses (an account, a profile, a roll, a kind). */
export function createAgentSessionArgs(f: { agentId: string; cwd: string; title: string; prompt: string }): Record<string, unknown> {
  const title = f.title.trim()
  const prompt = f.prompt.trim()
  return { agent: f.agentId, cwd: f.cwd, ...(title ? { title } : {}), ...(prompt ? { prompt } : {}) }
}

/** A row of the Host's `sessions-list --acp` (command.ts HostSession of an ACP session), as the app reads it. A
 *  person's own start carries no `startedBy` (Task 9), and nothing here reads it. */
export interface AcpSessionRow {
  id: string
  kind: 'chat'
  title: string | null
  cwd: string | null
  alive: boolean
  state: string
  agent?: { id: string; instanceId: string; name: string; adapter: 'acp' }
  lifecycle?: AcpLifecycle
  restartOf?: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The ACP sessions of a `sessions-list` answer, each narrowed; anything else is left out. */
export function acpRowsOf(body: unknown): AcpSessionRow[] {
  if (!Array.isArray(body)) return []
  return body.filter((r): r is AcpSessionRow => isRecord(r) && isAcpSessionId(r.id) && typeof r.alive === 'boolean')
}

/** The sessions the dialog offers to open again: every one not closed (a closed one is restarted from its tab). */
export function reopenableOf(rows: readonly AcpSessionRow[]): AcpSessionRow[] {
  return rows.filter((r) => r.lifecycle !== 'closed')
}

/** A local ACP session's tab as the app holds it: its tab is `sessionTab(id)`. */
export interface AcpTabRef {
  id: string
  /** The folder its commands are checked against in main: the session's own, else the one it was asked in. */
  cwd: string
  title: string | null
  agentName: string | null
  alive: boolean
  lifecycle: AcpLifecycle | null
}

export function acpTabOf(row: AcpSessionRow, cwd: string): AcpTabRef {
  return {
    id: row.id,
    cwd: row.cwd ?? cwd,
    title: row.title,
    agentName: row.agent?.name ?? null,
    alive: row.alive,
    lifecycle: row.lifecycle ?? null
  }
}

export const sameAcpTab = (a: AcpTabRef, b: AcpTabRef): boolean =>
  a.id === b.id && a.cwd === b.cwd && a.title === b.title && a.agentName === b.agentName && a.alive === b.alive && a.lifecycle === b.lifecycle

/** A tab's name: its title and the agent it talks to. */
export function acpTabTitle(r: Pick<AcpTabRef, 'id' | 'title' | 'agentName'>): string {
  if (r.title && r.agentName) return `${r.title} · ${r.agentName}`
  return r.title || r.agentName || r.id
}

/** What a refusal of an ACP session's command says, in the app's words, from its code, its reason or its status. The
 *  Host's `error` and a card's `detail` are the CLI's sentences and never reach the person (Tasks 8 and 9). `agent`
 *  names the session's agent where the answer does not; `lifecycle`, what the session is now, for a refusal that is
 *  the lifecycle's (BUSY, which carries no code). */
export function acpRefusalMessage(r: { status: number; body: unknown }, o: { agent?: string | null; lifecycle?: AcpLifecycle | null } = {}): Message {
  const b = (isRecord(r.body) ? r.body : {}) as { code?: unknown; reason?: unknown; field?: unknown; agent?: unknown }
  const agent = typeof b.agent === 'string' && b.agent !== '' ? b.agent : (o.agent ?? '')
  switch (b.code) {
    case 'HOST_NOT_RUNNING':
      return { key: 'acp.session.hostDown' }
    // The Host had it and did not answer, or is leaving: whether it was done is not known
    case 'TIMEOUT':
    case 'HOST_LOST':
    case 'CANCELED':
      return { key: 'acp.session.hostLost' }
    case 'BINDING_MISMATCH':
      return { key: 'acp.session.bindingMismatch', params: { agent, field: typeof b.field === 'string' ? b.field : '' } }
    case 'UNSUPPORTED_CAPABILITY':
      return { key: 'acp.session.cannotResume', params: { agent } }
    case 'FOLDER_UNKNOWN':
      return { key: 'acp.session.folderUnknown' }
  }
  const start = acpStartRefusalMessage(r)
  if (start) return start
  if (b.reason === 'not-open') return { key: 'acp.session.answerClosed' }
  if (r.status === 404) return { key: 'acp.session.notFound' }
  if (r.status === 409 && o.lifecycle) return { key: 'acp.session.busy', params: { state: { key: lifecycleLabelKey(o.lifecycle) } } }
  return { key: 'acp.session.failed', params: { status: r.status } }
}

/** Why a session's facts could not be read, for its header: a read is no change refused, so it is said as what is known
 *  of why (the Host down, a folder main does not know, the session gone) or, else, as a read that goes on. A Runtime's
 *  session (`remote`) is behind a link that comes back on its own, and keeps running there. */
export function acpFactsProblem(r: { status: number; body: unknown }, remote: boolean): Message {
  const code = isRecord(r.body) ? r.body.code : undefined
  if (code === 'HOST_NOT_RUNNING') return { key: 'acp.session.hostDown' }
  if (code === 'FOLDER_UNKNOWN') return { key: 'acp.session.folderUnknown' }
  if (r.status === 404) return { key: 'acp.session.notFound' }
  return { key: remote ? 'remote.session.reconnecting' : 'acp.session.unreadable' }
}

/** A card's answer, as `sessions-answer` on the session's route (its Host answers it from its permission gate, as a
 *  person's). A refusal throws the app's words (`word`), which the card shows: a card no longer open (its `reason`, or
 *  a 409 with none: answered elsewhere, its turn over) is said as such. */
export function createAcpAnswer(call: AcpCall, sessionId: string, word: (m: Message) => string): (requestId: string, answer: ChatAnswer) => Promise<void> {
  return async (request, answer) => {
    const r = await call('sessions-answer', { id: sessionId, request, answer })
    if (r.status === 200) return
    const code = isRecord(r.body) ? r.body.code : undefined
    throw new Error(word(r.status === 409 && code === undefined ? { key: 'acp.session.answerClosed' } : acpRefusalMessage(r)))
  }
}

/** How often the open local ACP tabs are looked at. */
export const ACP_WATCH_MS = 3_000

/** One look at the open local ACP tabs (the remote ones are useRemoteSessionWatch's): their rows, in one
 *  `sessions-list --acp`, update a tab that changed; each one's facts give its tab's status, and a session that began
 *  waiting (a permission card) is reported for a notification, so a card in a tab nobody is looking at is still seen.
 *  `last` holds each tab's facts between looks: the first read is a baseline. */
export async function watchAcpTabs(o: {
  tabs: readonly AcpTabRef[]
  last: Map<string, RemoteFacts>
  callOf: (cwd: string) => AcpCall
  stopped: () => boolean
  onUpdate(tab: AcpTabRef): void
  onStatus(id: string, status: RemoteFacts['status']): void
  onWaiting(tab: AcpTabRef, facts: RemoteFacts): void
}): Promise<void> {
  const open = new Set(o.tabs.map((t) => t.id))
  for (const id of [...o.last.keys()]) if (!open.has(id)) o.last.delete(id)
  if (o.tabs.length === 0) return
  const list = await o.callOf(o.tabs[0].cwd)('sessions-list', { acp: true }).catch(() => null)
  if (o.stopped()) return
  if (list?.status === 200) {
    const rows = acpRowsOf(list.body)
    for (const tab of o.tabs) {
      const row = rows.find((r) => r.id === tab.id)
      if (!row) continue
      const next = acpTabOf(row, tab.cwd)
      if (!sameAcpTab(tab, next)) o.onUpdate(next)
    }
  }
  await Promise.all(
    o.tabs.map(async (tab) => {
      const r = await o.callOf(tab.cwd)('sessions-facts', { id: tab.id }).catch(() => ({ status: 0, body: null }))
      if (o.stopped()) return
      o.onStatus(tab.id, factsStatus(r))
      if (r.status !== 200) return
      const facts = r.body as RemoteFacts
      if (factsTransition(o.last.get(tab.id) ?? null, facts) === 'waiting') o.onWaiting(tab, facts)
      o.last.set(tab.id, facts)
    })
  )
}
