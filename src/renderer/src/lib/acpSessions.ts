// The app's side of the Host's ACP agent sessions (S5 Task 11). The Host owns each one (host/acpSessions.ts): the app
// reads it and drives it through the Host's commands only, on one of two routes: this computer's Host, through main's
// orchestration router (main/ipc.ts sends every command of an `acp_` id there, core/orchestration/hostAcpSessions.ts), or
// a paired Runtime's Host (`remoteCall`). The pane, its header, its tab and the New Session dialog's Agent kind read what
// they offer from here. What a refusal says is the app's own words, from its code or its reason: the Host's `error` and
// a card's `detail` are the CLI's English sentences and are never shown (Tasks 8 and 9).
import { isAcpSessionId } from '../../../core/acpSessions/ids'
import { CHECKPOINT_FROM, NATIVE_RESUME_FROM, type AcpLifecycle } from '../../../core/acpSessions/lifecycle'
import { LANGS, t, type Message, type MessageKey } from '../../../core/i18n'
import type { ChatAnswer } from '../../../core/chat/types'
import { callErrorText, createFactsReader, forgettingFacts, readFacts, remoteCall, type RemoteFacts } from './remoteSessions'
import { isHostOff } from './serverLinks'
import { modelOf, modelProfileRefusalMessage, sameModel, type TabModel } from './modelProfilesText'
import { acpStartRefusalMessage, agentGateRefusalMessage } from './spawnErrors'
import type { AcpConfigOptionFact } from './acpModelControl'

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
  /** Rises each time the agent sends a new list of its commands, and never goes back: what `sessions-commands` answers is
   *  kept until it changes. */
  commandsRev?: number
  /** The options the agent offers (its model, thought level, mode), their text redacted by the Host. */
  configOptions?: AcpConfigOptionFact[]
  /** What the agent's prompt takes besides text; null before it answered at initialize. */
  prompt?: { image: boolean; embeddedContext: boolean } | null
  /** The last start or turn failed for a sign-in the agent asked for, until a turn starts again. */
  signInNeeded?: true
}

/** `sessions-facts` of an ACP session: a chat's facts, with `acp` beside them. */
export type AcpFactsReply = RemoteFacts & { acp?: AcpFacts }

/** main checks the folder a local call names before it routes anything (ipc.ts orchLocalCommand, assertAllowedPath: a
 *  session's folder, a worktree, a project in the history) and throws for one it does not know, in main's language
 *  (`files.error.pathNotAllowed`); every other answer of an ACP command is a reply. That throw is said as a code, which
 *  the app words; any other throw is left as it is, its own error (fix round 1, minor 3). */
export const FOLDER_UNKNOWN = { status: 403, body: { code: 'FOLDER_UNKNOWN' } } as const
const PATH_REFUSALS = [...new Set(LANGS.map((l) => t(l, 'files.error.pathNotAllowed')))]
const isFolderRefusal = (err: unknown): boolean => {
  const text = callErrorText(err).trim()
  return PATH_REFUSALS.some((p) => text === p)
}
const localCommand = (cwd: string, cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> =>
  window.api.orch.command(cwd, cmd, args).catch((err: unknown) => {
    if (isFolderRefusal(err)) return FOLDER_UNKNOWN
    throw err
  })

/** Facts read through this app's Host, shared by everything that shows one session (its pane, its header, its tab's
 *  watch), as `readFacts` is for a Runtime's: a read in flight is joined, an answer younger than a second reused. */
const readLocalFacts = createFactsReader(localCommand)

/** An ACP session on this computer's Host. `route` is the folder main's router checks the call against: one it allows
 *  (the folder the session was started in, or the one its row was listed through), never taken from the Host's row;
 *  main sends the command on to the Host. */
export function localAcpCall(route: string): AcpCall {
  return (cmd, args) =>
    cmd === 'sessions-facts' && typeof args.id === 'string'
      ? readLocalFacts(route, args.id)
      : forgettingFacts(readLocalFacts, route, cmd, args, localCommand(route, cmd, args))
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
 *  and a first prompt only when given. Nothing a start with --agent refuses (an account, a profile, a roll, a kind). The
 *  form's "권한 확인 없이 실행" (release step 5, Task 7a) goes either way it is given: unticked, the session's requests open
 *  cards even under the app-wide bypass. */
export function createAgentSessionArgs(f: { agentId: string; cwd: string; title: string; prompt: string; slack?: boolean; bypassPermissions?: boolean; modelProfile?: string }): Record<string, unknown> {
  const title = f.title.trim()
  const prompt = f.prompt.trim()
  return {
    agent: f.agentId,
    cwd: f.cwd,
    ...(title ? { title } : {}),
    ...(prompt ? { prompt } : {}),
    ...(f.slack === true ? { slack: true } : {}),
    ...(typeof f.bypassPermissions === 'boolean' ? { bypassPermissions: f.bypassPermissions } : {}),
    ...(typeof f.modelProfile === 'string' && f.modelProfile !== '' ? { modelProfile: f.modelProfile } : {})
  }
}

/** A row of the Host's `sessions-list --acp` (command.ts HostSession of an ACP session), as the app reads it. A
 *  person's own start carries no `startedBy` (Task 9), and nothing here reads it. `customTitle` is the name a person gave
 *  the session (release step 7), present only while one is set; `title` is then that name too. */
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
  customTitle?: string
  /** The chat's permission requests are answered by Astera itself (the Host's `skipsChecks`). */
  skipsChecks?: true
  /** The model profile the session started on (the Host's `model`): the status bar names its provider and model. */
  model?: TabModel
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The ACP sessions of a `sessions-list` answer, each narrowed; anything else is left out. */
export function acpRowsOf(body: unknown): AcpSessionRow[] {
  if (!Array.isArray(body)) return []
  return body.filter((r): r is AcpSessionRow => isRecord(r) && isAcpSessionId(r.id) && typeof r.alive === 'boolean')
}

/** A local ACP session's tab as the app holds it: its tab is `sessionTab(id)`. */
export interface AcpTabRef {
  id: string
  /** The folder its calls go through, which main checks (fix round 1, finding 2): the one the session was started in or
   *  its row was listed through, so one main allows. Set when the tab opens and never taken from a row after. */
  route: string
  /** The session's own folder, as its row says (else the route): shown, never called through. */
  cwd: string
  title: string | null
  agentName: string | null
  alive: boolean
  lifecycle: AcpLifecycle | null
  /** The name a person gave the session (release step 7, the Host's `customTitle`), the tab's name alone while set.
   *  Absent or null for none. */
  customTitle?: string | null
  /** The catalog id of the agent its row names (`agent.id`, core/agents/catalog.ts), for the badge the status bar draws
   *  (release step 7). Absent until a row was read: a restored tab has it from the watch's first look. */
  agentId?: string
  /** The id of the registration it runs (`agent.instanceId`), whose colour its tab has. Absent as `agentId` is. */
  registration?: string
  /** The Host's row says the chat runs without permission checks: the status bar says so. Absent otherwise. */
  skipsChecks?: true
  /** The provider and model of the profile the session runs on (the Host's `model`): the status bar says them. Absent otherwise. */
  model?: TabModel
}

/** A tab for a row reached through `route`. */
export function acpTabOf(row: AcpSessionRow, route: string): AcpTabRef {
  const customTitle = typeof row.customTitle === 'string' && row.customTitle !== '' ? row.customTitle : null
  return {
    id: row.id,
    route,
    cwd: row.cwd ?? route,
    title: row.title,
    agentName: row.agent?.name ?? null,
    alive: row.alive,
    lifecycle: row.lifecycle ?? null,
    ...(customTitle !== null ? { customTitle } : {}),
    ...(typeof row.agent?.id === 'string' && row.agent.id !== '' ? { agentId: row.agent.id } : {}),
    ...(typeof row.agent?.instanceId === 'string' && row.agent.instanceId !== '' ? { registration: row.agent.instanceId } : {}),
    ...(row.skipsChecks === true ? { skipsChecks: true as const } : {}),
    ...(modelOf(row.model) !== null ? { model: modelOf(row.model)! } : {})
  }
}

/** A tab after its row was read again: the row's facts, through the folder the tab's calls go through. A row with a name a
 *  person gave the session carries that name as its title too (release step 7), so the tab keeps its own title then, the
 *  one shown again once the name is cleared. */
export function withAcpRow(tab: AcpTabRef, row: AcpSessionRow): AcpTabRef {
  const next = acpTabOf(row, tab.route)
  return next.customTitle ? { ...next, title: tab.title } : next
}

/** The tabs after a row of one of them, the answer of its resume (Task 12 real run): that tab through withAcpRow at once,
 *  so the status bar names the profile the resume put on without waiting for the next look at the list. The same list when
 *  no tab is the row's or nothing changed. */
export function acpTabsWithRow(tabs: readonly AcpTabRef[], row: AcpSessionRow): AcpTabRef[] {
  let changed = false
  const next = tabs.map((tab) => {
    if (tab.id !== row.id) return tab
    const after = withAcpRow(tab, row)
    if (sameAcpTab(tab, after)) return tab
    changed = true
    return after
  })
  return changed ? next : (tabs as AcpTabRef[])
}

/** The mark an ACP session's tab shows in its dot's place (release step 7): a live session waiting on the person, which
 *  is a card (its row's `waiting`, only in awaitingApproval), as an agent terminal's tab marks a permission prompt. Null
 *  otherwise, and always once it ended. */
export function acpTabNeedsYou(tab: Pick<AcpTabRef, 'alive' | 'lifecycle'>, status: RemoteFacts['status'] | undefined): 'permission' | null {
  return tab.alive && !acpTabEnded(tab.lifecycle, tab.alive) && status === 'waiting' ? 'permission' : null
}

/** Whether a session's tab is drawn as ended (struck through): only once it is, closed or failed (app check D3). One
 *  starting, disconnected or in an unknown state has no live agent but is not over. With no lifecycle known yet (a
 *  Runtime's older row), whether its agent is alive says. */
export function acpTabEnded(lifecycle: AcpLifecycle | null | undefined, alive: boolean): boolean {
  if (lifecycle === null || lifecycle === undefined) return !alive
  return lifecycle === 'closed' || lifecycle === 'failed'
}

export const sameAcpTab = (a: AcpTabRef, b: AcpTabRef): boolean =>
  a.id === b.id &&
  a.route === b.route &&
  a.cwd === b.cwd &&
  a.title === b.title &&
  a.agentName === b.agentName &&
  a.alive === b.alive &&
  a.lifecycle === b.lifecycle &&
  (a.customTitle ?? null) === (b.customTitle ?? null) &&
  (a.agentId ?? null) === (b.agentId ?? null) &&
  (a.registration ?? null) === (b.registration ?? null) &&
  a.skipsChecks === b.skipsChecks &&
  sameModel(a.model, b.model)

/** An agent session's name, terminal or chat: its tab's, the one its tab's editor starts from, its status bar's and a
 *  toast's. A Claude or Codex session's rule (core/sessions/title.ts defaultSessionTitle, which needs node:path): the name
 *  a person gave it, else the title it was started with, else its folder's name, or the path when it has none. Its agent
 *  is told by the tab's logo, not by its name (the person, 2026-12-16). */
export function agentTabTitle(r: { customTitle?: string | null; title: string | null; cwd: string }): string {
  return r.customTitle || r.title || (/[\\/]([^\\/]+)[\\/]*$/.exec(r.cwd)?.[1] ?? r.cwd)
}

/** What a refusal of an ACP session's command says, in the app's words, from its code, its reason or its status. The
 *  Host's `error` and a card's `detail` are the CLI's sentences and never reach the person (Tasks 8 and 9). `agent`
 *  names the session's agent where the answer does not; `lifecycle`, what the session is now, for a refusal that is
 *  the lifecycle's (BUSY, which carries no code). */
export function acpRefusalMessage(r: { status: number; body: unknown }, o: { agent?: string | null; lifecycle?: AcpLifecycle | null; model?: string } = {}): Message {
  const b = (isRecord(r.body) ? r.body : {}) as { code?: unknown; reason?: unknown; field?: unknown; agent?: unknown }
  const agent = typeof b.agent === 'string' && b.agent !== '' ? b.agent : (o.agent ?? '')
  // A start refused for want of the agent's confirmation or a secret value, said before the 424 below (an unreadable
  // confirmation is a 424 that is not the agent failing)
  const gate = agentGateRefusalMessage(r, agent)
  if (gate) return gate
  // A model profile the start was refused for (its 424 is the profile's check, not the agent's own failure)
  const profile = modelProfileRefusalMessage(r, o.model ?? '')
  if (profile) return profile
  // A start the Host answered as the agent's own failure (a 424 naming it) is that, whatever its code: an agent whose
  // initialize timed out is not a route that went unanswered (app check D1)
  if (r.status === 424) {
    const start = acpStartRefusalMessage(r)
    if (start) return start
  }
  switch (b.code) {
    case 'HOST_NOT_RUNNING':
      return { key: 'acp.session.hostDown' }
    // The route had it and the Host did not answer, or is leaving: whether it was done is not known
    case 'TIMEOUT':
    case 'HOST_LOST':
    case 'CANCELED':
      return { key: 'acp.session.hostLost' }
    case 'BINDING_MISMATCH':
      return { key: 'acp.session.bindingMismatch', params: { agent, field: typeof b.field === 'string' ? b.field : '' } }
    // An image sent to an agent that takes none
    case 'ATTACHMENT_UNSUPPORTED':
      return { key: 'acp.session.attachmentUnsupported', params: { agent } }
    case 'COMMAND_WITHHELD':
      return { key: 'acp.session.commandWithheld', params: { agent } }
    case 'UNSUPPORTED_CAPABILITY':
      return { key: 'acp.session.cannotResume', params: { agent } }
    // A Resume of a conversation another session holds (round 3 fix round, H1), said as an agent terminal's start is
    case 'CONVERSATION_OPEN':
      return { key: 'agentTerminal.conversationOpen' }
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
  // A server whose Astera is off does not come back by itself (R3 re-check)
  if (remote && isHostOff(typeof code === 'string' ? code : undefined, isRecord(r.body) && typeof r.body.reason === 'string' ? r.body.reason : undefined))
    return { key: 'remote.session.hostOff' }
  return { key: remote ? 'remote.session.reconnecting' : 'acp.session.unreadable' }
}

/** A card's answer, as `sessions-answer` on the session's route (its Host answers it from its permission gate, as a
 *  person's). A refusal throws the app's words (`word`), which the card shows: a card no longer open (its `reason`, or
 *  a 409 with none: answered elsewhere, its turn over) is said as such. */
export function createAcpAnswer(call: AcpCall, sessionId: string, word: (m: Message) => string): (requestId: string, answer: ChatAnswer) => Promise<void> {
  return async (request, answer) => {
    // A call that failed before any Host answered is its own words, without Electron's wrapping
    const r = await call('sessions-answer', { id: sessionId, request, answer }).catch((err: unknown) => {
      throw new Error(callErrorText(err))
    })
    if (r.status === 200) return
    const code = isRecord(r.body) ? r.body.code : undefined
    throw new Error(word(r.status === 409 && code === undefined ? { key: 'acp.session.answerClosed' } : acpRefusalMessage(r)))
  }
}

/** How often the Host's ACP sessions are looked at. */
export const ACP_WATCH_MS = 3_000

/** A row's state as a tab's status: the Host's `stateOf` (working, waiting, unknown); anything else is unknown. */
const statusOfRow = (r: AcpSessionRow): RemoteFacts['status'] => (r.state === 'working' || r.state === 'waiting' ? r.state : 'unknown')

/** Each session a look listed, with the folder it was listed through. */
export type AcpKnown = Map<string, { row: AcpSessionRow; route: string }>

/** One look at every ACP session this computer's Host holds (fix round 1, findings 1 and 7), a tab open for it or not:
 *  one `sessions-list --acp` through each folder calls go through, the tabs' own first, then `routes` (the app's
 *  project). A tab is updated from its row, never its route, and given its row's state as its status (unknown when its
 *  list failed). A session that begins waiting on a card is reported, tab or no tab, the first time it is seen so and
 *  again only after it moved on (`seen` holds each one's state between looks): while the app is attached the Host's
 *  unattended policy never acts, so nobody else tells. Answers what was listed, by id. */
export async function watchAcpSessions(o: {
  tabs: readonly AcpTabRef[]
  routes: readonly string[]
  seen: Map<string, string>
  callOf: (route: string) => AcpCall
  stopped: () => boolean
  onUpdate(tab: AcpTabRef): void
  onStatus(id: string, status: RemoteFacts['status']): void
  onWaiting(row: AcpSessionRow, route: string): void
}): Promise<AcpKnown> {
  const known: AcpKnown = new Map()
  const routes = [...new Set([...o.tabs.map((t) => t.route), ...o.routes])].filter((r) => r !== '')
  if (routes.length === 0) return known
  const listed = await Promise.all(
    routes.map(async (route) => {
      const r = await o.callOf(route)('sessions-list', { acp: true }).catch(() => null)
      return { route, rows: r?.status === 200 ? acpRowsOf(r.body) : null }
    })
  )
  if (o.stopped()) return known
  for (const { route, rows } of listed) for (const row of rows ?? []) if (!known.has(row.id)) known.set(row.id, { row, route })
  for (const tab of o.tabs) {
    const found = known.get(tab.id)
    o.onStatus(tab.id, found ? statusOfRow(found.row) : 'unknown')
    if (!found) continue
    const next = withAcpRow(tab, found.row)
    if (!sameAcpTab(tab, next)) o.onUpdate(next)
  }
  // Nothing listed: nothing is known to have moved on, so nothing is forgotten
  if (listed.every((l) => l.rows === null)) return known
  for (const id of [...o.seen.keys()]) if (!known.has(id)) o.seen.delete(id)
  for (const { row, route } of known.values()) {
    if (row.state === 'waiting' && o.seen.get(row.id) !== 'waiting') o.onWaiting(row, route)
    o.seen.set(row.id, row.state)
  }
  return known
}

/** The tab a notification's click opens for an ACP session that has none: from its row, through the folder it was listed
 *  through. Null for a session with a tab (the click shows that one), one not listed, or an id that is not ACP's. */
export function acpTabToOpen(id: string, open: ReadonlySet<string>, known: AcpKnown): AcpTabRef | null {
  if (!isAcpSessionId(id) || open.has(id)) return null
  const k = known.get(id)
  return k ? acpTabOf(k.row, k.route) : null
}

/** The Host's answer to a stop of a session that had already ended (host/remoteSessions.ts `ended`): a 409 with no code. */
const STOP_ENDED = /^session \S+ has ended$/

/** A tab's close, after its tab went (G1, fix round 2): the session ends through the Host's stop, as a Claude/Codex tab's
 *  close kills its session in the background at c102087c (closeSession). Null once it stopped or had already ended; else
 *  what refused it, or the call that failed, for the log. Never throws. */
export async function closeAcpSession(call: AcpCall, id: string): Promise<string | null> {
  try {
    const r = await call('sessions-stop', { id })
    if (r.status === 200) return null
    const b = (isRecord(r.body) ? r.body : {}) as { error?: unknown; code?: unknown }
    if (r.status === 409 && b.code === undefined && typeof b.error === 'string' && STOP_ENDED.test(b.error)) return null
    return [`${id}: ${r.status}`, typeof b.code === 'string' ? b.code : null, typeof b.error === 'string' ? b.error : null].filter((x) => x !== null).join(' ')
  } catch (err) {
    return `${id}: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** The sessions a look found running that this window never had a tab for (G2, fix round 2), each as the tab it gets in
 *  the background: one started from a shell or by an agent, as a Claude/Codex session started so gets one through
 *  session:created. `tabbed` holds every session this window had a tab for, closed ones included, so none is opened twice
 *  and none the person closed comes back by itself. One that ended or is ending is never opened. */
export function acpTabsToAdopt(known: AcpKnown, tabbed: ReadonlySet<string>): AcpTabRef[] {
  return [...known.values()].filter(({ row }) => row.alive && canEndAcp(row.lifecycle) && !tabbed.has(row.id)).map(({ row, route }) => acpTabOf(row, route))
}

/** Whether a session can be ended from its tab's menu: unless it is ending or ended (fix round 1, minor 5), a
 *  disconnected one included; one whose lifecycle is not known yet too, which the Host answers. */
export function canEndAcp(lifecycle: AcpLifecycle | null | undefined): boolean {
  return lifecycle !== 'closing' && lifecycle !== 'closed'
}
