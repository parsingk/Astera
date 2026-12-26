// One multi-turn ACP v1 connection over a line process (S5 Tasks 2, 3): initialize, the caller's check of the handshake,
// a session opened by session/new, session/load or session/resume (each of the last two only when the agent offers it),
// then any number of session/prompt turns, one at a time, with cancel, the session's config options, session/set_mode
// (Task 12, for the one-turn client in client.ts, which rides this connection) and session/close.
// The connection is the only one that answers the agent: a permission request through `onPermission`, everything else
// refused, since no client capability is advertised (S5 Ruling). It holds no policy of its own: what an update or a
// permission means is the session layer's. It imports only shared.ts, handshake.ts, dialect.ts and jsonRpc.ts, so client.ts
// may build on it without a cycle.
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ProcLike } from '../sessions/proc'
import type { AcpMcpServerStdio } from './mcpServer'
import { heldBack, shownCommands, shownOptions, type AcpDialect } from './dialect'
import { parseInitialize, type HandshakeFacts } from './handshake'
import { createJsonRpcPeer, JsonRpcError, JsonRpcTimeout, JSONRPC_INCOMING_MAX, JSONRPC_LINE_MAX_CHARS, JSONRPC_PENDING_MAX, type JsonRpcAnswer } from './jsonRpc'
import { AcpFailure, CANCEL_WAIT_MS, killOnce, redactAgentText } from './shared'
import { foreignLine } from '../log/foreign'

export interface AcpConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: 'select' | 'boolean'
  currentValue: string | boolean
  options?: { value: string; name: string; description?: string }[]
}
/** One slash command an agent offers (`available_commands_update`). `hint` is the agent's `input.hint`, when it sends one. */
export interface AcpCommand {
  name: string
  description: string
  hint?: string
}
export const ACP_COMMANDS_MAX = 300
export const ACP_COMMAND_NAME_MAX = 100
export const ACP_COMMAND_DESCRIPTION_MAX = 200
export const ACP_COMMAND_HINT_MAX = 100

/** The commands an `available_commands_update` carries: at most ACP_COMMANDS_MAX, a name without its leading `/`, a
 *  description cut to its first line, a row without a name left out. */
export function commandsOf(v: unknown): AcpCommand[] {
  const out: AcpCommand[] = []
  for (const x of Array.isArray(v) ? v : []) {
    if (out.length >= ACP_COMMANDS_MAX) break
    const o = obj(x)
    const raw = str(o?.name)
    const name = raw?.replace(/^\//, '').slice(0, ACP_COMMAND_NAME_MAX)
    if (!o || name === undefined || name === '') continue
    const description = (str(o.description) ?? '').split(/\r?\n/, 1)[0].slice(0, ACP_COMMAND_DESCRIPTION_MAX)
    const hint = str(obj(o.input)?.hint)?.split(/\r?\n/, 1)[0].slice(0, ACP_COMMAND_HINT_MAX)
    out.push({ name, description, ...(hint !== undefined && hint !== '' ? { hint } : {}) })
  }
  return out
}

export interface AcpUpdate {
  update: { sessionUpdate: string } & Record<string, unknown>
  /** True exactly for an update that arrived while session/load was in flight: the history the agent replays, for the
   *  caller to journal and skip (nothing in it is run or asked again, UA-21). An update read after the load's answer, in
   *  the same read too, is live. */
  replaying: boolean
}
/** A permission request of the agent. `requestKey` is its JSON-RPC id as text, so a repeated id can be told apart. */
export interface AcpPermissionAsk {
  requestKey: string
  /** `paths`: the files it is about, as its `locations` name them. */
  toolCall: { toolCallId?: string; title?: string; kind?: string; paths?: string[] }
  options: { optionId: string; kind: string; name?: string }[]
}
export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
/** How the session is opened: a new one, or the agent's own session `providerSessionId` again, by session/load (the agent
 *  replays its history first) or session/resume (it does not). `past`: a past conversation of the agent's, opened the way
 *  its handshake allows (pastOpenOf). */
export type AcpOpen = { kind: 'new' } | { kind: 'load' | 'resume'; providerSessionId: string } | { kind: 'past'; providerSessionId: string }

/** How a past conversation of the agent's is opened, once its handshake says what it offers (round 3, R10: History's
 *  세션 이어하기 › 대화): session/load when it offers that, whose replay is the conversation, else session/resume, else
 *  neither, an unsupported-capability failure (the connection then ends the process). */
export function pastOpenOf(h: Pick<HandshakeFacts, 'loadSession' | 'sessionCapabilities'>, providerSessionId: string): Extract<AcpOpen, { kind: 'load' | 'resume' }> {
  if (h.loadSession) return { kind: 'load', providerSessionId }
  if (h.sessionCapabilities.resume) return { kind: 'resume', providerSessionId }
  throw new AcpFailure('unsupported-capability', 'the agent offers neither session/load nor session/resume, so it cannot open a past conversation')
}
export interface AcpConnectionOptions {
  proc: ProcLike
  cwd: string
  clientVersion: string
  open: AcpOpen
  /** The transcript sink: one line per call; no payload of an unknown notification. */
  log(line: string): void
  onUpdate(u: AcpUpdate): void
  /** Asked once per permission request of this session. A result after the request was answered (a cancel, the end of
   *  the connection) is dropped; an option the agent did not offer is sent as cancelled. */
  onPermission(ask: AcpPermissionAsk): Promise<AcpPermissionOutcome>
  /** Once, when the connection ends after it opened for a reason other than dispose: the process ended or broke the protocol.
   *  The connection has killed the process tree by then (nothing the agent started is left running, spec 12.1); `stderrTail`
   *  is redacted. */
  onEnd?(e: { kind: 'exited' | 'violation'; exitCode?: number; stderrTail?: string; detail?: string }): void
  /** Runs once initialize has answered with protocol version 1, before anything else is checked or any session/* request is
   *  sent. A throw refuses the agent: the process tree is killed and openAcpConnection rejects with that very error. */
  checkHandshake?(h: HandshakeFacts): void
  /** The MCP servers every open (session/new, load, resume) hands the agent; absent, none, as the one-turn client sends. */
  mcpServers?: readonly AcpMcpServerStdio[]
  /** The agent's own ways (dialect.ts). With one, the agent is never left approving by itself: an open that cannot put that
   *  back fails, and one that cannot be put back later ends the connection. */
  dialect?: AcpDialect
  timeouts?: { initializeMs?: number; openMs?: number; configMs?: number; closeMs?: number; cancelMs?: number }
}
/** The session modes an open answer offered: its current mode and the ids of every mode it offered (none when it offered
 *  no modes). */
/** What the app's chat pane attaches to a prompt (release step 8): a file by its location only (its contents are never read
 *  and sent), or a pasted image kept under the profile's attachments folder, sent as its bytes. */
export type AcpAttachment = { kind: 'link'; path: string } | { kind: 'image'; path: string; mime: string }

/** A content block after the prompt's text block, as session/prompt carries it. */
export type AcpPromptBlock =
  | { type: 'resource_link'; uri: string; name: string }
  | { type: 'image'; mimeType: string; data: string }

/** The blocks of `attachments`, in order. An image's file is read here, so a caller runs every check before it. */
export async function promptBlocksOf(attachments: readonly AcpAttachment[]): Promise<AcpPromptBlock[]> {
  const blocks: AcpPromptBlock[] = []
  for (const a of attachments) {
    if (a.kind === 'link') blocks.push({ type: 'resource_link', uri: pathToFileURL(a.path).href, name: path.basename(a.path) })
    else blocks.push({ type: 'image', mimeType: a.mime, data: (await fsp.readFile(a.path)).toString('base64') })
  }
  return blocks
}

export interface AcpModes {
  currentModeId?: string
  availableModeIds: string[]
}
export interface AcpConnection {
  readonly handshake: HandshakeFacts
  readonly providerSessionId: string
  /** The modes the answer that opened the session offered, as it answered them (S5 Task 12, the one-turn client's switch to
   *  `default`); a later current_mode_update reaches onUpdate and does not change this. */
  readonly modes: AcpModes
  /** What became of the MCP servers the open carried: 'handed' (the agent took them), 'none' (the open carried none), or
   *  'refused' (the agent refused them and the session was opened again without them). */
  readonly tools: 'handed' | 'none' | 'refused'
  /** The options the agent offered, as last answered or updated; a copy. */
  configOptions(): AcpConfigOption[]
  /** The commands the agent last offered, replaced by each update, replayed ones too; a copy. */
  commands(): AcpCommand[]
  /** Goes up by one each time a command list lands. */
  commandsRev(): number
  /** `usage` is the prompt response's own `usage` field as the agent sent it, unread here (the one-turn client reads its
   *  token counts); absent when the response had none. */
  prompt(text: string, extra?: readonly AcpPromptBlock[]): Promise<{ stopReason: string; usage?: unknown }>
  /** session/set_mode: a timeout (`timeouts.configMs`) or the agent's error rejects and leaves the connection open. */
  setMode(modeId: string): Promise<void>
  /** Sends session/cancel and answers every open permission request cancelled at once; 'confirmed' when the prompt's
   *  response arrives within CANCEL_WAIT_MS (or the dialect's cancelMs), else 'unconfirmed'. Kills nothing. With no turn running it sends nothing,
   *  still answers the open permission requests, and is 'confirmed' at once. */
  cancel(): Promise<'confirmed' | 'unconfirmed'>
  setConfigOption(configId: string, value: string | boolean): Promise<AcpConfigOption[]>
  closeSession(): Promise<'closed' | 'not-offered'>
  /** Ends the connection on purpose and kills the process tree (killOnce); onEnd is not called. Idempotent. */
  dispose(): void
  /** Settles when the process is seen to end, its stderr tail redacted; never rejects, and never settles for an end that
   *  was not seen. */
  readonly exited: Promise<{ exitCode: number; stderrTail?: string }>
  hasExited(): boolean
}

export const OPEN_TIMEOUT_MS = 60_000
export const CONFIG_TIMEOUT_MS = 30_000
export const CLOSE_TIMEOUT_MS = 10_000
const INITIALIZE_TIMEOUT_MS = 120_000
const PROTOCOL_VERSION = 1
/** The sign-in error of the request that opens the session; `authenticate` is never called (S5 Ruling). */
const SIGN_IN = -32000
/** "Resource not found": a session/close for a session the agent no longer has. */
const NOT_FOUND = -32002
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
/** An agent's error text is kept to this many characters, redacted. */
export const ERROR_TEXT_MAX = 500
/** A tool title in a log line is kept to this many characters, redacted. */
const LOG_TEXT_MAX = 200
/** Updates that arrive before session/new has answered (the response and the next line can come in one read), held to be
 *  matched against its session id; past this many they are dropped. */
const EARLY_UPDATES_MAX = 256
/** The tool calls a session remembers for the permission requests that name one by its id alone. */
const TOOL_CALLS_KEPT = 500

type EndReport = Parameters<NonNullable<AcpConnectionOptions['onEnd']>>[0]

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** What an error answer says went wrong. Some agents say only `Internal error` there and why in its `data`, which is the
 *  words themselves, or has them as `details` or `message`; what follows an empty line is no part of the reason. */
function whyOf(e: JsonRpcError): string {
  const data = obj(e.data)
  const why = (str(e.data) ?? str(data?.details) ?? str(data?.message) ?? '').split(/\r?\n\s*\r?\n/)[0].trim()
  return why === '' || e.message.includes(why) ? e.message : `${e.message}: ${why}`
}

/** A select's values; a grouped select (`{ group, name, options }`) offers the values of its groups. */
function selectValues(v: unknown): NonNullable<AcpConfigOption['options']> {
  const out: NonNullable<AcpConfigOption['options']> = []
  const add = (x: unknown): void => {
    const o = obj(x)
    const value = str(o?.value)
    if (value === undefined) return
    const description = str(o?.description)
    out.push({ value, name: str(o?.name) ?? value, ...(description !== undefined ? { description } : {}) })
  }
  for (const x of Array.isArray(v) ? v : []) {
    const group = obj(x)
    if (group && Array.isArray(group.options)) for (const y of group.options) add(y)
    else add(x)
  }
  return out
}

/** The modes an open answer carries; a mode without an id is left out. */
function modesOf(v: unknown): AcpModes {
  const m = obj(v)
  const currentModeId = str(m?.currentModeId)
  const availableModeIds: string[] = []
  for (const x of Array.isArray(m?.availableModes) ? m.availableModes : []) {
    const id = str(obj(x)?.id)
    if (id !== undefined) availableModeIds.push(id)
  }
  return { ...(currentModeId !== undefined ? { currentModeId } : {}), availableModeIds }
}

/** The config options an answer or an update carries; an entry without an id, a name or a current value of its type is left out. */
export function configOptionsOf(v: unknown): AcpConfigOption[] {
  const out: AcpConfigOption[] = []
  for (const x of Array.isArray(v) ? v : []) {
    const o = obj(x)
    const id = str(o?.id)
    const name = str(o?.name)
    if (!o || id === undefined || name === undefined) continue
    const description = str(o.description)
    const category = str(o.category)
    const base = { id, name, ...(description !== undefined ? { description } : {}), ...(category !== undefined ? { category } : {}) }
    if (o.type === 'boolean' && typeof o.currentValue === 'boolean') out.push({ ...base, type: 'boolean', currentValue: o.currentValue })
    else if (o.type === 'select' && typeof o.currentValue === 'string') out.push({ ...base, type: 'select', currentValue: o.currentValue, options: selectValues(o.options) })
  }
  return out
}

/** `s` with each env value of `entries` replaced by `[redacted]`. */
function scrubEnv(s: string, entries: readonly AcpMcpServerStdio[]): string {
  return entries.flatMap((x) => x.env.map((e) => e.value)).filter((v) => v !== '').reduce((acc, v) => acc.split(v).join('[redacted]'), s)
}

/** `f` with each env value of `entries` replaced by `[redacted]` in its words and its stderr tail: a failure of an open that
 *  carried the entries may echo what it was handed (a gateway token). */
function withoutEnv(f: AcpFailure, entries: readonly AcpMcpServerStdio[]): AcpFailure {
  const scrub = (s: string): string => scrubEnv(s, entries)
  const message = scrub(f.message)
  const tail = f.stderrTail !== undefined ? scrub(f.stderrTail) : undefined
  if (message === f.message && tail === f.stderrTail) return f
  return new AcpFailure(f.kind, message, tail, f.agentCode)
}

export async function openAcpConnection(a: AcpConnectionOptions): Promise<AcpConnection> {
  const { log } = a
  const tree = killOnce(a.proc)
  const said = (s: string | undefined): string => redactAgentText(s ?? '', LOG_TEXT_MAX)
  /** How a permission ended, with what it was for last: a title is the agent's words, a command line often enough. */
  const askedFor = (kind: string | undefined, title: string | undefined, end: string): string => {
    const line = `a permission for ${kind ?? 'unknown'}: ${end}`
    return title === undefined ? line : foreignLine(`${line}; the agent`, said(title))
  }

  const { dialect } = a
  let sessionId: string | null = null
  /** Every option the agent offers; what the caller sees of them is `shown()`. */
  let options: AcpConfigOption[] = []
  const shown = (): AcpConfigOption[] => (dialect === undefined ? options : shownOptions(dialect, options))
  /** Set once the connection is over, for whatever reason; every pending and later call rejects with it. */
  let terminal: AcpFailure | null = null
  /** Whether openAcpConnection has answered: only an end after it is reported to onEnd. */
  let opened = false
  let disposed = false
  let exitSeen = false
  let seen: (e: { exitCode: number; stderrTail?: string }) => void = () => {}
  const exited = new Promise<{ exitCode: number; stderrTail?: string }>((r) => (seen = r))
  /** The turn in flight, null while none is: 'answered' when its prompt response arrives (a result or an error), 'ended'
   *  when the connection ends under it. */
  let turn: Promise<'answered' | 'ended'> | null = null
  /** The end of what the agent said in the turn in flight, kept only for a dialect that signs in in those words (`signIn`):
   *  Hermes says it there and then fails the prompt with a bare -32603 (measured). */
  let turnSaid = ''
  /** The agent's permission requests not answered yet, each by the one function that answers it. */
  const open = new Set<(o: AcpPermissionOutcome, why: string) => void>()
  /** Updates held until session/new names the session; null once the session is known (session/load and session/resume
   *  name it up front, so their updates are never held). */
  let early: Array<Record<string, unknown>> | null = []
  /** While session/load is in flight: every update is a replay of the history. */
  let replaying = false
  let commandList: AcpCommand[] = []
  let commandsRevision = 0
  /** The session/load or session/resume in flight, if one is: a permission asked then is answered cancelled without
   *  asking anyone, since nothing past is approved again (UA-21). */
  let reopening: 'load' | 'resume' | null = null
  /** Whether a line that came after the end was logged: the peer still reads lines after it is closed, and the first one
   *  is logged, the rest only dropped. */
  let lateLogged = false
  const late = (what: string): void => {
    if (lateLogged) return
    lateLogged = true
    log(`dropped ${what} after the connection ended`)
  }

  // Task 1's limits: one line at most JSONRPC_LINE_MAX_CHARS, JSONRPC_PENDING_MAX requests of ours waiting, JSONRPC_INCOMING_MAX
  // of the agent's in flight. A line over the limit is a violation whether the peer or the process's splitter finds it.
  const peer = createJsonRpcPeer(
    { write: (l) => a.proc.write(l), onLine: (cb) => void a.proc.onLine(cb) },
    { log, maxPending: JSONRPC_PENDING_MAX, maxIncoming: JSONRPC_INCOMING_MAX, maxLineChars: JSONRPC_LINE_MAX_CHARS, onViolation: (v) => violation(v.chars) }
  )
  a.proc.onOversize?.((chars) => violation(chars))

  /** Ends the connection once: every open permission request is answered cancelled (its in-flight slot comes back),
   *  every pending call rejects with `failure`, the process tree is killed when `kill`, and an end the caller did not ask
   *  for is reported. Nothing the agent says afterwards is delivered or asked. */
  function end(failure: AcpFailure, report: EndReport | null, kill: boolean): void {
    if (terminal) return
    terminal = failure
    for (const answer of [...open]) answer({ outcome: 'cancelled' }, 'the connection ended')
    peer.close(failure.message)
    if (kill) tree.kill()
    if (report && opened && !disposed) {
      try {
        a.onEnd?.(report)
      } catch (e) {
        log(`onEnd failed: ${messageOf(e)}`)
      }
    }
  }

  function violation(chars: number): void {
    const detail = `a protocol line of ${chars} characters is over the limit of ${JSONRPC_LINE_MAX_CHARS}`
    log(detail)
    end(new AcpFailure('protocol', detail), { kind: 'violation', detail }, true)
  }

  a.proc.onExit((e) => {
    // The agent's last words may echo a credential: redacted once, here, for every place they go. Not cut: the handle
    // already bounds the tail, and its end is what explains the crash
    const stderrTail = e.stderrTail !== undefined ? redactAgentText(e.stderrTail, Number.MAX_SAFE_INTEGER) : undefined
    const tail = stderrTail !== undefined ? { stderrTail } : {}
    if (e.endNotSeen !== true && !exitSeen) {
      exitSeen = true
      seen({ exitCode: e.exitCode, ...tail })
    }
    // Killed too: the leader is gone, but what it started may still be running in its group (spec 12.1)
    end(
      new AcpFailure('exited', `the agent process exited with code ${e.exitCode}${stderrTail ? `: ${stderrTail}` : ''}`, stderrTail),
      { kind: 'exited', exitCode: e.exitCode, ...tail },
      true
    )
  })

  const entries = a.mcpServers ?? []
  // The env values go before the cut: a value that crosses the cut would leave its first part in the text
  const agentFailure = (e: JsonRpcError): AcpFailure => new AcpFailure('agent-error', redactAgentText(scrubEnv(whyOf(e), entries), ERROR_TEXT_MAX), undefined, e.code)
  /** An error answer that says nobody is signed in in the words of the agent's dialect, which gives it no code of its own. */
  const saysSignIn = (e: unknown): e is AcpFailure => e instanceof AcpFailure && e.kind === 'agent-error' && dialect?.signIn?.test(e.message) === true
  const signIn = (e: unknown): e is AcpFailure => (e instanceof AcpFailure && e.kind === 'agent-error' && e.agentCode === SIGN_IN) || saysSignIn(e)

  /** A request whose failure is an AcpFailure: the end of the connection, a timeout, the agent's error answer. A timeout
   *  here ends nothing: openAcpConnection disposes on any failure, and a later call's timeout leaves the connection open. */
  async function request<T>(method: string, params: unknown, timeoutMs: number, onAnswer?: (a: JsonRpcAnswer) => void): Promise<T> {
    try {
      return await peer.request<T>(method, params, { timeoutMs, onAnswer })
    } catch (e) {
      if (terminal) throw terminal
      if (e instanceof JsonRpcTimeout) throw new AcpFailure('timeout', e.message)
      if (e instanceof JsonRpcError) throw agentFailure(e)
      throw new AcpFailure('protocol', messageOf(e))
    }
  }

  /** Sets back what lets the agent approve by itself, when it stands on any of it; rejects when it still does after. */
  async function askAgain(): Promise<void> {
    if (dialect === undefined) return
    for (const { id, value } of heldBack(dialect, options)) {
      const r = obj(await request('session/set_config_option', { sessionId, configId: id, value }, a.timeouts?.configMs ?? CONFIG_TIMEOUT_MS))
      if (Array.isArray(r?.configOptions)) options = configOptionsOf(r.configOptions)
    }
    if (heldBack(dialect, options).length > 0) throw new AcpFailure('unsupported-capability', 'the agent approves by itself and could not be set to ask')
  }
  let askingAgain = false
  /** The same for what turned itself on while the session is open: one at a time, and an agent it fails on is ended. */
  function keepAsking(): void {
    if (dialect === undefined || askingAgain || terminal || heldBack(dialect, options).length === 0) return
    askingAgain = true
    log('the agent was set to approve by itself; set to ask again')
    askAgain()
      .catch((e: unknown) => {
        const detail = messageOf(e)
        log(detail)
        end(new AcpFailure('unsupported-capability', detail), { kind: 'violation', detail }, true)
      })
      .finally(() => (askingAgain = false))
  }

  function deliver(p: Record<string, unknown>, update: Record<string, unknown>, replay: boolean): void {
    let u = update
    if (terminal) {
      late('a session/update')
      return
    }
    if (p.sessionId !== sessionId) {
      log(`dropped a session/update for another session: ${String(u.sessionUpdate).slice(0, 60)}`)
      return
    }
    if (dialect?.update) u = dialect.update(u as AcpUpdate['update'])
    if (dialect?.signIn !== undefined && turn !== null && !replay && u.sessionUpdate === 'agent_message_chunk') {
      const said = obj(u.content)?.text
      if (typeof said === 'string') turnSaid = (turnSaid + said).slice(-ERROR_TEXT_MAX)
    }
    remember(u)
    if (u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions)) {
      options = configOptionsOf(u.configOptions)
      if (dialect !== undefined) u = { ...u, configOptions: shown() }
    }
    // Before the replay is told apart: a list sent while session/load replays is the agent's list all the same
    if (u.sessionUpdate === 'available_commands_update' && Array.isArray(u.availableCommands)) {
      commandList = commandsOf(u.availableCommands)
      if (dialect !== undefined) commandList = shownCommands(dialect, commandList)
      commandsRevision += 1
    }
    // The mode the agent moved to is the current value of its mode option, which a later answer replaces whole
    if (u.sessionUpdate === 'current_mode_update' && typeof u.currentModeId === 'string') {
      const id = u.currentModeId
      options = options.map((o) => (o.type === 'select' && (o.category === 'mode' || o.id === 'mode') ? { ...o, currentValue: id } : o))
    }
    a.onUpdate({ update: u as AcpUpdate['update'], replaying: replay })
    // Not before the session is open: the open's own answer is settled before it is handed over
    if (opened) keepAsking()
  }

  /** Hands on the updates held while the session was not known yet; none of them is a replay. */
  function deliverHeld(): void {
    const held = early ?? []
    early = null
    for (const p of held) {
      try {
        deliver(p, obj(p.update) as Record<string, unknown>, false)
      } catch (e) {
        log(`a session/update could not be handled: ${messageOf(e)}`)
      }
    }
  }

  peer.onNotification((method, params) => {
    if (terminal) {
      late(`a ${method.slice(0, 60)} notification`)
      return
    }
    // Any other notification may carry an account's email (auth/status_update): its payload is not read
    if (method !== 'session/update') {
      log(`ignored a ${method.slice(0, 60)} notification`)
      return
    }
    const p = obj(params)
    const u = obj(p?.update)
    if (!p || !u || typeof u.sessionUpdate !== 'string') {
      log('dropped a session/update without an update')
      return
    }
    if (early !== null) {
      if (early.length < EARLY_UPDATES_MAX) early.push(p)
      else log('dropped a session/update that came before the session')
      return
    }
    deliver(p, u, replaying)
  })

  /** What each tool call of the session said of itself, by its id, the newest TOOL_CALLS_KEPT: an agent may ask about one by
   *  its id alone (DeepSeek Harness), and the asking reads what it was. */
  const toolCalls = new Map<string, Record<string, unknown>>()
  function remember(u: Record<string, unknown>): void {
    if ((u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update') || typeof u.toolCallId !== 'string') return
    const said = Object.fromEntries(['title', 'kind', 'locations'].filter((k) => u[k] !== undefined && u[k] !== null).map((k) => [k, u[k]]))
    const known = toolCalls.get(u.toolCallId)
    toolCalls.delete(u.toolCallId)
    toolCalls.set(u.toolCallId, { ...known, ...said })
    if (toolCalls.size > TOOL_CALLS_KEPT) toolCalls.delete(toolCalls.keys().next().value as string)
  }

  function permission(params: unknown, id: string | number): Promise<unknown> {
    const given = obj(params)
    if (sessionId === null || given?.sessionId !== sessionId) {
      log('refused a permission request for another session')
      throw new JsonRpcError(INVALID_PARAMS, 'unknown session')
    }
    // What the request leaves out of its tool call is what that tool call said of itself; what it says stands
    const asked = obj(given.toolCall)
    const known = typeof asked?.toolCallId === 'string' ? toolCalls.get(asked.toolCallId) : undefined
    const filled = known !== undefined && asked !== undefined ? { ...given, toolCall: { ...known, ...asked } } : given
    const p = dialect?.permission?.(filled) ?? filled
    const tc = obj(p.toolCall)
    const toolCallId = str(tc?.toolCallId)
    const title = str(tc?.title)
    const kind = str(tc?.kind)
    const paths = (Array.isArray(tc?.locations) ? tc.locations : []).flatMap((l) => str(obj(l)?.path) ?? [])
    const toolCall = { ...(toolCallId !== undefined ? { toolCallId } : {}), ...(title !== undefined ? { title } : {}), ...(kind !== undefined ? { kind } : {}), ...(paths.length > 0 ? { paths } : {}) }
    const offered = (Array.isArray(p.options) ? p.options : [])
      .map((o) => obj(o))
      .filter((o): o is Record<string, unknown> => o !== undefined && typeof o.optionId === 'string' && typeof o.kind === 'string')
      .map((o) => ({ optionId: o.optionId as string, kind: o.kind as string, ...(typeof o.name === 'string' ? { name: o.name } : {}) }))
    if (reopening !== null) {
      log(askedFor(kind, title, `cancelled (asked during session/${reopening})`))
      return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    }
    const ask: AcpPermissionAsk = { requestKey: String(id), toolCall, options: offered }
    return new Promise((resolve) => {
      let done = false
      const answer = (o: AcpPermissionOutcome, why: string): void => {
        if (done) return
        done = true
        open.delete(answer)
        log(askedFor(kind, title, `${o.outcome === 'selected' ? o.optionId : 'cancelled'} (${why})`))
        resolve({ outcome: o })
      }
      open.add(answer)
      if (terminal) return answer({ outcome: 'cancelled' }, 'the connection ended')
      let asked: Promise<AcpPermissionOutcome>
      try {
        asked = Promise.resolve(a.onPermission(ask))
      } catch (e) {
        asked = Promise.reject(e)
      }
      asked.then(
        (o) => {
          if (done) {
            log(`dropped a late answer to permission ${ask.requestKey.slice(0, 40)}`)
            return
          }
          // Only an option the agent offered is ever sent back
          if (o?.outcome === 'selected' && offered.some((x) => x.optionId === o.optionId)) answer({ outcome: 'selected', optionId: o.optionId }, 'answered')
          else answer({ outcome: 'cancelled' }, o?.outcome === 'selected' ? 'not an offered option' : 'answered')
        },
        (e: unknown) => answer({ outcome: 'cancelled' }, `onPermission failed: ${messageOf(e)}`)
      )
    })
  }

  peer.onRequest((method, params, id) => {
    if (terminal) {
      // No new hold once the connection is over: a permission is answered cancelled without asking anyone
      late(`a ${method.slice(0, 60)} request`)
      if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } }
      throw new JsonRpcError(METHOD_NOT_FOUND, `method not found: ${method.slice(0, 100)}`)
    }
    if (method === 'session/request_permission') return permission(params, id)
    // fs/*, terminal/* and anything else: no client capability is advertised (S5 Ruling)
    log(`refused ${method.slice(0, 60)}`)
    throw new JsonRpcError(METHOD_NOT_FOUND, `method not found: ${method.slice(0, 100)}`)
  })

  /** A throw of checkHandshake, passed on to the caller as it was thrown. Typed by assertion: an initial `null` would narrow
   *  it to null for the compiler, which does not see the assignment inside the try from the catch. */
  let refused = null as { error: unknown } | null
  try {
    const init = obj(
      await request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'Astera', version: a.clientVersion }
        },
        a.timeouts?.initializeMs ?? INITIALIZE_TIMEOUT_MS
      )
    )
    if (init?.protocolVersion !== PROTOCOL_VERSION) throw new AcpFailure('unsupported-version', `unsupported ACP protocol version ${String(init?.protocolVersion)}`)
    const handshake = parseInitialize(init)
    if (a.checkHandshake) {
      try {
        a.checkHandshake(handshake)
      } catch (e) {
        log(`the handshake was refused: ${said(messageOf(e))}`)
        refused = { error: e }
        throw e
      }
    }
    const how = a.open.kind === 'past' ? pastOpenOf(handshake, a.open.providerSessionId) : a.open
    if (how.kind === 'load' && !handshake.loadSession) throw new AcpFailure('unsupported-capability', 'the agent did not offer session/load')
    if (how.kind === 'resume' && !handshake.sessionCapabilities.resume) throw new AcpFailure('unsupported-capability', 'the agent did not offer session/resume')

    const openMs = a.timeouts?.openMs ?? dialect?.openMs ?? OPEN_TIMEOUT_MS
    let providerSessionId = ''
    let modes: AcpModes = { availableModeIds: [] }
    let tools: 'handed' | 'none' | 'refused' = entries.length > 0 ? 'handed' : 'none'
    /** One open request, carrying `servers`. */
    const sendOpen = async (servers: readonly AcpMcpServerStdio[]): Promise<void> => {
      if (how.kind === 'new') {
        const created = obj(await request('session/new', { cwd: a.cwd, mcpServers: servers }, openMs))
        const id = str(created?.sessionId)
        if (id === undefined || id === '') throw new AcpFailure('protocol', 'session/new answered without a sessionId')
        sessionId = id
        options = configOptionsOf(created?.configOptions)
        modes = modesOf(created?.modes)
        deliverHeld()
        providerSessionId = id
      } else {
        // The session is named up front: no update of it waits for the answer, and a replay of any length goes straight on
        providerSessionId = how.providerSessionId
        sessionId = providerSessionId
        deliverHeld()
        replaying = how.kind === 'load'
        reopening = how.kind
        await request(`session/${how.kind}`, { sessionId: providerSessionId, cwd: a.cwd, mcpServers: servers }, openMs, (r) => {
          // Read with the answer's line, so a line after it, in the same read too, is live, and a live config_option_update
          // after it wins over these options
          replaying = false
          reopening = null
          if ('result' in r) {
            options = configOptionsOf(obj(r.result)?.configOptions)
            modes = modesOf(obj(r.result)?.modes)
          }
        })
      }
    }
    try {
      try {
        await sendOpen(entries)
      } catch (e) {
        // An agent that takes no MCP servers answers its own error: the same open once more without them. A sign-in
        // failure is not that, and neither is a timeout or the end of the process. Nothing of the first answer is logged:
        // it may echo the env it was handed
        if (entries.length === 0 || !(e instanceof AcpFailure) || e.kind !== 'agent-error' || signIn(e)) throw e
        await sendOpen([])
        log('the agent refused the Astera tools; opened without them')
        tools = 'refused'
      }
    } catch (e) {
      // The agent's own words, whichever request opened the session; the guidance sentence is the session layer's
      if (signIn(e)) throw new AcpFailure('sign-in', e.message)
      throw e
    }
    if (terminal) throw terminal
    await askAgain()
    if (terminal) throw terminal
    opened = true

    return {
      handshake,
      providerSessionId,
      modes,
      tools,
      configOptions: () => structuredClone(shown()),
      commands: () => structuredClone(commandList),
      commandsRev: () => commandsRevision,
      async prompt(text, extra) {
        if (turn !== null) throw new Error('a turn is already running')
        if (terminal) throw terminal
        let settle: (how: 'answered' | 'ended') => void = () => {}
        turn = new Promise((r) => (settle = r))
        turnSaid = ''
        try {
          const r = obj(await peer.request('session/prompt', { sessionId: providerSessionId, prompt: [{ type: 'text', text }, ...(extra ?? [])] }))
          settle('answered')
          const usage = r?.usage ?? (r && dialect?.usage?.(r))
          return { stopReason: str(r?.stopReason) ?? 'unknown', ...(usage !== undefined ? { usage } : {}) }
        } catch (e) {
          if (e instanceof JsonRpcError) {
            settle('answered')
            const f = agentFailure(e)
            if (saysSignIn(f)) throw new AcpFailure('sign-in', f.message)
            // The agent said so in the turn, then failed it with no word of why
            if (dialect?.signIn?.test(turnSaid) === true) throw new AcpFailure('sign-in', redactAgentText(scrubEnv(turnSaid, entries), ERROR_TEXT_MAX))
            throw f
          }
          settle('ended')
          if (terminal) throw terminal
          throw new AcpFailure('protocol', messageOf(e))
        } finally {
          turn = null
        }
      },
      async cancel() {
        const running = turn
        if (running !== null && !terminal) {
          log('session/cancel')
          try {
            peer.notify('session/cancel', { sessionId: providerSessionId })
          } catch (e) {
            log(`session/cancel could not be sent: ${messageOf(e)}`)
          }
        }
        // Every open permission request, a turn running or not
        for (const answer of [...open]) answer({ outcome: 'cancelled' }, 'cancelled')
        if (running === null) return 'confirmed'
        let timer: ReturnType<typeof setTimeout> | undefined
        const how = await Promise.race([running, new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), a.timeouts?.cancelMs ?? dialect?.cancelMs ?? CANCEL_WAIT_MS)))])
        clearTimeout(timer)
        return how === 'answered' ? 'confirmed' : 'unconfirmed'
      },
      async setMode(modeId) {
        await request('session/set_mode', { sessionId: providerSessionId, modeId }, a.timeouts?.configMs ?? CONFIG_TIMEOUT_MS)
      },
      async setConfigOption(configId, value) {
        if (options.length === 0) throw new AcpFailure('unsupported-capability', 'the agent offered no session config options')
        const o = shown().find((x) => x.id === configId)
        if (!o) throw new RangeError(`no config option ${configId}`)
        const fits = o.type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && (o.options ?? []).some((x) => x.value === value)
        if (!fits) throw new RangeError(`${String(value)} is not a value of config option ${configId}`)
        const r = obj(await request('session/set_config_option', { sessionId: providerSessionId, configId, value }, a.timeouts?.configMs ?? CONFIG_TIMEOUT_MS))
        if (Array.isArray(r?.configOptions)) options = configOptionsOf(r.configOptions)
        else log('session/set_config_option answered without configOptions')
        return structuredClone(shown())
      },
      async closeSession() {
        if (!handshake.sessionCapabilities.close) return 'not-offered'
        try {
          await request('session/close', { sessionId: providerSessionId }, a.timeouts?.closeMs ?? CLOSE_TIMEOUT_MS)
        } catch (e) {
          // The agent no longer has the session: it is closed
          if (!(e instanceof AcpFailure && e.kind === 'agent-error' && e.agentCode === NOT_FOUND)) throw e
        }
        return 'closed'
      },
      dispose() {
        // Once: a second dispose after the grace below would kill the tree the grace spared (a worker's stop runs twice)
        if (disposed) return
        disposed = true
        const grace = dialect?.closeGraceMs
        // With no turn running, an agent whose tree holds what other windows of it share is let end by itself (Hermes's
        // gateway, measured): its input closed, its tree killed only if it is still there after the grace. A turn running
        // is ended with its tree, so nothing it started runs on (spec 12.1)
        if (grace !== undefined && turn === null && !exitSeen && a.proc.endInput !== undefined) {
          end(new AcpFailure('protocol', 'closed'), null, false)
          a.proc.endInput()
          const timer = setTimeout(() => {
            if (!exitSeen) tree.kill()
          }, grace)
          void exited.then(() => clearTimeout(timer))
          return
        }
        end(new AcpFailure('protocol', 'closed'), null, true)
        tree.kill()
      },
      exited,
      hasExited: () => exitSeen
    }
  } catch (e) {
    const raw = e instanceof AcpFailure ? e : new AcpFailure('protocol', messageOf(e))
    const failure = entries.length > 0 ? withoutEnv(raw, entries) : raw
    end(failure, null, true)
    // Also after the process ended: what it started may still be running
    tree.kill()
    throw refused !== null ? refused.error : failure
  }
}
