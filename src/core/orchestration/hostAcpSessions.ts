// The app's orchestration commands that go to the Host's ACP agent sessions (S5 Task 9). The app runs its own commands
// in main, whose copy of the command layer holds no ACP session (`OrchServerDeps.acpSessions` is the Host's alone), so
// each command that starts one, changes one or names one by its `acp_` id is sent to the Host, as the agents' are
// (hostAgents.ts). `sessions-list` goes there only when the app asks for the ACP rows (`acp: true`): its own list stays
// here. `chats-*` name their session by `session`: their `id` is a prompt's (preflight finding 10). Node-free.
import { isAcpSessionId } from '../acpSessions/ids'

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
    case 'sessions-read':
    case 'sessions-conversation':
    case 'sessions-facts':
    case 'sessions-stop':
    case 'sessions-answer':
      return isAcpSessionId(args.id)
    case 'chats-pending':
    case 'chats-answer':
      return isAcpSessionId(args.session)
    default:
      return false
  }
}

/** How long the app waits for the Host to answer `sessions-create --agent`: an agent's initialize (120 s) and its
 *  session/new (60 s, core/acp/connection.ts), with a minute for the Host. Every other ACP command keeps the app's
 *  default deadline. */
export const ACP_START_ROUTE_MS = 4 * 60_000

/** How long the app waits for the Host to answer `sessions-resume` (S5 Task 11, carried from Task 10): natively, an
 *  agent's initialize (120 s) and its session/load (180 s, host/acpResume.ts ACP_LOAD_OPEN_MS); with `--checkpoint`, the
 *  old session's close and a new start. A minute more for the Host. */
export const ACP_RESUME_ROUTE_MS = 6 * 60_000
