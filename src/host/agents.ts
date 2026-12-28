// The Host's agents (universal agents Task 6): `agents-list`, `agents-inspect` and `agents-doctor`, over the built-in
// catalog and the registrations in this profile's app-settings.json. The command layer reaches them through
// OrchServerDeps.agents, and refuses a probe to an agent before anything here runs (command.ts).
//
// - list and inspect read the registrations and the account list the command layer hands over, and start nothing.
// - doctor asks each program it names its version, afresh (checkAgentVersion), after looking for the program's file:
//   one that is not there is not run. A registration's program is asked nothing (no version, no probe) before the launch
//   gate answers: a refusal is reported with its code, beside whether the program is there (the lookup runs nothing), and
//   the version check and the probe get the registration's env. It never checks Claude or Codex, which Settings ›
//   Accounts does.
// - agents-check-record is the app's: it keeps (or clears) a registration's last Test result (agent-checks.json) through
//   `checks`; the command layer lets only the app send it. doctor --probe records the probed registration's result too.
// - doctor --probe also starts each registration that is there in an empty folder of its own and opens an ACP session
//   with it, the Settings Test (probeReviewer), then removes the folder. The catalog's launch command, which nobody
//   registered, is never probed.
import { accessSync, constants, existsSync, promises as fs, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentDetail, agentRows, findAgent, type AgentCommands } from '../core/agents/view'
import { agentEntry, catalogIdOf } from '../core/agents/catalog'
import { agentErrorOf, codeSuffix } from '../core/agents/errors'
import { checkOf, contentHashOf } from '../core/agents/agentChecks'
import type { AgentChecksStore } from '../core/agents/agentChecksFile'
import type { AgentSearchRecord } from '../core/agents/agentSearch'
import { checkAgentVersion, findOnPosixPath } from '../core/acp/version'
import { probeReviewer } from '../core/acp/probe'
import { PROBE_FOLDER_PREFIX } from '../core/acp/probeFolders'
import type { ReviewerProbe } from '../core/acp/probeTypes'
import { resolveAgentCommand } from '../core/acp/spawn'
import { declaredAgentOf, declaredAgents, declaredStartOf } from '../core/agents/declared'
import { declaredCommandOf } from '../core/agents/declaredStart'
import type { LaunchGate } from '../core/agents/launchGate'
import { applyRegistrationEnv } from '../core/agents/registrationEnv'
import { RepairNeeded } from '../core/settings/repairNeeded'
import type { ExternalReviewer, PresetKey } from '../core/settings/externalReviewers'
import type { ProcFactory } from '../core/sessions/proc'

type Reply = { status: number; body: unknown }

/** What doctor runs: a registration (`registration`, which the launch gate is asked about), or with none the catalog's own
 *  launch command. */
type Target = { registrationId?: string; registration?: ExternalReviewer; command: string; args: string[]; preset?: PresetKey }

export interface DoctorCheck {
  registrationId?: string
  command: string
  installed: boolean
  version: string | null
  min: string | null
  /** Why it may not start, ending in its code: NOT_INSTALLED, UNSUPPORTED_VERSION, or the launch gate's (AGENT_UNTRUSTED,
   *  AGENT_SECRET_MISSING, AGENT_TRUST_UNAVAILABLE). */
  refusal: string | null
  /** The launch gate refused it as AGENT_UNTRUSTED: a person has not confirmed its current command and environment. */
  untrusted?: true
  /** `--probe` only: what the Settings Test said, with the failure's code. */
  probe?: ReviewerProbe & { code?: string }
}

export interface HostAgentsDeps {
  /** The registrations in app-settings.json (readReviewerSettings); throws RepairNeeded when the file is damaged. */
  registrations(): Promise<ExternalReviewer[]>
  platform: NodeJS.Platform
  /** The environment a version check (no folder) or a probe (its folder) starts from: the Host's, without what the
   *  Credentials list hides there. */
  env(cwd?: string): NodeJS.ProcessEnv
  /** The probe's agent is this process's own child, as an external review's is. */
  spawn: ProcFactory
  clientVersion: string
  /** The Host's launch gate (launchGate.ts): a registration's program is asked nothing before it answers, and what it
   *  answers is the env the version check and the probe get. */
  launch: LaunchGate
  /** Which of the registrations a person confirmed as they are now (AgentTrust.trusted). It throws when the agent store
   *  cannot be read; list and inspect then leave `trusted` out and say `trust-unavailable`. */
  trusted(all: readonly ExternalReviewer[]): Promise<Set<string>>
  /** What main's startup search found (agent-search.json); null when there is none yet. */
  search(): Promise<AgentSearchRecord | null>
  /** The names of the secrets stored for each registration (never a value, no use recorded); rejects when the store cannot be read. */
  stored(all: readonly ExternalReviewer[]): Promise<Record<string, string[]>>
  /** The last Test result of each registration (agent-checks.json); the Host is its one writer. */
  checks: AgentChecksStore
  /** Tests replace these. */
  locate?(target: { command: string; args: string[] }): Promise<boolean>
  version?: typeof checkAgentVersion
  probe?: typeof probeReviewer
  tempDir?(): Promise<{ path: string; remove(): Promise<void> }>
}

const NATIVE = new Set(['claude', 'codex'])
const EXT_ID = /^ext_[0-9a-f]{8}$/
const CONTENT_HASH = /^[0-9a-f]{64}$/

const bad = (error: string): Reply => ({ status: 400, body: { error } })
const notFound = (id: string): Reply => ({ status: 404, body: { error: `unknown agent: ${id}` } })

const isExecutableFile = (file: string): boolean => {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Whether the program a command line starts is there, found the way a start finds it (resolveAgentCommand), without
 *  running it: on win32 the file PATH names (a shim's own file), elsewhere an executable file on PATH or at the path.
 *  `astera plugins test` looks for a declared agent's program with it too. */
export async function locateProgram({ command }: { command: string }, platform: NodeJS.Platform): Promise<boolean> {
  // Without its arguments: a chat with Pi starts another program in front of it
  const resolved = await resolveAgentCommand({ command, args: [] }, platform).catch(() => ({ ok: false as const }))
  if (!resolved.ok) return false
  if (platform === 'win32') {
    const file = resolved.file === 'cmd.exe' ? resolved.args[3] : resolved.file
    return file !== undefined && path.win32.isAbsolute(file) && existsSync(file)
  }
  if (/[\\/]/.test(resolved.file)) return isExecutableFile(resolved.file)
  return findOnPosixPath(resolved.file, process.env.PATH ?? '', isExecutableFile) !== null
}

const madeTempDir = async (): Promise<{ path: string; remove(): Promise<void> }> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), PROBE_FOLDER_PREFIX.doctor))
  return { path: dir, remove: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}) }
}

/** The `--agent` value, or the refusal for its absence. */
const agentArg = (args: Record<string, unknown>): string | Reply =>
  typeof args.agent === 'string' && args.agent !== '' ? args.agent : bad('--agent is required: an agent id (from `agents list`)')

export function createHostAgents(d: HostAgentsDeps): AgentCommands {
  const registrations = async (): Promise<ExternalReviewer[] | Reply> => {
    try {
      return await d.registrations()
    } catch (e) {
      const error = `the registered agents could not be read: ${e instanceof Error ? e.message : String(e)}`
      return { status: 409, body: { error, ...(e instanceof RepairNeeded ? { repair: e.file } : {}) } }
    }
  }
  const isReply = (x: unknown): x is Reply => !Array.isArray(x) && typeof x === 'object' && x !== null && 'status' in x

  /** Whether a registration's program is there: a declared agent's is its plugin's (its script, or its command), and
   *  one that cannot start is not found. */
  const lookedFor = async (r: ExternalReviewer, locate: (x: { command: string; args: string[] }) => Promise<boolean>): Promise<boolean> => {
    if (r.plugin === undefined) return locate({ command: r.command, args: [...r.args] })
    // Either side runs the same program; a terminal-only agent has no chat side to look through
    const side = declaredAgentOf(r.plugin)?.acp !== undefined ? 'acp' : 'terminal'
    const start = declaredStartOf(r, side)
    if (!start.ok) return false
    const line = declaredCommandOf(start.agent, side, d.platform)
    return start.agent.script !== undefined ? existsSync(line.args[0]) : locate({ command: line.command, args: line.args })
  }

  const check = async (t0: Target, probe: boolean, keep: readonly string[]): Promise<DoctorCheck> => {
    // A declared agent's program is its plugin's, read now (provider plugin SDK §7); one that cannot start says why
    const declared = t0.registration?.plugin !== undefined ? declaredStartOf(t0.registration, 'acp') : null
    if (declared !== null && !declared.ok) {
      return { ...(t0.registrationId !== undefined ? { registrationId: t0.registrationId } : {}), command: t0.command, installed: false, version: null, min: null, refusal: `${declared.error} (code ${declared.code})` }
    }
    const line = declared !== null && declared.ok ? declaredCommandOf(declared.agent, 'acp', d.platform) : null
    const t: Target = line !== null ? { ...t0, command: line.command, args: line.args } : t0
    const head = { ...(t.registrationId !== undefined ? { registrationId: t.registrationId } : {}), command: t.command }
    const locate = (): Promise<boolean> =>
      declared?.ok === true && declared.agent.script !== undefined
        ? Promise.resolve(existsSync(t.args[0]))
        : (d.locate ?? ((x) => locateProgram(x, d.platform)))({ command: t.command, args: t.args })
    // A registration's program is asked nothing before the launch gate answers; a gate that throws fails the command
    const allowed = t.registration !== undefined ? await d.launch.check(t.registration) : { ok: true as const, env: {} }
    if (!allowed.ok) {
      const { code, message } = allowed.refusal
      return { ...head, installed: await locate(), version: null, min: null, refusal: `${message} (code ${code})`, ...(code === 'AGENT_UNTRUSTED' ? { untrusted: true as const } : {}) }
    }
    const installed = await locate()
    // A program that is not there is neither asked nor probed: the refusal says why
    if (!installed) return { ...head, installed, version: null, min: null, refusal: `${t.command} was not found${codeSuffix({ kind: 'not-found' })}` }
    const env = t.registration?.env
    const plugin = t.registration?.plugin !== undefined ? { plugin: t.registration.plugin, name: t.registration.name } : {}
    const agent = { command: t.command, args: t.args, ...(t.preset !== undefined ? { preset: t.preset } : {}), ...(env !== undefined ? { env } : {}), ...plugin }
    // The registration's env, as a start gives it: the version check runs the program, and so does the probe
    const withEnv = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => applyRegistrationEnv({ ...base }, allowed.env, d.platform)
    const gate = await (d.version ?? checkAgentVersion)(agent, { platform: d.platform, env: withEnv(d.env()), fresh: true })
    const out: DoctorCheck = {
      ...head,
      installed,
      version: gate?.version ?? null,
      min: gate?.min ?? null,
      refusal: gate?.refusal ? `${gate.refusal}${codeSuffix({ kind: 'too-old' })}` : null
    }
    if (!probe) return out
    const dir = await (d.tempDir ?? madeTempDir)()
    try {
      const said = await (d.probe ?? probeReviewer)({
        reviewer: agent,
        cwd: dir.path,
        spawn: d.spawn,
        baseEnv: withEnv(d.env(dir.path)),
        platform: d.platform,
        clientVersion: d.clientVersion
      })
      // The registration's result is kept as the app's Test keeps it; a record that cannot be written does not fail doctor
      const made = t.registration !== undefined ? checkOf(said, contentHashOf(t.registration), new Date().toISOString()) : null
      if (made !== null && t.registrationId !== undefined) await d.checks.record(t.registrationId, made, keep).catch(() => {})
      return { ...out, probe: said.ok ? said : { ...said, code: agentErrorOf(said).code } }
    } finally {
      await dir.remove()
    }
  }

  const doctor = async (args: Record<string, unknown>): Promise<Reply> => {
    const id = agentArg(args)
    if (typeof id !== 'string') return id
    if (args.probe !== undefined && args.probe !== true) return bad('--probe takes no value')
    if (NATIVE.has(id))
      return bad(`${id} is a native agent: its accounts and its program are checked in Settings › Accounts. agents doctor checks an ACP agent`)
    const regs = await registrations()
    if (isReply(regs)) return regs
    const asTarget = (r: ExternalReviewer): Target => ({ registrationId: r.id, registration: r, command: r.command, args: [...r.args], ...(r.preset !== undefined ? { preset: r.preset } : {}) })
    let agentId: string
    let targets: Target[]
    if (EXT_ID.test(id) || id.startsWith('custom.')) {
      const r = EXT_ID.test(id) ? regs.find((x) => x.id === id) : regs.find((x) => catalogIdOf(x) === id)
      if (r === undefined) return notFound(id)
      agentId = catalogIdOf(r)
      targets = [asTarget(r)]
    } else {
      // A built-in id, a declared agent's key, or the key of registrations whose plugin is gone (provider plugin SDK §7)
      const entry = agentEntry(id)
      const mine = regs.filter((r) => catalogIdOf(r) === id)
      if (entry === undefined && mine.length === 0) return notFound(id)
      agentId = id
      targets =
        mine.length > 0
          ? mine.map(asTarget)
          : entry?.launch !== undefined
            ? [{ command: entry.launch.command, args: [...entry.launch.args], ...(entry.presetKey !== undefined ? { preset: entry.presetKey } : {}) }]
            : []
    }
    const probe = args.probe === true
    const checks: DoctorCheck[] = []
    // One at a time: each may start a program, and a person reads them in order
    for (const t of targets) checks.push(await check(t, probe && t.registrationId !== undefined, regs.map((r) => r.id)))
    const unprobed = probe && targets.every((t) => t.registrationId === undefined)
    return {
      status: 200,
      body: { agentId, checks, ...(unprobed ? { note: `nothing is registered for ${agentId}, so nothing was probed: register it in Settings › Agents first` } : {}) }
    }
  }

  /** `{ id, contentHash, probe }` keeps the app's Test result, `{ id, clear: true }` drops it. A refusal, and an id nothing
   *  registers, record nothing. */
  const checkRecord = async (args: Record<string, unknown>): Promise<Reply> => {
    const id = args.id
    if (typeof id !== 'string' || !EXT_ID.test(id)) return bad('id must be a registered agent id (ext_ and eight hex digits)')
    if (args.clear === true) {
      await d.checks.clear(id)
      return { status: 200, body: { recorded: false } }
    }
    const { contentHash, probe } = args
    if (typeof contentHash !== 'string' || !CONTENT_HASH.test(contentHash)) return bad('contentHash must be 64 hex digits')
    const p = probe as { ok?: unknown; kind?: unknown; agent?: unknown } | null
    if (typeof p !== 'object' || p === null || typeof p.ok !== 'boolean' || (!p.ok && typeof p.kind !== 'string') || (p.ok && (typeof p.agent !== 'object' || p.agent === null)))
      return bad('probe must be a Test result: ok, and its kind when it failed')
    const regs = await registrations()
    if (isReply(regs)) return regs
    if (!regs.some((r) => r.id === id)) return { status: 200, body: { recorded: false } }
    const made = checkOf(probe as ReviewerProbe, contentHash, new Date().toISOString())
    if (made === null) return { status: 200, body: { recorded: false } }
    await d.checks.record(id, made, regs.map((r) => r.id))
    return { status: 200, body: { recorded: true } }
  }

  return {
    async registrationHidden(id) {
      const regs = await registrations()
      return !isReply(regs) && regs.some((r) => r.id === id && r.hidden === true)
    },
    async command({ cmd, args, accounts, withState }) {
      if (cmd === 'agents-doctor') return doctor(args)
      if (cmd === 'agents-check-record') return checkRecord(args)
      const id = cmd === 'agents-inspect' ? agentArg(args) : null
      if (id !== null && typeof id !== 'string') return id
      const regs = await registrations()
      if (isReply(regs)) return regs
      if (withState !== true) {
        const trusted = await d.trusted(regs).catch(() => new Set<string>())
        const rows = agentRows({ accounts: await accounts(), registrations: regs, platform: d.platform, trusted })
        if (id === null) return { status: 200, body: rows }
        const row = findAgent(rows, id)
        return row === undefined ? notFound(id) : { status: 200, body: agentDetail(row) }
      }
      // Nothing is run: the program is only looked for, and `launch.check` (which decrypts values) is not asked
      const trusted = await d.trusted(regs).catch(() => null)
      const locate = d.locate ?? ((x) => locateProgram(x, d.platform))
      const [search, checks, stored, foundList] = await Promise.all([
        d.search().catch(() => null),
        d.checks.read().catch(() => ({})),
        d.stored(regs).catch(() => null),
        Promise.all(regs.map((r) => lookedFor(r, locate).catch(() => false)))
      ])
      const found: Record<string, boolean> = Object.fromEntries(regs.map((r, i) => [r.id, foundList[i]]))
      // A declared agent nobody registered: its plugin's program, looked for as a registration's is; an asleep one is not
      const unregistered = declaredAgents().agents.filter((a) => a.dormant === null && !regs.some((r) => r.plugin === a.key))
      const lookedList = await Promise.all(unregistered.map((a) => lookedFor({ id: '', name: a.name, command: '', args: [], plugin: a.key }, locate).catch(() => false)))
      unregistered.forEach((a, i) => (found[a.key] = lookedList[i]))
      const rows = agentRows({
        accounts: await accounts(),
        registrations: regs,
        platform: d.platform,
        trusted,
        state: { search, checks, stored, trustUnavailable: trusted === null, found, platform: d.platform }
      })
      if (id === null) return { status: 200, body: rows }
      const row = findAgent(rows, id)
      return row === undefined ? notFound(id) : { status: 200, body: agentDetail(row) }
    }
  }
}
