// The one check every start of a registered agent's program passes first: a person confirmed its exact command, args and
// env (AgentTrust), and every secret it needs is stored (AgentSecrets). Nothing runs, `--version` included, before it
// answers ok. Its refusals are plain data (LaunchRefusal) that launchRefusalError turns into the error acpStartRefusal and
// the CLI's refusalDetailsOf already know how to answer.
import type { CredentialUse } from '../audit/types'
import { agentEntryId } from '../credentials/types'
import { rememberSecretValues } from '../remote/redact'
import type { ExternalReviewer } from '../settings/externalReviewers'
import type { AgentSecrets } from './agentSecrets'
import { plainEnvOf, secretNamesOf } from './registrationEnv'
import { AgentTrustUnavailable, type AgentTrust } from './trust'
import { launchRefusalNextSteps, type LaunchRefusalCode, type TrustProblem } from './trustView'

export type { LaunchRefusalCode } from './trustView'

export const LAUNCH_REFUSAL_STATUS: Readonly<Record<LaunchRefusalCode, number>> = {
  AGENT_UNTRUSTED: 409,
  AGENT_SECRET_MISSING: 409,
  AGENT_TRUST_UNAVAILABLE: 424
}

export function isLaunchRefusalCode(code: unknown): code is LaunchRefusalCode {
  return typeof code === 'string' && Object.hasOwn(LAUNCH_REFUSAL_STATUS, code)
}

export interface LaunchRefusal {
  code: LaunchRefusalCode
  message: string
  nextSteps: string[]
  details: { registrationId: string; name: string; missing?: string[]; problem?: TrustProblem }
}

export interface LaunchContext { sessionId?: string; runId?: string; jobId?: string; taskId?: string }

export type LaunchCheck =
  | { ok: true; env: Record<string, string>; secretNames: string[] }
  | { ok: false; refusal: LaunchRefusal }

export interface LaunchGate { check(r: ExternalReviewer, ctx?: LaunchContext): Promise<LaunchCheck> }

export function createLaunchGate(a: {
  actor: 'app' | 'host'
  registrations: () => Promise<readonly ExternalReviewer[]>
  trust: AgentTrust
  secrets: AgentSecrets
  recordUse?: (u: Omit<CredentialUse, 'id' | 'at' | 'requestId'>) => void
}): LaunchGate {
  const base = (r: ExternalReviewer) => ({ registrationId: r.id, name: r.name })
  const refuse = (r: ExternalReviewer, code: LaunchRefusalCode, extra: { missing?: string[]; problem?: TrustProblem } = {}): LaunchCheck => {
    const name = r.name
    const message: Record<LaunchRefusalCode, string> = {
      AGENT_UNTRUSTED: `The agent ${name} is not allowed to run yet: a person has not confirmed its current command and environment.`,
      AGENT_SECRET_MISSING: `The agent ${name} needs a secret value that is not stored: ${(extra.missing ?? []).join(', ')}.`,
      AGENT_TRUST_UNAVAILABLE: `Astera could not read what was confirmed for its agents (${extra.problem ?? 'failed'}), so it does not start ${name}.`
    }
    // Where the person fixes it, in the one sentence the CLI, MCP and a Task's failure say too (launchRefusalNextSteps)
    return { ok: false, refusal: { code, message: message[code], nextSteps: launchRefusalNextSteps(code, name), details: { ...base(r), ...extra } } }
  }
  return {
    async check(r, ctx = {}) {
      let secretValues: Record<string, string>
      try {
        if (!(await a.trust.isTrusted(await a.registrations(), r))) return refuse(r, 'AGENT_UNTRUSTED')
        const got = await a.secrets.values(r)
        if (!got.ok) return refuse(r, 'AGENT_SECRET_MISSING', { missing: got.missing })
        secretValues = got.env
      } catch (e) {
        if (e instanceof AgentTrustUnavailable) return refuse(r, 'AGENT_TRUST_UNAVAILABLE', { problem: e.problem })
        throw e
      }
      const secretNames = secretNamesOf(r)
      rememberSecretValues(Object.values(secretValues))
      if (secretNames.length > 0) {
        try {
          a.recordUse?.({
            actor: ctx.sessionId ? 'session' : a.actor,
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
            ...(ctx.runId ? { runId: ctx.runId } : {}),
            ...(ctx.jobId ? { jobId: ctx.jobId } : {}),
            ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
            entryId: agentEntryId(r.id), provider: 'agent', action: 'agent.env', resource: r.name, outcome: 'ok', evidence: 'managed'
          })
        } catch {
          // A use record that cannot be written never fails the start
        }
      }
      return { ok: true, env: { ...plainEnvOf(r), ...secretValues }, secretNames }
    }
  }
}

/** A refusal as a Task's failure reason says it: the message, then its first next step (where in the app the person fixes
 *  it, ruling R12), then the code. */
export function launchRefusalWords(r: Pick<LaunchRefusal, 'code' | 'message' | 'nextSteps'>): string {
  const next = r.nextSteps[0]
  return `${r.message}${next !== undefined ? ` ${next}` : ''} (code ${r.code})`
}

export type LaunchRefusalError = Error & { code: LaunchRefusalCode; agent: string; details: LaunchRefusal['details']; nextSteps: string[] }

export function launchRefusalError(r: LaunchRefusal): LaunchRefusalError {
  return Object.assign(new Error(r.message), { code: r.code, agent: r.details.name, details: r.details, nextSteps: r.nextSteps })
}
