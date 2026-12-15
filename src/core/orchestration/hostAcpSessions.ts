// The app's orchestration commands that go to the Host's ACP agent sessions (S5 Task 9). The app runs its own commands
// in main, whose copy of the command layer holds no ACP session (`OrchServerDeps.acpSessions` is the Host's alone), so
// each command that starts one, changes one or names one by its `acp_` id is sent to the Host, as the agents' are
// (hostAgents.ts). `sessions-list` goes there only when the app asks for the agent sessions' rows (`acp: true`): its own
// list stays here. `chats-*` name their session by `session`: their `id` is a prompt's (preflight finding 10).
// The Host's agent terminal sessions (S5b Task 7) are its own too: one starts as an ACP one does (`--agent`, with `--kind
// terminal`), its rows are among `acp: true`'s, and the commands that apply to one go by its `agt_` id: send, read,
// facts, stop and resume. It answers no card and has no conversation to read. `agent-send` and `agent-rename` go there for
// either kind. Node-free.
import { isAcpSessionId } from '../acpSessions/ids'
import { isAgentTerminalId } from '../agentTerminals/ids'

/** An agent terminal session's id (`agt_` and 12 hex), and nothing else. */
const agentTerminal = (id: unknown): boolean => typeof id === 'string' && isAgentTerminalId(id)

export function needsHostAcpSessions(cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    case 'sessions-cancel':
    case 'sessions-option':
    // S5 Task 10: an agent session's own command too; the Host answers an id that is no agent session 400
    case 'sessions-resume':
      return true
    case 'sessions-create':
      return args.agent !== undefined
    case 'sessions-list':
      return args.acp === true
    case 'sessions-send':
    // release step 5: the scheduler's and Slack's input into an agent session, answered by the Host's input path
    case 'agent-send':
    // release step 7: the name a person gives an agent session, kept on its record by the Host
    case 'agent-rename':
    case 'sessions-read':
    case 'sessions-facts':
    case 'sessions-stop':
      return isAcpSessionId(args.id) || agentTerminal(args.id)
    case 'sessions-conversation':
    case 'sessions-commands':
    case 'sessions-answer':
      return isAcpSessionId(args.id)
    case 'chats-pending':
    case 'chats-answer':
      return isAcpSessionId(args.session)
    default:
      return false
  }
}

/** A person's start of an agent session, chat or terminal, in the very folder the call names (`sessions-create --agent`,
 *  its `cwd` the call's folder). main lets it through without its folder check (main/ipc.ts orchLocalCommand), as it starts
 *  a Claude or Codex session in any folder the New Session dialog picked (`sessions.spawn`): picking the folder is the
 *  person's say-so, and a folder no session, worktree or history entry knows yet is the case this exists for. Once the
 *  Host holds the session, its folder is allowed as a session's is. A start on a past conversation is not one: it is
 *  started from the History, through a folder already known. */
export function startsAgentSessionIn(cmd: string, args: Record<string, unknown>, folder: string): boolean {
  return (
    cmd === 'sessions-create' &&
    typeof args.agent === 'string' &&
    args.agent !== '' &&
    args.conversation === undefined &&
    folder !== '' &&
    args.cwd === folder
  )
}

/** How long the app waits for the Host to answer `sessions-create --agent`: an agent's initialize (120 s) and its
 *  session/new (60 s, core/acp/connection.ts), with a minute for the Host. Every other ACP command keeps the app's
 *  default deadline. */
export const ACP_START_ROUTE_MS = 4 * 60_000

/** A start on a past conversation (round 3, R10: History's 세션 이어하기): it may open the conversation by session/load,
 *  whose replay takes as long as a native resume's, so the app waits for it as long as for a resume. */
export function opensPastConversation(cmd: string, args: Record<string, unknown>): boolean {
  return cmd === 'sessions-create' && args.conversation !== undefined
}

/** How long main's folder check waits for the Host's list of agent sessions (main/ipc.ts assertAllowedPath, `hostAcpFolders`).
 *  Asked only when nothing main knows matched, so a Host that does not answer soon makes it a refusal rather than a wait as
 *  long as a command's (15 s, core/host/unresponsive.ts). */
export const ACP_FOLDERS_ROUTE_MS = 5_000

/** How long the app waits for the Host to answer `sessions-resume` (S5 Task 11, carried from Task 10): natively, an
 *  agent's initialize (120 s) and its session/load (180 s, host/acpResume.ts ACP_LOAD_OPEN_MS); with `--checkpoint`, the
 *  old session's close and a new start. A minute more for the Host. */
export const ACP_RESUME_ROUTE_MS = 6 * 60_000
