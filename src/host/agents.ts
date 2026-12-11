// The Host's agents (universal agents Task 6): `agents-list`, `agents-inspect` and `agents-doctor`, over the built-in
// catalog and the registrations in this profile's app-settings.json. The command layer reaches them through
// OrchServerDeps.agents, and refuses a probe to an agent before anything here runs (command.ts).
//
// - list and inspect read the registrations and the account list the command layer hands over, and start nothing.
// - doctor asks each program it names its version, afresh (checkAgentVersion), after looking for the program's file:
//   one that is not there is not run. It never checks Claude or Codex, which Settings › Accounts does.
// - doctor --probe also starts each registration that is there in an empty folder of its own and opens an ACP session
//   with it, the Settings Test (probeReviewer), then removes the folder. The catalog's launch command, which nobody
//   registered, is never probed.
import { accessSync, constants, existsSync, promises as fs, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentDetail, agentRows, findAgent, type AgentCommands } from '../core/agents/view'
import { catalogEntry, catalogIdOf } from '../core/agents/catalog'
import { agentErrorOf, codeSuffix } from '../core/agents/errors'
import { checkAgentVersion, findOnPosixPath } from '../core/acp/version'
import { probeReviewer } from '../core/acp/probe'
import type { ReviewerProbe } from '../core/acp/probeTypes'
import { resolveAgentCommand } from '../core/acp/spawn'
import { RepairNeeded } from '../core/settings/repairNeeded'
import type { ExternalReviewer, PresetKey } from '../core/settings/externalReviewers'
import type { ProcFactory } from '../core/sessions/proc'

type Reply = { status: number; body: unknown }

/** What doctor runs: a registration, or with none the catalog's own launch command. */
type Target = { registrationId?: string; command: string; args: string[]; preset?: PresetKey }

export interface DoctorCheck {
  registrationId?: string
  command: string
  installed: boolean
  version: string | null
  min: string | null
  /** Why it may not start, ending in its code: NOT_INSTALLED or UNSUPPORTED_VERSION. */
  refusal: string | null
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
  /** Tests replace these. */
  locate?(target: { command: string; args: string[] }): Promise<boolean>
  version?: typeof checkAgentVersion
  probe?: typeof probeReviewer
  tempDir?(): Promise<{ path: string; remove(): Promise<void> }>
}

const NATIVE = new Set(['claude', 'codex'])
const EXT_ID = /^ext_[0-9a-f]{8}$/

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
 *  running it: on win32 the file PATH names (a shim's own file), elsewhere an executable file on PATH or at the path. */
async function locateProgram(target: { command: string; args: string[] }, platform: NodeJS.Platform): Promise<boolean> {
  const resolved = await resolveAgentCommand(target, platform).catch(() => ({ ok: false as const }))
  if (!resolved.ok) return false
  if (platform === 'win32') {
    const file = resolved.file === 'cmd.exe' ? resolved.args[3] : resolved.file
    return file !== undefined && path.win32.isAbsolute(file) && existsSync(file)
  }
  if (/[\\/]/.test(resolved.file)) return isExecutableFile(resolved.file)
  return findOnPosixPath(resolved.file, process.env.PATH ?? '', isExecutableFile) !== null
}

const madeTempDir = async (): Promise<{ path: string; remove(): Promise<void> }> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agent-doctor-'))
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

  const check = async (t: Target, probe: boolean): Promise<DoctorCheck> => {
    const head = { ...(t.registrationId !== undefined ? { registrationId: t.registrationId } : {}), command: t.command }
    const installed = await (d.locate ?? ((x) => locateProgram(x, d.platform)))({ command: t.command, args: t.args })
    // A program that is not there is neither asked nor probed: the refusal says why
    if (!installed) return { ...head, installed, version: null, min: null, refusal: `${t.command} was not found${codeSuffix({ kind: 'not-found' })}` }
    const agent = { command: t.command, args: t.args, ...(t.preset !== undefined ? { preset: t.preset } : {}) }
    const gate = await (d.version ?? checkAgentVersion)(agent, { platform: d.platform, env: d.env(), fresh: true })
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
        baseEnv: d.env(dir.path),
        platform: d.platform,
        clientVersion: d.clientVersion
      })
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
    const asTarget = (r: ExternalReviewer): Target => ({ registrationId: r.id, command: r.command, args: [...r.args], ...(r.preset !== undefined ? { preset: r.preset } : {}) })
    let agentId: string
    let targets: Target[]
    if (EXT_ID.test(id) || id.startsWith('custom.')) {
      const r = EXT_ID.test(id) ? regs.find((x) => x.id === id) : regs.find((x) => catalogIdOf(x) === id)
      if (r === undefined) return notFound(id)
      agentId = catalogIdOf(r)
      targets = [asTarget(r)]
    } else {
      const entry = catalogEntry(id)
      if (entry === undefined) return notFound(id)
      agentId = entry.id
      const mine = regs.filter((r) => catalogIdOf(r) === id)
      targets =
        mine.length > 0
          ? mine.map(asTarget)
          : entry.launch !== undefined
            ? [{ command: entry.launch.command, args: [...entry.launch.args], ...(entry.presetKey !== undefined ? { preset: entry.presetKey } : {}) }]
            : []
    }
    const probe = args.probe === true
    const checks: DoctorCheck[] = []
    // One at a time: each may start a program, and a person reads them in order
    for (const t of targets) checks.push(await check(t, probe && t.registrationId !== undefined))
    const unprobed = probe && targets.every((t) => t.registrationId === undefined)
    return {
      status: 200,
      body: { agentId, checks, ...(unprobed ? { note: `nothing is registered for ${agentId}, so nothing was probed: register it in Settings › Agents first` } : {}) }
    }
  }

  return {
    async registrationHidden(id) {
      const regs = await registrations()
      return !isReply(regs) && regs.some((r) => r.id === id && r.hidden === true)
    },
    async command({ cmd, args, accounts }) {
      if (cmd === 'agents-doctor') return doctor(args)
      const id = cmd === 'agents-inspect' ? agentArg(args) : null
      if (id !== null && typeof id !== 'string') return id
      const regs = await registrations()
      if (isReply(regs)) return regs
      const rows = agentRows({ accounts: await accounts(), registrations: regs, platform: d.platform })
      if (id === null) return { status: 200, body: rows }
      const row = findAgent(rows, id)
      return row === undefined ? notFound(id) : { status: 200, body: agentDetail(row) }
    }
  }
}
