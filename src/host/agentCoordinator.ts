// An Antigravity or OpenCode agent as a Run's coordinator (release step 2): the Host opens it as an agent terminal session
// (`agt_`), with the hand-over brief as its first prompt. The brief goes where an account coordinator's goes, the specs
// folder, and the session is given the same one line that points at it, on its command line (agy `-i`, OpenCode
// `--prompt`), since several lines cannot pass through argv.

import { promises as fs } from 'node:fs'
import type { AgentTerminalsPort } from '../core/orchestration/command'
import type { AgentLimitChoice } from '../core/agentTerminals/limitChoice'
import { coordinatorLaunchPrompt } from '../core/orchestration/handover'
import { writeCoordinatorBrief } from '../core/orchestration/exec/workerStart'

/**
 * Starts a Run's agent coordinator and answers its session. Like an account coordinator's start it writes the brief
 * first, and leaves it there if the start then fails: a retry writes it again, and the boot sweep removes it.
 *
 * **Never sandboxed, never rolled.** The agent runs outside any sandbox (the command refuses a sandboxed Job before it
 * gets here), so the create is asked as an unboxed caller. No account roll applies: an agent has no account.
 *
 * A create that throws (the registration deleted, hidden, or no longer one that opens in a terminal; Enforce; a program
 * that is not there) propagates, and the command's start-failure path answers it as it answers an account's.
 */
export async function startAgentCoordinator(
  d: { specsDir: string; terminals: Pick<AgentTerminalsPort, 'create'> },
  a: { runId: string; cwd: string; agentId: string; brief: string; limitResume?: AgentLimitChoice }
): Promise<{ sessionId: string }> {
  // The Host may be the first to write into this folder, as the spawner's coordinator start allows for
  await fs.mkdir(d.specsDir, { recursive: true })
  const briefPath = await writeCoordinatorBrief(d.specsDir, a.runId, a.brief)
  const row = await d.terminals.create(
    {
      agentId: a.agentId,
      cwd: a.cwd,
      // The tab title an account coordinator gets, so a person can tell what it is
      title: `Coordinator · ${a.runId.slice(0, 12)}`,
      startedBy: 'agent',
      initialPrompt: coordinatorLaunchPrompt(briefPath),
      // A registration hidden after its Job was made is refused here, as a deleted one is
      coordinator: true,
      // An Antigravity coordinator's limit auto-resume; the manager refuses it for any other agent
      ...(a.limitResume !== undefined ? { limitResume: a.limitResume } : {})
    },
    { callerBoxed: false }
  )
  return { sessionId: row.id }
}
