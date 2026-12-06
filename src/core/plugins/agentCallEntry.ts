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
