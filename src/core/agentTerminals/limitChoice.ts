// The types of an Antigravity session's limit-resume choice and wait (release step 9). Types only and no imports: the
// renderer's typecheck reaches them (a Job holds the choice), and registry.ts, which re-exports them, imports node:fs.

/** The person's choice to have a session that hit its quota limit asked to go on once the limit lifts. Present means on.
 *  `prompt` is trimmed and non-empty when present: what the session is asked, in place of the default. */
export interface AgentLimitChoice {
  prompt?: string
}

/** A limit the session is waiting out: `resetTime` the quota's own reset time (null when it gave none), `weekly` whether it
 *  is the weekly quota, `retryAt` (ISO) when the session is asked to go on, `outputAtArm` its output token count when the
 *  wait began (null when unknown). */
export interface AgentLimitWait {
  resetTime: string | null
  weekly: boolean
  retryAt: string
  outputAtArm: number | null
}
