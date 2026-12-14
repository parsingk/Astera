// A registered agent as a Run's coordinator, from an ACP chat session (the chat kind): the Host opens the agent's chat with
// the chat hand-over brief as its first prompt. The chat has the Astera MCP tools (host/chatTools.ts), so the brief names
// them, and Astera sends it the Run's news as turns (the dispatch loop's chat branch). Nothing is written to the specs
// folder: the brief is the prompt itself, which an ACP prompt carries whole where a terminal's argv could not.

import type { AcpSessionManager } from './acpSessions'

/**
 * Starts a Run's chat coordinator and answers its session id. The create is asked as an unboxed caller, as the terminal
 * coordinator's is, with no `unattended` choice: the agent's permission prompts follow the app-wide permission setting.
 * A create that throws (the registration deleted, Enforce, a program that is not there) propagates, and the command's
 * start-failure path answers it as it answers any coordinator's. **A registration hidden since the Job was made is not
 * refused here**: the ACP create has no such check, so hostOrchDeps' chat branch asks first, before any process starts.
 */
export async function startChatCoordinator(
  d: { acp: Pick<AcpSessionManager, 'create'>; log?: (line: string) => void },
  a: { runId: string; cwd: string; agentId: string; brief: string }
): Promise<{ sessionId: string }> {
  const row = await d.acp.create(
    {
      agentId: a.agentId,
      cwd: a.cwd,
      // The title a terminal coordinator gets, so a person can tell what it is
      title: `Coordinator · ${a.runId.slice(0, 12)}`,
      prompt: a.brief,
      startedBy: 'agent'
    },
    { callerBoxed: false }
  )
  d.log?.(`chat coordinator ${row.id} started for ${a.runId} on ${a.agentId}`)
  return { sessionId: row.id }
}
