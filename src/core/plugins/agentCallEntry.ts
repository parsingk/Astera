// One call of a plugin agent tool as the agent call log keeps it (plugin agent tools design §5): node-free, so the
// commands (core) and the log (host) share it.

export interface AgentCallEntry {
  at: number
  /** The project's root folder, or null for a call that named none. */
  project: string | null
  session: string | null
  /** The session's name, as the person sees it. */
  agent: string | null
  vendor: string | null
  tool: string
  effect: 'read' | 'change'
  summary: string
  outcome: 'done' | 'refused' | 'failed' | 'not-approved'
}

/** Where the commands write each call and the panel broker reads them back. */
export interface AgentCallLog {
  append(folder: string, e: AgentCallEntry): Promise<void>
  read(folder: string, project: string | null): Promise<AgentCallEntry[]>
}

/** How often the Host says a waiting change call to the app again, so an app opened or reloaded since hears of it (plugin
 *  agent tools design §3). */
export const ATTENTION_REPEAT_MS = 15_000
/** How long the app keeps a waiting call it has not heard again: one whose Host went away is let go (final review I3). */
export const ATTENTION_STALE_MS = Math.round(ATTENTION_REPEAT_MS * 2.5)
