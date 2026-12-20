// "Test this reviewer" (design section 4, Settings): initialize and session/new in a folder the caller made, then close.
// The same command resolution and environment as a review (spawn.ts), so a passing test means a review can start.
import type { ProcFactory, ProcLike } from '../sessions/proc'
import { killOnce, openAcpSession, type AcpFailureKind, type AcpSession } from './client'
import { agentDialectOf } from './dialect'
import { JSONRPC_LINE_MAX_CHARS } from './jsonRpc'
import { isPiChat } from './piAdapter'
import { redactAgentText } from './shared'
import { agentChildEnv, resolveAgentCommand } from './spawn'
import type { AgentProbe } from './probeTypes'
import { checkAgentVersion } from './version'
import type { ExternalReviewer } from '../settings/externalReviewers'

export type { ReviewerProbe } from './probeTypes'

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** What the agent says of itself, redacted and cut as a chat's handshake is (host/acpResume.ts shownHandshake): the answer
 *  reaches Settings, agent-checks.json and `agents doctor --probe` (UA-48). */
function shownAgent(info: AcpSession['agent']): AcpSession['agent'] {
  const agent: AcpSession['agent'] = {}
  for (const k of ['name', 'title', 'version'] as const) {
    const v = info[k]
    if (v !== undefined) agent[k] = redactAgentText(v, k === 'title' ? 300 : 100)
  }
  return agent
}

/** The version gate first (an agent older than its preset's minimum is refused and not started), then initialize +
 *  session/new in `cwd` (a temporary folder the caller made), then close. Never throws. */
export async function probeReviewer(a: {
  reviewer: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'env'>
  cwd: string
  spawn: ProcFactory
  baseEnv: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  clientVersion: string
  resolve?: typeof resolveAgentCommand
  /** Tests replace the version gate. */
  version?: typeof checkAgentVersion
  /** Tests shorten these. */
  timeouts?: { initializeMs?: number; newSessionMs?: number }
}): Promise<AgentProbe> {
  let proc: ProcLike | undefined
  let session: AcpSession | undefined
  try {
    const resolved = await (a.resolve ?? resolveAgentCommand)(a.reviewer, a.platform)
    if (!resolved.ok) return { ok: false, kind: 'protocol', message: resolved.error }
    // Afresh: Test is how a person sees an update, never answered from what an earlier start learnt
    const gate = await (a.version ?? checkAgentVersion)(a.reviewer, { platform: a.platform, fresh: true, env: a.baseEnv })
    if (gate?.refusal && gate.version !== null && gate.min !== null)
      return { ok: false, kind: 'too-old', message: gate.refusal, version: gate.version, min: gate.min }
    // Killed once, though a failing session and the cleanup below both kill it (follow-up R4)
    // With the protocol line cap, as a review's agent (S5 Task 12 follow-up)
    proc = killOnce(a.spawn(resolved.file, resolved.args, { cwd: a.cwd, env: { ...agentChildEnv(a.baseEnv, a.platform), ...resolved.env }, group: true, maxLineChars: JSONRPC_LINE_MAX_CHARS }))
    // Its dialect's open limit, and its close (Hermes: a cold gateway, and the gateway its other windows share)
    session = await openAcpSession({ proc, cwd: a.cwd, clientVersion: a.clientVersion, log: () => {}, timeouts: a.timeouts, dialect: agentDialectOf(a.reviewer) })
    // What answers in a chat with Pi is the adapter, by its own name and version
    const agent = gate?.version && isPiChat(a.reviewer) ? { name: 'pi', title: 'Pi', version: gate.version } : shownAgent(session.agent)
    return { ok: true, agent, ...(gate?.version ? { cliVersion: gate.version } : {}) }
  } catch (e) {
    const kind = (e as { kind?: AcpFailureKind } | null)?.kind
    // A process that never had a pid was not started at all (the runner infers it the same way)
    if (kind === 'exited' && proc !== undefined && proc.pid === 0) {
      return { ok: false, kind: 'not-found', message: `${a.reviewer.command} was not found` }
    }
    return { ok: false, kind: kind ?? 'protocol', message: messageOf(e) }
  } finally {
    try {
      // The session's close ends the tree, or lets an agent with nothing running end by itself (a dialect's close grace)
      if (session !== undefined) session.close()
      else proc?.kill()
    } catch {
      // the process is already gone
    }
  }
}
