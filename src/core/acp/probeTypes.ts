// The answer of the "Test this reviewer" probe (probe.ts), apart from it so the renderer's types may name it: probe.ts
// reaches node. `kind` is `'not-found'` or an AcpFailureKind (shared.ts); the compiler checks probe.ts's use of it.
// `cliVersion`: what the agent's preset asks it (version.ts), when its preset knows how; `too-old`: refused below the
// preset's minimum before anything started.
import type { LaunchRefusalCode } from '../agents/trustView'

/** What the probe itself answers (probeReviewer). */
export type AgentProbe =
  | { ok: true; agent: { name?: string; title?: string; version?: string }; cliVersion?: string }
  | { ok: false; kind: 'too-old'; message: string; version: string; min: string }
  | { ok: false; kind: 'not-found' | 'unsupported-version' | 'sign-in' | 'timeout' | 'exited' | 'violation' | 'protocol' | 'unsupported-capability' | 'agent-error'; message: string }

/** What the Test button gets (settings.testExternalReviewer): the probe's answer, or `refused` when the launch gate refused
 *  the registration (not confirmed, a secret missing, or the confirmations unreadable) and nothing started. `missing`: the
 *  names of the secret variables with no stored value (ruling R6), names only, when the refusal gives them. */
export type ReviewerProbe = AgentProbe | { ok: false; kind: 'refused'; code: LaunchRefusalCode; message: string; missing?: string[] }
