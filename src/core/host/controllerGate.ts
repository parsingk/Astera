// Which Host commands a remote controller may send (remote runtime design §3.4, N15). An allowlist like mcpGate's,
// so a command added to the Host later is closed to controllers until it is listed here. Unlike mcpGate, an unknown
// permission level denies: the MCP gate reads an unknown value as control (mcpAccess.ts), which must not be copied.
import type { ControllerKind, ControllerPrincipal } from './orchProtocol'
import type { ClientInfo } from '../remote/frames'
import { PLACEMENT_CONTROLS, PLACEMENT_READS } from '../remote/placements'
import { phoneRefusal, type PhoneRefused } from './phoneGate'

export const CONTROLLER_READ_COMMANDS = [
  'projects-list',
  'projects-get',
  'accounts-list',
  'jobs-list',
  'jobs-get',
  'runs-list',
  'runs-get',
  // A finished Run's report: the state a controller reads carries none, so it asks for it here (run report design C12).
  'runs-report',
  // What deleting it would take besides its record
  'runs-kept',
  'tasks-list',
  'tasks-get',
  // Headless runtime design §6: what a Task came to, read where the Run ran; an external agent's command line, arguments
  // and environment names stay on the Runtime (command.ts tasks-result)
  'tasks-result',
  'dispatch-show',
  'runs-completion',
  'runs-checks',
  'tasks-check-output',
  // The videos and images a Task made, and one by the piece; a person's (command.ts)
  'tasks-media',
  'tasks-media-chunk',
  'tasks-output',
  'runs-follow',
  // Long-poll reads (Phase 4 ruling): §3.1 counts them among a connection's in-flight calls.
  'runs-wait',
  'jobs-wait',
  // Phase 6: a remote Jobs view's own reads, folded and paged on the Runtime (X1-05).
  'jobs-view',
  'runs-timeline',
  // Phase 10: a Run's changed files and one file's diff by id, from the Runtime's git.
  'runs-changed-files',
  'runs-diff',
  // Remote files design: a project's files listed, read, searched and found by name, its uncommitted changes and one file's diff. Credential
  // files stay closed to a controller that is not a person (command.ts filesCommand)
  'files-list',
  'files-read',
  'files-search',
  'files-find',
  'files-changes',
  'files-diff',
  'files-image',
  // Server file operations design: what was deleted, a watch on what the explorer shows, a file read in pieces
  'files-history',
  'files-watch',
  'files-chunk',
  // Server Git writes (design Part 2): a project's Git status, one file's diff, and the last commit for an amend
  'git-status',
  'git-diff',
  'git-amend-info',
  // Server language servers (design §5.2): the server files open in the editor, their projects' problems, the servers'
  // states, a log and the settings. Who may read them at all (a person) is the command's to say
  'lsp-open',
  'lsp-problems',
  'lsp-status',
  'lsp-log',
  'lsp-settings',
  // Server runs (design §5.3): a project's run configurations and the form's helpers, the runs, a run's output and a
  // console link. That only a person may send any is the Host's check (host/runs/serverCommands.ts)
  'run-configs-get',
  'run-configs-helpers',
  'consoles-watch',
  'consoles-output',
  'consoles-link',
  // Server tests (design §5.10): a server project's test results
  'tests-list',
  // Remote render and outputs (design §7.5): a media file's facts, and the file a path printed in a remote session names
  'media-probe',
  'files-link',
  // Phase 9a: a remote session's facts (remoteSessions.ts).
  'sessions-facts',
  'sessions-conversation',
  'questions-list',
  'questions-get',
  'run-configs-list',
  'github-pr',
  'github-ci',
  'github-issue',
  // G7a: the New Job window's inline check, asked of the Runtime whose folder it is
  'github-preflight',
  // Only the controller's own receipts: they are keyed by its principal (§3.9).
  'requests-show',
  // Sanitized for a controller (§3.6).
  'state-get',
  'sessions-list',
  'sessions-read',
  // Remote governance design §5.1: the Runtime report, names, states and counts. Read-only, as session output says far
  // more; the Host answers it only to a controller that counts as a person (orch.ts).
  'control-plane-report',
  // Remote status design §7.1: the Runtime's resources, what runs there and its checks. A read at either permission;
  // the Host tells a read-only pairing of no terminal and no way to end anything, and answers only a person (orch.ts).
  'runtime-overview',
  // Remote logs and diagnosis design §5.9: whether the Runtime reaches the addresses its agents need. A person's only
  'runtime-network',
  // Several-remotes design §8: which projects have the commits of a Job there, and what became of the work it handed over
  ...PLACEMENT_READS
] as const

/** Reads that need full control (remote logs and diagnosis design §5.3): the logs name what other people run there. Not on
 *  the control list, which is of changes: a change carries a request id, and its receipt keeps the answer, which here can
 *  be a whole diagnostic file. A person's only (orch.ts). */
export const CONTROLLER_FULL_READS = ['runtime-logs', 'runtime-log', 'runtime-diagnose'] as const

export const CONTROLLER_CONTROL_COMMANDS = [
  // Several-remotes design §8: a Job's task run here for a paired computer. Its Host sends them, for a person's Job and an
  // agent's alike, and each asked twice does the same once, so none carries a request id
  ...PLACEMENT_CONTROLS,
  // Remote status design §7.9: every run, session, server run and terminal on the Runtime ended under one request. A
  // person's only (orch.ts)
  'runtime-stop-all',
  // Remote short resources design §5.5: what the Runtime keeps free and how many of the Jobs' work agents it runs at
  // once. A person's only (orch.ts)
  'runtime-limits-set',
  // Remote update design §5.3: the Runtime changes to the version installed on it, when its work is done or now. A
  // person's only (orch.ts)
  'runtime-update',
  'jobs-create',
  'jobs-run',
  'runs-stop',
  'runs-resume',
  // GitHub lifecycle §6.4 (G5c): a finished lifecycle Run carried through GitHub again, on the Runtime's own gh; the raw
  // GitHub writes stay off this list
  'runs-reconverge',
  'run-pause',
  'run-resume',
  'run-create',
  'run-start',
  'run-merge',
  'run-delete',
  // Headless runtime design §7: a person cleans up a Run where it ran (`astera --runtime r runs delete`)
  'runs-delete',
  'task-create',
  'task-update',
  'tasks-add',
  'worker-start',
  'worker-stop',
  'gate-create',
  'gate-resolve',
  'questions-answer',
  // Phase 5 A1: an external agent's permission request, answered by a person on the paired computer (the command layer
  // refuses an agent's answer to one)
  'reply',
  'sessions-create',
  'sessions-send',
  // Phase 9a: raw input, a resize that yields to a local viewer, stop, and a chat card's answer (remoteSessions.ts).
  'sessions-input',
  'sessions-resize',
  'sessions-stop',
  'sessions-answer',
  // S5 Task 9: an ACP agent session's turn cancelled and an option set (remoteSessions.ts), beside its stop
  'sessions-cancel',
  'sessions-option',
  // S5 Task 10: an ACP agent session resumed, or restarted from its record (remoteSessions.ts): it starts an agent
  'sessions-resume',
  // Remote files design: a file written in a project, on the revision the controller read
  'files-write',
  // Server file operations design: a folder made, an entry renamed, deleted after a snapshot, or restored
  'files-mkdir',
  'files-rename',
  'files-rm',
  'files-restore',
  // Server terminal design 1.1: a shell on the server, opened, listed, typed into, sized and ended. The list too: a
  // read-only pairing does not learn what shells there are. Who may use one at all (a person) is the command's to say
  'terminals-open',
  'terminals-list',
  'terminals-input',
  'terminals-resize',
  'terminals-close',
  // Server Git writes (design Part 2): stage, unstage, discard (keeping a copy), commit, fetch, pull and push in a
  // project. Who may write at all (a person) is the command's to say
  'git-stage',
  'git-unstage',
  'git-discard',
  'git-commit',
  'git-fetch',
  'git-pull',
  'git-push',
  // Server language servers (design §5.2): a server installed or removed, one restarted, and the settings changed
  'lsp-install',
  'lsp-remove',
  'lsp-restart',
  'lsp-settings-set',
  // Server runs (design §5.3): a save, a start, a stop, a dismissal, a keystroke and a size
  'run-configs-set',
  'consoles-start',
  'consoles-stop',
  'consoles-dismiss',
  'consoles-input',
  'consoles-resize',
  // Server tests (design §5.10): a configuration rerun, whole or only its failures
  'tests-rerun'
] as const

const READ: ReadonlySet<string> = new Set(CONTROLLER_READ_COMMANDS)
const FULL: ReadonlySet<string> = new Set([...CONTROLLER_CONTROL_COMMANDS, ...CONTROLLER_FULL_READS])

const denied = (error: string): { status: 403; body: { error: string; code: 'RUNTIME_PERMISSION_DENIED' } } => ({
  status: 403,
  body: { error, code: 'RUNTIME_PERMISSION_DENIED' }
})

/** A phone is judged by its own table (phoneGate.ts), which reads the arguments too. */
export function controllerRefusal(
  cmd: string,
  principal: ControllerPrincipal | undefined,
  args: Record<string, unknown> = {}
): { status: 401 | 403; body: { error: string; code: 'RUNTIME_AUTH_FAILED' | 'RUNTIME_PERMISSION_DENIED' } } | PhoneRefused | null {
  if (principal === undefined)
    return { status: 401, body: { error: 'this controller is not paired with this Runtime', code: 'RUNTIME_AUTH_FAILED' } }
  if (principal.phone) return phoneRefusal(cmd, args, principal.phone)
  const level = principal.permission
  if (level !== 'read-only' && level !== 'full-control') return denied(`unknown permission level for ${principal.name}`)
  if (READ.has(cmd)) return null
  if (FULL.has(cmd)) return level === 'full-control' ? null : denied(`${cmd} needs full control; ${principal.name} is paired read-only`)
  return denied(`${cmd} is not available to a remote controller`)
}

/** Who a controller is, from what its client said at sign-in (remote governance design §7.2). The app is a person and an
 *  MCP server is an agent; a CLI is a person only when it says it is not in an agent session. A CLI from before this
 *  release sends no flag, and neither does a client that names no surface: both are `unsaid`. */
export function controllerKind(c: ClientInfo | undefined): ControllerKind {
  if (c?.surface === 'desktop') return 'person'
  if (c?.surface === 'mcp') return 'agent'
  if (c?.surface === 'cli' && typeof c.agent === 'boolean') return c.agent ? 'agent' : 'person'
  return 'unsaid'
}

/** Added to a refusal that an `unsaid` controller gets only because it did not say (remote governance design §7.3). */
export const UNSAID_CLI_NOTE = ' An Astera CLI older than this release cannot say whether it runs in an agent session; update Astera on that computer.'
