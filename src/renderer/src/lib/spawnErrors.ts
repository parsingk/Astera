// What a failed session start says. The session folder codes come from core/sessions (the app's own
// spawn) and from the Host (host/spawner.ts, host/sessionCreate.ts); everything else a start can fail
// with is a worktree's, and worktreeErrors.ts already reads those.
import { declaredSignInCommandOf, signsInInSession, terminalSignInOf } from '../../../core/agents/agentAccount'
import { declaredAgentOf, declaredRefusal } from '../../../core/agents/declared'
import type { Message } from '../../../core/i18n'
import type { PluginsCallAnswer } from '../../../core/types'
import { sandboxRefusalMessage, sandboxSetupAccountOf } from '../../../core/sandbox/unavailable'
import { worktreeErrorMessage } from './worktreeErrors'

// The app writes `CWD_MISSING: <path>`, the Host `CWD_MISSING: <path> does not exist`. The path runs to
// the end of the text, and it can hold spaces and colons, so it is not split on either.
const CWD_MISSING = /CWD_MISSING:\s*([\s\S]+?)(?:\s+does not exist)?\s*$/
// pathProbe.ts writes `CWD_UNREACHABLE: folder not reachable: <path>`.
const CWD_UNREACHABLE = /CWD_UNREACHABLE:\s*(?:folder not reachable:\s*)?([\s\S]+?)\s*$/

// core/sessions/claudeBackground.ts writes `CLAUDE_IN_BACKGROUND: busy` or `: idle`.
const IN_BACKGROUND = /CLAUDE_IN_BACKGROUND:\s*(busy|idle)/

// Enforce's refusals (core/audit/enforce.ts, core/sessions/cliVersion.ts): `ENFORCE_UNAVAILABLE: <code>`, the version
// codes with the CLI and its versions after them. `acp-agent` (S5): an external agent session, which has no OS isolation;
// `agent-terminal` (S5b): an Antigravity or OpenCode terminal session, which has none either.
const ENFORCE =
  /ENFORCE_UNAVAILABLE:\s*(no-interpreter|cli-too-old|cli-version-unknown|cli-missing|hook-missing|hooks-off|hook-write-failed|codex-daemon|acp-agent|agent-terminal)(?:\s+(claude|codex))?(?:\s+(\S+)\s+(\S+))?/
// A sandboxed caller's start of an external agent session (S5, host/acpSessions.ts) or of an agent terminal session (S5b,
// host/agentTerminals.ts): words of their own, ahead of the sandbox's refusals (core/sandbox/unavailable.ts), whose codes
// are a CLI's.
const SANDBOX_ACP = /SANDBOX_UNAVAILABLE:\s*acp-agent\b/
const SANDBOX_AGENT_TERMINAL = /SANDBOX_UNAVAILABLE:\s*agent-terminal\b/
// The account's Claude Code or Codex is not on the computer the session would run on (core/sessions/requireCli.ts)
const CLI_MISSING = /\bCLI_MISSING:/
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex' } as const
// A continue in another Claude or Codex account from History (release step 7, Task 5: main's continueSpawn) that started
// nothing: nothing of the conversation could be read, the history no longer has the row, whether the row is Claude's or
// Codex's is not known (its account is neither registered nor left on disk; Task 5 fix round 2), or the memo's pointer
// would be garbled on Codex's command line (only a Codex terminal is refused for that). The code stands alone: a longer
// code that ends in the same words (LOCAL_HISTORY_NOT_FOUND) is not one of these.
const CONTINUE_REFUSED = /(?:^|[^A-Z_])(NO_CONVERSATION|NOT_FOUND|PROVIDER_UNKNOWN|POINTER_MANGLED):/

function enforceMessage(m: RegExpExecArray): Message {
  const cli = CLI_NAMES[(m[2] ?? 'claude') as keyof typeof CLI_NAMES]
  switch (m[1]) {
    case 'cli-too-old':
      return { key: 'session.spawn.enforce.cliTooOld', params: { cli, found: m[3] ?? '', min: m[4] ?? '' } }
    case 'cli-version-unknown':
      return { key: 'session.spawn.enforce.cliVersionUnknown', params: { cli } }
    case 'cli-missing':
      return { key: 'session.spawn.enforce.cliMissing', params: { cli } }
    case 'hook-missing':
      return { key: 'session.spawn.enforce.hookMissing' }
    case 'hooks-off':
      return { key: 'session.spawn.enforce.hooksOff' }
    case 'hook-write-failed':
      return { key: 'session.spawn.enforce.hookWriteFailed' }
    case 'codex-daemon':
      return { key: 'session.spawn.enforce.codexDaemon' }
    case 'acp-agent':
      return { key: 'session.spawn.enforce.acpAgent' }
    case 'agent-terminal':
      return { key: 'session.spawn.enforce.agentTerminal' }
    default:
      return { key: 'session.spawn.enforce.noInterpreter' }
  }
}

/** The account a sandbox refusal offers to set up (설정하기), or null: only `windows-setup` names one. */
export { sandboxSetupAccountOf }

/** The longest line a failed setup's toast shows of what Codex said. */
const SETUP_LINE_MAX = 300

/** What the toast says after 설정하기: set up, or what Codex (or the way to the Host) said, on one line. `line` is null
 *  when nothing was said, and the toast then says it in the app's words (session.spawn.sandbox.setUpFailed). */
export function sandboxSetupOutcome(answer: PluginsCallAnswer): { ok: true } | { ok: false; line: string | null } {
  const body = answer.ok ? answer.body : null
  if (body?.ok === true) return { ok: true }
  const said = body ? (typeof body.out === 'string' ? body.out : '') : answer.ok ? '' : answer.message
  const line = said.replace(/\s+/g, ' ').trim()
  if (line === '') return { ok: false, line: null }
  return { ok: false, line: line.length > SETUP_LINE_MAX ? `${line.slice(0, SETUP_LINE_MAX - 1)}…` : line }
}

export function spawnErrorMessage(raw: string): Message {
  const enforce = ENFORCE.exec(raw)
  if (enforce) return enforceMessage(enforce)
  if (SANDBOX_ACP.test(raw)) return { key: 'session.spawn.sandbox.acpAgent' }
  if (SANDBOX_AGENT_TERMINAL.test(raw)) return { key: 'session.spawn.sandbox.agentTerminal' }
  // The sandbox's refusals (sandbox design §6, E5), read where a roll's tab line reads them too
  const sandbox = sandboxRefusalMessage(raw)
  if (sandbox) return sandbox
  if (CLI_MISSING.test(raw)) return { key: 'session.new.blocked.cliMissing' }
  const background = IN_BACKGROUND.exec(raw)
  if (background)
    return { key: background[1] === 'busy' ? 'session.spawn.inBackgroundBusy' : 'session.spawn.inBackground' }
  const missing = CWD_MISSING.exec(raw)
  if (missing) return { key: 'session.spawn.cwdMissing', params: { path: missing[1] } }
  const unreachable = CWD_UNREACHABLE.exec(raw)
  if (unreachable) return { key: 'session.spawn.cwdUnreachable', params: { path: unreachable[1] } }
  const refused = CONTINUE_REFUSED.exec(raw)
  if (refused) {
    if (refused[1] === 'NO_CONVERSATION') return { key: 'session.resume.nothingToCarry' }
    if (refused[1] === 'NOT_FOUND') return { key: 'session.resume.entryGone' }
    if (refused[1] === 'PROVIDER_UNKNOWN') return { key: 'session.resume.providerUnknown' }
    return { key: 'session.resume.pointerMangled', params: { agent: 'Codex' } }
  }
  return worktreeErrorMessage(raw)
}

/** What the Host's refusal of a registered agent's start, for want of its confirmation (`AGENT_UNTRUSTED`), a secret value
 *  it needs (`AGENT_SECRET_MISSING`, with `details.missing` joined by `, `) or the confirmations being unreadable
 *  (`AGENT_TRUST_UNAVAILABLE`, a 424 that is not the agent failing), says: the `agents.refusal.*` texts, for chats and
 *  terminals alike. `agent` names the agent where the answer does not. Null for any other answer. */
export function agentGateRefusalMessage(r: { status: number; body: unknown }, agent: string): Message | null {
  const b = (r.body ?? {}) as { code?: unknown; agent?: unknown; details?: { missing?: unknown } }
  const name = typeof b.agent === 'string' && b.agent !== '' ? b.agent : agent
  switch (b.code) {
    case 'AGENT_UNTRUSTED':
      return { key: 'agents.refusal.untrusted', params: { agent: name } }
    case 'AGENT_SECRET_MISSING': {
      const missing = Array.isArray(b.details?.missing) ? (b.details.missing as unknown[]).filter((n): n is string => typeof n === 'string') : []
      return { key: 'agents.refusal.secretMissing', params: { agent: name, names: missing.join(', ') } }
    }
    case 'AGENT_TRUST_UNAVAILABLE':
      return { key: 'agents.refusal.unavailable', params: { agent: name } }
    default:
      return null
  }
}

const REASON_MAX = 300
/** An agent's words for a line of the app's: on one line, without the written-out line break a quoted answer may end in,
 *  and cut. */
const oneLine = (text: string): string => {
  const line = text.replace(/(?:\\n)+("?)\s*$/, '$1').replace(/\s+/g, ' ').trim()
  return line.length > REASON_MAX ? `${line.slice(0, REASON_MAX)}…` : line
}

/** What the Host's refusal of an ACP agent session's start says (S5 Task 11): `sessions-create --agent`, and a resume
 *  that starts the agent again (command.ts acpStartRefusal). Enforce, a sandboxed caller and a missing folder are their
 *  codes' words; a start that failed (424) is its code and the agent's name, a sign-in in words of its own. The body's
 *  `error` is the CLI's English sentence and is not shown, except for UNKNOWN: an error the app has no code for, most
 *  often the agent's own answer (errors.ts), whose words are all there is to say why. Null for any other answer: the caller words it. */
export function acpStartRefusalMessage(r: { status: number; body: unknown }): Message | null {
  const b = (r.body ?? {}) as { code?: unknown; agent?: unknown; agentId?: unknown; error?: unknown }
  const code = typeof b.code === 'string' ? b.code : null
  if (code === null) return null
  // A plugin's agent its plugin cannot run now, a chat's start or a terminal's (provider plugin SDK §7): why, in the words of
  // its row in Settings › 에이전트 목록, or that it cannot start now where this window sees no reason (an account its plugin
  // no longer gives accounts)
  if (code === 'PLUGIN_AGENT_UNAVAILABLE') {
    const why = typeof b.agentId === 'string' ? declaredRefusal(b.agentId) : null
    return why ?? { key: 'session.spawn.pluginAgentUnavailable', params: { agent: typeof b.agent === 'string' ? b.agent : '' } }
  }
  if (r.status === 424) {
    const agent = typeof b.agent === 'string' ? b.agent : ''
    const reason = code === 'UNKNOWN' && typeof b.error === 'string' ? oneLine(b.error) : ''
    if (reason !== '') return { key: 'session.spawn.agentFailedWhy', params: { agent, reason } }
    // A Hermes profile that never asks, in a chat that asks (host/acpSessions.ts)
    if (code === 'HERMES_ASKS_NEVER') return { key: 'session.spawn.hermesAsksNever', params: { agent } }
    if (code !== 'AUTH_REQUIRED') return { key: 'session.spawn.agentFailed', params: { agent, code } }
    // DeepSeek's account signs in with dsh web, Hermes's with hermes model, in the tab its row in Settings › 계정 opens
    // (agentAccounts.signInTerminal)
    const tab = terminalSignInOf(b.agentId)
    if (tab !== null) return { key: tab === 'hermes' ? 'session.spawn.signInHermes' : 'session.spawn.signInDeepSeek', params: { agent } }
    // A plugin's agent, by its name, signs in as its plugin declares: in its account's sign-in tab, in a session of the
    // account's own, or with no accounts declared on the PC's own sign-in (provider plugin SDK D2)
    const declared = typeof b.agentId === 'string' ? declaredAgentOf(b.agentId) : undefined
    if (declared !== undefined) {
      const command = declaredSignInCommandOf(declared.key)
      if (command !== null) return { key: 'session.spawn.signInPlugin', params: { agent: declared.name, command } }
      return { key: declared.account !== undefined ? 'session.spawn.signInSession' : 'session.spawn.signIn', params: { agent: declared.name } }
    }
    return { key: signsInInSession(b.agentId) ? 'session.spawn.signInSession' : 'session.spawn.signIn', params: { agent } }
  }
  // These three carry the code's own text (`ENFORCE_UNAVAILABLE: acp-agent`, `CWD_MISSING: <path> …`), not a sentence
  if ((code === 'ENFORCE_UNAVAILABLE' || code === 'SANDBOX_UNAVAILABLE' || code === 'CWD_MISSING') && typeof b.error === 'string')
    return spawnErrorMessage(b.error)
  return null
}

/** What the Host's refusal of an agent terminal session's start, resume or stop says from a code of its own (S5b, host/
 *  agentTerminals.ts): a registration that opens no terminal (`UNSUPPORTED_AGENT`, a start's 400 and a resume's 409), a
 *  session whose agent reported no conversation to resume (`NO_CONVERSATION`), one starting or running (`BUSY`). `agent`
 *  names the session's agent where the answer does not. Null for any other answer: the caller words it (Enforce, the
 *  sandbox, the folder and a failed start through acpStartRefusalMessage). */
export function agentTerminalCodeMessage(r: { status: number; body: unknown }, agent: string): Message | null {
  const b = (r.body ?? {}) as { code?: unknown; agent?: unknown }
  const name = typeof b.agent === 'string' && b.agent !== '' ? b.agent : agent
  const gate = agentGateRefusalMessage(r, agent)
  if (gate !== null) return gate
  switch (b.code) {
    case 'UNSUPPORTED_AGENT':
      return { key: 'agentTerminal.unsupportedAgent', params: { agent: name } }
    case 'NO_CONVERSATION':
      return { key: 'agentTerminal.noConversation', params: { agent: name } }
    case 'BUSY':
      return { key: 'agentTerminal.busy' }
    // History's 이어서 열기 (release step 6): a conversation the registered agent cannot open
    case 'CONVERSATION_STORE_MISMATCH': {
      const d = ((r.body ?? {}) as { details?: { store?: unknown; agentMajor?: unknown } }).details
      const store = d?.store === 'opencode-v1' ? '1.x' : '2.x'
      // No major to name (an older answer): the sentence without it
      return d?.agentMajor === undefined || d.agentMajor === null || d.agentMajor === ''
        ? { key: 'history.agent.storeMismatchNoMajor', params: { store } }
        : { key: 'history.agent.storeMismatch', params: { store, major: String(d.agentMajor) } }
    }
    case 'CONVERSATION_VERSION_UNKNOWN':
      return { key: 'history.agent.versionUnknown' }
    case 'CONVERSATION_AGENT_MISMATCH':
      return { key: 'history.agent.otherAgent', params: { agent: name } }
    // A conversation a running session continues already: 이어서 열기's start and a resume alike
    case 'CONVERSATION_OPEN':
      return { key: 'agentTerminal.conversationOpen' }
    // DeepSeek's terminal program is not beside its dsh, or would not ask on Windows (agentTerminals/launch.ts)
    case 'DSH_TUI_MISSING':
      return { key: 'agentTerminal.dshTuiMissing' }
    case 'DSH_TUI_ASKS_NEVER':
      return { key: 'agentTerminal.dshTuiAsksNever' }
    default:
      return null
  }
}
