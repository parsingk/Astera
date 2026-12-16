// Which of the app's orchestration commands go to the Host's ACP sessions (S5 Task 9): main's copy of the command layer
// holds none of them, so the app sends each command that names one, or starts one, to the Host. `chats-*` name their
// session by `session`, never by `id` (a prompt's id there, preflight finding 10).
import { describe, it, expect } from 'vitest'
import { ACP_FOLDERS_ROUTE_MS, ACP_RESUME_ROUTE_MS, ACP_START_ROUTE_MS, needsHostAcpSessions, opensPastConversation, startsAgentSessionIn } from './hostAcpSessions'

const ACP = 'acp_0123456789ab'
const AGT = 'agt_0123456789ab'

const ROUTED: [string, Record<string, unknown>, boolean][] = [
  ['sessions-cancel', { id: ACP }, true],
  ['sessions-option', { id: ACP, config: 'mode', value: 'ask' }, true],
  // S5 Task 10: an agent session's own command, as cancel and option are; the Host answers another id 400
  ['sessions-resume', { id: ACP }, true],
  ['sessions-resume', { id: ACP, checkpoint: true }, true],
  ['sessions-resume', { id: 'sess_1' }, true],
  ['sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' }, true],
  ['sessions-create', { account: 'acc_c', cwd: 'D:/p' }, false],
  ['sessions-list', { acp: true }, true],
  ['sessions-list', {}, false],
  ['sessions-list', { acp: 'yes' }, false],
  ['sessions-send', { id: ACP, text: 'hi' }, true],
  ['sessions-send', { id: 'sess_1', text: 'hi' }, false],
  ['sessions-read', { id: ACP }, true],
  ['sessions-read', { id: 'sess_1' }, false],
  ['sessions-conversation', { id: ACP }, true],
  ['sessions-conversation', { id: 'sess_1' }, false],
  ['sessions-commands', { id: ACP }, true],
  ['sessions-commands', { id: 'sess_1' }, false],
  ['sessions-facts', { id: ACP }, true],
  ['sessions-facts', { id: 'sess_1' }, false],
  ['sessions-stop', { id: ACP }, true],
  ['sessions-stop', { id: 'sess_1' }, false],
  ['sessions-answer', { id: ACP, request: 'perm_1', answer: { kind: 'approval', decision: 'accept' } }, true],
  ['sessions-answer', { id: 'sess_1', request: 'r1' }, false],
  ['chats-pending', { session: ACP }, true],
  ['chats-pending', {}, false],
  // keyed on `session`: a chats answer's `id` is the prompt's
  ['chats-answer', { session: ACP, id: 'perm_1', allow: true }, true],
  ['chats-answer', { id: ACP, allow: true }, false],
  ['chats-answer', { session: 'sess_1', id: 'perm_1', allow: true }, false],
  ['sessions-input', { id: ACP, data: 'x' }, false],
  ['task-create', { runId: 'run_1', spec: 's' }, false],
  // S5b Task 7: an agent terminal session (`agt_`) is the Host's too: its start (`--agent --kind terminal`, above), the
  // list its rows are in (`--acp`, above), and each command that names one by its id and applies to it
  ['sessions-create', { agent: 'ext_0000a9a9', kind: 'terminal', cwd: 'D:/p' }, true],
  ['sessions-send', { id: AGT, text: 'hi' }, true],
  ['sessions-read', { id: AGT }, true],
  // release step 5: the scheduler's and Slack's input path
  ['agent-send', { id: AGT, text: 'hi', by: 'schedule' }, true],
  ['agent-send', { id: ACP, text: 'hi', by: 'slack' }, true],
  ['agent-send', { id: 'sess_1', text: 'hi', by: 'slack' }, false],
  // release step 7: the name a person gives an agent session, kept on its record by the Host
  ['agent-rename', { id: AGT, title: 'x' }, true],
  ['agent-rename', { id: ACP, title: null }, true],
  ['agent-rename', { id: 'sess_1', title: 'x' }, false],
  ['sessions-facts', { id: AGT }, true],
  ['sessions-stop', { id: AGT }, true],
  ['sessions-resume', { id: AGT }, true],
  // Not an agent terminal's: no card is answered and no conversation is read through these
  ['sessions-answer', { id: AGT, request: 'perm_1', answer: { kind: 'approval', decision: 'accept' } }, false],
  ['sessions-conversation', { id: AGT }, false],
  ['sessions-input', { id: AGT, data: 'x' }, false],
  // Ids that only look like one
  ['sessions-send', { id: 'agt_0123456789AB', text: 'hi' }, false],
  ['sessions-read', { id: 'agt_123' }, false],
  ['sessions-stop', { id: 7 }, false]
]

describe('needsHostAcpSessions', () => {
  it.each(ROUTED)('needsHostAcpSessions(%s, %j) is %s', (cmd, args, routed) => {
    expect(needsHostAcpSessions(cmd, args)).toBe(routed)
  })
})

// S5 Task 11 (carried from Task 10): a resume waits as long as it may take, natively an agent's initialize (120 s) and its
// session/load (180 s, host/acpResume.ts ACP_LOAD_OPEN_MS), with --checkpoint a close and a new start (main/ipc.ts routes
// it, pinned in main/hostAcpSessions.wiring.test.ts)
describe('ACP_RESUME_ROUTE_MS', () => {
  it('outlasts an initialize and a session/load, and a start', () => {
    expect(ACP_RESUME_ROUTE_MS).toBeGreaterThan(120_000 + 180_000)
    expect(ACP_RESUME_ROUTE_MS).toBeGreaterThanOrEqual(ACP_START_ROUTE_MS)
  })
})

// Round 3, R10: a start on a past conversation may open it by session/load, whose replay takes as long as a resume's, so
// it waits as long as a resume (main/ipc.ts routes it, pinned in main/hostAcpSessions.wiring.test.ts)
describe('opensPastConversation', () => {
  it('is a sessions-create that names a conversation, and nothing else', () => {
    expect(opensPastConversation('sessions-create', { agent: 'ext_0000a9a9', conversation: 'c', conversationStore: 'agy' })).toBe(true)
    expect(opensPastConversation('sessions-create', { agent: 'ext_0000a9a9', kind: 'terminal', conversation: 'c', conversationStore: 'agy' })).toBe(true)
    expect(opensPastConversation('sessions-create', { agent: 'ext_0000a9a9' })).toBe(false)
    expect(opensPastConversation('sessions-resume', { id: 'acp_0123456789ab', conversation: 'c' })).toBe(false)
  })
})

// A person's start of an agent session in a folder the New Session dialog picked is let through main's folder check, as a
// Claude or Codex start in any folder is (`sessions.spawn`): a folder nothing here knows yet is the case it exists for.
// Only a start in the very folder the call names; anything else still meets the check (main/ipc.ts orchLocalCommand).
describe('startsAgentSessionIn', () => {
  it('is an agent session start whose folder is the call\'s, chat or terminal', () => {
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9', cwd: '/w/new' }, '/w/new')).toBe(true)
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9', kind: 'terminal', cwd: '/w/new' }, '/w/new')).toBe(true)
  })
  it('is not a start in another folder than the call names, or with no folder', () => {
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9', cwd: '/w/other' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9', cwd: '' }, '')).toBe(false)
  })
  it('is not an account session, a start on a past conversation, or any other command', () => {
    expect(startsAgentSessionIn('sessions-create', { account: 'acc_c', cwd: '/w/new' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-create', { agent: '', cwd: '/w/new' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-create', { agent: 'ext_0000a9a9', cwd: '/w/new', conversation: 'c', conversationStore: 'agy' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-list', { acp: true, cwd: '/w/new' }, '/w/new')).toBe(false)
    expect(startsAgentSessionIn('sessions-resume', { id: 'acp_0123456789ab', cwd: '/w/new' }, '/w/new')).toBe(false)
  })
})

// main's folder check asks the Host for its agent sessions' folders only when nothing of its own matched; a Host that does
// not answer soon makes that a refusal, not a wait as long as a command's (core/host/unresponsive.ts, 15 s)
describe('ACP_FOLDERS_ROUTE_MS', () => {
  it('is a few seconds, well under a command\'s deadline', () => {
    expect(ACP_FOLDERS_ROUTE_MS).toBeGreaterThanOrEqual(1_000)
    expect(ACP_FOLDERS_ROUTE_MS).toBeLessThan(15_000)
  })
})
