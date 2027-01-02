// The Host's agent terminal sessions (S5b): a registered Antigravity (`agy`) or OpenCode agent started as its own TUI in a
// Host pty, as a Claude or Codex terminal is, but on no account and held here rather than by SessionManager. Each one is
// an Astera session id (`agt_<12 hex>`), a record in <profile>/agent-terminals/registry.json and a folder of its own,
// <profile>/agent-terminals/<id>/, holding everything the agent is given for it: agy's `--settings` file or OpenCode's
// config folder with the status plugin, and the `status.json` those write. Nothing the agent reads by default (its own
// configuration under the person's home) is written.
//
// - **A start**, in order: the refusals (Enforce and a sandboxed caller, as ACP is refused: no OS sandbox here either; the
//   registration, its preset, the folder, the permission setting), the launch gate (a person confirmed its exact command,
//   args and env, and every secret it needs is stored: nothing of it runs before, `--version` included), the version
//   gate, the command as the reviewers resolve it (and off Windows its program looked up on PATH, as Windows' pty open
//   does), then the files, the pty and the record. A refusal writes nothing; a pty that cannot be opened leaves no record.
// - **Asking** follows the session's own choice when its start gave one (release step 5, Task 7a: the start form's "권한 확인
//   없이 실행"), kept in its record for every resume: ticked, the agent's own flag that approves without asking (none for an OpenCode whose version could not be read); unticked,
//   it asks. A session started without one (by the Host, the CLI, a Run) follows Astera's permission mode, the value a
//   Claude terminal's bypass is read from, at each start: anything but bypass, and the session asks before acting; bypass,
//   and the agent gets its own flag that approves without asking (none for an OpenCode whose version could not be read).
// - **The environment**: the agent's own (agentChildEnv: without Astera's keys, the parent session's identity and the
//   Host's switches), then the registration's env (which its version check, its lookup and its launch see too), then what
//   a Claude terminal gets from Astera (the CLI with its shuttle on PATH, the profile, the skills, the session id), a
//   workload token with no shared server granted, and the launch's own variables. An OpenCode start on a model profile
//   (model profiles design 3.3) reads the profile with the request's refusals, and checks its Ollama once the start's
//   cheap refusals have passed, before anything is written or minted; its inline config is the launch's, and its record
//   keeps the binding it started on.
// - **The pty** is opened in the Host's registry under an `agent` note and announced to no app.
// - **Where a session stands** (Task 5). agy's state is the OSC 7501 records in its pty's output (one data subscription
//   for the manager, routed by pty id); OpenCode's is the `status.json` its plugin writes. agy's `status.json`, written by
//   its statusLine capture, gives its conversation, model and usage, and its state only until a record arrives. The file
//   is read on its folder's watch and every second besides; a half-written or foreign file is passed over, and the last
//   good values stand. A new conversation id goes into the record and the pty's note, which a resume starts from. The
//   pty's end makes the state `unknown`, stops the reads, and reads the file once more for its last conversation.
// - **What a person is told** (`notify` on each change): a move from working to waiting, or into a waiting with a
//   prompt from any other state or prompt; never the first known state after the start, never a repeat.
// - **A stop** (Task 6) kills the pty: a TUI has no stop protocol. Its end comes through the pty's exit as any end does,
//   and the record and the folder stay, since a resume needs them.
// - **A resume** starts the agent again in the same session (id, folder, cwd, title, record) on the conversation it last
//   reported, through a start's refusals and steps: asking (the session's own choice again, else the permission mode),
//   the version gate and the session's files are read and written again. The last run's `status.json` is removed and
//   the status reading starts over (S5b ruling R8), so the first state read is the new run's, and is silent as a start's
//   first state is.
// - **A Host restart** (`boot`): ptys die with the Host, so every record an earlier Host left is listed as ended, and is
//   resumed like any ended session.
// - **Usage by model** (model profiles design 3.9): an OpenCode session's is read from OpenCode's own store, a copy of it,
//   by its conversation (modelUsageOf), never written. Its answers are keyed against the binding it runs on and the ones
//   its record held before (`modelHeld`, final review I1: a model change it accepted on reopen leaves the binding it was
//   on there), so an answer on an earlier binding's model stays that profile's. Each read copies the whole database and the status bar asks every
//   few seconds, so a store that has not changed is not read again, and one read in the last USAGE_READ_MIN_MS stands
//   unless the caller asks fresh (`sessions read`). A session that ended has it read once more, then held.
// - **A name a person gives it** (release step 7, `rename`) is its record's `customTitle`, the row's title while it is set;
//   the title it was started with stays in the record and in its pty's note.
import { randomUUID } from 'node:crypto'
import { homedir as osHomedir } from 'node:os'
import { promises as fs, watch as fsWatch } from 'node:fs'
import path from 'node:path'
import { noPiAsk, piAskFile, piAskPath, piBashDir } from '../core/acp/piAdapter'
import { agentChildEnv, resolveAgentCommand } from '../core/acp/spawn'
import { checkAgentVersion, findOnPosixPath, isExecutableFile, type VersionCheck } from '../core/acp/version'
import { catalogIdOf } from '../core/agents/catalog'
import { declaredAgentOf, declaredStartOf } from '../core/agents/declared'
import { DECLARED_AGENT_KEY } from '../core/agents/declaredKey'
import { launchRefusalError, type LaunchGate } from '../core/agents/launchGate'
import { applyRegistrationEnv } from '../core/agents/registrationEnv'
import { accountDirOf } from '../core/agents/agentAccount'
import { copilotAsksByDefault, copilotSignedIn, copilotTrusts } from '../core/agents/copilotSignIn'
import { isHomePreset, type HomePreset } from '../core/agents/homeAgents'
import { homeOf } from '../core/agents/homeSignIn'
import { HOME_STORES } from '../core/agentHistory/homeStores'
import { newDshConversation, sameFolder } from '../core/agentTerminals/dshConversation'
import { STUB_MARKER } from '../core/orchestration/skills'
import { stripAnsi } from '../core/rolling/detect'
import { kimiModeOf } from '../core/agents/kimiMode'
import { agentLastAnswer } from '../core/agentHistory/lastAnswer'
import { conversationPage, createConversationReader, type ConversationAt } from '../core/agentHistory/conversation'
import { opencodeDbPath } from '../core/agentHistory/opencodeStore'
import { isAgentHistoryKind } from '../core/agentHistory/types'
import { watchTurn } from '../core/files/watchTurn'
import { readOpencodeUsage, type OpencodeUsage } from '../core/agentHistory/opencodeUsage'
import { redactAgentText } from '../core/acp/shared'
import type { AgentHistoryStore } from '../core/agentHistory/types'
import { agentErrorOf } from '../core/agents/errors'
import { isAgentTerminalId, newAgentTerminalId, newOpencodeSessionId, TERMINAL_PRESETS } from '../core/agentTerminals/ids'
import { GUIDE_STUB_FILE, guidePathsOf, homeGuideOf } from '../core/agentTerminals/guide'
import { AGY_CAPTURE_SCRIPT, opencodeMajor, terminalLaunchOf, type TerminalLaunch } from '../core/agentTerminals/launch'
import { OPENCODE_STATUS_PLUGIN } from '../core/agentTerminals/opencodePlugin'
import { agentSessionTitle, readAgentTerminalRegistry, updateAgentTerminalRegistry, type AgentLimitChoice, type AgentLimitWait, type AgentTerminalRecord } from '../core/agentTerminals/registry'
import { readAgentStatus } from '../core/agentTerminals/status'
import { agyQuotaOf, usageWriteDue, type AgentUsageBuckets, type AgentUsageRecord } from '../core/agentTerminals/usage'
import { recordAgentUsage } from '../core/agentTerminals/usageFile'
import { writeThroughTmp } from '../core/accounts/fileQueue'
import { enforceUnavailable } from '../core/audit/enforce'
import type { AuditMode } from '../core/audit/types'
import { gatewayTokenEnv } from '../core/extensions/resolve'
import type { SessionState } from '../core/hooks/sessionState'
import type { AgentTerminalCreate, AgentTerminalSignal, AgentTerminalsPort, HostSession } from '../core/orchestration/command'
import { createProgramResumeScanner, resumedConversation } from '../core/terminal/programResume'
import { agentStateOf, createProgramStatusScanner, type ProgramState } from '../core/terminal/programStatus'
import type { SessionUsage } from '../core/types'
import { profilePaths } from '../core/profile/paths'
import { sandboxUnavailable } from '../core/sandbox/unavailable'
import { prependToPath } from '../core/sessions/manager'
import { checkCwd } from '../core/sessions/pathProbe'
import { EXTERNAL_AGENT_ID, presetOf, REVIEWER_PRESETS, type ExternalReviewer, type PresetKey } from '../core/settings/externalReviewers'
import { bindingsHeldAfter, heldBindingsOf, keptModelsOf, modelProfileReopen, modelProfileStart, type ConversationModel, type ModelProfileStart } from '../core/modelProfiles/start'
import { modelBindingOf } from '../core/modelProfiles/store'
import type { ModelBinding, ModelProfilesPort } from '../core/modelProfiles/types'
import { checkConversationStore, conversationOpen } from './agentConversation'
import type { PtyRegistry } from './registry'
import { sourcesOf } from './sessions'

export interface AgentTerminalDeps {
  profileDir: string
  platform: NodeJS.Platform
  /** The Host's own pty registry. */
  ptys: Pick<PtyRegistry, 'open' | 'onExit' | 'onData' | 'note' | 'kill' | 'personSubmittedBetween' | 'personTypedAfter'>
  /** This profile's registrations, read at each start. */
  agents(): Promise<ExternalReviewer[]>
  /** Whether Astera's permission mode is bypass, read at each start of a session that made no choice of its own. Rejects
   *  on a settings file it cannot read, which may have said ask: the start is refused. */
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
  checkVersion?(agent: ExternalReviewer, env: NodeJS.ProcessEnv, o?: { fresh?: boolean; timeoutMs?: number }): Promise<VersionCheck | null>
  /** The Host's launch gate (launchGate.ts), asked at every start and resume before the version gate: a refusal is thrown
   *  as launchRefusalError and nothing of the agent runs. What it answers is the registration's env. */
  launch: LaunchGate
  /** The Host's agent chat session that holds a conversation, live or starting on it (round 3, R10): a start or a resume on
   *  it is refused as CONVERSATION_OPEN naming that session. Absent, none. */
  conversationHolder?(conversationId: string): string | undefined
  /** The last agent chat session on a conversation (model profiles design 3.5): a new terminal on it is compared against
   *  whichever of the two kinds was started last. Absent, none. */
  conversationBinding?(conversationId: string): ConversationModel | undefined
  /** What to hand the pty for the agent's command and arguments, `env` being the environment the agent gets before
   *  agentChildEnv; absent, resolveTerminalCommand. */
  resolveCommand?(r: { command: string; args: string[] }, platform: NodeJS.Platform, env?: NodeJS.ProcessEnv): Promise<TerminalCommand>
  /** How often a session's status file is read besides its folder's watch; absent, every second. */
  statusPollMs?: number
  /** How often a DeepSeek terminal's account is read for the conversation it opened (DSH_LIST_TRIES times); absent, every
   *  two seconds. */
  dshListPollMs?: number
  /** Watches a session's folder; absent, fs.watch. Test seam. */
  watch?(dir: string, cb: (event: string, name: string | null) => void): StatusWatch
  now?(): Date
  /** The home folder agy's history is under; absent, the OS's. Test seam. */
  homedir?(): string
  /** How an OpenCode session's usage is read from its store; absent, readOpencodeUsage. Test seam. */
  readModelUsage?: typeof readOpencodeUsage
  /** The model profiles an OpenCode start names (model profiles design 3.3): read, and the profile's Ollama checked, at each
   *  such start. Absent, a start that names one is refused as MODEL_PROFILE_UNKNOWN. */
  modelProfiles?: ModelProfilesPort
  /** Types a first prompt into a session that is free, as the Host's own (agentInput.ts): for an agent that takes none on its
   *  command line (Kimi Code). Absent, it is started without it. */
  deliver?(id: string, text: string): void
  log(m: string): void
}

/** What a terminal session's pty is opened with, or why it cannot be: `missing` when the program is not there. */
export type TerminalCommand = { ok: true; file: string; args: string[] } | { ok: false; error: string; missing?: true }

/**
 * What a terminal session's pty is opened with (resolveAgentCommand), and, off win32, whether its program is there.
 *
 * node-pty forks there before it runs the program, so a missing one would open a pty that ends at once: a session
 * recorded live that had already ended. On win32 the pty's own open refuses it (`File not found`). So off win32 it is
 * looked up as execvp will look it up, on the PATH the agent gets (`env`, before agentChildEnv, which keeps PATH), or at
 * its own path; one that is not there is `missing`, which the start refuses as win32's open is refused.
 */
export async function resolveTerminalCommand(
  r: { command: string; args: string[] },
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  o: { resolve?: typeof resolveAgentCommand; isExecutable?: (file: string) => boolean } = {}
): Promise<TerminalCommand> {
  const resolved = await (o.resolve ?? resolveAgentCommand)(r, platform)
  if (!resolved.ok || platform === 'win32') return resolved
  const isExecutable = o.isExecutable ?? isExecutableFile
  const there = resolved.file.includes('/') ? isExecutable(resolved.file) : findOnPosixPath(resolved.file, env.PATH ?? '', isExecutable) !== null
  return there ? resolved : { ok: false, error: `File not found: ${resolved.file}`, missing: true }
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
/** How much of a session's output is kept to find what comes before its first prompt, which can come in two pieces. */
const TYPED_TAIL = 1024
/** How often, and how many times, a DeepSeek terminal's account is read for the conversation it opened: DeepSeek makes it
 *  about 4 s after the first message (measured, 0.3.0-rc.2), so twenty seconds leave room for a slow disk. */
const DSH_LIST_POLL_MS = 2000
const DSH_LIST_TRIES = 10
/** How long a folder's watch is let settle before the file is read. One write is several events (the temp file, the
 *  rename), and a writer may write twice in a moment; one read after them holds the file open once, not each time. On
 *  Windows a writer's rename over a file being read is refused, so every read is a chance to lose a write. */
const WATCH_SETTLE_MS = 30
/** How long an OpenCode session's store read stands although the store changed since, for the status bar's polls: each
 *  read copies the whole database. */
const USAGE_READ_MIN_MS = 15_000
/** The longest model name a usage read keeps, as a chat's (remoteSessions.ts ACP_MODEL_MAX). */
const MODEL_TEXT_MAX = 200
const TERMINAL_NAMES = REVIEWER_PRESETS.filter((p) => TERMINAL_PRESETS.has(p.key))
  .map((p) => p.name)
  .join(', ')
  .replace(/, ([^,]*)$/, ' and $1')

type CodedError = Error & { code: string; agent?: string; details?: Record<string, unknown> }

function coded(message: string, code: string, agent?: string, details?: Record<string, unknown>): CodedError {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}), ...(details !== undefined ? { details } : {}) })
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/** The name a person gave a session (release step 7), when its record holds one: a record an edit spoiled holds none. */
const customTitleOf = (r: AgentTerminalRecord): string | undefined => (typeof r.customTitle === 'string' && r.customTitle !== '' ? r.customTitle : undefined)
/** An error's code for a log line, which then names no path. */
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' ? c : e instanceof Error ? e.name : 'error'
}

type Prompt = 'permission' | 'question' | null

/** Where a terminal's conversation is looked for when its launch names none: the account's folder of the agent's store. */
type ConversationsIn = { preset: HomePreset; home: string }

interface Live {
  rec: AgentTerminalRecord
  /** Its pty, the last one when it has ended; null for a session an earlier Host left, whose pty went with it. */
  ptyId: string | null
  alive: boolean
  /** A resume of it is under way: a second one, and a stop, wait until it is over. */
  resuming: boolean
  /** Its run: a resume starts the next one, and a status read begun in an earlier run is that run's, not taken. */
  run: number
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
  /** The conversation Kimi or Pi says it is on (OSC 7577), while the pty lives; null for an agent that is not asked. */
  resumes: ReturnType<typeof createProgramResumeScanner> | null
  /** A first prompt it is still to be given, once it is free and its input box is there: before, it can say it is free and
   *  then ask about the folder or old data, which what is typed would answer. `tail`: the end of its output so far. */
  typed: { text: string; after: string; tail: string; shown: boolean } | null
  /** What it shows once its input box takes what is typed (TerminalLaunch.ready): until then nothing is typed into it,
   *  whatever state it says. Null for an agent with no such text. */
  ready: { after: string; tail: string; shown: boolean } | null
  /** Where the conversation a DeepSeek terminal opened is looked for once it starts working (dshConversation.ts): it takes
   *  no id for a new one. Null when it is known, or for any other agent. `order`: when it first went working, among the
   *  manager's terminals (absent before), which decides which of two on one account and folder takes the first one made. */
  finding: { home: string; preset: HomePreset; openedAt: number; timer: ReturnType<typeof setTimeout> | null; tries: number; order?: number } | null
  /** An OSC 7501 state record arrived: agy's status file no longer gives the state. */
  osc: boolean
  /** Copilot asks whether this run's folder can be trusted, after it said `idle` (measured, 1.0.128): until the person
   *  answers, that state is their question. `asked` is when it was said, null before it. Null when it asks nothing. */
  trust: { asked: number | null } | null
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

/** What `onAgyEvent` tells. `stop` is the person's (or a caller's) explicit stop of a session, running or already closed:
 *  it ends a limit wait, which a pty's end alone does not. */
export type AgyEvent =
  | { t: 'status'; outputTokens: number | null; buckets: AgentUsageBuckets | null }
  | { t: 'osc'; state: ProgramState; kind?: 'permission' | 'question' | 'auth' }
  | { t: 'stop' }

/** The manager as the Host holds it: the command layer's port, and which of its sessions holds a conversation, for the
 *  Host's agent chat sessions (round 3, R10). */
export interface AgentTerminalManager extends AgentTerminalsPort {
  /** What the limit-resume module reads (release step 9). `status`: each newly parsed status text of an Antigravity
   *  session; `osc`: each top-level OSC 7501 record of one; `stop`: `stop()` of any session that it does not refuse, before
   *  the kill, for a session already closed too (a tab closed on an ended session, ruling R9), and for a session being
   *  resumed (the stop is refused BUSY, but the person's intent for its wait stands). An unknown id (NOT_FOUND) tells nothing. Each subscriber is isolated as `subscribe`'s are. Returns the unsubscribe. */
  onAgyEvent(cb: (id: string, e: AgyEvent) => void): () => void
  /** What the limit-resume module needs of a session's record; undefined for an unknown id. */
  limitOf(id: string): { agentId: string; preset: string; conversationId?: string; limitResume?: AgentLimitChoice; limitWait?: AgentLimitWait } | undefined
  /** Writes the session's limit wait to its record; null removes it. An unknown id is ignored, a failed write is logged. The
   *  promise settles once the registry write has (never rejects): a caller that must not go on before it awaits it. */
  setLimitWait(id: string, w: AgentLimitWait | null): Promise<void>

  /** The session of this manager that holds the conversation: running, being resumed, or starting on it; undefined for
   *  none. Its own sessions alone: it never asks the chat sessions back. */
  conversationHolder(conversationId: string): string | undefined

  /** The session of this manager started last on a conversation, whether or not on a model profile (design 3.5): its
   *  profile, the earlier models it keeps and its last start; undefined for none. Its own sessions alone. */
  conversationBinding(conversationId: string): ConversationModel | undefined

  /** AgentTerminalsPort.modelUsageOf, which this manager always has. */
  modelUsageOf(id: string, o?: { fresh?: boolean }): Promise<OpencodeUsage | null>
}

export function createAgentTerminals(d: AgentTerminalDeps): AgentTerminalManager {
  const sessions = new Map<string, Live>()
  const byPty = new Map<string, Live>()
  /** The last `Live.finding.order` given. */
  let workingOrder = 0
  /** A past conversation a create is starting on, by the session id it will be held under, until that session is held. */
  const opening = new Map<string, string>()
  const root = profilePaths(d.profileDir).agentTerminals
  const capturePath = path.join(root, CAPTURE_SCRIPT)
  const opencodeConfigDir = path.join(root, 'opencode')
  const opencodePluginPath = path.join(opencodeConfigDir, 'plugins', 'astera-status.js')
  const guidePaths = guidePathsOf(root)
  /** Told once per manager: a Host with no guide to give starts every agent without it. */
  let guideMissingTold = false
  const now = (): Date => (d.now ? d.now() : new Date())
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      // a log that throws is no reason for a session to fail
    }
  }
  const checkVersion = d.checkVersion ?? ((agent: ExternalReviewer, env: NodeJS.ProcessEnv, o?: { fresh?: boolean; timeoutMs?: number }) => checkAgentVersion(agent, { platform: d.platform, env, ...o }))
  const resolveCommand = d.resolveCommand ?? resolveTerminalCommand
  const mintGateway = d.mintGateway ?? (() => gatewayTokenEnv({ gatewayGrant: [] }))
  const pollMs = d.statusPollMs ?? STATUS_POLL_MS
  const watchDir =
    d.watch ??
    ((dir: string, cb: (event: string, name: string | null) => void): StatusWatch => {
      const w = fsWatch(dir, (event, name) => {
        watchTurn.heard(name)
        cb(event, name === null ? null : String(name))
      })
      // A watch is no reason for the Host to stay up
      w.unref()
      return w
    })
  const listeners = new Set<(id: string, s: AgentTerminalSignal) => void>()
  /** The last usage record written per registration, so a status line that changed nothing writes nothing (R1). */
  const lastUsage = new Map<string, AgentUsageRecord>()

  /** The last read of each OpenCode session's store (model profiles design 3.9): where, which conversation, the store's size
   *  and times then, when, what it gave, and whether it is the one after the session ended (`final`). */
  const usageReads = new Map<string, { dbPath: string; conversation: string; stamp: string; at: number; value: OpencodeUsage | null; final: boolean }>()
  /** A read under way per session: a second ask meanwhile waits for it. */
  const usagePending = new Map<string, Promise<OpencodeUsage | null>>()
  /** The sessions whose store could not be read, told once in the log until a read succeeds again. */
  const usageUnread = new Set<string>()

  const agyListeners = new Set<(id: string, e: AgyEvent) => void>()
  /** Tells every `onAgyEvent` subscriber, each apart as `tell` does. The callers keep `status` and `osc` to Antigravity
   *  sessions; `stop` is told for any. */
  function tellAgy(s: Live, e: AgyEvent): void {
    for (const cb of [...agyListeners]) {
      try {
        cb(s.rec.id, e)
      } catch (err) {
        log(`agent terminal ${s.rec.id}: an agy subscriber failed: ${messageOf(err)}`)
      }
    }
  }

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
   *
   * `changesOnly` (OpenCode's file): its writer writes only on a change, so a file newer than the state it gave is a turn
   * whose middle the read missed (busy, then an error at once, inside a watch's settle). The same state is timed anew
   * then, for a send's wait, and told to nobody, since nothing a person sees moved. agy's statusLine rewrites its file
   * on a timer, so its rewrite is no such turn.
   */
  function report(s: Live, state: SessionState, prompt: Prompt, auth: boolean, o: { title?: string; at?: number; changesOnly?: boolean } = {}): void {
    if (!s.alive) return
    const p = state === 'waiting' ? prompt : null
    // A sign-in wait and a question wait are different waits: a move between them notifies once, though both read
    // waiting/question
    const a = p === 'question' && auth
    if (s.state === state && s.prompt === p && s.auth === a) {
      if (o.changesOnly === true && o.at !== undefined && (s.at === null || o.at > s.at)) s.at = o.at
      return
    }
    const notify = s.known && state === 'waiting' && (s.state === 'working' || p !== null)
    s.state = state
    s.prompt = p
    s.auth = a
    s.at = o.at ?? now().getTime()
    if (state !== 'unknown') s.known = true
    tell(s, { state, prompt: p, ...(o.title !== undefined ? { title: o.title } : {}), alive: true, notify })
    giveTyped(s)
    // A turn started: its input box took what was typed, whatever it reads (dsh-tui's first-run guide only says idle)
    if (state === 'working' && s.ready !== null) s.ready.shown = true
    if (state === 'working' && s.finding !== null) {
      // Each turn is read for anew: a first turn slower than its reads (a slow disk) is found at the next one
      s.finding.tries = 0
      s.finding.order ??= ++workingOrder
      findConversation(s)
    }
  }

  function giveTyped(s: Live): void {
    if (s.typed === null || !s.typed.shown || s.state !== 'waiting' || s.prompt !== null) return
    const { text } = s.typed
    s.typed = null
    d.deliver?.(s.rec.id, text)
  }

  /** A new conversation id: the session's record, which a resume after a Host restart reads, and its pty's note. */
  function keepConversation(s: Live, conversationId: string): void {
    const id = s.rec.id
    s.rec = { ...s.rec, conversationId }
    if (s.alive && s.ptyId !== null) d.ptys.note(s.ptyId, { conversationId })
    updateAgentTerminalRegistry(d.profileDir, (records) => records.map((r) => (r.id === id ? { ...r, conversationId } : r))).catch((e: unknown) =>
      log(`agent terminal ${id}: its conversation could not be recorded (${codeOf(e)})`)
    )
    // The app reads a terminal's last answer by this id, and agy's turn end (OSC 7501) can come before it: the same state is
    // told again, to nobody (notify false), carrying it
    if (s.alive) tell(s, { state: s.state, prompt: s.prompt, alive: true, notify: false })
  }

  /** agy's quota buckets, written to the profile when they changed or a minute has passed. A status with no quota writes
   *  nothing. A write that fails is logged and the status read goes on. */
  function keepUsage(s: Live, json: unknown): void {
    const buckets = agyQuotaOf(json)
    if (buckets === null) return
    const at = now()
    if (!usageWriteDue(lastUsage.get(s.rec.agentId), buckets, at.getTime())) return
    const rec: AgentUsageRecord = { buckets, checkedAt: at.toISOString() }
    lastUsage.set(s.rec.agentId, rec)
    recordAgentUsage(d.profileDir, s.rec.agentId, rec).catch((e: unknown) => log(`agent terminal ${s.rec.id}: its usage could not be kept (${codeOf(e)})`))
  }

  /** The status file, read whole. Never rejects: it runs off a watch and a timer, with no one to catch it. */
  async function readStatus(s: Live): Promise<void> {
    if (s.reading) {
      s.again = true
      return
    }
    // OpenCode 2.x and Copilot say their state in OSC 7501 and write no status file; one found there is not their own, and
    // must not change the conversation Astera named for them
    // A declared agent's terminal writes none (provider plugin SDK §7)
    if (s.rec.preset === 'plugin' || (s.rec.preset !== 'antigravity' && s.rec.status === 'osc7501')) return
    s.reading = true
    const run = s.run
    try {
      const text = await fs.readFile(path.join(root, s.rec.id, STATUS_FILE), 'utf8').catch(() => null)
      // A read begun before a resume is the last run's file: the new run starts from nothing
      if (run !== s.run || text === null || text === s.lastText) return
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
      if (state !== undefined && (s.scanner === null || !s.osc)) report(s, state, prompt, false, { at: st.at, changesOnly: s.rec.preset === 'opencode' })
      if (st.usage !== undefined) s.usage = st.usage
      if (st.model !== undefined) s.model = st.model
      if (s.rec.preset === 'antigravity') {
        keepUsage(s, json)
        tellAgy(s, { t: 'status', outputTokens: st.outputTokens ?? null, buckets: agyQuotaOf(json) })
      }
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
        // Told raw, before it is read as a state: a record of agy's own (a child's carries an `id`)
        if (s.rec.preset === 'antigravity' && r.id === undefined) tellAgy(s, { t: 'osc', state: r.state, ...(r.kind !== undefined ? { kind: r.kind } : {}) })
        const next = agentStateOf(r)
        if (next === null) continue // a child's record
        s.osc = true
        if (s.trust !== null && r.state === 'idle') {
          s.trust.asked ??= now().getTime()
          next.prompt = 'question'
        } else s.trust = null // a turn, or a question of its own: the folder was answered for
        report(s, next.state, next.prompt, s.rec.preset === 'antigravity' && r.state === 'blocked' && r.kind === 'auth', { title: r.title })
      }
      // What it draws once the person answered the question, by Enter or by the number of a Yes, which it takes at once
      const asked = s.trust?.asked ?? null
      if (asked !== null && (d.ptys.personSubmittedBetween(ptyId, asked, now().getTime()) || /^[12]$/.test(d.ptys.personTypedAfter(ptyId, asked) ?? ''))) {
        s.trust = null
        report(s, 'waiting', null, false)
      }
      for (const argv of s.resumes?.push(data) ?? []) {
        const conversation = resumedConversation(argv)
        if (conversation !== null && conversation !== s.rec.conversationId) keepConversation(s, conversation)
      }
      if (s.typed !== null && !s.typed.shown) {
        const seen = s.typed.tail + data
        s.typed.shown = stripAnsi(seen).includes(s.typed.after)
        s.typed.tail = seen.slice(-TYPED_TAIL)
        giveTyped(s)
      }
      if (s.ready !== null && !s.ready.shown) {
        const seen = s.ready.tail + data
        s.ready.shown = stripAnsi(seen).includes(s.ready.after)
        s.ready.tail = s.ready.shown ? '' : seen.slice(-TYPED_TAIL)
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
    s.resumes = null
    if (s.typed !== null) log(`agent terminal ${s.rec.id}: it ended before its first prompt could be given`)
    s.typed = null
    stopFinding(s)
    s.finding = null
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

  /** OpenCode's shared status plugin, written as the capture script is: only when it differs, through a temp file of its
   *  own. Sessions starting together write the same text, so a rename racing another leaves the same file. */
  async function ensureOpencodePlugin(): Promise<void> {
    if ((await fs.readFile(opencodePluginPath, 'utf8').catch(() => null)) === OPENCODE_STATUS_PLUGIN) return
    await fs.mkdir(path.dirname(opencodePluginPath), { recursive: true })
    await writeThroughTmp(opencodePluginPath, OPENCODE_STATUS_PLUGIN)
  }

  /** The orchestration guide's text: the stub in the Host's skills folder, which Claude and Codex are given too. Only read
   *  here, so a start that is refused is refused before anything is written. Undefined, told once, when the Host has no
   *  orchestration env or the stub cannot be read: the agent then starts without the guide. */
  async function readGuide(): Promise<string | undefined> {
    const orch = d.orchEnv()
    const text = orch === undefined ? undefined : await fs.readFile(path.join(orch.skillsPath, GUIDE_STUB_FILE), 'utf8').catch(() => undefined)
    if (text === undefined && !guideMissingTold) {
      guideMissingTold = true
      log(`agent terminals: the orchestration guide is not given to agents (${orch === undefined ? 'this Host has no orchestration env' : `${GUIDE_STUB_FILE} cannot be read in ${orch.skillsPath}`}); they start without it`)
    }
    return text
  }

  /** The guide's two skill files, each written whole through a temp file of its own, and only when missing or different.
   *  OpenCode's lies in Astera's own config folder, never in a person's OPENCODE_CONFIG_DIR, so it is harmless to write for
   *  a session that does not load it. */
  async function ensureGuide(text: string): Promise<void> {
    for (const file of [guidePaths.agySkill, guidePaths.opencodeSkill]) {
      if ((await fs.readFile(file, 'utf8').catch(() => null)) === text) continue
      await fs.mkdir(path.dirname(file), { recursive: true })
      await writeThroughTmp(file, text)
    }
  }

  /** The guide in the folder an agent itself runs on (homeGuideOf): missing or Astera's own, it is brought to `text`. What
   *  cannot be written is told, and the agent starts without it, as an account of Claude's does. */
  async function ensureHomeGuide(home: string, text: string): Promise<void> {
    const file = homeGuideOf(home)
    try {
      const now = await fs.readFile(file, 'utf8').catch((e: unknown) => {
        if ((e as { code?: unknown }).code === 'ENOENT') return null
        throw e
      })
      if (now === text || (now !== null && !now.includes(STUB_MARKER))) return
      await fs.mkdir(path.dirname(file), { recursive: true })
      await writeThroughTmp(file, text)
    } catch (e) {
      log(`agent terminals: the orchestration guide could not be written to ${file} (${e instanceof Error ? e.message : String(e)})`)
    }
  }

  /** A session folder whose start failed, removed as far as it can be. */
  const discard = (dir: string): Promise<void> => fs.rm(dir, { recursive: true, force: true }).catch(() => {})

  /** The store's model names are OpenCode's own text: redacted, as a chat's model is (remoteSessions.ts ACP_MODEL_MAX). */
  function redactedUsage(u: OpencodeUsage): OpencodeUsage {
    const text = (t: string): string => redactAgentText(t, MODEL_TEXT_MAX)
    return {
      totals: u.totals.map((r) => ({ ...r, modelProviderId: text(r.modelProviderId), modelId: r.modelId === null ? null : text(r.modelId) })),
      last: u.last && { modelProviderId: text(u.last.modelProviderId), modelId: text(u.last.modelId) }
    }
  }

  /** The store's size and modification times, its WAL's too: what changes when OpenCode writes. Null when it is not there. */
  async function storeStamp(dbPath: string): Promise<string | null> {
    const db = await fs.stat(dbPath).catch(() => null)
    if (db === null) return null
    const wal = await fs.stat(`${dbPath}-wal`).catch(() => null)
    return `${db.size}:${db.mtimeMs}:${wal === null ? '-' : `${wal.size}:${wal.mtimeMs}`}`
  }

  const conversations = createConversationReader({ log })
  /** Where the session's conversation is kept; null while it has named none, and for an agent whose store is not known. An
   *  account of its own keeps them in its own folder; another's is where the environment its session was started with says,
   *  not the Host's bare one. */
  const conversationAt = async (id: string): Promise<ConversationAt | null> => {
    const rec = sessions.get(id)?.rec
    if (!rec?.conversationId || !isAgentHistoryKind(rec.preset)) return null
    const registration = (await d.agents()).find((a) => a.id === rec.agentId)
    return { kind: rec.preset, id: rec.conversationId, env: d.env(rec.cwd), homedir: d.homedir?.() ?? osHomedir(), ownDir: registration === undefined ? null : accountDirOf(registration) }
  }

  /** AgentTerminalsPort.modelUsageOf. OpenCode reads the environment its session was started with (its XDG_DATA_HOME /
   *  OPENCODE_DB), not the Host's bare one, so the store is found as lastAnswer finds it. Each read copies the whole
   *  database, so a read stands while the store has not changed, and for USAGE_READ_MIN_MS although it has, unless asked
   *  fresh. A session that ended has its store read once more, whatever that bound (unless it has not changed since the
   *  read held), so the answers it gave after the last read count; what that read gave is held and served from then on,
   *  never read again. One that gave null (a store it cannot read, or a read that threw) is tried again within the same
   *  bound only: the store changed, and USAGE_READ_MIN_MS passed unless asked fresh. A resume drops what is held, so its
   *  run's end reads once more of its own. */
  async function modelUsageOf(id: string, o: { fresh?: boolean } = {}): Promise<OpencodeUsage | null> {
    const s = sessions.get(id)
    const conversation = s?.rec.conversationId
    if (s === undefined || s.rec.preset !== 'opencode' || !conversation) return null
    const ended = !s.alive
    const held = usageReads.get(id)
    const same = held !== undefined && held.conversation === conversation
    // `final` counts only while the session is ended: it is the read after this end
    const final = ended && same && held.final
    if (final && held.value !== null) return held.value
    const dbPath = opencodeDbPath(d.env(s.rec.cwd), d.homedir?.() ?? osHomedir())
    const stamp = await storeStamp(dbPath)
    if (stamp === null) return null
    const at = now().getTime()
    if (same && held.dbPath === dbPath) {
      // Unchanged since the read held: after the end, that read is the last there will be
      if (held.stamp === stamp) {
        if (ended) held.final = true
        return held.value
      }
      // Changed: within the bound, the read held stands; the first read after an end does not wait for it
      const recent = o.fresh !== true && at - held.at < USAGE_READ_MIN_MS
      if (recent && (!ended || final)) return held.value
    }
    const pending = usagePending.get(id)
    if (pending !== undefined) return pending
    const binding = modelBindingOf(s.rec.modelBinding)
    // The bindings it held before (final review I1): its conversation's answers on their models stay theirs
    const heldBindings = heldBindingsOf(s.rec.modelHeld)
    const tellOnce = (m: string): void => {
      if (usageUnread.has(id)) return
      usageUnread.add(id)
      log(`agent terminal ${id}: ${m}`)
    }
    /** What a read gave, held unless a resume dropped this read since it began. */
    const hold = (value: OpencodeUsage | null): OpencodeUsage | null => {
      if (usagePending.get(id) === read) usageReads.set(id, { dbPath, conversation, stamp, at, value, final: ended })
      return value
    }
    const read: Promise<OpencodeUsage | null> = (d.readModelUsage ?? readOpencodeUsage)(dbPath, conversation, {
      agentId: s.rec.agentId,
      ...(binding !== undefined ? { binding } : {}),
      ...(heldBindings.length > 0 ? { held: heldBindings } : {}),
      log: tellOnce
    })
      .then((got) => {
        if (got !== null) usageUnread.delete(id)
        return hold(got && redactedUsage(got))
      })
      .catch((e: unknown) => {
        // withDbSnapshot answers null for what it cannot read; anything else is told once and held null the same way
        tellOnce(`its usage could not be read (${codeOf(e)})`)
        return hold(null)
      })
      .finally(() => {
        if (usagePending.get(id) === read) usagePending.delete(id)
      })
    usagePending.set(id, read)
    return read
  }

  /** A resume's new run: what was read of the last one is not its own. */
  function forgetUsage(id: string): void {
    usageReads.delete(id)
    usagePending.delete(id)
    usageUnread.delete(id)
  }

  function rowOf(s: Live): HostSession {
    const r = s.rec
    const custom = customTitleOf(r)
    const model = modelBindingOf(r.modelBinding)
    return {
      id: r.id,
      kind: 'terminal',
      // The name a person gave it, while it has one (release step 7)
      title: custom ?? r.title,
      ...(custom !== undefined ? { customTitle: custom } : {}),
      accountId: null,
      cwd: r.cwd,
      alive: s.alive,
      state: s.state,
      ...(s.ptyId !== null ? { ptyId: s.ptyId } : {}),
      agent: { id: catalogIdOf(r.preset === 'plugin' ? { id: r.agentId, command: r.command, args: [], plugin: r.plugin } : { id: r.agentId, command: r.command, args: [], preset: r.preset }), instanceId: r.agentId, name: r.name, adapter: 'pty' },
      sources: sourcesOf('terminal', undefined, { preset: r.preset, status: r.status }),
      ...(model !== undefined ? { model } : {}),
      ...(r.skipsChecks === true ? { skipsChecks: true as const } : {}),
      ...(r.slack !== undefined ? { slack: r.slack } : {}),
      ...(r.slackThread !== undefined ? { slackThread: r.slackThread } : {})
    }
  }

  /** OSC 7501 records (agy's, and OpenCode 2.x's), for a run whose launch turned them on; null for every other session. */
  const scannerOf = (r: AgentTerminalRecord): Live['scanner'] => (r.status === 'osc7501' ? createProgramStatusScanner() : null)

  /** What a run's launch leaves to do once its pty is open: what it was signed with, and a first prompt to type. */
  function runOn(s: Live, launch: TerminalLaunch, conversationsIn?: ConversationsIn): void {
    const token = launch.env.OSC7577_TOKEN
    s.resumes = token === undefined ? null : createProgramResumeScanner(token)
    s.typed = launch.typed === undefined ? null : { ...launch.typed, tail: '', shown: false }
    s.ready = launch.ready === undefined ? null : { after: launch.ready, tail: '', shown: false }
    stopFinding(s)
    s.finding = conversationsIn !== undefined && launch.conversationId === undefined ? { ...conversationsIn, openedAt: now().getTime(), timer: null, tries: 0 } : null
  }

  /** Whether another live terminal on `s`'s account and folder went working before it and is still looking. */
  function lookingBefore(s: Live, f: NonNullable<Live['finding']>): boolean {
    if (f.order === undefined) return false
    for (const o of sessions.values()) {
      const g = o.finding
      if (o === s || !o.alive || g === null || g.order === undefined || g.order > f.order || g.tries >= DSH_LIST_TRIES) continue
      if (sameFolder(g.home, f.home, d.platform) && sameFolder(o.rec.cwd, s.rec.cwd, d.platform)) return true
    }
    return false
  }

  function stopFinding(s: Live): void {
    if (s.finding?.timer != null) clearTimeout(s.finding.timer)
    if (s.finding !== null) s.finding.timer = null
  }

  /** Reads the account's conversations for the one this DeepSeek or Hermes terminal opened, every dshListPollMs,
   *  DSH_LIST_TRIES times from its first `working` (its conversation is made once the first message is sent); never
   *  rejects. */
  function findConversation(s: Live): void {
    const f = s.finding
    if (f === null || f.timer !== null || f.tries >= DSH_LIST_TRIES) return
    const run = s.run
    f.timer = setTimeout(() => {
      f.timer = null
      // DeepSeek makes the conversations in the order their first messages were sent: one on the same account and folder
      // that went working first, still looking, takes the first one made, so this one waits for it, a read not counted
      if (lookingBefore(s, f)) return findConversation(s)
      f.tries++
      void HOME_STORES[f.preset]
        .list(f.home, { platform: d.platform, log })
        .then((list) => {
          if (s.finding !== f || s.run !== run || !s.alive) return
          const taken = new Set(list.map((c) => c.id).filter((c) => ownHolderOf(c, s.rec.id) !== undefined || d.conversationHolder?.(c) !== undefined))
          const id = newDshConversation(list, { cwd: s.rec.cwd, openedAt: f.openedAt, taken, platform: d.platform })
          if (id !== null) {
            s.finding = null
            keepConversation(s, id)
          } else findConversation(s)
        })
        .catch((e: unknown) => {
          log(`agent terminal ${s.rec.id}: its conversations could not be read (${codeOf(e)})`)
          if (s.finding === f) findConversation(s)
        })
    }, d.dshListPollMs ?? DSH_LIST_POLL_MS)
  }

  /** A session as this manager holds it, nothing read of its status yet: running in `ptyId`, or, with null, one an
   *  earlier Host left, whose pty went with it. */
  function liveOf(rec: AgentTerminalRecord, ptyId: string | null): Live {
    return {
      rec,
      ptyId,
      alive: ptyId !== null,
      resuming: false,
      run: 0,
      state: 'unknown',
      prompt: null,
      auth: false,
      known: false,
      at: null,
      scanner: ptyId !== null ? scannerOf(rec) : null,
      osc: false,
      resumes: null,
      typed: null,
      ready: null,
      finding: null,
      trust: null,
      usage: null,
      model: null,
      watch: null,
      poll: null,
      settle: null,
      reading: false,
      again: false,
      lastText: null
    }
  }

  /** Enforce, and a caller in its CLI's sandbox, start no agent terminal (no OS sandbox here either, as for an ACP agent):
   *  a create's and a resume's first refusals, before any registration is read. */
  async function refuseUnsandboxed(callerBoxed: boolean): Promise<void> {
    if ((await d.policyMode()) === 'enforce') throw enforceUnavailable('agent-terminal')
    if (callerBoxed) throw sandboxUnavailable('agent-terminal')
  }

  const registrationOf = async (agentId: string): Promise<ExternalReviewer | undefined> =>
    EXTERNAL_AGENT_ID.test(agentId) ? (await d.agents()).find((a) => a.id === agentId) : undefined

  /** A start whose agent could not be started: its pty could not be opened, or its program is not there. */
  const cannotStart = (reg: ExternalReviewer, error: string): CodedError => coded(`${reg.name} could not be started: ${error}`, agentErrorOf({ kind: 'exited' }).code, reg.name)

  /** The registration's preset, when it is one that opens in a terminal; `plugin` for a declared agent with a terminal side,
   *  which is refused here with the reason when its plugin cannot run it now (provider plugin SDK §7). */
  function terminalPresetOf(reg: ExternalReviewer): PresetKey | 'plugin' {
    if (reg.plugin !== undefined) {
      const start = declaredStartOf(reg, 'terminal')
      // The agent's key beside its name, as a chat's refusal has it (acpSessions.ts): the app words the refusal by it
      if (!start.ok) throw Object.assign(coded(start.error, start.code, reg.name), { agentId: reg.plugin })
      return 'plugin'
    }
    const preset = presetOf(reg)
    if (preset === null || !TERMINAL_PRESETS.has(preset)) throw coded(`${reg.name} does not open in a terminal: only ${TERMINAL_NAMES} do`, 'UNSUPPORTED_AGENT')
    return preset
  }

  /** A start nothing refused: what its pty is opened with, and the session's files. */
  interface Prepared {
    ask: boolean
    /** The start gave the agent its skip flag (a ticked box, or Astera's bypass with no choice, and not an unreadable OpenCode). */
    skip: boolean
    sessionDir: string
    launch: TerminalLaunch
    /** Copilot will ask whether the folder can be trusted (`Live.trust`). */
    asksTrust: boolean
    /** The account folder a DeepSeek terminal's new conversation is looked for in (`Live.finding`). */
    conversationsIn?: ConversationsIn
    file: string
    args: string[]
    env: Record<string, string | undefined>
    /** The orchestration guide's text, when the agent is started with it. */
    guide?: string
    /** The folder the agent runs on, for one that finds the guide there alone. */
    guideHome?: string
    /** The model profile the agent is started on, which its record keeps; absent for none. */
    modelBinding?: ModelBinding
    /** The earlier models of its conversation its record keeps beside that profile (modelProfileReopen); absent for none. */
    modelKept?: string[]
    /** The bindings its record holds before that profile (bindingsHeldAfter, final review I1): a reopen's, with the binding
     *  it left when an accepted change or a profile gone replaced it; absent for none. */
    modelHeld?: ModelBinding[]
  }

  /** A conversation reopened on the profile its session started on (model profiles design 3.5): the binding of the session
   *  it was last open in, and whether the person accepted a change of it. */
  interface Reopen {
    binding: ModelBinding
    /** The earlier models of the conversation that session's record keeps. */
    kept: readonly string[]
    /** The bindings that session's record held before `binding` (heldBindingsOf); none for a chat's. */
    held: readonly ModelBinding[]
    accept: boolean
  }

  /** The rest of what can refuse a start, a create's and a resume's alike, before anything is written: the folder, the
   *  permission setting, the launch gate (asked with the session's id), the version gate, the launch and its command.
   *  Then the environment, the registration's env over agentChildEnv's. `resume` is the conversation the agent is
   *  started on. `initialPrompt` is a create's first prompt (release step 2: an agent coordinator's launch prompt); a
   *  resume never passes one. `coordinator`: a Run's coordinator, refused where it could not coordinate. `bypass`: the
   *  session's own choice (release step 5, Task 7a), which needs no settings file; absent, Astera's permission mode is
   *  read. `conversationStore`: the store a new start's `resume` was read from (release step 6), checked against the
   *  agent and its settled version before anything is read, written or minted. `model`: the model profile an OpenCode
   *  start runs on (modelProfileStart): its inline config is handed to the launch, and its Ollama is checked once every
   *  other refusal here has passed, before the token is minted. `reopen`: the binding of a conversation reopened (a
   *  resume, a new terminal on it), held to the profile as it is now once the version is settled (modelProfileReopen):
   *  a 2.x terminal goes on with the conversation's last model, which a change then keeps in its menu. A change not
   *  accepted is refused MODEL_PROFILE_CHANGED here, before anything is written, minted or started. */
  async function prepare(
    reg: ExternalReviewer,
    id: string,
    cwd: string,
    o: { resume?: string; conversationStore?: AgentHistoryStore; initialPrompt?: string; coordinator?: true; bypass?: boolean; model?: ModelProfileStart; reopen?: Reopen } = {}
  ): Promise<Prepared> {
    const { resume, initialPrompt } = o
    await checkCwd(cwd, undefined, `CWD_MISSING: ${cwd} does not exist`)
    const ask = o.bypass !== undefined ? !o.bypass : !(await d.bypass())
    // The agent's own flag follows the session's tick, or with no choice of its own Astera's permission mode ("앱 설정을 따라
    // 모두 적용", amending ADR-UA-21); a session's own false still asks
    const ticked = o.bypass === true || (o.bypass === undefined && !ask)
    // A person confirmed this exact command, args and env, and every secret it needs is stored: before anything of the
    // agent runs, its version included. A gate that throws stops the start as well
    const gate = await d.launch.check(reg, { sessionId: id })
    if (!gate.ok) throw launchRefusalError(gate.refusal)
    const hostEnv = d.env(cwd)
    // The environment the agent gets before agentChildEnv, the registration's env in it: what its version check runs with,
    // its program is looked up on and its launch reads a person's own settings from
    const base = applyRegistrationEnv({ ...hostEnv }, gate.env, d.platform)
    // Every start, so an agent downgraded since it was added is caught before it runs
    let version = await checkVersion(reg, base)
    // An OpenCode whose version could not be read (its 5 s read can time out the first time after an update, while a scanner
    // holds the new file) is read once more, afresh and with more time: a 2.x guessed to be 1.x would share its service
    const isOpencode = presetOf(reg) === 'opencode'
    if (isOpencode && version !== null && version.version === null) {
      const again = await checkVersion(reg, base, { fresh: true, timeoutMs: 15_000 })
      if (again?.version != null) version = again
    }
    if (version?.refusal) throw coded(version.refusal, agentErrorOf({ kind: 'too-old' }).code, reg.name)
    const sessionDir = path.join(root, id)
    // Still unreadable: it may be a 2.x, whose shared background service would carry this session's id and token to later
    // sessions, so it starts as a plain terminal that is given no way to run `astera`
    const unreadable = isOpencode && (version?.version ?? null) === null
    // Hermes's shell is handed none of Astera's session (spec 2026-12-19, the person's decision), only the mark its launch
    // gives, so it starts as plain as an unreadable OpenCode: no commands, no token, no guide
    const isHermes = presetOf(reg) === 'hermes'
    const bare = unreadable || isHermes
    // A coordinator with no way to run `astera` would hold its Run's slot and coordinate nothing (release step 2)
    if (unreadable && o.coordinator === true)
      throw coded(`${reg.name}'s version could not be read, so it cannot coordinate a Run: it would start without Astera's commands`, 'UNSUPPORTED_VERSION', reg.name)
    if (isHermes && o.coordinator === true)
      throw coded(`${reg.name} is handed no Astera session in its terminal, so it cannot coordinate a Run there: its chat can`, 'UNSUPPORTED_AGENT', reg.name)
    // A coordinator Astera cannot see working and waiting would hold its Run's slot unseen (provider plugin SDK §7)
    const declared = reg.plugin !== undefined ? declaredAgentOf(reg.plugin) : undefined
    if (declared !== undefined && o.coordinator === true && declared.terminal?.status !== 'osc7501')
      throw coded(`${reg.name} says nothing of its state in its terminal, so it cannot coordinate a Run there`, 'UNSUPPORTED_AGENT', reg.name)
    // The store against the agent and its settled version (agentConversation.ts, as an agent chat's start on it checks it)
    if (o.conversationStore !== undefined) checkConversationStore(reg, o.conversationStore, version?.version ?? null)
    let model = o.model
    let modelBinding = o.model?.binding
    let modelKept: string[] | undefined
    let modelHeld: ModelBinding[] | undefined
    if (o.reopen !== undefined) {
      // OpenCode 2.x reopened on a conversation goes on with its last model, whatever the config says (measured, r12); a
      // version that could not be read is taken for 2.x, the cautious reading
      const keepsLast = isOpencode && (opencodeMajor(version?.version ?? null) ?? 2) >= 2
      const reopened = await modelProfileReopen(d.modelProfiles, o.reopen.binding, { name: reg.name, opencode: isOpencode }, { accept: o.reopen.accept, keepsLast, kept: o.reopen.kept })
      model = reopened.start
      modelBinding = reopened.binding
      modelKept = reopened.kept
      // The binding it leaves, when the change accepted (or the profile gone) replaces it: its answers stay its own
      modelHeld = bindingsHeldAfter(o.reopen.held, o.reopen.binding, reopened.binding)
    }
    // An unreadable OpenCode is never forced into a flag it may not have: a ticked box gives it no --auto there
    const skip = ticked && !unreadable
    if (isOpencode) {
      if (unreadable) log(`agent terminal ${id}: opencode version unreadable: ${reg.command}; started without Astera's commands, ${ask ? 'asking through both permission variables' : o.bypass === true ? "the session's bypass gives no --auto on an unreadable version: OpenCode's own mode" : 'permission mode bypass'}`)
      else log(`agent terminal ${id}: opencode ${version?.version ?? ''} → ${(opencodeMajor(version?.version ?? null) ?? 0) >= 2 ? '2.x' : '1.x'} launch`)
    }
    const ownDir = accountDirOf(reg)
    const preset = presetOf(reg)
    // Grok Build and Kimi Code read it from the folder they run on only (homeGuideOf), and the PC's is the person's own
    const guideHome = preset === 'grok' || preset === 'kimi' ? ownDir : undefined
    // A declared terminal takes no folder of Astera's, so it is given no guide to find there
    const guide = bare || guideHome === null || declared !== undefined ? undefined : await readGuide()
    const copilotDir = preset === 'copilot' ? homeOf('copilot', base, d.homedir?.() ?? osHomedir(), ownDir) : null
    const copilot =
      copilotDir === null
        ? undefined
        : { sessionId: randomUUID(), signedIn: await copilotSignedIn(reg), asksByDefault: await copilotAsksByDefault(copilotDir) }
    const home =
      declared !== undefined
        ? { sessionId: randomUUID(), resumeToken: randomUUID() }
        : !isHomePreset(preset) || preset === 'copilot'
        ? undefined
        : {
            sessionId: randomUUID(),
            resumeToken: randomUUID(),
            ...(preset === 'kimi' && ask ? { kimiMode: await kimiModeOf(homeOf('kimi', base, d.homedir?.() ?? osHomedir(), ownDir), resume) } : {}),
            ...(preset === 'pi' ? { piAsk: piAskPath(root) } : {})
          }
    // The Host's environment as the agent would get it, so a person's own OPENCODE_CONFIG_DIR is seen and kept
    const launch = terminalLaunchOf(reg, { platform: d.platform, sessionDir, nodePath: d.nodePath(), captureScriptPath: capturePath, opencodeConfigDir, ask, ...(skip ? { skipPermissions: true } : {}), opencodeVersion: version?.version ?? null, opencodeSessionId: newOpencodeSessionId(), hostEnv: base, ...(copilot !== undefined ? { copilot } : {}), ...(home !== undefined ? { home } : {}), ...(guide !== undefined ? { guideDir: guidePaths.agyDir } : {}), ...(resume !== undefined ? { resume } : {}), ...(initialPrompt !== undefined ? { initialPrompt } : {}), ...(model !== undefined ? { modelConfig: model.config } : {}), ...(reg.terminal !== undefined ? { dshTui: reg.terminal } : {}) })
    if ('error' in launch) throw coded(`${reg.name}: ${launch.error}`, launch.code ?? 'COMMAND_REFUSED', reg.name)
    const resolved = await resolveCommand({ command: launch.command ?? reg.command, args: launch.args }, d.platform, base)
    if (!resolved.ok) {
      // A program that is not there is refused as win32's pty open refuses one, on every platform
      if (resolved.missing) throw cannotStart(reg, resolved.error)
      throw coded(`${reg.name} cannot be started: ${resolved.error}`, 'COMMAND_REFUSED', reg.name)
    }
    // The model profile's Ollama, a request: after every cheap refusal, before the token is minted
    if (model !== undefined) await model.check()

    // The registration's env over agentChildEnv's, before Astera's own values and the launch's
    const env = applyRegistrationEnv(agentChildEnv(hostEnv, d.platform), gate.env, d.platform)
    // Kimi on Windows says which command brings it back only once it finds itself on its PATH
    const program = resolved.file === 'cmd.exe' ? resolved.args[3] : resolved.file
    if (preset === 'kimi' && d.platform === 'win32' && path.win32.isAbsolute(program)) prependToPath(env, path.win32.dirname(program))
    const bash = preset === 'pi' ? await piBashDir(env, d.platform) : null
    if (bash !== null) prependToPath(env, bash)
    // dsh-tui runs the dsh it finds on PATH: the one the person confirmed, beside it
    if (launch.command !== undefined && preset === 'deepseek-harness') prependToPath(env, path.dirname(launch.command))
    const orch = bare ? undefined : d.orchEnv()
    if (orch !== undefined) {
      env.ASTERA_CLI = orch.cliPath
      env.ASTERA_PROFILE_DIR = d.profileDir
      env.ASTERA_SKILLS = orch.skillsPath
      env.ASTERA_SESSION = id
      prependToPath(env, path.dirname(orch.cliPath))
    }
    Object.assign(env, bare ? {} : mintGateway(), launch.env)
    return {
      ask,
      skip,
      sessionDir,
      launch,
      ...(preset === 'deepseek-harness' || preset === 'hermes' ? { conversationsIn: { preset, home: homeOf(preset, base, d.homedir?.() ?? osHomedir(), ownDir, d.platform) } } : {}),
      asksTrust: copilotDir !== null && !(await copilotTrusts(copilotDir, cwd, d.platform)),
      file: resolved.file,
      args: resolved.args,
      env,
      ...(guide !== undefined ? { guide } : {}),
      ...(guideHome != null ? { guideHome } : {}),
      ...(modelBinding !== undefined ? { modelBinding } : {}),
      ...(modelBinding !== undefined && modelKept !== undefined && modelKept.length > 0 ? { modelKept } : {}),
      ...(modelHeld !== undefined && modelHeld.length > 0 ? { modelHeld } : {})
    }
  }

  /** The session's files, each written whole through a temp file of its own, and agy's capture script or OpenCode's shared plugin beside them. */
  async function writeFiles(preset: PresetKey | 'plugin', p: Prepared): Promise<void> {
    if (preset === 'antigravity') await ensureCaptureScript()
    // Not when a person's own OPENCODE_CONFIG_DIR is kept: that launch loads no plugin
    if (preset === 'opencode' && p.launch.status === 'plugin') await ensureOpencodePlugin()
    // A Pi that is to ask and could not be given what asks is not opened
    if (preset === 'pi' && p.ask)
      await piAskFile(root).catch((e: unknown) => {
        throw coded(noPiAsk(e), 'COMMAND_REFUSED')
      })
    if (p.guide !== undefined) await (p.guideHome === undefined ? ensureGuide(p.guide) : ensureHomeGuide(p.guideHome, p.guide))
    await fs.mkdir(p.sessionDir, { recursive: true })
    for (const f of p.launch.files) {
      await fs.mkdir(path.dirname(f.path), { recursive: true })
      await writeThroughTmp(f.path, f.content)
    }
  }

  /** The session's pty, in the Host's registry under its `agent` note; answers its id. */
  function openPty(reg: ExternalReviewer, id: string, cwd: string, p: Prepared, restore: Record<string, unknown>): string {
    const ptyId = randomUUID()
    const opened = d.ptys.open({ id: ptyId, file: p.file, args: p.args, opts: { cwd, cols: COLS, rows: ROWS, env: p.env }, meta: { kind: 'agent', id, restore } })
    if (!opened.ok) throw cannotStart(reg, opened.error)
    return ptyId
  }

  /** The session of this manager that holds a conversation, other than `except`: one running, one being resumed, or one
   *  whose start on it is under way. */
  function ownHolderOf(conversationId: string, except: string): string | undefined {
    for (const s of sessions.values()) {
      if (s.rec.id !== except && (s.alive || s.resuming) && s.rec.conversationId === conversationId) return s.rec.id
    }
    const starting = opening.get(conversationId)
    return starting !== undefined && starting !== except ? starting : undefined
  }

  /** A conversation is continued where it is open (release step 6, agentConversation.ts): in a session of this manager, or
   *  in an agent chat session of the Host that holds it (round 3, R10). Refused before anything is read, minted, written or
   *  started. */
  function refuseHeldConversation(conversationId: string, except: string): void {
    const holder = ownHolderOf(conversationId, except) ?? d.conversationHolder?.(conversationId)
    if (holder !== undefined) throw conversationOpen(conversationId, holder)
  }

  async function create(o: AgentTerminalCreate, c: { callerBoxed: boolean }): Promise<HostSession> {
    await refuseUnsandboxed(c.callerBoxed)
    const reg = await registrationOf(o.agentId)
    if (reg === undefined) throw coded(`no agent is registered as ${o.agentId}`, 'NOT_FOUND')
    // Hidden after its Job was made: a Run's coordinator is refused as a deleted one is (release step 2)
    if (o.coordinator === true && reg.hidden === true) throw coded(`${reg.name} is hidden, so it cannot coordinate a Run`, 'NOT_FOUND')
    const preset = terminalPresetOf(reg)
    // Antigravity's alone: refused before anything is written
    if (o.limitResume !== undefined && preset !== 'antigravity')
      throw coded(`${reg.name} cannot be asked to go on when its limit lifts: that is for Google Antigravity`, 'LIMIT_RESUME_UNSUPPORTED', reg.name)
    // The model profile it names (OpenCode's alone), read here with the request's refusals; its Ollama is checked in
    // `prepare`, after the start's own. Refused before anything is written or started, and never a start without it
    const model = o.modelProfile !== undefined ? await modelProfileStart(d.modelProfiles, o.modelProfile, { name: reg.name, opencode: preset === 'opencode' }) : undefined
    let id = newAgentTerminalId()
    while (sessions.has(id)) id = newAgentTerminalId()
    const conversation = o.conversation?.id
    if (conversation === undefined) return start(o, reg, preset, id, model)
    refuseHeldConversation(conversation, id)
    // A conversation whose last session, of either kind, was on a profile is held to that profile as it is now (design
    // 3.5), unless the start names a profile itself. One whose last session was on OpenCode's own settings starts as ever
    const last = model === undefined ? lastOnConversation(conversation) : undefined
    const reopen = last?.binding !== undefined ? { binding: last.binding, kept: last.kept ?? [], held: last.held ?? [], accept: o.acceptModelChange === true } : undefined
    // Claimed until the session is held (or its start failed): two starts at once would each pass the other's check
    opening.set(conversation, id)
    try {
      return await start(o, reg, preset, id, model, reopen)
    } finally {
      if (opening.get(conversation) === id) opening.delete(conversation)
    }
  }

  /** The session of this manager started last on a conversation (its `startedAt`, else its `createdAt`; of two at the same
   *  time the one listed later), with or without a profile: its binding (none for one an edit spoiled), its earlier models,
   *  the bindings it held before (final review I1) and its last start. */
  function ownLastOn(conversationId: string): ConversationModel | undefined {
    const startOf = (r: AgentTerminalRecord): string => (typeof r.startedAt === 'string' ? r.startedAt : r.createdAt)
    let latest: AgentTerminalRecord | undefined
    for (const s of sessions.values()) {
      if (s.rec.conversationId !== conversationId) continue
      if (latest === undefined || startOf(s.rec) >= startOf(latest)) latest = s.rec
    }
    if (latest === undefined) return undefined
    const binding = modelBindingOf(latest.modelBinding)
    const kept = keptModelsOf(latest.modelKept)
    const held = heldBindingsOf(latest.modelHeld)
    return { ...(binding !== undefined ? { binding } : {}), ...(binding !== undefined && kept.length > 0 ? { kept } : {}), ...(held.length > 0 ? { held } : {}), at: startOf(latest) }
  }

  /** The last session on a conversation of either kind: this manager's, or the chats' when that one was started later. */
  function lastOnConversation(conversationId: string): ConversationModel | undefined {
    const own = ownLastOn(conversationId)
    const chat = d.conversationBinding?.(conversationId)
    return chat !== undefined && (own === undefined || chat.at > own.at) ? chat : own
  }

  /** A create past the refusals of the request itself: a start's own refusals, then the files, the pty and the record.
   *  `model`: the model profile it starts on, as modelProfileStart answered it. `reopen`: the binding of the session its
   *  conversation was last open in, held to the profile as it is now. */
  async function start(o: AgentTerminalCreate, reg: ExternalReviewer, preset: PresetKey | 'plugin', id: string, model?: ModelProfileStart, reopen?: Reopen): Promise<HostSession> {
    const p = await prepare(reg, id, o.cwd, {
      // A past conversation is the agent's resume input, on a new session
      ...(o.conversation !== undefined ? { resume: o.conversation.id, conversationStore: o.conversation.store } : {}),
      ...(o.initialPrompt !== undefined ? { initialPrompt: o.initialPrompt } : {}),
      ...(o.coordinator === true ? { coordinator: true as const } : {}),
      ...(o.bypassPermissions !== undefined ? { bypass: o.bypassPermissions } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(reopen !== undefined ? { reopen } : {})
    })

    // A start's own minted id (OpenCode 2.x), or the past conversation it is opened on (agy's own id arrives later)
    const conversationId = o.conversation?.id ?? p.launch.conversationId
    const at = now().toISOString()
    const rec: AgentTerminalRecord = {
      id,
      agentId: reg.id,
      name: reg.name,
      preset,
      ...(reg.plugin !== undefined ? { plugin: reg.plugin } : {}),
      command: reg.command,
      cwd: o.cwd,
      title: o.title ?? null,
      createdAt: at,
      startedAt: at,
      ...(o.createdBy !== undefined ? { createdBy: o.createdBy } : {}),
      ...(o.startedBy !== undefined ? { startedBy: o.startedBy } : {}),
      ...(o.slack === true ? { slack: true } : {}),
      ...(o.bypassPermissions !== undefined ? { bypass: o.bypassPermissions } : {}),
      ...(o.limitResume !== undefined ? { limitResume: o.limitResume } : {}),
      ...(p.skip ? { skipsChecks: true as const } : {}),
      ...(p.modelBinding !== undefined ? { modelBinding: p.modelBinding } : {}),
      ...(p.modelKept !== undefined ? { modelKept: p.modelKept } : {}),
      ...(p.modelHeld !== undefined ? { modelHeld: p.modelHeld } : {}),
      ask: p.ask,
      status: p.launch.status,
      ...(p.launch.statusReason !== undefined ? { statusReason: p.launch.statusReason } : {}),
      ...(conversationId !== undefined ? { conversationId } : {})
    }
    const record = async (): Promise<void> => {
      await updateAgentTerminalRegistry(d.profileDir, (records) => [...records.filter((r) => r.id !== id), rec])
    }
    // A conversation the launch names is in the registry before its pty opens: a Host that ends meanwhile still finds the
    // session it can resume. Its record is written first, and taken back if the pty cannot be opened
    const early = conversationId !== undefined
    let ptyId: string
    try {
      await writeFiles(preset, p)
      if (early) await record()
      ptyId = openPty(reg, id, o.cwd, p, { agentId: reg.id, cwd: o.cwd, title: o.title ?? null, ...(conversationId !== undefined ? { conversationId } : {}) })
    } catch (e) {
      await discard(p.sessionDir)
      // The take-back may fail too (the registry that refused the write); that is told, and the first error is the one thrown
      if (early) await updateAgentTerminalRegistry(d.profileDir, (records) => records.filter((r) => r.id !== id)).catch((e2: unknown) => log(`agent terminal ${id}: its early record could not be taken back (${messageOf(e2)})`))
      throw e
    }
    // Held before the record is written: the pty's end, and agy's first records, may come while it is
    const s = liveOf(rec, ptyId)
    if (p.asksTrust) s.trust = { asked: null }
    runOn(s, p.launch, p.conversationsIn)
    sessions.set(id, s)
    byPty.set(ptyId, s)
    try {
      if (!early) await record()
    } catch (e) {
      // A session with no record could not be found again after a Host restart: it is ended, not left behind
      log(`agent terminal ${id}: its record could not be written (${messageOf(e)}), so its pty ${ptyId} is ended`)
      sessions.delete(id)
      byPty.delete(ptyId)
      d.ptys.kill(ptyId)
      throw e
    }
    log(`agent terminal ${id}: ${reg.name} started in pty ${ptyId}${p.launch.status === 'none' ? `, with no status source: ${p.launch.statusReason ?? 'none'}` : ''}`)
    // Its status file, once its record is there for a conversation to go into; not when its launch wired no status
    // writer, and not for a pty that already ended
    if (p.launch.status !== 'none' && s.alive) watchStatus(s)
    return rowOf(s)
  }

  const noSession = (id: string): CodedError => coded(`no agent terminal session ${id} on this Host`, 'NOT_FOUND')

  async function stop(id: string): Promise<{ via: 'killed' | 'already-closed' | 'wait-ended' }> {
    const s = sessions.get(id)
    if (s === undefined) throw noSession(id)
    if (s.resuming) {
      // Refused, but still the person's stop for its limit wait: else a tab closed while the limit resume reopens the session
      // would get the continue text typed into a session no tab shows
      tellAgy(s, { t: 'stop' })
      throw coded(`session ${id} is being resumed: it can be stopped once it has started`, 'BUSY')
    }
    // Read before the stop is told: the limit-resume watcher clears the wait synchronously on it
    const hadWait = s.rec.limitWait !== undefined
    // Both callers are explicit stops (the `sessions-stop` port, a coordinator's stop); the Host's own way out never
    // comes here. So a session already closed is told stopped too: its limit wait ends with it, else the wait would
    // reopen the session the person closed (ruling R9)
    tellAgy(s, { t: 'stop' })
    // Not running: `wait-ended` when its record held a limit wait (the stop ended it), else `already-closed`
    if (!s.alive || s.ptyId === null) return { via: hadWait ? 'wait-ended' : 'already-closed' }
    // Its end comes through the pty's exit, as any end does. A second stop before it sends the registry's second kill,
    // which ends the process tree
    d.ptys.kill(s.ptyId)
    log(`agent terminal ${id}: stopped; its pty ${s.ptyId} was sent its kill`)
    return { via: 'killed' }
  }

  async function resume(id: string, c: { callerBoxed: boolean; acceptModelChange?: boolean }): Promise<HostSession> {
    const s = sessions.get(id)
    if (s === undefined) throw noSession(id)
    if (s.resuming) throw coded(`session ${id} is being resumed already`, 'BUSY')
    if (s.alive) throw coded(`session ${id} is running: only a session that has ended is resumed`, 'BUSY')
    const conversation = s.rec.conversationId
    // Never a new conversation in its place: the person would take it for the old one
    if (conversation === undefined)
      throw coded(`${s.rec.name} reported no conversation for session ${id}, so there is none to resume: start a new session`, 'NO_CONVERSATION')
    // Another session continued it meanwhile (이어서 열기 from History): that one holds it
    refuseHeldConversation(conversation, id)
    s.resuming = true
    try {
      return await relaunch(s, conversation, c.callerBoxed, c.acceptModelChange === true)
    } finally {
      s.resuming = false
    }
  }

  /** A resume past its own refusals: a start's, then the same session's folder, files, a new pty and its record. A session
   *  of a model profile is held to the profile as it is now (`accept`: the person accepted a change of it), and its record
   *  keeps what it started on this time. */
  async function relaunch(s: Live, checked: string, callerBoxed: boolean, accept: boolean): Promise<HostSession> {
    const id = s.rec.id
    await refuseUnsandboxed(callerBoxed)
    const reg = await registrationOf(s.rec.agentId)
    if (reg === undefined)
      throw coded(`${s.rec.name} (${s.rec.agentId}), which session ${id} was started with, is no longer registered, so the session cannot be resumed: start a new session`, 'NOT_FOUND', s.rec.name)
    const preset = terminalPresetOf(reg)
    // The conversation is the agent's own: another agent now under the same registration cannot open it
    if (preset !== s.rec.preset || reg.plugin !== s.rec.plugin)
      throw coded(`session ${id} holds a conversation of ${s.rec.name}, and ${reg.id} is now registered as ${reg.name}, which cannot open it: start a new session`, 'UNSUPPORTED_AGENT')
    // The last one reported: the end's last read may have brought a newer one meanwhile
    const conversation = s.rec.conversationId ?? checked
    // Its own choice, as it was started; a record without one (or with one an edit spoiled) reads the permission mode
    const own = typeof s.rec.bypass === 'boolean' ? s.rec.bypass : undefined
    // A record without one (or with one an edit spoiled) resumes as it always has, on OpenCode's own settings
    const binding = modelBindingOf(s.rec.modelBinding)
    const p = await prepare(reg, id, s.rec.cwd, { resume: conversation, ...(own !== undefined ? { bypass: own } : {}), ...(binding !== undefined ? { reopen: { binding, kept: keptModelsOf(s.rec.modelKept), held: heldBindingsOf(s.rec.modelHeld), accept } } : {}) })

    // The last run's status goes, and its reading with it (S5b ruling R8): the first read is the new run's, and a read
    // the last run began is not taken
    s.run += 1
    await fs.rm(path.join(p.sessionDir, STATUS_FILE), { force: true })
    await writeFiles(preset, p)
    const ptyId = openPty(reg, id, s.rec.cwd, p, { agentId: reg.id, cwd: s.rec.cwd, title: s.rec.title, conversationId: conversation })

    // As it is started now: its registration's name and command, asking, where its status comes from, and when
    const patch = {
      name: reg.name,
      command: reg.command,
      conversationId: conversation,
      startedAt: now().toISOString(),
      ...(p.skip ? { skipsChecks: true as const } : {}),
      ask: p.ask,
      status: p.launch.status,
      ...(p.launch.statusReason !== undefined ? { statusReason: p.launch.statusReason } : {})
    }
    const updated = (r: AgentTerminalRecord): AgentTerminalRecord => {
      const next = { ...r, ...patch }
      if (patch.statusReason === undefined) delete next.statusReason
      if (!p.skip) delete next.skipsChecks
      // The profile it runs on now: the same, the changed one accepted, or none for one gone and accepted
      if (binding !== undefined) {
        if (p.modelBinding !== undefined) next.modelBinding = p.modelBinding
        else delete next.modelBinding
        if (p.modelKept !== undefined) next.modelKept = p.modelKept
        else delete next.modelKept
        // What it held, and the binding it left when this start replaced it (final review I1)
        if (p.modelHeld !== undefined) next.modelHeld = p.modelHeld
        else delete next.modelHeld
      }
      return next
    }
    s.rec = updated(s.rec)
    s.ptyId = ptyId
    s.alive = true
    // Usage by model (design 3.9): its new run's end reads the store once more of its own
    forgetUsage(id)
    s.state = 'unknown'
    s.prompt = null
    s.auth = false
    // Its first state is no news, as a start's is
    s.known = false
    s.at = null
    s.osc = false
    s.trust = p.asksTrust ? { asked: null } : null
    s.lastText = null
    s.scanner = scannerOf(s.rec)
    runOn(s, p.launch, p.conversationsIn)
    byPty.set(ptyId, s)
    tell(s, { state: 'unknown', prompt: null, alive: true, notify: false })
    try {
      await updateAgentTerminalRegistry(d.profileDir, (records) =>
        records.some((r) => r.id === id) ? records.map((r) => (r.id === id ? updated(r) : r)) : [...records, s.rec]
      )
    } catch (e) {
      // Its record is there from its start, conversation and all: only what this run changed in it is not written
      log(`agent terminal ${id}: its record could not be updated for its resume (${codeOf(e)})`)
    }
    log(`agent terminal ${id}: ${reg.name} resumed on its conversation in pty ${ptyId}${p.launch.status === 'none' ? `, with no status source: ${p.launch.statusReason ?? 'none'}` : ''}`)
    if (p.launch.status !== 'none' && s.alive) watchStatus(s)
    return rowOf(s)
  }

  /** The name a person gives the session (release step 7), as agentSessionTitle leaves it; none clears it. Its record is
   *  written once, then a running session is told again as the state it is in (notify false), which the app's push carries
   *  the name on: a person is told nothing. An ended one is told nothing; its next start is. A record that cannot be written
   *  is logged, and the name holds in this Host until it restarts. */
  async function rename(id: string, title: string | null): Promise<boolean> {
    const s = sessions.get(id)
    if (s === undefined) return false
    const name = agentSessionTitle(title)
    const named = (r: AgentTerminalRecord): AgentTerminalRecord => {
      const next = { ...r }
      delete next.customTitle
      if (name !== null) next.customTitle = name
      return next
    }
    s.rec = named(s.rec)
    try {
      await updateAgentTerminalRegistry(d.profileDir, (records) => records.map((r) => (r.id === id ? named(r) : r)))
    } catch (e) {
      log(`agent terminal ${id}: its name could not be written to its record (${codeOf(e)}); it holds until the Host restarts`)
    }
    if (s.alive) tell(s, { state: s.state, prompt: s.prompt, alive: true, notify: false })
    return true
  }

  /** A record an earlier Host wrote that a row can be made of. */
  const usable = (r: AgentTerminalRecord): boolean =>
    isAgentTerminalId(r.id) &&
    [r.agentId, r.name, r.preset, r.command, r.cwd].every((v) => typeof v === 'string') &&
    (r.preset !== 'plugin' || (typeof r.plugin === 'string' && DECLARED_AGENT_KEY.test(r.plugin))) &&
    (r.title === null || typeof r.title === 'string') &&
    (r.status === 'osc7501' || r.status === 'plugin' || r.status === 'none')

  async function boot(): Promise<void> {
    let records: AgentTerminalRecord[]
    try {
      records = await readAgentTerminalRegistry(d.profileDir)
    } catch (e) {
      log(`agent terminals: the registry could not be read (${codeOf(e)}); no earlier session is listed`)
      return
    }
    let unusable = 0
    for (const r of records) {
      // One this Host holds already is its own, ended or not
      if (sessions.has(r.id)) continue
      if (!usable(r)) {
        unusable += 1
        continue
      }
      // Its pty went with the Host that started it
      sessions.set(r.id, liveOf(r, null))
    }
    if (unusable > 0) log(`agent terminals: ${unusable} record(s) in the registry could not be read as a session and are not listed`)
  }

  return {
    create,
    stop,
    resume,
    rename,
    boot,
    conversationHolder: (conversationId) => ownHolderOf(conversationId, ''),
    conversationBinding: (conversationId) => ownLastOn(conversationId),
    list: () => [...sessions.values()].map(rowOf),
    has: (id) => sessions.has(id),
    record: (id) => {
      const s = sessions.get(id)
      return s === undefined ? undefined : { ...s.rec }
    },
    setSlackThread: (id, t) => {
      const s = sessions.get(id)
      if (s === undefined) return
      s.rec = { ...s.rec, slackThread: t }
      updateAgentTerminalRegistry(d.profileDir, (records) => records.map((r) => (r.id === id ? { ...r, slackThread: t } : r))).catch((e) =>
        log(`agent terminal ${id}: its Slack thread could not be written to its record (${codeOf(e)})`)
      )
    },
    onAgyEvent: (cb) => {
      agyListeners.add(cb)
      return () => {
        agyListeners.delete(cb)
      }
    },
    limitOf: (id) => {
      const r = sessions.get(id)?.rec
      if (r === undefined) return undefined
      return {
        agentId: r.agentId,
        preset: r.preset,
        ...(r.conversationId !== undefined ? { conversationId: r.conversationId } : {}),
        ...(r.limitResume !== undefined ? { limitResume: r.limitResume } : {}),
        ...(r.limitWait !== undefined ? { limitWait: r.limitWait } : {})
      }
    },
    setLimitWait: (id, w) => {
      const s = sessions.get(id)
      if (s === undefined) return Promise.resolve()
      const put = (r: AgentTerminalRecord): AgentTerminalRecord => {
        const next = { ...r }
        if (w === null) delete next.limitWait
        else next.limitWait = w
        return next
      }
      s.rec = put(s.rec)
      return updateAgentTerminalRegistry(d.profileDir, (records) => records.map((r) => (r.id === id ? put(r) : r))).then(
        () => undefined,
        (e) => log(`agent terminal ${id}: its limit wait could not be written to its record (${codeOf(e)})`)
      )
    },
    lastAnswer: async (id) => {
      const at = await conversationAt(id)
      // A store that cannot be read is told in the Host's log and answers null
      const text = at && (await agentLastAnswer(at.kind, at.id, { ...at, log }))
      return text?.trim() || null
    },
    conversation: async (id, before) => {
      if (!sessions.has(id)) return null
      const at = await conversationAt(id)
      const held = at && (await conversations.read(at))
      return { ...conversationPage(held?.turns ?? [], before), available: held !== null }
    },
    lastSaid: async (id) => {
      const at = await conversationAt(id)
      return at && conversations.last(at)
    },
    turnOf: (id, since) => {
      const s = sessions.get(id)
      if (s === undefined) return null
      if (!s.alive) return { alive: false, state: 'unknown', prompt: null }
      // Not before its input box takes what is typed
      if (s.ready !== null && !s.ready.shown) return { alive: true, state: 'unknown', prompt: null }
      if (since !== undefined && (s.at === null || s.at < since)) return { alive: true, state: 'unknown', prompt: null }
      return { alive: true, state: s.state, prompt: s.prompt, ...(s.ready !== null ? { resendsEnter: true as const } : {}) }
    },
    usageOf: (id) => sessions.get(id)?.usage ?? null,
    modelOf: (id) => sessions.get(id)?.model ?? null,
    modelUsageOf,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }
  }
}
