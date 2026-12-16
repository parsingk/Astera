// Which Host commands an MCP client may send (MCP design §2). An allowlist, so a command added to the
// Host later is closed to MCP until it is listed here.
import type { McpAccess } from '../types'

export const MCP_READ_COMMANDS = [
  'projects-list',
  'projects-get',
  'accounts-list',
  'jobs-list',
  'jobs-get',
  'runs-list',
  'runs-get',
  'tasks-list',
  'tasks-get',
  'questions-list',
  'questions-get',
  'runs-completion',
  'run-configs-list',
  'tasks-check-output',
  'tasks-output',
  'github-pr',
  'github-ci',
  'github-issue',
  // Plugin Phase 4 J11: a job source's list, page and item
  'sources-list',
  'sources-items',
  'sources-show',
  // Plugin agent tools design §2: a plugin's tools and a call of one; a change tool is refused in the command below
  // "Read and control"
  'plugins-tools',
  'plugins-call',
  // How It Works records (MCP P2-C): read only, from the Host's copy of understanding.json.
  'understanding-list',
  'understanding-get',
  // wait_for_run (MCP P2-D): the long poll under `astera runs follow`, which never writes.
  'runs-follow',
  // Phase 10: a Run's changed files and one file's diff by id, read from git and never written.
  'runs-changed-files',
  'runs-diff',
  // list_agent_profiles (Agent Profiles design §6): read only; the profiles change only from the app and the CLI.
  'agent-profiles-list',
  // list_model_profiles (model profiles design 3.7): read only; they change only from the app.
  'model-profiles-list',
  // list_agents (universal agents Task 6): the agents and their roles, and one with its evidence. Neither starts a
  // process; agents-doctor does, so it is not listed.
  'agents-list',
  'agents-inspect',
  // list_eligible_agents (universal agents Task 9): who may take which role in a Run. A read; nothing is started.
  'agents-eligible',
  // `agents matrix` (universal agents Task 19): every coordinator and worker pair over the same entries. A read; nothing
  // is started. No MCP tool sends it yet; it is listed so it is gated as the other agents reads are.
  'agents-matrix',
  // get_task_result (universal agents Task 11): what a Task came to, the worker's words apart from the Host's evidence. A read.
  'tasks-result'
] as const

export const MCP_CONTROL_COMMANDS = [
  'jobs-create',
  'jobs-create-from-source',
  'jobs-run',
  'runs-stop',
  'runs-resume',
  'questions-answer',
  'tasks-add',
  // delegate_task (universal agents Task 10): a Task for any eligible agent, which Astera places
  'tasks-delegate',
  // request_revision (universal agents Task 12): a finished Task back to its agent, as a new revision
  'tasks-revise',
  // request_review (universal agents Task 13): a Task's current revision before a chosen reviewer
  'tasks-review',
  // cancel_task (universal agents Task 14): a Task's work stopped
  'tasks-cancel',
  // regenerate_work_record (E1 §5): a new write-up of one How It Works record, by the Host.
  'understanding-regenerate',
  // start_run (ACP chat coordinator Task 3): a Run the calling chat coordinates; mcpCoordinatorRefusal asks whose chat it is
  'run-create',
  // reply_to_worker: a worker's question answered by the chat that coordinates its Run
  'reply',
  // ask_person: a gate on a Task, put to the person by the chat that coordinates its Run
  'gate-create',
  // start_worker: a worker for a Task, started by the chat that coordinates its Run
  'worker-start'
] as const

/** Session commands are a second gate on top of the access level: they need `mcpSessions` too (P1 design §1). */
export const MCP_SESSION_READ_COMMANDS = ['sessions-list', 'sessions-read'] as const
export const MCP_SESSION_WRITE_COMMANDS = ['sessions-send', 'sessions-create'] as const

/** GitHub writes are a second gate on top of the access level, like the session commands: they need
 *  `mcpGithubWrite` too (P2-B design). The GitHub reads are plain reads in MCP_READ_COMMANDS. */
export const MCP_GITHUB_WRITE_COMMANDS = ['github-pr-create', 'github-ci-rerun', 'jobs-create-from-issue', 'runs-reconverge'] as const

const READ: ReadonlySet<string> = new Set(MCP_READ_COMMANDS)
const CONTROL: ReadonlySet<string> = new Set(MCP_CONTROL_COMMANDS)
const SESSION_READ: ReadonlySet<string> = new Set(MCP_SESSION_READ_COMMANDS)
const SESSION_WRITE: ReadonlySet<string> = new Set(MCP_SESSION_WRITE_COMMANDS)
const GITHUB_WRITE: ReadonlySet<string> = new Set(MCP_GITHUB_WRITE_COMMANDS)

/** `args` tell a Job made from a job source apart by its source: from GitHub it is a GitHub write (plugin Phase 4 J11). */
export function mcpRefusal(
  cmd: string,
  access: McpAccess,
  sessions: boolean,
  githubWrite: boolean,
  args?: Record<string, unknown>
): { status: 403; body: { error: string } } | null {
  if (access === 'off')
    return { status: 403, body: { error: 'MCP access is off in Astera Settings (CLI tab). Turn it on to use Astera from an MCP client.' } }
  if (SESSION_READ.has(cmd) || SESSION_WRITE.has(cmd)) {
    if (!sessions)
      return { status: 403, body: { error: `${cmd} is off: turn on "Let MCP clients see and use sessions" in Astera Settings (CLI tab).` } }
    if (SESSION_READ.has(cmd) || access === 'control') return null
    return { status: 403, body: { error: `${cmd} needs MCP access "Read and control" in Astera Settings (CLI tab); it is "Read only".` } }
  }
  // A Job made with the GitHub lifecycle gives Astera leave to push and open a PR (design 2026-10-17 §7.1): a GitHub
  // write however it is made.
  const lifecycleJob =
    (cmd === 'jobs-create' || cmd === 'jobs-create-from-source' || cmd === 'jobs-create-from-issue') && args?.githubLifecycle === true
  if (GITHUB_WRITE.has(cmd) || (cmd === 'jobs-create-from-source' && args?.source === 'github') || lifecycleJob) {
    if (!githubWrite)
      return { status: 403, body: { error: `${cmd} is off: turn on "Let MCP clients act on GitHub" in Astera Settings (CLI tab).` } }
    if (access === 'control') return null
    return { status: 403, body: { error: `${cmd} needs MCP access "Read and control" in Astera Settings (CLI tab); it is "Read only".` } }
  }
  if (READ.has(cmd)) return null
  // create_job's own forward carries `auto`; a client sends run-create only as start_run
  if (cmd === 'run-create' && args?.auto === true) return { status: 403, body: { error: 'run-create with auto is create_job; use create_job' } }
  if (CONTROL.has(cmd))
    return access === 'control'
      ? null
      : { status: 403, body: { error: `${cmd} needs MCP access "Read and control" in Astera Settings (CLI tab); it is "Read only".` } }
  return { status: 403, body: { error: `${cmd} is not available to MCP clients` } }
}
