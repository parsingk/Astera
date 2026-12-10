// The Host's agent terminal sessions (S5b): a registered Antigravity (`agy`) or OpenCode agent started as its own TUI in a
// Host pty, as a Claude or Codex terminal is, but on no account and held here rather than by SessionManager. Each one is
// an Astera session id (`agt_<12 hex>`), a record in <profile>/agent-terminals/registry.json and a folder of its own,
// <profile>/agent-terminals/<id>/, holding everything the agent is given for it: agy's `--settings` file or OpenCode's
// config folder with the status plugin, and the `status.json` those write. Nothing the agent reads by default (its own
// configuration under the person's home) is written.
//
// - **A start**, in order: the refusals (Enforce and a sandboxed caller, as ACP is refused: no OS sandbox here either; the
//   registration, its preset, the folder, the permission setting), the version gate, the command as the reviewers resolve
//   it, then the files, the pty and the record. A refusal writes nothing; a pty that cannot be opened leaves no record.
// - **Asking** follows Astera's permission mode, the value a Claude terminal's bypass is read from: anything but bypass,
//   and the session asks before acting.
// - **The environment**: the agent's own (agentChildEnv: without Astera's keys, the parent session's identity and the
//   Host's switches), then what a Claude terminal gets from Astera (the CLI with its shuttle on PATH, the profile, the
//   skills, the session id), a workload token with no shared server granted, and the launch's own variables.
// - **The pty** is opened in the Host's registry under an `agent` note and announced to no app.
// - **Where a session stands** (Task 5). agy's state is the OSC 7501 records in its pty's output (one data subscription
//   for the manager, routed by pty id); OpenCode's is the `status.json` its plugin writes. agy's `status.json`, written by
//   its statusLine capture, gives its conversation, model and usage, and its state only until a record arrives. The file
//   is read on its folder's watch and every second besides; a half-written or foreign file is passed over, and the last
//   good values stand. A new conversation id goes into the record and the pty's note, which a resume starts from. The
//   pty's end makes the state `unknown`, stops the reads, and reads the file once more for its last conversation.
// - **What a person is told** (`notify` on each change): a move from working to waiting, or into a waiting with a
//   prompt from any other state or prompt; never the first known state after the start, never a repeat.
import { randomUUID } from 'node:crypto'
import { promises as fs, watch as fsWatch } from 'node:fs'
import path from 'node:path'
import { agentChildEnv, resolveAgentCommand } from '../core/acp/spawn'
import { checkAgentVersion, type VersionCheck } from '../core/acp/version'
import { catalogIdOf } from '../core/agents/catalog'
import { agentErrorOf } from '../core/agents/errors'
import { newAgentTerminalId, TERMINAL_PRESETS } from '../core/agentTerminals/ids'
import { AGY_CAPTURE_SCRIPT, terminalLaunchOf } from '../core/agentTerminals/launch'
import { updateAgentTerminalRegistry, type AgentTerminalRecord } from '../core/agentTerminals/registry'
import { readAgentStatus } from '../core/agentTerminals/status'
import { writeThroughTmp } from '../core/accounts/fileQueue'
import { enforceUnavailable } from '../core/audit/enforce'
import type { AuditMode } from '../core/audit/types'
import { gatewayTokenEnv } from '../core/extensions/resolve'
import type { SessionState } from '../core/hooks/sessionState'
import type { AgentTerminalCreate, AgentTerminalSignal, AgentTerminalsPort, HostSession } from '../core/orchestration/command'
import { agentStateOf, createProgramStatusScanner } from '../core/terminal/programStatus'
import type { SessionUsage } from '../core/types'
import { profilePaths } from '../core/profile/paths'
import { sandboxUnavailable } from '../core/sandbox/unavailable'
import { prependToPath } from '../core/sessions/manager'
import { checkCwd } from '../core/sessions/pathProbe'
import { EXTERNAL_AGENT_ID, presetOf, REVIEWER_PRESETS, type ExternalReviewer } from '../core/settings/externalReviewers'
import type { PtyRegistry } from './registry'
import { sourcesOf } from './sessions'

export interface AgentTerminalDeps {
  profileDir: string
  platform: NodeJS.Platform
  /** The Host's own pty registry. */
  ptys: Pick<PtyRegistry, 'open' | 'onExit' | 'onData' | 'note' | 'kill'>
  /** This profile's registrations, read at each start. */
  agents(): Promise<ExternalReviewer[]>
  /** Whether Astera's permission mode is bypass, read at each start. Rejects on a settings file it cannot read, which
   *  may have said ask: the start is refused. */
  bypass(): Promise<boolean>
  policyMode(): Promise<AuditMode>
  /** The environment an agent started in `cwd` gets before agentChildEnv takes Astera's own keys out. */
  env(cwd: string): NodeJS.ProcessEnv
  /** What runs agy's statusLine capture script: the command the Host's Claude statusLine captures run under. */
  nodePath(): string
  /** The session shuttle once the Host wrote it; undefined before that, or on a Host that has none, and the agent then
   *  starts without the Astera CLI. */
  orchEnv(): { cliPath: string; skillsPath: string } | undefined
  /** The workload token and grant one start adds; absent, a fresh token with no shared server (gatewayTokenEnv). */
  mintGateway?(): Record<string, string>
  /** The version gate; absent, checkAgentVersion. Tests stub it: no test runs a real agent. */
  checkVersion?(agent: ExternalReviewer, env: NodeJS.ProcessEnv): Promise<VersionCheck | null>
  /** What to hand the pty for the agent's command and arguments; absent, resolveAgentCommand. */
  resolveCommand?(r: { command: string; args: string[] }, platform: NodeJS.Platform): ReturnType<typeof resolveAgentCommand>
  /** How often a session's status file is read besides its folder's watch; absent, every second. */
  statusPollMs?: number
  /** Watches a session's folder; absent, fs.watch. Test seam. */
  watch?(dir: string, cb: (event: string, name: string | null) => void): StatusWatch
  now?(): Date
  log(m: string): void
}

/** The members of an fs.watch handle the status reads use. */
export interface StatusWatch {
  close(): void
  on(event: 'error', cb: (err: Error) => void): unknown
}

/** The size an agent's pty opens at, SessionManager's own: the app gives it the tab's size once it takes it. */
const COLS = 120
const ROWS = 30
/** agy's statusLine capture, one per profile, beside the sessions' folders (S5b ruling R2). */
const CAPTURE_SCRIPT = 'astera-agy-status.cjs'
/** What agy's capture and OpenCode's plugin write in a session's folder, each time whole (a temp file and a rename). */
const STATUS_FILE = 'status.json'
const STATUS_POLL_MS = 1000
/** How long a folder's watch is let settle before the file is read. One write is several events (the temp file, the
 *  rename), and a writer may write twice in a moment; one read after them holds the file open once, not each time. On
 *  Windows a writer's rename over a file being read is refused, so every read is a chance to lose a write. */
const WATCH_SETTLE_MS = 30
const TERMINAL_NAMES = REVIEWER_PRESETS.filter((p) => TERMINAL_PRESETS.has(p.key))
  .map((p) => p.name)
  .join(' and ')

type CodedError = Error & { code: string; agent?: string }

function coded(message: string, code: string, agent?: string): CodedError {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}) })
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/** An error's code for a log line, which then names no path. */
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' ? c : e instanceof Error ? e.name : 'error'
}

type Prompt = 'permission' | 'question' | null

interface Live {
  rec: AgentTerminalRecord
  ptyId: string
  alive: boolean
  state: SessionState
  prompt: Prompt
  /** The question is agy's sign-in (OSC 7501 `blocked` kind `auth`): a question to the person like any other, kept apart
   *  only so a move from it to another question (setup after sign-in) is a move. */
  auth: boolean
  /** It has had a known state since it started: the first is never news. */
  known: boolean
  /** When the session moved to its state (epoch ms): the status file's own time, else the Host's on receiving it. Null
   *  before it reported one. */
  at: number | null
  /** agy's OSC 7501 records, while the pty lives; null for a session whose state is not in its output. */
  scanner: ReturnType<typeof createProgramStatusScanner> | null
  /** An OSC 7501 state record arrived: agy's status file no longer gives the state. */
  osc: boolean
  usage: SessionUsage | null
  model: string | null
  /** The status file's reads, while the pty lives. */
  watch: StatusWatch | null
  poll: ReturnType<typeof setInterval> | null
  /** A read the watch asked for, once its events settle. */
  settle: ReturnType<typeof setTimeout> | null
  /** One read at a time; one asked for meanwhile runs after it. */
  reading: boolean
  again: boolean
  /** The file's last good text, so an unchanged file is not taken in again. */
  lastText: string | null
}

export function createAgentTerminals(d: AgentTerminalDeps): AgentTerminalsPort {
  const sessions = new Map<string, Live>()
  const byPty = new Map<string, Live>()
  const root = profilePaths(d.profileDir).agentTerminals
  const capturePath = path.join(root, CAPTURE_SCRIPT)
  const now = (): Date => (d.now ? d.now() : new Date())
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      // a log that throws is no reason for a session to fail
    }
  }
  const checkVersion = d.checkVersion ?? ((agent: ExternalReviewer, env: NodeJS.ProcessEnv) => checkAgentVersion(agent, { platform: d.platform, env }))
  const resolveCommand = d.resolveCommand ?? resolveAgentCommand
  const mintGateway = d.mintGateway ?? (() => gatewayTokenEnv({ gatewayGrant: [] }))
  const pollMs = d.statusPollMs ?? STATUS_POLL_MS
  const watchDir =
    d.watch ??
    ((dir: string, cb: (event: string, name: string | null) => void): StatusWatch => {
      const w = fsWatch(dir, (event, name) => cb(event, name === null ? null : String(name)))
      // A watch is no reason for the Host to stay up
      w.unref()
      return w
    })
  const listeners = new Set<(id: string, s: AgentTerminalSignal) => void>()

  /** Tells every subscriber, each apart: one that throws stops neither the others nor the session. */
  function tell(s: Live, signal: AgentTerminalSignal): void {
    for (const cb of [...listeners]) {
      try {
        cb(s.rec.id, signal)
      } catch (e) {
        log(`agent terminal ${s.rec.id}: a subscriber failed: ${messageOf(e)}`)
      }
    }
  }

  /**
   * A state the agent reported, taken while its pty lives: after its end it is `unknown`, whatever lands late. Taken,
   * timed and told only when it changed, with whether a person is to know: the same state said again is no news, and
   * not a new turn for a send's `since` either. `at` is when it happened, by the status file's own time; absent (OSC
   * 7501 carries none), when the Host received it.
   */
  function report(s: Live, state: SessionState, prompt: Prompt, auth: boolean, o: { title?: string; at?: number } = {}): void {
    if (!s.alive) return
    const p = state === 'waiting' ? prompt : null
    // A sign-in wait and a question wait are different waits: a move between them notifies once, though both read
    // waiting/question
    const a = p === 'question' && auth
    if (s.state === state && s.prompt === p && s.auth === a) return
    const notify = s.known && state === 'waiting' && (s.state === 'working' || p !== null)
    s.state = state
    s.prompt = p
    s.auth = a
    s.at = o.at ?? now().getTime()
    if (state !== 'unknown') s.known = true
    tell(s, { state, prompt: p, ...(o.title !== undefined ? { title: o.title } : {}), alive: true, notify })
  }

  /** A new conversation id: the session's record, which a resume after a Host restart reads, and its pty's note. */
  function keepConversation(s: Live, conversationId: string): void {
    const id = s.rec.id
    s.rec = { ...s.rec, conversationId }
    if (s.alive) d.ptys.note(s.ptyId, { conversationId })
    updateAgentTerminalRegistry(d.profileDir, (records) => records.map((r) => (r.id === id ? { ...r, conversationId } : r))).catch((e: unknown) =>
      log(`agent terminal ${id}: its conversation could not be recorded (${codeOf(e)})`)
    )
  }

  /** The status file, read whole. Never rejects: it runs off a watch and a timer, with no one to catch it. */
  async function readStatus(s: Live): Promise<void> {
    if (s.reading) {
      s.again = true
      return
    }
    s.reading = true
    try {
      const text = await fs.readFile(path.join(root, s.rec.id, STATUS_FILE), 'utf8').catch(() => null)
      if (text === null || text === s.lastText) return
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        return // half written, or not the writer's: the last good values stand
      }
      s.lastText = text
      const st = readAgentStatus(s.rec.preset, json)
      // A prompt open is a wait on the person, whatever else the file says (agy's tool_confirmation_pending)
      const prompt = st.prompt ?? null
      const state = prompt !== null ? 'waiting' : st.state
      if (state !== undefined && (s.scanner === null || !s.osc)) report(s, state, prompt, false, { at: st.at })
      if (st.usage !== undefined) s.usage = st.usage
      if (st.model !== undefined) s.model = st.model
      if (st.conversationId !== undefined && st.conversationId !== s.rec.conversationId) keepConversation(s, st.conversationId)
    } catch (e) {
      log(`agent terminal ${s.rec.id}: its status could not be read (${codeOf(e)})`)
    } finally {
      s.reading = false
      if (s.again) {
        s.again = false
        void readStatus(s)
      }
    }
  }

  /** The status file's reads: on its folder's watch once it settles, and every `pollMs` besides, since a watch can miss. */
  function watchStatus(s: Live): void {
    const read = (): void => void readStatus(s)
    try {
      const w = watchDir(path.join(root, s.rec.id), (_event, name) => {
        if (s.watch !== w || (name !== null && name !== STATUS_FILE)) return
        if (s.settle !== null) clearTimeout(s.settle)
        s.settle = setTimeout(() => {
          s.settle = null
          read()
        }, WATCH_SETTLE_MS)
        s.settle.unref?.()
      })
      w.on('error', (e) => {
        log(`agent terminal ${s.rec.id}: its status watch failed (${codeOf(e)}); the file is still read every ${pollMs} ms`)
        if (s.watch === w) stopWatch(s)
      })
      s.watch = w
    } catch (e) {
      log(`agent terminal ${s.rec.id}: its status folder cannot be watched (${codeOf(e)}); the file is read every ${pollMs} ms`)
    }
    s.poll = setInterval(read, pollMs)
    s.poll.unref?.()
    read()
  }

  function stopWatch(s: Live): void {
    const w = s.watch
    s.watch = null
    if (s.settle !== null) clearTimeout(s.settle)
    s.settle = null
    try {
      w?.close()
    } catch {
      // a watch that already failed has nothing to close
    }
  }

  // One data and one exit subscription for all the sessions, routed by pty id: the registry's listener sets only grow
  d.ptys.onData((ptyId, data) => {
    const s = byPty.get(ptyId)
    if (s === undefined || s.scanner === null) return
    try {
      for (const r of s.scanner.push(data)) {
        const next = agentStateOf(r)
        if (next === null) continue // a child's record
        s.osc = true
        report(s, next.state, next.prompt, r.state === 'blocked' && r.kind === 'auth', { title: r.title })
      }
    } catch (e) {
      log(`agent terminal ${s.rec.id}: its output could not be read for its state (${messageOf(e)})`)
    }
  })

  d.ptys.onExit((ptyId) => {
    const s = byPty.get(ptyId)
    if (s === undefined) return
    s.alive = false
    byPty.delete(ptyId)
    s.scanner = null
    const read = s.poll !== null
    if (s.poll !== null) clearInterval(s.poll)
    s.poll = null
    stopWatch(s)
    s.state = 'unknown'
    s.prompt = null
    s.auth = false
    // Its end is told once, whatever it said before, and also when it said nothing at all
    tell(s, { state: 'unknown', prompt: null, alive: false, notify: false })
    // What it wrote just before it ended, its conversation above all: a resume starts from it
    if (read) void readStatus(s)
  })

  /** Written when it is not there or says something else, through a temp file of its own: a statusLine running it
   *  meanwhile reads the old script or the new one, never half of one. */
  async function ensureCaptureScript(): Promise<void> {
    if ((await fs.readFile(capturePath, 'utf8').catch(() => null)) === AGY_CAPTURE_SCRIPT) return
    await fs.mkdir(root, { recursive: true })
    await writeThroughTmp(capturePath, AGY_CAPTURE_SCRIPT)
  }

  /** A session folder whose start failed, removed as far as it can be. */
  const discard = (dir: string): Promise<void> => fs.rm(dir, { recursive: true, force: true }).catch(() => {})

  function rowOf(s: Live): HostSession {
    const r = s.rec
    return {
      id: r.id,
      kind: 'terminal',
      title: r.title,
      accountId: null,
      cwd: r.cwd,
      alive: s.alive,
      state: s.state,
      ptyId: s.ptyId,
      agent: { id: catalogIdOf({ id: r.agentId, command: r.command, args: [], preset: r.preset }), instanceId: r.agentId, name: r.name, adapter: 'pty' },
      sources: sourcesOf('terminal', undefined, { preset: r.preset, status: r.status })
    }
  }

  async function create(o: AgentTerminalCreate, c: { callerBoxed: boolean }): Promise<HostSession> {
    if ((await d.policyMode()) === 'enforce') throw enforceUnavailable('agent-terminal')
    if (c.callerBoxed) throw sandboxUnavailable('agent-terminal')
    const reg = EXTERNAL_AGENT_ID.test(o.agentId) ? (await d.agents()).find((a) => a.id === o.agentId) : undefined
    if (reg === undefined) throw coded(`no agent is registered as ${o.agentId}`, 'NOT_FOUND')
    const preset = presetOf(reg)
    if (preset === null || !TERMINAL_PRESETS.has(preset)) throw coded(`${reg.name} does not open in a terminal: only ${TERMINAL_NAMES} do`, 'UNSUPPORTED_AGENT')
    await checkCwd(o.cwd, undefined, `CWD_MISSING: ${o.cwd} does not exist`)
    const ask = !(await d.bypass())
    const base = d.env(o.cwd)
    // Every start, so an agent downgraded since it was added is caught before it runs
    const version = await checkVersion(reg, base)
    if (version?.refusal) throw coded(version.refusal, agentErrorOf({ kind: 'too-old' }).code, reg.name)

    let id = newAgentTerminalId()
    while (sessions.has(id)) id = newAgentTerminalId()
    const sessionDir = path.join(root, id)
    // The Host's environment as the agent would get it, so a person's own OPENCODE_CONFIG_DIR is seen and kept
    const launch = terminalLaunchOf(reg, { sessionDir, nodePath: d.nodePath(), captureScriptPath: capturePath, ask, hostEnv: base })
    if ('error' in launch) throw coded(`${reg.name}: ${launch.error}`, 'UNSUPPORTED_AGENT')
    const resolved = await resolveCommand({ command: reg.command, args: launch.args }, d.platform)
    if (!resolved.ok) throw coded(`${reg.name} cannot be started: ${resolved.error}`, 'COMMAND_REFUSED', reg.name)

    const env = agentChildEnv(base, d.platform)
    const orch = d.orchEnv()
    if (orch !== undefined) {
      env.ASTERA_CLI = orch.cliPath
      env.ASTERA_PROFILE_DIR = d.profileDir
      env.ASTERA_SKILLS = orch.skillsPath
      env.ASTERA_SESSION = id
      prependToPath(env, path.dirname(orch.cliPath))
    }
    Object.assign(env, mintGateway(), launch.env)

    if (preset === 'antigravity') await ensureCaptureScript()
    try {
      await fs.mkdir(sessionDir, { recursive: true })
      for (const f of launch.files) {
        await fs.mkdir(path.dirname(f.path), { recursive: true })
        await writeThroughTmp(f.path, f.content)
      }
    } catch (e) {
      await discard(sessionDir)
      throw e
    }

    const ptyId = randomUUID()
    const opened = d.ptys.open({
      id: ptyId,
      file: resolved.file,
      args: resolved.args,
      opts: { cwd: o.cwd, cols: COLS, rows: ROWS, env },
      meta: { kind: 'agent', id, restore: { agentId: reg.id, cwd: o.cwd, title: o.title ?? null } }
    })
    if (!opened.ok) {
      await discard(sessionDir)
      throw coded(`${reg.name} could not be started: ${opened.error}`, agentErrorOf({ kind: 'exited' }).code, reg.name)
    }
    const rec: AgentTerminalRecord = {
      id,
      agentId: reg.id,
      name: reg.name,
      preset,
      command: reg.command,
      cwd: o.cwd,
      title: o.title ?? null,
      createdAt: now().toISOString(),
      ...(o.createdBy !== undefined ? { createdBy: o.createdBy } : {}),
      ...(o.startedBy !== undefined ? { startedBy: o.startedBy } : {}),
      ask,
      status: launch.status,
      ...(launch.statusReason !== undefined ? { statusReason: launch.statusReason } : {})
    }
    // Held before the record is written: the pty's end, and agy's first records, may come while it is
    const s: Live = {
      rec,
      ptyId,
      alive: true,
      state: 'unknown',
      prompt: null,
      auth: false,
      known: false,
      at: null,
      scanner: preset === 'antigravity' && launch.status === 'osc7501' ? createProgramStatusScanner() : null,
      osc: false,
      usage: null,
      model: null,
      watch: null,
      poll: null,
      settle: null,
      reading: false,
      again: false,
      lastText: null
    }
    sessions.set(id, s)
    byPty.set(ptyId, s)
    try {
      await updateAgentTerminalRegistry(d.profileDir, (records) => [...records.filter((r) => r.id !== id), rec])
    } catch (e) {
      // A session with no record could not be found again after a Host restart: it is ended, not left behind
      log(`agent terminal ${id}: its record could not be written (${messageOf(e)}), so its pty ${ptyId} is ended`)
      sessions.delete(id)
      byPty.delete(ptyId)
      d.ptys.kill(ptyId)
      throw e
    }
    log(`agent terminal ${id}: ${reg.name} started in pty ${ptyId}${launch.status === 'none' ? `, with no status source: ${launch.statusReason ?? 'none'}` : ''}`)
    // Its status file, once its record is there for a conversation to go into; not when its launch wired no status
    // writer, and not for a pty that already ended
    if (launch.status !== 'none' && s.alive) watchStatus(s)
    return rowOf(s)
  }

  return {
    create,
    list: () => [...sessions.values()].map(rowOf),
    has: (id) => sessions.has(id),
    turnOf: (id, since) => {
      const s = sessions.get(id)
      if (s === undefined) return null
      if (!s.alive) return { alive: false, state: 'unknown', prompt: null }
      if (since !== undefined && (s.at === null || s.at < since)) return { alive: true, state: 'unknown', prompt: null }
      return { alive: true, state: s.state, prompt: s.prompt }
    },
    usageOf: (id) => sessions.get(id)?.usage ?? null,
    modelOf: (id) => sessions.get(id)?.model ?? null,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }
  }
}
