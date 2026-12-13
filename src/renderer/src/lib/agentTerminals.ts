// The app's side of the Host's agent terminal sessions (S5b Task 9): an Antigravity or OpenCode TUI the Host runs in a pty
// of its own, opened in a session tab as a Claude or Codex terminal is, never in the bottom panel. The Host holds the
// session (`agt_<12 hex>`); main holds its pty under that same id (Task 8, ruling R6), so the tab types, sizes and reads
// output by it (`terminal.*`, `terminal:data`), and hears its state from main (`agentTerminal:state`). Its start, resume
// and stop are the Host's commands, sent through main's router as an ACP session's are (`localAcpCall`), checked against
// the folder the tab was opened through. What a refusal says is the app's own words, from its code. Node-free.
import { isAgentTerminalId, TERMINAL_PRESETS } from '../../../core/agentTerminals/ids'
import { presetOf, type ExternalReviewer } from '../../../core/settings/externalReviewers'
import { sessionTab } from '../../../core/panes/tabId'
import type { Message, MessageKey, MessageParams } from '../../../core/i18n'
import type { AgentTerminalInfo, AgentTerminalState } from '../../../core/types'
import { acpRefusalMessage, closeAcpSession, type AcpCall } from './acpSessions'
import { modelOf, sameModel } from './modelProfilesText'
import { sendAcceptingModelChange, type ModelChangeConfirm } from './modelProfileChange'
import { callErrorText } from './remoteSessions'
import { agentTerminalCodeMessage } from './spawnErrors'
import type { AgentHistoryStore } from '../../../core/agentHistory/types'
import type { AgentLimitChoice } from '../../../core/agentTerminals/limitChoice'

/** The presets that open as a terminal session (core/agentTerminals/ids.ts TERMINAL_PRESETS). */
export type AgentTerminalPreset = 'antigravity' | 'opencode'
/** The Host's word for where a session is (core/hooks/sessionState.ts SessionState, which the renderer cannot import). */
export type SessionState = AgentTerminalState['state']
export type AgentTerminalPrompt = AgentTerminalState['prompt']

/** The catalog id a terminal agent's row carries (`agent.id`, core/agents/catalog.ts), as its preset. */
const PRESET_OF_CATALOG: Readonly<Record<string, AgentTerminalPreset>> = { 'google-antigravity': 'antigravity', opencode: 'opencode' }
const STATES: ReadonlySet<string> = new Set(['working', 'waiting', 'unknown'])

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const stateOf = (s: unknown): SessionState => (typeof s === 'string' && STATES.has(s) ? (s as SessionState) : 'unknown')
/** A name a row or a push carries: a string with something in it, else none. */
const nameOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/** A row of the Host's `sessions-list --acp` for an agent terminal session (command.ts HostSession, S5b: kind `terminal`,
 *  no account, `agent.adapter` `pty`), as the app reads it. `customTitle` is the name a person gave the session (release
 *  step 7), present only while one is set; `title` is then that name too. */
export interface AgentTerminalRow {
  id: string
  kind: 'terminal'
  title: string | null
  cwd: string | null
  alive: boolean
  state: string
  agent: { id: string; instanceId: string; name: string; adapter: 'pty' }
  customTitle?: string
  /** Where the Host reads the session's facts (`sourcesOf`): its `status` is `'none'` when the launch could not wire the
   *  session's state, so no state is ever reported for it. */
  sources?: { status?: string }
  /** The session runs without permission checks (the Host's `skipsChecks`). */
  skipsChecks?: true
  /** The model profile the session started on (the Host's `model`). */
  model?: { modelProviderId: string; modelId: string }
}

/** An agent terminal session's tab as the app holds it: its tab is `key` (`sessionTab(sessionId)`). `termId` is the
 *  terminal its body types into, the session id itself (R6). `name` is the agent's registration name, the tab's label;
 *  `title` the session's, its second text. `route` is the folder its calls go through (one main allows: the folder it was
 *  started in, or the one its row was listed through), never taken from a row after the tab opened. */
export interface AgentTerminalTab {
  key: string
  sessionId: string
  termId: string
  name: string
  preset: AgentTerminalPreset
  cwd: string
  title: string | null
  alive: boolean
  state: SessionState
  prompt: AgentTerminalPrompt
  route: string
  /** The name a person gave the session (release step 7, the Host's `customTitle`), the tab's label alone while set.
   *  Absent or null for none. */
  customTitle?: string | null
  /** The Host's row says this session never reports its state (`sources.status` is `'none'`), so a send from the app can
   *  never see it free. Absent when the state is wired, even if it is not known yet. */
  statusless?: true
  /** The Host's row says the session runs without permission checks: the status bar says so. Absent otherwise. */
  skipsChecks?: true
  /** The provider and model of the profile the session runs on (the Host's `model`): the status bar says them. Absent otherwise. */
  model?: { modelProviderId: string; modelId: string }
}

/** A registration New Session › Terminal offers to open as a terminal session. */
export interface TerminalAgentChoice {
  id: string
  name: string
  preset: AgentTerminalPreset
}

/** The registrations whose preset opens as a terminal (Antigravity, OpenCode), in their order; presetOf reads a preset
 *  the way the Host does, so the app never offers one the Host refuses as UNSUPPORTED_AGENT. */
export function terminalAgentChoices(regs: readonly ExternalReviewer[]): TerminalAgentChoice[] {
  return regs.flatMap((r) => {
    const preset = presetOf(r)
    return preset !== null && TERMINAL_PRESETS.has(preset) ? [{ id: r.id, name: r.name, preset: preset as AgentTerminalPreset }] : []
  })
}

/** The agent terminal sessions of a `sessions-list` answer, each narrowed; an ACP chat, any other session and anything
 *  unreadable are left out (and acpRowsOf leaves these out in turn). */
export function agentTerminalRowsOf(body: unknown): AgentTerminalRow[] {
  if (!Array.isArray(body)) return []
  return body.filter((r): r is AgentTerminalRow => {
    if (!isRecord(r) || typeof r.id !== 'string' || !isAgentTerminalId(r.id) || r.kind !== 'terminal' || typeof r.alive !== 'boolean') return false
    const a = r.agent
    return isRecord(a) && a.adapter === 'pty' && typeof a.name === 'string' && typeof a.id === 'string' && PRESET_OF_CATALOG[a.id] !== undefined
  })
}

/** The tab for a row reached through `route` (by default the folder it was started in). Its prompt is not in a row:
 *  main's pushes say it. */
export function agentTerminalTabOf(row: AgentTerminalRow, termId: string, route: string = row.cwd ?? ''): AgentTerminalTab {
  const customTitle = nameOf(row.customTitle)
  return {
    key: sessionTab(row.id),
    sessionId: row.id,
    termId,
    name: row.agent.name,
    preset: PRESET_OF_CATALOG[row.agent.id] ?? 'antigravity',
    cwd: row.cwd ?? route,
    title: row.title,
    alive: row.alive,
    state: stateOf(row.state),
    prompt: null,
    route,
    ...(customTitle !== null ? { customTitle } : {}),
    ...(isRecord(row.sources) && row.sources.status === 'none' ? { statusless: true as const } : {}),
    ...(row.skipsChecks === true ? { skipsChecks: true as const } : {}),
    ...(modelOf(row.model) !== null ? { model: modelOf(row.model)! } : {})
  }
}

/** The tab for a pty main holds (`agentTerminal:created`, `agentTerminal.list`), from its note and its registration: live,
 *  its state not known until a push says. Null when the registration is gone or no longer opens a terminal: nothing
 *  names what to show it as. */
export function agentTerminalTabOfHeld(info: AgentTerminalInfo, regs: readonly ExternalReviewer[], route: string): AgentTerminalTab | null {
  const reg = regs.find((r) => r.id === info.agentId)
  const choice = reg ? terminalAgentChoices([reg])[0] : undefined
  if (!choice) return null
  return {
    key: sessionTab(info.id),
    sessionId: info.id,
    termId: info.id,
    name: choice.name,
    preset: choice.preset,
    cwd: info.cwd,
    title: info.title,
    alive: true,
    state: 'unknown',
    prompt: null,
    route
  }
}

const sameTab = (a: AgentTerminalTab, b: AgentTerminalTab): boolean =>
  a.key === b.key &&
  a.termId === b.termId &&
  a.name === b.name &&
  a.preset === b.preset &&
  a.cwd === b.cwd &&
  a.title === b.title &&
  a.alive === b.alive &&
  a.state === b.state &&
  a.prompt === b.prompt &&
  a.route === b.route &&
  (a.customTitle ?? null) === (b.customTitle ?? null) &&
  a.statusless === b.statusless &&
  a.skipsChecks === b.skipsChecks &&
  sameModel(a.model, b.model)

/** A tab after main's push for its session: its state, its prompt and whether it lives. A push carries the agent's title
 *  only now and then, so one without keeps the tab's; the name a person gave the session (release step 7) is set or
 *  cleared (null) by a push that carries it, and kept through one from an older Host, which does not. An OpenCode
 *  session's model profile is the same (Task 12 real run): a push sets it, or clears it with null, so the status bar
 *  follows a resume made anywhere. The tab itself when the push is another session's or changes nothing (each push is the
 *  current state: two in a row can be the same). */
export function withAgentState(tab: AgentTerminalTab, s: AgentTerminalState): AgentTerminalTab {
  if (s.id !== tab.sessionId) return tab
  const next: AgentTerminalTab = {
    ...tab,
    state: s.state,
    prompt: s.prompt,
    alive: s.alive,
    ...(s.title !== undefined ? { title: s.title } : {}),
    ...(s.customTitle !== undefined ? { customTitle: nameOf(s.customTitle) } : {})
  }
  if (s.model !== undefined) {
    const model = modelOf(s.model)
    if (model !== null) next.model = model
    else delete next.model
  }
  return sameTab(tab, next) ? tab : next
}

/** A tab after its row was read: the Host's facts of it, the folder its calls go through kept. A row with a name a person
 *  gave the session carries that name as its title too (release step 7), so the tab keeps its own title then, the one
 *  shown again once the name is cleared. */
export function withAgentRow(tab: AgentTerminalTab, row: AgentTerminalRow): AgentTerminalTab {
  if (row.id !== tab.sessionId) return tab
  const next = agentTerminalTabOf(row, tab.termId, tab.route)
  // A row says no prompt: the one a push said stays while the session still waits
  const kept = { ...next, prompt: next.alive && next.state === 'waiting' ? tab.prompt : null, ...(next.customTitle ? { title: tab.title } : {}) }
  return sameTab(tab, kept) ? tab : kept
}

/** A tab once main took its session's pty back (`agentTerminal:created`): it lives, whatever an earlier guess said. */
export function withAgentHeld(tab: AgentTerminalTab, id: string): AgentTerminalTab {
  return tab.sessionId === id && !tab.alive ? { ...tab, alive: true } : tab
}

/** A restored tab after the sync that follows a restore: the Host's row when its folder's list was read (`rows`), else,
 *  when main does not hold its pty either (`held`), nothing says it lives, so it shows as ended, with Resume, whose
 *  refusal says why if it does live after all. main taking its pty back makes it live again (withAgentHeld). */
export function agentTabAfterSync(tab: AgentTerminalTab, held: boolean, rows: readonly AgentTerminalRow[] | null): AgentTerminalTab {
  if (rows !== null) {
    const row = rows.find((r) => r.id === tab.sessionId)
    return row ? withAgentRow(tab, row) : tab
  }
  return held || !tab.alive ? tab : { ...tab, alive: false, state: 'unknown', prompt: null }
}

/** Whether an agent tab's terminal takes the keyboard as it mounts (Task 9 review, Important 1). It is mounted again on
 *  events the person did not cause (a reconnect's sweep, a resume from the CLI or another window), and one in a pane they
 *  are not in, or while they type elsewhere, must not take their keys: a waiting permission prompt would read them as its
 *  answer. So only the tab's first terminal does, in the active pane, or the one a Resume pressed in that pane brought;
 *  and neither while the app holds focus back (`held`, lib/focusHold.ts). */
export function agentBodyFocusesOnMount(o: { active: boolean; held: boolean; gen: number; resumedHere: boolean }): boolean {
  return o.active && !o.held && (o.gen === 0 || o.resumedHere)
}

/** The tabs with this one open: added once, or an open one taking its facts and keeping the folder its calls go through. */
export function openAgentTab(prev: readonly AgentTerminalTab[], tab: AgentTerminalTab): AgentTerminalTab[] {
  const open = prev.find((a) => a.sessionId === tab.sessionId)
  if (!open) return [...prev, tab]
  const next = { ...tab, route: open.route }
  // Nothing new: the same list, so nothing draws again
  return sameTab(open, next) ? (prev as AgentTerminalTab[]) : prev.map((a) => (a.sessionId === tab.sessionId ? next : a))
}

/** What the tab bar draws for an agent terminal: the agent's name as its label, the session's title as its second text, a
 *  spinner while it works, a mark while it waits on a permission or a question, struck through once it ended. */
export function agentTabDraw(tab: AgentTerminalTab): { title: string; hint: string | null; busy: boolean; exited: boolean; needsYou: AgentTerminalPrompt } {
  return {
    title: tab.name,
    hint: tab.title || null,
    busy: tab.alive && tab.state === 'working',
    exited: !tab.alive,
    needsYou: tab.alive && tab.state === 'waiting' ? tab.prompt : null
  }
}

/** What an agent session's tab shows as its name (release step 7), terminal or chat alike in its rule: the name a person
 *  gave it alone, else the label of its agent's item in New Session's account list (R16) with the session's title after
 *  it, quieter. `t` is the app's words. */
export function agentTabLabel(
  tab: { customTitle?: string | null; title: string | null; name: string },
  t: (key: MessageKey, params?: MessageParams) => string
): { title: string; hint: string | null } {
  if (tab.customTitle) return { title: tab.customTitle, hint: null }
  return { title: t('session.pick.agentAccount', { name: tab.name }), hint: tab.title || null }
}

/** What an agent session's tab editor starts from (release step 7), terminal or chat: the name a person gave it, else the
 *  session's title, else nothing; never the agent's label, which is no name of the session. */
export function agentRenameValue(tab: { customTitle?: string | null; title: string | null }): string {
  return tab.customTitle || tab.title || ''
}

/** A name for an agent session (release step 7), terminal or chat: the Host's `agent-rename` through the folder its tab's
 *  calls go through (`call`), with the text as typed; the Host normalizes it, and blank clears it. The name the Host kept
 *  (null once cleared), or why not, in the app's words: a refusal from its code (`words`, `agent` naming the session's
 *  agent where the answer does not), or a call that failed before any Host answered, in its own. Never throws. */
export async function renameAgentSession(
  call: AcpCall,
  id: string,
  title: string,
  o: { agent: string | null; words: (m: Message) => string }
): Promise<{ customTitle: string | null } | { error: string }> {
  try {
    const r = await call('agent-rename', { id, title })
    if (r.status === 200) return { customTitle: nameOf((r.body as { title?: unknown } | null)?.title) }
    return { error: o.words(agentTerminalRefusalMessage(r, { agent: o.agent })) }
  } catch (err) {
    return { error: callErrorText(err) }
  }
}

/** The session's own title once its name was cleared (release step 7, fix round 1), for a tab that holds the name as its
 *  title: one opened from a row that carried a name (a resume, a tab adopted after the rename), since a named row's title
 *  is the name. Read from its row once, through the folder its calls go through (`call`), so the tab shows what a
 *  never-named tab of the session shows; null when the session has no title. Undefined, and nothing read, for a tab
 *  whose title is its own; undefined too when the row cannot say (the list failed, the session is not in it, or it
 *  carries a name again), and the tab keeps its title. Never throws. */
export async function agentTitleAfterClear(call: AcpCall, id: string, tab: { title: string | null; customTitle?: string | null }): Promise<string | null | undefined> {
  if (!tab.customTitle || tab.title !== tab.customTitle) return undefined
  const r = await call('sessions-list', { acp: true }).catch(() => null)
  const row = r?.status === 200 && Array.isArray(r.body) ? (r.body as unknown[]).find((x) => isRecord(x) && x.id === id) : undefined
  if (!isRecord(row) || nameOf(row.customTitle) !== null) return undefined
  return nameOf(row.title)
}

/** A tab, terminal or chat, after a rename the Host took (release step 7): the name it kept (null once cleared), and the
 *  session's own title when a clear read it (agentTitleAfterClear; undefined keeps the tab's). The tab itself when
 *  nothing changes, so nothing draws again. */
export function withAgentName<T extends { title: string | null; customTitle?: string | null }>(tab: T, customTitle: string | null, title?: string | null): T {
  const nextTitle = title === undefined ? tab.title : title
  if ((tab.customTitle ?? null) === customTitle && tab.title === nextTitle) return tab
  return { ...tab, customTitle, title: nextTitle }
}

/** `sessions-create --agent <ext> --kind terminal` as New Session sends it: the folder, and a title only when given. No
 *  prompt: a terminal agent starts without one (Task 7), and the person types the first in its screen. The form's "권한
 *  확인 없이 실행" (release step 5, Task 7a) goes either way it is given: unticked, the session asks even under the
 *  app-wide bypass. */
export function createAgentTerminalArgs(f: {
  agentId: string
  cwd: string
  title: string
  slack?: boolean
  bypassPermissions?: boolean
  /** A past conversation of the agent to start on (History's 이어서 열기): its id and the store it lives in, together. */
  conversation?: string
  conversationStore?: AgentHistoryStore
  /** The Antigravity limit auto-resume choice (release step 9, preview): sent only when set; a blank text is left out. */
  limitResume?: AgentLimitChoice
  /** The model profile an OpenCode start runs on (`mp_` id): sent only when it is a non-empty string. */
  modelProfile?: string
}): Record<string, unknown> {
  const title = f.title.trim()
  const limitText = f.limitResume?.prompt?.trim()
  return {
    agent: f.agentId,
    kind: 'terminal',
    cwd: f.cwd,
    ...(title ? { title } : {}),
    ...(f.slack === true ? { slack: true } : {}),
    ...(typeof f.bypassPermissions === 'boolean' ? { bypassPermissions: f.bypassPermissions } : {}),
    ...(f.conversation !== undefined && f.conversationStore !== undefined ? { conversation: f.conversation, conversationStore: f.conversationStore } : {}),
    ...(f.limitResume !== undefined ? { limitResume: limitText ? { prompt: limitText } : {} } : {}),
    ...(typeof f.modelProfile === 'string' && f.modelProfile !== '' ? { modelProfile: f.modelProfile } : {})
  }
}

/** The `limitResume` a start carries: only where the row is offered (an Antigravity terminal) and ticked, with the typed text
 *  (createAgentTerminalArgs drops a blank one). Anything else sends none, whatever was ticked before. */
export function limitResumeFields(offered: boolean, on: boolean, prompt: string): { limitResume?: AgentLimitChoice } {
  return offered && on ? { limitResume: { prompt } } : {}
}

/** What a refusal of an agent terminal session's command says, in the app's words: its own codes (UNSUPPORTED_AGENT,
 *  NO_CONVERSATION, BUSY), then an agent session's (Enforce, the sandbox, the folder, a failed start, the Host down, the
 *  session gone). `agent` names the session's agent where the answer does not. */
export function agentTerminalRefusalMessage(r: { status: number; body: unknown }, o: { agent?: string | null; model?: string }): Message {
  return agentTerminalCodeMessage(r, o.agent ?? '') ?? acpRefusalMessage(r, { agent: o.agent ?? null, ...(o.model !== undefined ? { model: o.model } : {}) })
}

/** A start from New Session through the folder picked (`call`, one main allows): its tab, or the refusal in the app's
 *  words. A call that failed before any Host answered throws, its own words. */
export async function startAgentTerminal(
  call: AcpCall,
  f: { agentId: string; cwd: string; title: string; agentName: string; slack?: boolean; bypassPermissions?: boolean; limitResume?: AgentLimitChoice; modelProfile?: string; modelId?: string }
): Promise<{ tab: AgentTerminalTab } | { refusal: Message }> {
  return sendAgentTerminalCreate(call, createAgentTerminalArgs(f), f)
}

/** `sessions-create` with its args already built (a start on a past conversation builds its own): the tab or the refusal.
 *  With `confirm` (a start on a past conversation, from History), a model profile that changed since the conversation was
 *  last open is put to the person (modelProfileChange.ts): the start goes again accepting it when they agree, and is
 *  `canceled` when they do not. */
export async function sendAgentTerminalCreate(
  call: AcpCall,
  args: Record<string, unknown>,
  f: { cwd: string; agentName: string; modelId?: string }
): Promise<{ tab: AgentTerminalTab } | { refusal: Message }>
export async function sendAgentTerminalCreate(
  call: AcpCall,
  args: Record<string, unknown>,
  f: { cwd: string; agentName: string; modelId?: string },
  confirm: ModelChangeConfirm
): Promise<{ tab: AgentTerminalTab } | { refusal: Message } | { canceled: true }>
export async function sendAgentTerminalCreate(
  call: AcpCall,
  args: Record<string, unknown>,
  f: { cwd: string; agentName: string; modelId?: string },
  confirm?: ModelChangeConfirm
): Promise<{ tab: AgentTerminalTab } | { refusal: Message } | { canceled: true }> {
  const send = async (extra: { acceptModelChange?: true }): Promise<{ status: number; body: unknown }> => {
    const sent: Record<string, unknown> = { ...args, ...extra }
    const first = await call('sessions-create', sent)
    // A dialog that still reads the registration as Antigravity after it was edited to another agent sends a limit-resume
    // choice the Host refuses: the start goes again without it, as the Host's own coordinator start does (agentCoordinator)
    if (sent.limitResume !== undefined && first.status === 409 && isRecord(first.body) && first.body.code === 'LIMIT_RESUME_UNSUPPORTED') {
      const { limitResume: _dropped, ...without } = sent
      return call('sessions-create', without)
    }
    return first
  }
  const r = await sendAcceptingModelChange(send, confirm)
  if (r === 'canceled') return { canceled: true }
  const [row] = r.status === 200 ? agentTerminalRowsOf([r.body]) : []
  // Its calls go through the folder it was started in
  if (row) return { tab: agentTerminalTabOf(row, row.id, f.cwd) }
  return { refusal: agentTerminalRefusalMessage(r, { agent: f.agentName, ...(f.modelId !== undefined ? { model: f.modelId } : {}) }) }
}

/** The Host's row of one agent terminal session, read from its folder's list (`sessions-list`, `acp: true`) for a tab
 *  adopted after startup, whose row no create or resume answered: null when the list was refused, could not be read or
 *  holds no such session, and the tab then stays as it is. */
export async function readAgentRow(call: AcpCall, id: string): Promise<AgentTerminalRow | null> {
  const r = await call('sessions-list', { acp: true }).catch(() => null)
  if (r?.status !== 200) return null
  return agentTerminalRowsOf(r.body).find((x) => x.id === id) ?? null
}

/** An ended session started again on its own conversation (`sessions-resume`): its row, or the refusal in the app's
 *  words (NO_CONVERSATION when its agent never reported one). With `confirm`, a model profile that changed since the
 *  session started is put to the person (modelProfileChange.ts): the resume goes again accepting it when they agree, and
 *  is `canceled`, with nothing more to say, when they do not. */
export async function resumeAgentTerminal(
  call: AcpCall,
  tab: AgentTerminalTab,
  confirm?: ModelChangeConfirm
): Promise<{ row: AgentTerminalRow } | { refusal: Message } | { canceled: true }> {
  const r = await sendAcceptingModelChange((extra) => call('sessions-resume', { id: tab.sessionId, ...extra }), confirm)
  if (r === 'canceled') return { canceled: true }
  const [row] = r.status === 200 ? agentTerminalRowsOf([r.body]) : []
  if (row) return { row }
  return { refusal: agentTerminalRefusalMessage(r, { agent: tab.name }) }
}

/** The Host's answer to a stop of a session that had already ended (host/remoteSessions.ts `ended`): a 409 with no code. */
const ENDED = /^session \S+ has ended$/

/** The session's end through the Host's stop (`sessions-stop`), never `terminal.close`: null once stopped, or when it
 *  had already ended (what was asked; closing its tab says nothing), else the refusal in the app's words. */
export async function stopAgentTerminal(call: AcpCall, tab: AgentTerminalTab): Promise<Message | null> {
  const r = await call('sessions-stop', { id: tab.sessionId })
  if (r.status === 200) return null
  const b = (r.body ?? {}) as { error?: unknown; code?: unknown }
  if (r.status === 409 && b.code === undefined && typeof b.error === 'string' && ENDED.test(b.error)) return null
  return agentTerminalRefusalMessage(r, { agent: tab.name })
}

/** A tab's close and its End session (final review, Important 1): the session's end through stopAgentTerminal. Null once
 *  it stopped or had already ended, and only then may a closed tab go. Anything else is what its head row says, since the
 *  agent still runs and End must be there to press again: a refusal in the app's words (`words`; main refusing the folder
 *  the tab's calls go through included), or a call that failed before any Host answered, in its own. */
export async function endAgentTerminal(call: AcpCall, tab: AgentTerminalTab, words: (m: Message) => string): Promise<string | null> {
  try {
    const refusal = await stopAgentTerminal(call, tab)
    return refusal === null ? null : words(refusal)
  } catch (err) {
    return callErrorText(err)
  }
}

/** A tab's close, after its tab went (round 3, G5): the session ends through the Host's stop in the background, as a
 *  Claude/Codex terminal tab's close kills its session at c102087c (closeSession) and as a chat tab's close ends its own
 *  (closeAcpSession, the same stop read the same way). Sent whatever the tab last heard of it (round 3 fix round, H8), so
 *  a Host that no longer holds the session (404) has nothing to end either. Null once it stopped, had already ended or is
 *  not held; else what refused it, or the call that failed, for the log. Never throws. */
export const closeAgentTerminal = (call: AcpCall, tab: AgentTerminalTab): Promise<string | null> =>
  closeAcpSession(async (cmd, args) => {
    const r = await call(cmd, args)
    return r.status === 404 ? { status: 200, body: {} } : r
  }, tab.sessionId)

/** What an end was refused for, kept only for a tab that is open and whose session runs: one that ended, or whose tab
 *  went, has nothing left to end. The same object when nothing goes, so nothing draws again. */
export function agentEndErrorsOf(errors: Readonly<Record<string, string>>, tabs: readonly AgentTerminalTab[]): Record<string, string> {
  const live = new Set(tabs.filter((a) => a.alive).map((a) => a.sessionId))
  const ids = Object.keys(errors)
  if (ids.every((id) => live.has(id))) return errors as Record<string, string>
  return Object.fromEntries(ids.filter((id) => live.has(id)).map((id) => [id, errors[id]]))
}
