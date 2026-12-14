// The narrower rule for the four commands an ACP chat sends as a Run's coordinator through MCP (start_run,
// reply_to_worker, ask_person, start_worker). Only an `mcp` caller meets it; a shell's `reply`, `gate-create`,
// `worker-start` and `run-create` are governed as they always were (COORDINATOR_ONLY in command.ts).
import type { OrchState } from './state'

/** The Host commands behind start_run, reply_to_worker, ask_person and start_worker. */
export const MCP_COORDINATOR_COMMANDS: ReadonlySet<string> = new Set(['run-create', 'reply', 'gate-create', 'worker-start'])

/** What start_run sends to run-create, and so all a chat may give it: the chat that calls start_run coordinates the Run
 *  itself, so another coordinator, an account, a profile, a schedule or a model has no place in it. Any other key from an
 *  MCP client is refused, so a key run-create takes later is closed to a chat until it is listed here. `auto` is
 *  jobs-create's own forward and passes before this list is read. */
export const START_RUN_KEYS: ReadonlySet<string> = new Set([
  'objective',
  'cwd',
  'concurrency',
  'convergence',
  'maxFixAttempts',
  'maxReviewRounds',
  'blockingSeverity',
  'maxTotalMinutes',
  'requestId'
])

type Refusal = { status: 400 | 403; body: { error: string } }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** The Run a command is about, found through its message or Task. `missing` when that message or Task is not there (the
 *  command answers its own 404); `runId` undefined for a Task of a Job's plan, which belongs to no Run. */
function targetOf(s: OrchState, cmd: string, args: Record<string, unknown>): { missing: true } | { runId?: string; taskId?: string } {
  if (cmd === 'reply') {
    const m = s.messages.find((x) => x.id === str(args.id))
    return m === undefined ? { missing: true } : { runId: m.runId }
  }
  const taskId = cmd === 'worker-start' ? (str(args.taskId) ?? str(args.task)) : str(args.task)
  const t = s.tasks.find((x) => x.id === taskId)
  return t === undefined ? { missing: true } : { runId: t.runId, taskId: t.id }
}

/** Refuses an MCP client's coordinator command unless the Host proved which chat sent it (`byToken`: a live gateway token
 *  named the session) and that chat coordinates the Run the command is about. Null for any other caller, and for a message or Task
 *  that is not there, which the command answers with its own 404. A Task with no Run, or whose Run is gone, is refused. `run-create` with `auto` is jobs-create's own forward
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
    const key = Object.keys(args).find((k) => args[k] !== undefined && !START_RUN_KEYS.has(k))
    return key === undefined ? null : { status: 400, body: { error: `${key} is not taken from a chat: the chat that calls start_run coordinates the Run itself` } }
  }
  const target = targetOf(s, cmd, args)
  if ('missing' in target) return null
  const { runId, taskId } = target
  if (runId === undefined)
    return { status: 403, body: { error: taskId !== undefined ? `task ${taskId} is not in a Run this session coordinates` : 'a question outside any Run is not one this session coordinates' } }
  const run = s.runs.find((r) => r.id === runId)
  if (run !== undefined && (run.coordinatorSessionId === caller.sessionId || run.externalCoordinatorSessionId === caller.sessionId)) return null
  return { status: 403, body: { error: `run ${runId} is not a Run this session coordinates` } }
}
