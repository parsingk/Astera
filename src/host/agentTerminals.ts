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
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { agentChildEnv, resolveAgentCommand } from '../core/acp/spawn'
import { checkAgentVersion, type VersionCheck } from '../core/acp/version'
import { catalogIdOf } from '../core/agents/catalog'
import { agentErrorOf } from '../core/agents/errors'
import { newAgentTerminalId, TERMINAL_PRESETS } from '../core/agentTerminals/ids'
import { AGY_CAPTURE_SCRIPT, terminalLaunchOf } from '../core/agentTerminals/launch'
import { updateAgentTerminalRegistry, type AgentTerminalRecord } from '../core/agentTerminals/registry'
import { writeThroughTmp } from '../core/accounts/fileQueue'
import { enforceUnavailable } from '../core/audit/enforce'
import type { AuditMode } from '../core/audit/types'
import { gatewayTokenEnv } from '../core/extensions/resolve'
import type { AgentTerminalCreate, AgentTerminalsPort, HostSession } from '../core/orchestration/command'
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
  ptys: Pick<PtyRegistry, 'open' | 'onExit' | 'kill'>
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
  now?(): Date
  log(m: string): void
}

/** The size an agent's pty opens at, SessionManager's own: the app gives it the tab's size once it takes it. */
const COLS = 120
const ROWS = 30
/** agy's statusLine capture, one per profile, beside the sessions' folders (S5b ruling R2). */
const CAPTURE_SCRIPT = 'astera-agy-status.cjs'
const TERMINAL_NAMES = REVIEWER_PRESETS.filter((p) => TERMINAL_PRESETS.has(p.key))
  .map((p) => p.name)
  .join(' and ')

type CodedError = Error & { code: string; agent?: string }

function coded(message: string, code: string, agent?: string): CodedError {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}) })
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

interface Live {
  rec: AgentTerminalRecord
  ptyId: string
  alive: boolean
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

  d.ptys.onExit((ptyId) => {
    const s = byPty.get(ptyId)
    if (s === undefined) return
    s.alive = false
    byPty.delete(ptyId)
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
      state: 'unknown',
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
    // Held before the record is written: the pty's end may come while it is
    const s: Live = { rec, ptyId, alive: true }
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
    return rowOf(s)
  }

  return {
    create,
    list: () => [...sessions.values()].map(rowOf),
    has: (id) => sessions.has(id)
  }
}
