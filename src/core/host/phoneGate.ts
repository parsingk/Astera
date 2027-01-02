// What a paired phone may send (Mobile M1 design §8). One row for each command, with the action it belongs to and the
// arguments it may carry: a command that is not here is refused, and so is an argument its row does not name, so whatever is
// added to the Host later stays closed to phones until somebody writes it here. A phone's calls keep the role and the
// permission of a computer paired read-only (OrchCaller.principal), so what asks for full control refuses it apart from this.
import type { PhoneAction, PhoneGrant } from '../remote/phoneGrant'

/** What a change acts on: its project is found before it runs (phoneScope.ts phoneTargetIn). A read needs none, as it is
 *  answered from the phone's own world, except where it names a session, which the state does not hold. */
export type PhoneTarget = 'session' | 'project' | 'job' | 'run' | 'task' | 'question'

export interface PhoneCommand {
  /** `see` and `leave` are always on. */
  action: 'see' | 'leave' | PhoneAction
  /** Its answer is what somebody wrote or read: code, a conversation, an output. Closed to a phone of names and states. */
  content?: true
  args: readonly string[]
  target?: PhoneTarget
}

export const PHONE_COMMANDS: Readonly<Record<string, PhoneCommand>> = {
  'projects-list': { action: 'see', args: [] },
  // `project` is an id here, not a folder as the CLI's is: a phone knows no folder
  'jobs-list': { action: 'see', args: ['project', 'status'] },
  'jobs-get': { action: 'see', args: ['id'] },
  'jobs-view': { action: 'see', args: ['project'] },
  'runs-list': { action: 'see', args: ['job', 'project'] },
  'runs-get': { action: 'see', args: ['id'] },
  'runs-timeline': { action: 'see', args: ['runId', 'cursor', 'limit', 'lang'] },
  'runs-completion': { action: 'see', args: ['id'] },
  'runs-checks': { action: 'see', args: ['id'] },
  'tasks-list': { action: 'see', args: ['run', 'status', 'ready', 'brief'] },
  'tasks-get': { action: 'see', args: ['id'] },
  'questions-list': { action: 'see', args: ['run', 'task', 'status'] },
  'questions-get': { action: 'see', args: ['id'] },
  'sessions-list': { action: 'see', args: ['project', 'status'] },
  'sessions-facts': { action: 'see', args: ['id'], target: 'session' },
  'requests-show': { action: 'see', args: ['id'] },
  // The computer's own figures; its rows, checks and counts speak of every project (host/phoneReads.ts)
  'runtime-overview': { action: 'see', args: [] },
  // Types, times and ids of what happened in its projects, with nothing the event carries (host/phoneReads.ts)
  'events-poll': { action: 'see', args: ['after', 'types', 'limit', 'waitMs', 'tail'] },
  // The same of the last days, one for each Job and session, with the row its list has for it
  'activity-list': { action: 'see', args: ['limit'] },
  // What it may name when it starts a session: an account, with how much it has used, or a registered agent
  'accounts-usage': { action: 'see', args: [] },
  'accounts-models': { action: 'see', args: ['account'] },
  'agents-list': { action: 'see', args: [] },
  // Itself, which no argument says: the person removed this computer on the phone
  'phones-leave': { action: 'leave', args: [] },

  'runs-report': { action: 'see', content: true, args: ['id'] },
  'runs-changed-files': { action: 'see', content: true, args: ['id', 'taskId', 'dispatchId', 'attribution'] },
  'runs-diff': { action: 'see', content: true, args: ['id', 'file', 'taskId', 'dispatchId', 'findings'] },
  'tasks-result': { action: 'see', content: true, args: ['id', 'revision'] },
  'tasks-check-output': { action: 'see', content: true, args: ['id', 'check', 'offset', 'limit'] },
  'tasks-media': { action: 'see', content: true, args: ['id', 'revision'] },
  'tasks-media-chunk': { action: 'see', content: true, args: ['id', 'revision', 'file', 'offset', 'length', 'since', 'bytes'] },
  'sessions-conversation': { action: 'see', content: true, args: ['id', 'before'], target: 'session' },
  'sessions-models': { action: 'see', content: true, args: ['id'], target: 'session' },
  // A video or an image its conversation names, found from the folder it works in (host/phoneReads.ts)
  'sessions-media': { action: 'see', content: true, args: ['id', 'file'], target: 'session' },
  'sessions-media-chunk': { action: 'see', content: true, args: ['id', 'file', 'offset', 'length', 'since', 'bytes'], target: 'session' },
  // Pictures and videos only, by their names (host/phoneReads.ts): a phone reads no other file
  'files-image': { action: 'see', content: true, args: ['root', 'path'] },
  'files-chunk': { action: 'see', content: true, args: ['root', 'path', 'offset', 'length', 'since', 'bytes'] },
  'media-probe': { action: 'see', content: true, args: ['root', 'path'] },

  'sessions-send': { action: 'reply', args: ['id', 'text'], target: 'session' },
  // Its model and how hard it thinks, and none of its other options: a mode says how much an agent asks the person
  'sessions-model': { action: 'reply', args: ['id', 'model', 'effort'], target: 'session' },
  // Not the command's `key`, which keeps an agent's retry from asking twice: a phone's call has a request id for that
  'tasks-revise': { action: 'reply', args: ['task', 'instruction'], target: 'task' },
  'sessions-answer': { action: 'approve', args: ['id', 'request', 'answer', 'proc'], target: 'session' },
  'questions-answer': { action: 'approve', args: ['id', 'answer'], target: 'question' },
  'runs-stop': { action: 'control', args: ['id'], target: 'run' },
  'runs-resume': { action: 'control', args: ['id'], target: 'run' },
  'sessions-cancel': { action: 'control', args: ['id'], target: 'session' },
  'sessions-stop': { action: 'control', args: ['id'], target: 'session' },
  // The Task's own checks: the phone names none, and no command
  'tasks-recheck': { action: 'control', args: ['task'], target: 'task' },
  // The folder is the project's, and how checks are asked is the computer's own setting: neither is the phone's to say, nor
  // an agent profile, which may start a session with no checks
  'sessions-create': { action: 'start', args: ['project', 'account', 'agent', 'prompt', 'title', 'model', 'effort'], target: 'project' },
  'jobs-run': { action: 'start', args: ['id'], target: 'job' }
}

/** What a paired computer may send and a phone may not, so that a command added for computers is decided for phones too
 *  (phoneGate.test.ts asks), with what is for whoever sits at this computer. It opens and closes nothing: only the table
 *  above does. A phone that asks for what is in neither has an app newer than this Astera, and is told that. */
export const PHONE_CLOSED: readonly string[] = [
  // The list of phones itself (phoneAdmin.ts)
  'phones-status',
  'phones-offer',
  'phones-offer-wait',
  'phones-offer-cancel',
  'phones-answer',
  'phones-set',
  'phones-revoke',
  // Answered in another shape: one project's name is in the list, and accounts carry folders (`accounts-usage` instead)
  'projects-get',
  'accounts-list',
  'run-configs-list',
  // The whole state, a terminal's screen and what a worker printed: more than a phone shows, and none of it filtered
  'state-get',
  'sessions-read',
  'dispatch-show',
  'tasks-output',
  // Polls of the CLI: a phone waits on `events-poll`
  'runs-follow',
  'runs-wait',
  'jobs-wait',
  // Files, Git, language servers, runs, tests and links of the desktop
  'files-list',
  'files-read',
  'files-search',
  'files-find',
  'files-changes',
  'files-diff',
  'files-history',
  'files-watch',
  'files-link',
  'files-write',
  'files-mkdir',
  'files-rename',
  'files-rm',
  'files-restore',
  'git-status',
  'git-diff',
  'git-amend-info',
  'git-stage',
  'git-unstage',
  'git-discard',
  'git-commit',
  'git-fetch',
  'git-pull',
  'git-push',
  'github-pr',
  'github-ci',
  'github-issue',
  'github-preflight',
  'lsp-open',
  'lsp-problems',
  'lsp-status',
  'lsp-log',
  'lsp-settings',
  'lsp-install',
  'lsp-remove',
  'lsp-restart',
  'lsp-settings-set',
  'run-configs-get',
  'run-configs-helpers',
  'run-configs-set',
  'consoles-watch',
  'consoles-output',
  'consoles-link',
  'consoles-start',
  'consoles-stop',
  'consoles-dismiss',
  'consoles-input',
  'consoles-resize',
  'tests-list',
  'tests-rerun',
  // The computer as a whole
  'control-plane-report',
  'runtime-network',
  'runtime-logs',
  'runtime-log',
  'runtime-diagnose',
  'runtime-stop-all',
  'runtime-limits-set',
  'runtime-update',
  // Work between computers
  'placements-match',
  'placements-wait',
  'placements-media',
  'placements-media-chunk',
  'placements-upload',
  'placements-start',
  'placements-answer',
  'placements-fetch',
  'placements-stop',
  'placements-release',
  // Making and steering Jobs beyond what the app shows: run an existing one, stop it, go on with it
  'jobs-create',
  'runs-reconverge',
  'run-pause',
  'run-resume',
  'run-create',
  'run-start',
  'run-merge',
  'run-delete',
  'runs-delete',
  'runs-kept',
  'task-create',
  'task-update',
  'tasks-add',
  'worker-start',
  'worker-stop',
  'gate-create',
  'gate-resolve',
  'reply',
  // A terminal's own bytes and size, and an agent session's settings
  'sessions-commands',
  'sessions-input',
  'sessions-resize',
  'sessions-option',
  'sessions-resume',
  'terminals-open',
  'terminals-list',
  'terminals-input',
  'terminals-resize',
  'terminals-close'
]

export type PhoneRefused =
  | { status: 400 | 403; body: { error: string; code: 'INVALID_ARGUMENT' | 'PHONE_NOT_ALLOWED' | 'NAMES_ONLY' } }
  /** An app newer than this Astera asks for it. */
  | { status: 501; body: { error: string; code?: undefined } }

/** Why this phone may not send this, or null. Which project its target is in is asked after (phoneScope.ts). */
export function phoneRefusal(cmd: string, args: Record<string, unknown>, grant: PhoneGrant): PhoneRefused | null {
  const refused = (error: string, code: 'PHONE_NOT_ALLOWED' | 'NAMES_ONLY'): PhoneRefused => ({ status: 403, body: { error, code } })
  if (PHONE_CLOSED.includes(cmd)) return refused(`${cmd} is not available to a phone`, 'PHONE_NOT_ALLOWED')
  if (!Object.hasOwn(PHONE_COMMANDS, cmd)) return { status: 501, body: { error: `this Host does not answer ${cmd}; update the Astera app` } }
  const row = PHONE_COMMANDS[cmd]
  if (row.action !== 'see' && row.action !== 'leave' && !grant.actions.includes(row.action)) return refused(`${cmd} is not switched on for this phone`, 'PHONE_NOT_ALLOWED')
  // Nobody answers what they cannot read, so an answer is closed with the content it is to
  if (grant.namesOnly && (row.content === true || row.action === 'reply' || row.action === 'approve'))
    return refused(`${cmd} is closed: this phone is given names and states only`, 'NAMES_ONLY')
  const unknown = Object.keys(args).find((k) => !row.args.includes(k))
  if (unknown !== undefined) return { status: 400, body: { error: `${cmd} takes no ${JSON.stringify(unknown)} from a phone`, code: 'INVALID_ARGUMENT' } }
  return null
}
