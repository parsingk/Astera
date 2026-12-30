// The agent sessions this Host holds, as `astera sessions` sees them (CLI phase C): the answers to
// `listSessions`, `readSession` and `sendSession` in the command layer, out of the two registries.
//
// **Every id here is the app's id for the session, never the Host's id for the process.** The app
// mints a pty id of its own at spawn (main/host/ptyFactory.ts) and carries the session id in the
// note, as `meta.id` — that is `ASTERA_SESSION` inside the session and a Dispatch's `sessionId`, the
// id a person or an agent already has. So every lookup goes through the note.
//
// **Which notes are sessions.** Five kinds reach the Host (core/host/protocol.ts `PtyMeta`):
// - `session` — an agent CLI in a pty (core/sessions/manager.ts). Listed, as `terminal`.
// - `chat` — a chat session's line process, in the other registry (core/chat/manager.ts). Listed.
// - `agent` — a registered agent's terminal session the Host started (host/agentTerminals.ts). Listed as `terminal`,
//   from that manager's own rows (`agentTerminals`), which know its agent and its sources; never from the note. Read and
//   typed into through its note, as a `session` pty is; its screen is read redacted (redactedScreen), since its agent
//   was handed its registration's secret values and can print them.
// - `terminal` — a plain shell tab (main/terminalManager.ts): no account, no agent. Not listed.
// - `run` — a run configuration's process (main/runManager.ts), a build or a server. Not listed.
//
// Imports nothing outside core but `@xterm/headless`, for the reason registry.ts gives: this bundles
// into the Host. The emulator is the one package here, and it is why `read` is a screen — see
// `render`. It is loaded by the first read rather than when the Host starts, so a checkout missing it
// fails that command instead of taking down the Host every terminal runs on.
//
// **`state` comes from the hook event files** the capture script appends under the profile
// (core/hooks/sessionState.ts says what each event means). Read only: the agent CLI writes them and
// the app drains them; the Host opens each for reading and never writes, moves or deletes one. An agent
// terminal session's state and turn are its manager's (agy's OSC 7501 records, OpenCode's status plugin):
// its rows carry the state, and `sessionTurn` asks it.
//
// **A chat session is read from the file its agent CLI writes and typed into in the app's own bytes**
// (CLI phase D4). The file is the conversation view's source (core/sessions/chatRead.ts), found the way
// the app finds it: a Claude transcript under the account's configDir by the thread id in the note,
// a Codex rollout at the path in the note. A turn is the app adapter's own line (`encodeUserTurn`,
// `turn/start`). Whether the Host writes it at all, or the app does, is orchDeps' decision (`chatSend`).
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { AgentTerminalsPort, HostSession, SendGuard, SessionScreen, SessionSources } from '../core/orchestration/command'
import { TERMINAL_PRESETS } from '../core/agentTerminals/ids'
import { isAgentHistoryKind } from '../core/agentHistory/types'
import type { TerminalLaunch } from '../core/agentTerminals/launch'
import type { PresetKey } from '../core/settings/externalReviewers'
import { hookEventsFileIn, latestEventLine, latestEventPrompt, sessionStateOf, type SessionState } from '../core/hooks/sessionState'
import { hookEventAt } from '../core/hooks/eventTime'
import type { PtyEntry } from '../core/host/protocol'
import type { Account } from '../core/types'
import { ptyDriver } from '../core/sessions/sessionDriver'
import type { CodexTurns } from '../core/sessions/codexTurn'
import { codexAskOf, type CodexAsk } from '../core/sessions/codexAsk'
import { tailLines } from '../core/rolling/tailLines'
import { agentProfileIdOf, sandboxedOf } from '../core/sessions/noteInfo'
import { readChatTurns, type ChatTurn } from '../core/sessions/chatRead'
import { findClaudeTranscript } from '../core/history/strategies/claude'
import { encodeUserTurn } from '../core/chat/claudeProtocol'
import { encodeRequest, turnStartParams } from '../core/chat/codexProtocol'
import { redactSecrets } from '../core/remote/redact'
import type { PtyRegistry } from './registry'
import type { ProcRegistry } from './procRegistry'

/** What the command layer is handed, and what orchDeps builds `chatSend` from. `Required`, because
 *  the Host always has them. */
export interface HostSessions {
  listSessions(): Promise<HostSession[]>
  /** One session by its id, or null; the same row `listSessions` has for it, computed for it alone. */
  sessionById?(id: string): Promise<HostSession | null>
  readSession(id: string, lines: number): Promise<SessionScreen>
  /** `by.person`: a person sent it (a person's `sessions send`), written as a person's, so its Enter is a person's
   *  prompt (observe deferred fix round 2, Minor b); otherwise it is the Host's own typing. `guard` is asked when the
   *  sends before this one are done, right before the first byte: what it answers is given back and nothing is typed. */
  sendSession(id: string, text: string, enter: boolean, by?: { person: true }, guard?: SendGuard): ReturnType<SendGuard>
  /** A chat session's last `turns` turns, oldest first; `[]` when there is no file to read yet. */
  readChat(id: string, turns: number): Promise<ChatTurn[]>
  /** One turn written to a chat session's process, in the bytes the app's adapter writes. **Not
   *  queued by itself**: orchDeps runs it inside `serial`, beside the route that asks the app instead,
   *  so both routes share one order. Rejects, writing nothing, when it cannot be written: no Codex
   *  thread yet, a provider it does not know, a session that has ended. `beforeWrite` runs right
   *  before the bytes go out, after every check, and never on a refusal: orchDeps passes the receipt
   *  mark there, so a send that wrote nothing leaves no receipt. `by.person`: a person sent it, and its line is written
   *  as a person's (observe deferred fix round 2, Minor b). */
  sendChat(id: string, text: string, beforeWrite?: () => void, by?: { person: true }): Promise<void>
  /** Runs `run` after every earlier `serial` call for the same session id has settled. A rejection
   *  is the caller's and does not hold up the next one. */
  serial<T>(id: string, run: () => Promise<T>): Promise<T>
  /** A terminal session's turn, for `sessions send --wait` (CLI spec §15): `state` exactly as `sessions
   *  list` reads it, and when it is `waiting`, whether that is a prompt a person must answer
   *  (`hookEventPrompt`). `since` (epoch ms) is when the send began: an event stamped before it is from
   *  the turn before, however late it landed, and reads `unknown`. null for a session this Host does not
   *  hold. Optional so a Host double that never waits need not have it. */
  sessionTurn?(id: string, since?: number): Promise<SessionTurn | null>
  /** What a Codex terminal asks a permission for, where that is known (core/sessions/codexAsk.ts); null for any other. */
  askingOf?(id: string): Promise<CodexAsk | null>
}

/** One terminal session's turn, as `sessionTurn` reads it. */
export interface SessionTurn {
  alive: boolean
  state: SessionState
  prompt: 'permission' | 'question' | null
}

/** A note key as the app wrote it, or `null` — the note is the app's, and nothing checks its keys. */
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)

const NO_SOURCES: SessionSources = { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' }

/** X1-06's matrix: where the Host reads each fact, by provider and kind. An unknown provider has no source. An agent
 *  terminal session (S5b, `agent`) has no provider: its status and prompt come from agy's OSC 7501 records or OpenCode's
 *  status plugin, unless its launch could not wire them (`status: 'none'`), and agy's usage from its statusLine. Its
 *  conversation is where the agent keeps it (core/agentHistory), which of a plugin's agent nothing says. */
export function sourcesOf(
  kind: HostSession['kind'],
  provider: 'claude' | 'codex' | undefined,
  agent?: { preset: PresetKey | 'plugin'; status: TerminalLaunch['status'] }
): SessionSources {
  if (agent !== undefined) {
    const wired = agent.status !== 'none'
    const conversation = isAgentHistoryKind(agent.preset) ? 'store' : 'none'
    if (agent.preset === 'antigravity')
      return { status: wired ? 'osc7501' : 'none', prompt: wired ? 'osc7501' : 'none', usage: 'agent-statusline', conversation }
    if (agent.preset === 'opencode') {
      // 2.x says its state in OSC 7501 itself; 1.x through Astera's plugin
      const source = agent.status === 'osc7501' ? 'osc7501' : 'plugin'
      return { status: wired ? source : 'none', prompt: wired ? source : 'none', usage: 'none', conversation }
    }
    // Every other agent that opens in a terminal says its state there itself
    return { ...NO_SOURCES, ...(wired && (agent.preset === 'plugin' || TERMINAL_PRESETS.has(agent.preset)) ? { status: 'osc7501', prompt: 'osc7501' } : {}), conversation }
  }
  if (provider === undefined) return { ...NO_SOURCES }
  if (kind === 'chat') return { status: 'chat', prompt: 'chat', usage: provider === 'claude' ? 'chat' : 'none', conversation: 'chat' }
  return provider === 'claude'
    ? { status: 'hooks', prompt: 'hooks', usage: 'statusline', conversation: 'transcript' }
    : { status: 'rollout', prompt: 'osc7501', usage: 'rollout', conversation: 'rollout' }
}

const rowOf = (e: PtyEntry, kind: HostSession['kind'], state: SessionState, providers: ReadonlyMap<string, 'claude' | 'codex'>): HostSession => {
  const restore = e.meta?.restore ?? {}
  const accountId = text(restore.accountId)
  const provider = accountId === null ? undefined : providers.get(accountId)
  const rolledFrom = text(restore.rolledFrom)
  const agentProfileId = agentProfileIdOf(restore)
  return {
    id: e.meta!.id,
    kind,
    title: text(restore.title),
    accountId,
    cwd: text(restore.cwd),
    alive: e.alive,
    state,
    // Phase 9a (N13, X1-06): what a controller needs to show and drive the row.
    ...(kind === 'terminal' ? { ptyId: e.id } : { procId: e.id }),
    ...(provider ? { provider } : {}),
    ...(rolledFrom !== null ? { rolledFrom } : {}),
    ...(agentProfileId !== undefined ? { agentProfileId } : {}),
    // In its CLI's sandbox, and what protection that is, read by the rule the app reads the note by
    ...sandboxedOf(restore),
    sources: sourcesOf(kind, provider)
  }
}

/** How much of the end of a file the first read takes. Most events are a few hundred bytes; a Write's
 *  PreToolUse carries the file it writes, so the window doubles until it holds the whole last line.
 *  The whole lines in the window are the ones the stamp can reorder: two captures land out of order
 *  within a fraction of a second, so the lines that can swap are the last few, well inside it. */
const TAIL_WINDOW = 16 * 1024

/**
 * The line of the event that happened last in a hook event file, and when the file was last written;
 * null when there is no file, nothing in it, or a last line still being written. The capture appends
 * each payload and its newline in one write, so a file that does not end in a newline has an event
 * arriving right now — the lines before it are no longer the latest, and there is no answer to give
 * yet. Which of the window's whole lines happened last is core's rule (`latestEventLine`): the
 * async hooks can land out of order, and the capture's stamp says which came first.
 *
 * Never rejects: a file that cannot be read is a session with no signal, not a failed `list`.
 */
async function latestEvent(file: string): Promise<{ line: string; at: number; prompt: 'permission' | 'question' | null } | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(file, 'r')
    const { size, mtimeMs } = await handle.stat()
    for (let want = TAIL_WINDOW; ; want *= 2) {
      const start = Math.max(0, size - want)
      const buf = Buffer.alloc(size - start)
      await handle.read(buf, 0, buf.length, start)
      if (buf.length === 0 || buf[buf.length - 1] !== 0x0a) return null
      // A negative offset would count from the end and find the last newline again.
      const before = buf.length < 2 ? -1 : buf.lastIndexOf(0x0a, buf.length - 2)
      // The last line starts inside the window, or the window is the whole file. The window's first
      // line is cut off unless the window starts at the top of the file.
      if (before !== -1 || start === 0) {
        const lines = buf.subarray(0, buf.length - 1).toString('utf8').split('\n')
        if (start !== 0) lines.shift()
        // The prompt from the window's lines, not the last one alone (R3 re-check: a question's permission notification)
        return { line: latestEventLine(lines) ?? '', at: mtimeMs, prompt: latestEventPrompt(lines) }
      }
    }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** What `sessions read` answers for a pty that has nothing to show: no screen and nothing above it, at its size. The
 *  screen itself comes from the pty's live terminal (registry.ts `readScreen`, liveTerminal.ts). */
function emptyScreen(size: { cols: number; rows: number }): SessionScreen {
  return { ...size, screen: [], scrollback: [], screenWrapped: [], scrollbackWrapped: [] }
}

/** An agent terminal's screen as `sessions read` answers it, with what redactSecrets takes out gone, every secret value
 *  this Host handed to an agent (launchGate.ts) first: the agent's own output can print one. A line wider than the tab sits
 *  on several rows, so the rows its wrap marks join are redacted as one line and laid back over them at their own lengths
 *  (the last takes what is left), the row count and order kept; each row is redacted on its own as well. Not caught: a
 *  value a TUI wraps itself (no mark), one with a space where the line wrapped (a row's trailing spaces are trimmed), and
 *  the tail of one that starts above the rows read. */
export function redactedScreen(s: SessionScreen): SessionScreen {
  const rows = [...s.scrollback, ...s.screen]
  const marks = s.scrollbackWrapped !== undefined && s.screenWrapped !== undefined ? [...s.scrollbackWrapped, ...s.screenWrapped] : []
  const joins = marks.length === rows.length
  const out: string[] = []
  for (let i = 0; i < rows.length; ) {
    let end = i + 1
    while (joins && end < rows.length && marks[end]) end++
    const parts = rows.slice(i, end)
    const line = parts.join('')
    const clean = redactSecrets(line)
    if (clean === line) out.push(...parts)
    else {
      let at = 0
      parts.forEach((p, k) => {
        const take = k === parts.length - 1 ? Math.max(0, clean.length - at) : p.length
        out.push(clean.slice(at, at + take).trimEnd())
        at += take
      })
    }
    i = end
  }
  const kept = out.map(redactSecrets)
  return { ...s, scrollback: kept.slice(0, s.scrollback.length), screen: kept.slice(s.scrollback.length) }
}

/** Whether that turn shows a person something to answer now: a permission, a question, a menu the CLI opened by itself. */
export const asksPerson = (t: SessionTurn | null): boolean => t !== null && t.alive && t.state === 'waiting' && t.prompt !== null

export function registrySessions(a: {
  ptys: Pick<PtyRegistry, 'list' | 'buffer' | 'write' | 'size' | 'lastWrite' | 'lastOutput' | 'readScreen'>
  procs: Pick<ProcRegistry, 'list' | 'write'>
  /** The profile's hook-events folder (core/hooks/sessionState.ts `hookEventsDirIn`). */
  hookEventsDir: string
  /** The profile's accounts, `configDir` included (core/accounts/accountsFile.ts
   *  `readAccountEntries`): a Claude chat transcript lives under its account's folder. */
  accounts(): Promise<Account[]>
  /** The JSON-RPC id of a Codex turn the Host writes. Test injection; the wiring leaves it out. */
  mintId?: () => string
  /** The Host's agent terminal sessions (S5b): their rows are listed after the registries', and found by id; their turn
   *  is the manager's. */
  agentTerminals?: Pick<AgentTerminalsPort, 'list' | 'turnOf'>
  /** What a Codex terminal is doing (codexTurns.ts); without it a Codex session's state is unknown. */
  codexTurns?: Pick<CodexTurns, 'turnOf' | 'askedSince'>
}): HostSessions & Required<Pick<HostSessions, 'sessionTurn' | 'askingOf'>> {
  const mintId = a.mintId ?? (() => `astera-host-${randomUUID()}`)
  /** The pty behind an agent session's id — only an agent session's, so a shell tab's id is nobody: an agent CLI's on an
   *  account (`session`), or an agent terminal session's (`agent`, S5b), read and typed into the same way. */
  /** The session's pty: the live one, else the one opened last. A roll keeps the session id and opens a new pty, and so
   *  does an agent terminal's resume, and an ended pty is now readable for a while (Phase 8), so the first match could be
   *  the old one. */
  const ptyEntryOf = (id: string): PtyEntry | null => {
    const all = a.ptys.list().filter((e) => (e.meta?.kind === 'session' || e.meta?.kind === 'agent') && e.meta.id === id)
    return [...all].reverse().find((e) => e.alive) ?? all[all.length - 1] ?? null
  }
  const ptyOf = (id: string): string | null => ptyEntryOf(id)?.id ?? null

  /** A chat session's line process by the app's id: the live one when an ended process and its
   *  replacement share the id (`respawnWithBypass`), as `listSessions` picks. */
  const chatOf = (id: string): PtyEntry | null => {
    const all = a.procs.list().filter((e) => e.meta?.kind === 'chat' && e.meta.id === id)
    return all.find((e) => e.alive) ?? all[0] ?? null
  }

  /** One delivery at a time per session: the text-then-Enter pair is two writes with a wait between them
   *  (untilEnter), and a second sender inside that window would put its text between them. Only what goes through here
   *  is ordered — the app's own writes reach the pty directly. */
  const queues = new Map<string, Promise<unknown>>()
  const serial = <T>(id: string, run: () => Promise<T>): Promise<T> => {
    // Run at once when nothing is queued, so the first write is not deferred a turn for nothing.
    const prev = queues.get(id)
    const p = prev ? prev.then(run) : run()
    const settled = p.catch(() => {})
    queues.set(id, settled)
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id)
    })
    return p
  }
  const deliver = async (id: string, value: string, enter: boolean, by?: { person: true }, guard?: SendGuard): Promise<Awaited<ReturnType<SendGuard>>> => {
    const pty = ptyOf(id)
    if (pty === null) return null
    const write = (_: string, data: string): void => a.ptys.write(pty, data, by)
    // 붙여 넣고 Enter — 앱의 스케줄러·롤링·Slack 이 쓰는 그 약속 그대로다(ptyDriver). Enter 는 에이전트가 글자를 다
    // 그리고 조용해진 뒤에 간다: Codex 는 긴 글자의 끝 120ms 안에 온 Enter 를 삼킨다(openai/codex#56982).
    let held: Awaited<ReturnType<SendGuard>> = null
    const mayEnter = guard && (async () => !(held = (await guard(await turnOf(id, { typed: true }))) ?? null))
    if (enter) await ptyDriver({ write, lastOutputAt: () => a.ptys.lastOutput(pty), ...(mayEnter ? { mayEnter } : {}) }).deliver(id, value)
    else write(id, value)
    return held
  }

  /** Of each account asked about, whether it is a Codex account: an account's vendor never changes. */
  const codexAccounts = new Map<string, boolean>()
  const isCodex = async (e: PtyEntry): Promise<boolean> => {
    const accountId = text(e.meta?.restore?.accountId)
    if (accountId === null) return false
    const known = codexAccounts.get(accountId)
    if (known !== undefined) return known
    const account = (await a.accounts().catch(() => [] as Account[])).find((x) => x.id === accountId)
    if (account) codexAccounts.set(accountId, account.provider === 'codex')
    return account?.provider === 'codex'
  }

  /** A live terminal session's turn: a Codex one's from what it says and writes itself, every other's from its hook
   *  events. A Codex session's hook file holds only what it asks (core/sessions/codexHooks.ts). */
  const liveTurnOf = async (e: PtyEntry, o: { since?: number; typed?: true } = {}): Promise<Omit<SessionTurn, 'alive'>> => {
    const { since } = o
    const lastInputAt = o.typed ? null : a.ptys.lastWrite(e.id)
    if (a.codexTurns && (await isCodex(e))) {
      const { state, prompt, at } = await a.codexTurns.turnOf(e.id, lastInputAt)
      // A turn that ended before the send is not the one it started
      return since !== undefined && at !== null && at < since ? { state: 'unknown', prompt: null } : { state, prompt }
    }
    const last = await latestEvent(hookEventsFileIn(a.hookEventsDir, e.meta!.id))
    let state = sessionStateOf({ lastLine: last?.line ?? null, eventAt: last?.at ?? null, lastInputAt })
    let payload: unknown = null
    try {
      payload = last ? JSON.parse(last.line) : null
    } catch {
      payload = null
    }
    // The capture's own stamp says when the hook ran. One from before the send belongs to the turn
    // before, even when it landed after the input (the async hooks land out of order).
    const at = hookEventAt(payload)
    if (since !== undefined && at !== null && at < since) state = 'unknown'
    return { state, prompt: state === 'waiting' ? (last?.prompt ?? null) : null }
  }

  /** How a terminal session's turn stands. `typed`: a text was just typed into it, and what it said for itself is asked,
   *  where any typing after its last event leaves it unknown. */
  const turnOf = async (id: string, o: { since?: number; typed?: true } = {}): Promise<SessionTurn | null> => {
    const all = a.ptys.list().filter((e) => e.meta?.kind === 'session' && e.meta.id === id)
    const e = all.find((x) => x.alive) ?? all[0]
    // Not a hook session: an agent terminal's, read from its manager by the same rule for `since`, or nobody's
    if (!e) return a.agentTerminals?.turnOf(id, o.since) ?? null
    if (!e.alive) return { alive: false, state: 'unknown', prompt: null }
    return { alive: true, ...(await liveTurnOf(e, o)) }
  }

  /** A terminal session's state. A chat session is a line process whose status is in its protocol, read by the app's
   *  adapter, not here. */
  const stateOf = async (e: PtyEntry): Promise<SessionState> => (e.alive ? (await liveTurnOf(e)).state : 'unknown')

  return {
    // One session's row, building nothing for the others (performance audit H4: a remote keystroke names one).
    sessionById: async (id) => {
      const terminals = a.ptys.list().filter((e) => e.meta?.kind === 'session' && e.meta.id === id)
      const chats = a.procs.list().filter((e) => e.meta?.kind === 'chat' && e.meta.id === id)
      if (terminals.length === 0 && chats.length === 0) return a.agentTerminals?.list().find((r) => r.id === id) ?? null
      const [states, accounts] = await Promise.all([Promise.all(terminals.map(stateOf)), a.accounts().catch(() => [] as Account[])])
      const providers = new Map(accounts.map((x) => [x.id, x.provider ?? 'claude'] as const))
      const rows = [...terminals.map((e, i) => rowOf(e, 'terminal', states[i], providers)), ...chats.map((e) => rowOf(e, 'chat', 'unknown', providers))]
      // The live one, as the list keeps it.
      return rows.find((r) => r.alive) ?? rows[0]
    },
    listSessions: async () => {
      const terminals = a.ptys.list().filter((e) => e.meta?.kind === 'session')
      const [states, accounts] = await Promise.all([Promise.all(terminals.map(stateOf)), a.accounts().catch(() => [] as Account[])])
      // An account with no provider field is a Claude account (core/types.ts Account.provider).
      const providers = new Map(accounts.map((x) => [x.id, x.provider ?? 'claude'] as const))
      const rows = [
        ...terminals.map((e, i) => rowOf(e, 'terminal', states[i], providers)),
        ...a.procs.list().filter((e) => e.meta?.kind === 'chat').map((e) => rowOf(e, 'chat', 'unknown', providers))
      ]
      // **One id, one row, and the live one.** `ChatManager.respawnWithBypass` spawns again under the
      // same note, so an ended process and its replacement can share an id.
      const byId = new Map<string, HostSession>()
      for (const r of rows) {
        const had = byId.get(r.id)
        if (!had || (!had.alive && r.alive)) byId.set(r.id, r)
      }
      return [...byId.values(), ...(a.agentTerminals?.list() ?? [])]
    },
    readSession: (id, lines) => {
      const entry = ptyEntryOf(id)
      const pty = entry?.id ?? null
      const size = (pty === null ? null : a.ptys.size(pty)) ?? { cols: 80, rows: 24 }
      // The pty's live terminal (remote runtime design §3.7): it has seen every byte at every size, so a header
      // painted long ago and rows painted before a resize read as they were. A pty never here or whose exited
      // retention ended reads as an empty screen. An agent terminal's is read redacted: its agent holds secret values
      return pty === null
        ? Promise.resolve(emptyScreen(size))
        : a.ptys.readScreen(pty, lines).then((s) => {
            const screen = s ?? emptyScreen(size)
            return entry?.meta?.kind === 'agent' ? redactedScreen(screen) : screen
          })
    },
    sendSession: (id, value, enter, by, guard) =>
      serial(id, async () => {
        const held = guard ? ((await guard()) ?? null) : null
        return held ?? (await deliver(id, value, enter, by, guard))
      }),
    sessionTurn: (id, since) => turnOf(id, since === undefined ? {} : { since }),
    askingOf: async (id) => {
      const e = a.ptys.list().find((x) => x.alive && x.meta?.kind === 'session' && x.meta.id === id)
      const since = e && a.codexTurns?.askedSince(e.id)
      return typeof since === 'number' ? codexAskOf((await tailLines(hookEventsFileIn(a.hookEventsDir, id))) ?? [], since) : null
    },
    readChat: async (id, turns) => {
      const e = chatOf(id)
      if (e === null) return []
      const restore = e.meta!.restore ?? {}
      if (restore.provider === 'codex') {
        // Codex names its rollout at `ready` and the adapter writes it into the note. Not named yet
        // is a session whose file the app's watcher is still looking for, and nothing to read here.
        const rollout = text(restore.rolloutPath)
        return rollout === null ? [] : readChatTurns(rollout, 'codex', turns)
      }
      if (restore.provider !== 'claude') return []
      const threadId = text(restore.threadId)
      const accountId = text(restore.accountId)
      if (threadId === null || accountId === null) return []
      const account = (await a.accounts()).find((x) => x.id === accountId)
      if (!account) return []
      const file = await findClaudeTranscript(account.configDir, threadId)
      return file === null ? [] : readChatTurns(file, 'claude', turns)
    },
    sendChat: async (id, value, beforeWrite, by) => {
      const e = chatOf(id)
      if (e === null || !e.alive) throw new Error(`chat session ${id} has ended`)
      const restore = e.meta!.restore ?? {}
      if (restore.provider === 'claude') {
        // claudeAdapter.ts doSend's write. The registry adds the newline, as it does for proc-write.
        beforeWrite?.()
        a.procs.write(e.id, encodeUserTurn(value), by)
        return
      }
      if (restore.provider === 'codex') {
        const threadId = text(restore.threadId)
        if (threadId === null) throw new Error(`chat session ${id} has no Codex thread yet; open Astera and let it start`)
        // codexAdapter.ts doSend's request with only the thread and the text: no model, effort or
        // collaboration mode, which only the app's composer knows. The thread's current settings apply.
        const params = turnStartParams({
          threadId,
          text: value,
          model: null,
          effort: null,
          planMode: false,
          planEffort: null,
          threadModel: null
        })
        beforeWrite?.()
        a.procs.write(e.id, encodeRequest(mintId(), 'turn/start', params), by)
        return
      }
      throw new Error(`chat session ${id} has a provider the Host does not know: ${String(restore.provider)}`)
    },
    serial
  }
}
