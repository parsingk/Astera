// The narrower rule for the four commands an ACP chat sends as a Run's coordinator through MCP (start_run,
// reply_to_worker, ask_person, start_worker). Only an `mcp` caller meets it; a shell's `reply`, `gate-create`,
// `worker-start` and `run-create` are governed as they always were (COORDINATOR_ONLY in command.ts).
import type { OrchState } from './state'

/** The Host commands behind start_run, reply_to_worker, ask_person and start_worker. */
export const MCP_COORDINATOR_COMMANDS: ReadonlySet<string> = new Set(['run-create', 'reply', 'gate-create', 'worker-start'])

/** What start_run does not take: the chat that calls it coordinates the Run itself, so another coordinator, an account for
 *  one, a profile or a schedule has no place in it. */
export const START_RUN_REFUSED_KEYS: readonly string[] = [
  'schedule',
  'coordinatorAccount',
  'coordinatorProvider',
  'coordinatorAgent',
  'coordinatorKind',
  'workerAccount',
  'coordinatorLimitResume',
  'agentProfileId',
  'githubLifecycle'
]

type Refusal = { status: 400 | 403; body: { error: string } }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** The Run a command is about: a question's, or the Task's. Undefined when the id names nothing. */
function targetRunOf(s: OrchState, cmd: string, args: Record<string, unknown>): string | undefined {
  if (cmd === 'reply') return s.messages.find((m) => m.id === str(args.id))?.runId
  const taskId = cmd === 'worker-start' ? (str(args.taskId) ?? str(args.task)) : str(args.task)
  return s.tasks.find((t) => t.id === taskId)?.runId
}

/** Refuses an MCP client's coordinator command unless the Host proved which chat sent it (`byToken`: a live gateway token
 *  named the session) and that chat coordinates the Run the command is about. Null for any other caller, and for a target
 *  that is not there, which the command answers with its own 404. `run-create` with `auto` is jobs-create's own forward
 *  (the MCP gate refuses a client's own), so it passes. */
export function mcpCoordinatorRefusal(
  s: OrchState,
  caller: { sessionId: string; role?: string; byToken?: true },
  cmd: string,
  args: Record<string, unknown>
): Refusal | null {
  if (caller.role !== 'mcp' || !MCP_COORDINATOR_COMMANDS.has(cmd)) return null
  if (cmd === 'run-create' && args.auto === true) return null
  if (caller.byToken !== true)
    return { status: 403, body: { error: `${cmd} needs the chat session that called it: this MCP client passed no session Astera recognised` } }
  if (cmd === 'run-create') {
    const key = START_RUN_REFUSED_KEYS.find((k) => args[k] !== undefined)
    return key === undefined ? null : { status: 400, body: { error: `${key} is not taken from a chat: the chat that calls start_run coordinates the Run itself` } }
  }
  const runId = targetRunOf(s, cmd, args)
  if (runId === undefined) return null
  const run = s.runs.find((r) => r.id === runId)
  if (run === undefined || run.coordinatorSessionId === caller.sessionId || run.externalCoordinatorSessionId === caller.sessionId) return null
  return { status: 403, body: { error: `run ${runId} is not a Run this session coordinates` } }
}
