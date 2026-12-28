import { describe, it, expect, vi } from 'vitest'
import type { Account, HistoryEntry } from '../../../core/types'
import type { Message } from '../../../core/i18n'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import {
  agentChoices, agentPickAfterLoad, assistantLabel, continueArgs, continueBriefRefusal, continueChatArgs, continueChatConversation, continueConversation, continueDialogState, continueInAgent,
  continueMemoChatArgs, continueMemoTerminalArgs, continueOtherCanOpen, continuePickGroups, continueTargetChat, continueTargetLabel, continueTargets, refusalIsFinal, resumeScheduleHintKey,
  type ContinueTarget
} from './agentHistory'
import { sessionPickGroups } from './sessionPick'

const base: HistoryEntry = {
  id: 'agent:antigravity:abc',
  accountId: 'agent:antigravity',
  sessionId: '11111111-2222-3333-4444-555555555555',
  projectPath: 'D:/work/app',
  title: 't',
  updatedAt: '2026-12-12T01:00:00.000Z',
  filePath: '',
  awaitingReply: false,
  rootUuid: null,
  agent: { kind: 'antigravity', store: 'agy', steps: 14 }
}
const opencode: HistoryEntry = { ...base, accountId: 'agent:opencode', agent: { kind: 'opencode', store: 'opencode-v2' } }
const copilot: HistoryEntry = { ...base, accountId: 'agent:copilot', agent: { kind: 'copilot', store: 'copilot' } }
const claudeRow: HistoryEntry = { ...base, accountId: 'a1', agent: undefined }

describe('assistantLabel', () => {
  it('names the agent of an agent row, Codex for a Codex account and Claude otherwise', () => {
    expect(assistantLabel(base, undefined)).toBe('Antigravity')
    expect(assistantLabel(opencode, undefined)).toBe('OpenCode')
    expect(assistantLabel(copilot, undefined)).toBe('Copilot')
    expect(assistantLabel(claudeRow, 'codex')).toBe('Codex')
    expect(assistantLabel(claudeRow, 'claude')).toBe('Claude')
    expect(assistantLabel(claudeRow, undefined)).toBe('Claude')
  })
})

describe('agentChoices', () => {
  const regs = [
    { id: 'a', name: 'Agy', preset: 'antigravity' },
    { id: 'b', name: 'OC', preset: 'opencode' },
    { id: 'c', name: 'Mine' },
    { id: 'd', name: 'Agy 2', preset: 'antigravity' }
  ]
  it('keeps only the registrations of the entry’s agent', () => {
    expect(agentChoices(base, regs).map((r) => r.id)).toEqual(['a', 'd'])
    expect(agentChoices(opencode, regs).map((r) => r.id)).toEqual(['b'])
  })
  it('keeps none for a row that is not an agent’s', () => {
    expect(agentChoices(claudeRow, regs)).toEqual([])
  })
  // An Antigravity conversation is in the folder of the account that had it, and no other account's agy sees it
  it('keeps only the account that holds an Antigravity conversation', () => {
    const accounts = [regs[0], { id: 'w', name: '회사', preset: 'antigravity', home: '/h/work' }]
    expect(agentChoices(base, accounts).map((r) => r.id)).toEqual(['a'])
    const own: HistoryEntry = { ...base, agent: { ...base.agent!, home: '/h/work' } }
    expect(agentChoices(own, accounts).map((r) => r.id)).toEqual(['w'])
    expect(agentChoices({ ...base, agent: { ...base.agent!, home: '/h/gone' } }, accounts)).toEqual([])
  })
  it('keeps only the account that holds a Copilot conversation', () => {
    const accounts = [{ id: 'p', name: '개인', preset: 'copilot' }, { id: 'q', name: '회사', preset: 'copilot', home: '/h/cp' }]
    expect(agentChoices(copilot, accounts).map((r) => r.id)).toEqual(['p'])
    expect(agentChoices({ ...copilot, agent: { ...copilot.agent!, home: '/h/cp' } }, accounts).map((r) => r.id)).toEqual(['q'])
  })
  // Round 3, R10: 터미널 and 대화 list the registrations New Session's 터미널 and 대화 kinds list for the agent, one list
  it('is what New Session lists for the agent under 터미널 and under 대화 alike', () => {
    const full: ExternalReviewer[] = [
      { id: 'a', name: 'Agy', command: 'agy', args: ['acp'], preset: 'antigravity' },
      { id: 'b', name: 'OC', command: 'opencode', args: ['acp'], preset: 'opencode' },
      { id: 'c', name: 'Mine', command: 'mine', args: [] },
      { id: 'd', name: 'Agy 2', command: 'agy', args: ['acp'], preset: 'antigravity' },
      { id: 'e', name: 'Agy hidden', command: 'agy', args: ['acp'], preset: 'antigravity', hidden: true },
      { id: 'f', name: 'CP', command: 'copilot', args: ['--acp'], preset: 'copilot' }
    ]
    const shown = full.filter((r) => r.hidden !== true).map((r) => ({ id: r.id, name: r.name, preset: r.preset }))
    for (const entry of [base, opencode, copilot]) {
      for (const sessionKind of ['terminal', 'chat'] as const) {
        const groups = sessionPickGroups({ sessionKind, accounts: [], regs: full, commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: true })
        const listed = groups.find((g) => g.kind === entry.agent!.kind)!.items.map((i) => ({ id: i.pick.id, name: i.name }))
        expect(agentChoices(entry, shown).map(({ id, name }) => ({ id, name })), `${entry.agent!.kind} ${sessionKind}`).toEqual(listed)
      }
    }
  })
})

describe('continueArgs', () => {
  it('carries the limit-resume choice only when set', () => {
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false })).not.toHaveProperty('limitResume')
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false, limitResume: { prompt: 'go on' } })).toMatchObject({ limitResume: { prompt: 'go on' } })
  })

  it('starts a terminal in the conversation’s folder on its id and store', () => {
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false })).toEqual({
      agent: 'a',
      kind: 'terminal',
      cwd: 'D:/work/app',
      conversation: '11111111-2222-3333-4444-555555555555',
      conversationStore: 'agy',
      bypassPermissions: false
    })
    expect(continueArgs(opencode, { agentId: 'b', bypassPermissions: true })).toMatchObject({ conversationStore: 'opencode-v2', bypassPermissions: true })
  })
  // The resume window's Slack box goes to the start as New Session's agent terminal start sends it: only when ticked
  it('asks for Slack only when the box is ticked', () => {
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false, slack: true })).toMatchObject({ slack: true })
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false, slack: false })).not.toHaveProperty('slack')
    expect(continueArgs(base, { agentId: 'a', bypassPermissions: false })).not.toHaveProperty('slack')
  })
})

// Round 3, R10: 대화 of 세션 이어하기 opens the conversation in a new chat session, as New Session's agent chat start
describe('continueChatArgs', () => {
  it('starts a chat in the conversation’s folder on its id and store, under the conversation’s title', () => {
    expect(continueChatArgs(base, { agentId: 'a', bypassPermissions: false })).toEqual({
      agent: 'a',
      cwd: 'D:/work/app',
      title: 't',
      conversation: '11111111-2222-3333-4444-555555555555',
      conversationStore: 'agy',
      bypassPermissions: false
    })
    expect(continueChatArgs(opencode, { agentId: 'b', bypassPermissions: true })).toMatchObject({ conversationStore: 'opencode-v2', bypassPermissions: true })
    expect(continueChatArgs(base, { agentId: 'a', bypassPermissions: false })).not.toHaveProperty('kind')
  })
  it('asks for Slack only when the box is ticked', () => {
    expect(continueChatArgs(base, { agentId: 'a', bypassPermissions: false, slack: true })).toMatchObject({ slack: true })
    expect(continueChatArgs(base, { agentId: 'a', bypassPermissions: false })).not.toHaveProperty('slack')
  })
})

// Model profiles, Task 7: opening a conversation again whose model profile changed asks the person, and resends once
describe('History open of a conversation whose model profile changed', () => {
  const details = { change: { kind: 'gone', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' } }, terminalKeepsLast: true }
  const changedThenRow = (row: unknown) =>
    vi.fn(async (_cmd: string, args: Record<string, unknown>) => (args.acceptModelChange === true ? { status: 200, body: row } : { status: 409, body: { error: 'x', code: 'MODEL_PROFILE_CHANGED', details } }))

  it('a terminal: asks, resends once with acceptModelChange on yes, and is canceled on no', async () => {
    const row = { id: 'agt_0123456789ab', kind: 'terminal', title: null, cwd: 'D:/work/app', alive: true, state: 'unknown', agent: { id: 'opencode', instanceId: 'b', name: 'OpenCode', adapter: 'pty' } }
    const f = { agentId: 'b', agentName: 'OpenCode', bypassPermissions: false }
    const call = changedThenRow(row)
    const confirm = vi.fn(async () => true)
    const r = await continueConversation(call, opencode, f, confirm)
    expect('tab' in r && r.tab.sessionId).toBe('agt_0123456789ab')
    expect(confirm.mock.calls).toEqual([[details]])
    expect(call.mock.calls).toEqual([
      ['sessions-create', continueArgs(opencode, f)],
      ['sessions-create', { ...continueArgs(opencode, f), acceptModelChange: true }]
    ])
    const again = changedThenRow(row)
    expect(await continueConversation(again, opencode, f, async () => false)).toEqual({ canceled: true })
    expect(again).toHaveBeenCalledTimes(1)
  })

  it('a chat: asks, resends once with acceptModelChange on yes, and is canceled on no', async () => {
    const row = { id: 'acp_0123456789ab', kind: 'chat', title: 't', cwd: 'D:/work/app', alive: true, state: 'running', agent: { id: 'opencode', instanceId: 'b', name: 'OpenCode', adapter: 'acp' }, lifecycle: 'ready' }
    const f = { agentId: 'b', agentName: 'OpenCode', bypassPermissions: false }
    const call = changedThenRow(row)
    const confirm = vi.fn(async () => true)
    const r = await continueChatConversation(call, opencode, f, confirm)
    expect('tab' in r && r.tab.id).toBe('acp_0123456789ab')
    expect(call.mock.calls).toEqual([
      ['sessions-create', continueChatArgs(opencode, f)],
      ['sessions-create', { ...continueChatArgs(opencode, f), acceptModelChange: true }]
    ])
    const again = changedThenRow(row)
    expect(await continueChatConversation(again, opencode, f, async () => false)).toEqual({ canceled: true })
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('continueChatConversation', () => {
  const f = { agentId: 'a', agentName: 'Agy', bypassPermissions: false }
  const answering = (status: number, body: unknown) => vi.fn(async () => ({ status, body }))
  it('sends the start and gives the chat tab, its calls through the conversation’s folder', async () => {
    const row = { id: 'acp_0123456789ab', kind: 'chat', title: 't', cwd: 'D:/work/app', alive: true, state: 'running', agent: { id: 'antigravity', instanceId: 'a', name: 'Agy', adapter: 'acp' }, lifecycle: 'ready' }
    const call = answering(200, row)
    expect(await continueChatConversation(call, base, f)).toEqual({
      tab: { id: 'acp_0123456789ab', route: 'D:/work/app', cwd: 'D:/work/app', title: 't', agentName: 'Agy', agentId: 'antigravity', registration: 'a', alive: true, lifecycle: 'ready' }
    })
    expect(call).toHaveBeenCalledWith('sessions-create', continueChatArgs(base, f))
  })
  it('says the conversation’s refusals as the terminal’s start says them', async () => {
    expect(await continueChatConversation(answering(409, { error: 'x', code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } }), base, f)).toEqual({ refusal: { key: 'agentTerminal.conversationOpen' } })
    expect(await continueChatConversation(answering(409, { error: 'x', code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v1', agentMajor: 2 } }), opencode, f)).toEqual({
      refusal: { key: 'history.agent.storeMismatch', params: { store: '1.x', major: '2' } }
    })
    expect(await continueChatConversation(answering(409, { error: 'x', code: 'CONVERSATION_VERSION_UNKNOWN' }), opencode, f)).toEqual({ refusal: { key: 'history.agent.versionUnknown' } })
    expect(await continueChatConversation(answering(400, { error: 'x', code: 'CONVERSATION_AGENT_MISMATCH' }), base, f)).toEqual({ refusal: { key: 'history.agent.otherAgent', params: { agent: 'Agy' } } })
  })
  it('says an agent that cannot open a past conversation in a chat by its name, and any other failed start as New Session’s', async () => {
    expect(await continueChatConversation(answering(424, { error: 'x', code: 'UNSUPPORTED_CAPABILITY', agent: 'Google Antigravity' }), base, f)).toEqual({
      refusal: { key: 'history.agent.chatCannotOpen', params: { agent: 'Google Antigravity' } }
    })
    // Round 3 fix round, H2: an agent that refused the conversation (its error answer to the open) is said the same way, and
    // holds the confirm for that registration
    const refused = await continueChatConversation(answering(424, { error: 'no such session', code: 'CONVERSATION_REFUSED', agent: 'Google Antigravity' }), base, f)
    expect(refused).toEqual({ refusal: { key: 'history.agent.chatCannotOpen', params: { agent: 'Google Antigravity' } } })
    expect(refusalIsFinal((refused as { refusal: Message }).refusal)).toBe(true)
    expect(await continueChatConversation(answering(424, { error: 'x', code: 'TIMEOUT', agent: 'Google Antigravity' }), base, f)).toEqual({
      refusal: { key: 'session.spawn.agentFailed', params: { agent: 'Google Antigravity', code: 'TIMEOUT' } }
    })
    expect(await continueChatConversation(answering(409, { error: 'ENFORCE_UNAVAILABLE: acp-agent', code: 'ENFORCE_UNAVAILABLE' }), base, f)).toEqual({ refusal: { key: 'session.spawn.enforce.acpAgent' } })
  })
})

describe('continueDialogState', () => {
  const choices = [{ id: 'r1' }]
  const ok = { folderExists: true as boolean | null, choices: choices as { id: string; missing?: boolean }[] | null, chosenId: 'r1', starting: false, refusal: null as { text: string; final: boolean } | null, loadError: null as string | null }
  const refused = { text: 'refused', final: false }
  const msg = (k: string): string => k
  it('continues when the folder exists, a registration is chosen and nothing is starting', () => {
    expect(continueDialogState(ok, msg)).toEqual({ notice: null, accountNotice: null, canOpen: true })
  })
  it('says a missing folder and cannot continue', () => {
    expect(continueDialogState({ ...ok, folderExists: false }, msg)).toEqual({ notice: 'history.agent.folderMissing', accountNotice: null, canOpen: false })
  })
  // The account row says what it lacks in place of its list, as the window says no logged-in account
  it('says no registration in the account row when the list came back empty', () => {
    expect(continueDialogState({ ...ok, choices: [], chosenId: '' }, msg)).toEqual({ notice: null, accountNotice: 'history.agent.none', canOpen: false })
  })
  // A registration list that could not be read is not an empty one: "none registered" would be false
  it('says the registrations could not be read, not that none is registered, and cannot continue', () => {
    expect(continueDialogState({ ...ok, choices: [], chosenId: '', loadError: 'EACCES' }, msg)).toEqual({ notice: null, accountNotice: 'history.agent.loadFailed', canOpen: false })
    expect(continueDialogState({ ...ok, choices: null, chosenId: '', loadError: 'EACCES' }, msg)).toEqual({ notice: null, accountNotice: 'history.agent.loadFailed', canOpen: false })
  })
  it('says a refusal before a missing folder, and the account row keeps its own', () => {
    expect(continueDialogState({ ...ok, folderExists: false, refusal: refused }, msg).notice).toBe('refused')
    expect(continueDialogState({ ...ok, choices: [], chosenId: '', refusal: refused }, msg)).toEqual({ notice: 'refused', accountNotice: 'history.agent.none', canOpen: false })
  })
  it('waits while the folder or the registrations are not known yet, with no notice', () => {
    expect(continueDialogState({ ...ok, folderExists: null }, msg)).toEqual({ notice: null, accountNotice: null, canOpen: false })
    expect(continueDialogState({ ...ok, choices: null, chosenId: '' }, msg)).toEqual({ notice: null, accountNotice: null, canOpen: false })
  })
  it('cannot continue with no chosen registration or while starting', () => {
    expect(continueDialogState({ ...ok, chosenId: 'gone' }, msg).canOpen).toBe(false)
    expect(continueDialogState({ ...ok, starting: true }, msg)).toEqual({ notice: null, accountNotice: null, canOpen: false })
  })
  // Review I1: a refusal that a retry cannot change (the store or major, the version, another agent's conversation) holds the
  // confirm button until another registration is picked; one that can change (a running session holds the conversation)
  // leaves it to be pressed again
  it('holds the confirm button after a refusal a retry cannot change, and not after one that can', () => {
    expect(continueDialogState({ ...ok, refusal: { text: 'mismatch', final: true } }, msg)).toEqual({ notice: 'mismatch', accountNotice: null, canOpen: false })
    expect(continueDialogState({ ...ok, refusal: { text: 'open', final: false } }, msg)).toEqual({ notice: 'open', accountNotice: null, canOpen: true })
  })
  // Review M1: a registration whose program is not there is never the one continued on, as New Session never starts it
  it('cannot continue on a registration whose program is not there', () => {
    expect(continueDialogState({ ...ok, choices: [{ id: 'r1', missing: true }] }, msg).canOpen).toBe(false)
    expect(continueDialogState({ ...ok, choices: [{ id: 'r1', missing: false }] }, msg).canOpen).toBe(true)
  })
})

describe('refusalIsFinal', () => {
  it('is true for what the chosen registration cannot do whatever the retry: its store or major, its version, another agent, no terminal, Enforce', () => {
    for (const key of ['history.agent.storeMismatch', 'history.agent.storeMismatchNoMajor', 'history.agent.versionUnknown', 'history.agent.otherAgent', 'agentTerminal.unsupportedAgent', 'session.spawn.enforce.agentTerminal', 'session.spawn.sandbox.agentTerminal', 'acp.session.notFound'] as const)
      expect(refusalIsFinal({ key }), key).toBe(true)
    expect(refusalIsFinal({ key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'UNSUPPORTED_VERSION' } })).toBe(true)
    // Round 3, R10: 대화's own, an agent that opens no past conversation in a chat, and Enforce and a sandbox for a chat
    for (const key of ['history.agent.chatCannotOpen', 'session.spawn.enforce.acpAgent', 'session.spawn.sandbox.acpAgent'] as const) expect(refusalIsFinal({ key }), key).toBe(true)
  })
  it('is false for what can change: a session holding the conversation, a busy or lost Host, a folder, a start that failed', () => {
    for (const key of ['agentTerminal.conversationOpen', 'agentTerminal.busy', 'acp.session.hostDown', 'acp.session.hostLost', 'session.spawn.cwdMissing', 'session.spawn.signIn'] as const)
      expect(refusalIsFinal({ key }), key).toBe(false)
    expect(refusalIsFinal({ key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'TIMEOUT' } })).toBe(false)
    expect(refusalIsFinal({ key: 'acp.session.failed', params: { status: 500 } })).toBe(false)
  })
})

describe('agentPickAfterLoad', () => {
  const regs = [{ id: 'gone', missing: true }, { id: 'r1', missing: false }, { id: 'r2' }]
  it('keeps the pick while it is listed and its program is there, else the first whose program is there', () => {
    expect(agentPickAfterLoad('r2', regs)).toBe('r2')
    expect(agentPickAfterLoad('', regs)).toBe('r1')
    expect(agentPickAfterLoad('gone', regs)).toBe('r1')
    expect(agentPickAfterLoad('other', regs)).toBe('r1')
  })
  it('picks none when no registration’s program is there', () => {
    expect(agentPickAfterLoad('', [{ id: 'gone', missing: true }])).toBe('')
    expect(agentPickAfterLoad('', [])).toBe('')
  })
})

describe('resumeScheduleHintKey', () => {
  // Review M3: an agent's schedule waits while it works, which New Session's agent hint says and the Claude hint does not
  it('is New Session’s agent hint for an agent conversation and the window’s own for a Claude/Codex one', () => {
    expect(resumeScheduleHintKey(base, 'terminal')).toBe('session.new.schedHintAgent')
    expect(resumeScheduleHintKey(opencode, 'terminal')).toBe('session.new.schedHintAgent')
    expect(resumeScheduleHintKey(claudeRow, 'terminal')).toBeUndefined()
  })
  // Round 3, R10: 대화's is New Session's agent chat hint (a prompt sent as a new turn)
  it('is New Session’s agent chat hint for an agent conversation’s 대화, and the window’s own for a Claude/Codex one', () => {
    expect(resumeScheduleHintKey(base, 'chat')).toBe('session.new.schedHintAgentChat')
    expect(resumeScheduleHintKey(claudeRow, 'chat')).toBeUndefined()
  })
})

// Release step 7, Task 6: 세션 이어하기 offers the other agents (the person's option 1, ledger P2: Claude↔Codex included)
describe('continueTargets', () => {
  const acct = (id: string, provider?: 'claude' | 'codex'): Account => ({ id, label: id.toUpperCase(), configDir: `C:/${id}`, color: '#fff', createdAt: '2026-01-01T00:00:00Z', ...(provider ? { provider } : {}) })
  const a1 = acct('a1')
  const a2 = acct('a2', 'claude')
  const b1 = acct('b1', 'codex')
  const b2 = acct('b2', 'codex')
  const regs = [
    { id: 'r1', name: 'Agy', preset: 'antigravity', missing: false },
    { id: 'r2', name: 'Agy gone', preset: 'antigravity', missing: true },
    { id: 'o1', name: 'OC', preset: 'opencode', missing: false },
    { id: 'c1', name: 'Mine', missing: false },
    { id: 'r3', name: 'Agy hidden', preset: 'antigravity', missing: false, hidden: true }
  ]
  const claudeEntry: HistoryEntry = { ...claudeRow, id: 'a2:s1', accountId: 'a2' }
  const codexEntry: HistoryEntry = { ...claudeRow, id: 'b1:s1', accountId: 'b1' }
  const ids = (ts: ContinueTarget[]): string[] => ts.map((x) => `${x.kind}:${x.pick.kind}:${x.pick.id}`)

  it('keeps today’s candidates as the same kind: a Claude row’s logged-in Claude accounts, its owner first', () => {
    expect(ids(continueTargets(claudeEntry, [a1, a2], [], a2).same)).toEqual(['claude:account:a2', 'claude:account:a1'])
    expect(ids(continueTargets(codexEntry, [a1, b2, b1], [], b1).same)).toEqual(['codex:account:b1', 'codex:account:b2'])
    // An agent's row: the registrations of its agent, one whose program is not there included (and marked), as today
    const agy = continueTargets(base, [], regs).same
    expect(ids(agy)).toEqual(['antigravity:agent:r1', 'antigravity:agent:r2'])
    expect(agy.map((x) => [x.name, x.missing])).toEqual([['Agy', false], ['Agy gone', true]])
  })

  it('offers nothing of another kind while only the entry’s own kind is there', () => {
    expect(continueTargets(claudeEntry, [a1, a2], [], a2).other).toEqual([])
    expect(continueTargets(base, [], [regs[0], regs[1]]).other).toEqual([])
    // A custom registration, a hidden one and one whose program is not there are never another kind's row
    expect(continueTargets(claudeEntry, [a1], [regs[1], regs[3], regs[4]], a1).other).toEqual([])
  })

  it('offers the other kinds’ logged-in accounts and found registrations in New Session’s order', () => {
    expect(ids(continueTargets(claudeEntry, [b1, a1, a2, b2], regs, a2).other)).toEqual(['codex:account:b1', 'codex:account:b2', 'antigravity:agent:r1', 'opencode:agent:o1'])
    expect(ids(continueTargets(codexEntry, [b1, a1, a2], regs, b1).other)).toEqual(['claude:account:a1', 'claude:account:a2', 'antigravity:agent:r1', 'opencode:agent:o1'])
    expect(ids(continueTargets(base, [b1, a1], regs).other)).toEqual(['claude:account:a1', 'codex:account:b1', 'opencode:agent:o1'])
    expect(ids(continueTargets(opencode, [a1], regs).other)).toEqual(['claude:account:a1', 'antigravity:agent:r1'])
    expect(continueTargets(claudeEntry, [b1], [], a2).other[0]).toEqual({ pick: { kind: 'account', id: 'b1' }, kind: 'codex', name: 'B1', missing: false })
  })

  it('puts Copilot after Antigravity, and the other Copilot accounts of a Copilot row first', () => {
    const more = [...regs, { id: 'p', name: 'CP', preset: 'copilot', missing: false }, { id: 'q', name: 'CP 2', preset: 'copilot', home: '/h/cp', missing: false }]
    expect(ids(continueTargets(claudeEntry, [], more, a2).other)).toEqual(['antigravity:agent:r1', 'copilot:agent:p', 'copilot:agent:q', 'opencode:agent:o1'])
    const t = continueTargets(copilot, [a1], more)
    expect([ids(t.same), ids(t.other)]).toEqual([['copilot:agent:p'], ['copilot:agent:q', 'claude:account:a1', 'antigravity:agent:r1', 'opencode:agent:o1']])
  })

  it('offers the other Antigravity accounts of an Antigravity row before the other kinds, as a new session with the memo', () => {
    const more = [...regs, { id: 'w', name: '회사', preset: 'antigravity', home: '/h/work', missing: false }]
    expect(ids(continueTargets(base, [a1], more).same)).toEqual(['antigravity:agent:r1', 'antigravity:agent:r2'])
    expect(ids(continueTargets(base, [a1], more).other)).toEqual(['antigravity:agent:w', 'claude:account:a1', 'opencode:agent:o1'])
    const t = continueTargets({ ...base, agent: { ...base.agent!, home: '/h/gone' } }, [], more)
    expect([ids(t.same), ids(t.other)]).toEqual([[], ['antigravity:agent:r1', 'antigravity:agent:w', 'opencode:agent:o1']])
  })

  // resumeAccountOptions' rule: an owner no detection knows is taken as Claude; a ghost owner by its own provider
  it('takes a Claude or Codex row’s kind from its owner, Claude when the owner is not known', () => {
    expect(ids(continueTargets({ ...claudeRow, accountId: 'gone' }, [a1, b1], []).same)).toEqual(['claude:account:a1'])
    expect(ids(continueTargets({ ...claudeRow, accountId: 'gone' }, [a1, b1], []).other)).toEqual(['codex:account:b1'])
    const ghost = acct('ghost:x', 'codex')
    expect(ids(continueTargets({ ...claudeRow, accountId: 'ghost:x' }, [a1, b1], [], ghost).same)).toEqual(['codex:account:b1'])
  })
})

describe('continuePickGroups', () => {
  const t = (kind: ContinueTarget['kind'], pick: ContinueTarget['pick'], name: string, missing = false): ContinueTarget => ({ pick, kind, name, missing })
  const same = [t('claude', { kind: 'account', id: 'a1' }, 'Work'), t('claude', { kind: 'account', id: 'a2' }, 'Home')]
  const other = [t('opencode', { kind: 'agent', id: 'o1' }, 'OC'), t('codex', { kind: 'account', id: 'b1' }, 'Cx'), t('antigravity', { kind: 'agent', id: 'r1' }, 'Agy')]

  // New Session's group form (sessionPickOptions): the entry's own kind first, then the other kinds in its order
  it('puts the entry’s own kind first, then the other kinds in New Session’s order', () => {
    const groups = continuePickGroups({ same, other })
    expect(groups.map((g) => [g.kind, g.items.map((i) => i.pick.id)])).toEqual([['claude', ['a1', 'a2']], ['codex', ['b1']], ['antigravity', ['r1']], ['opencode', ['o1']]])
    expect(groups[1].items[0]).toEqual({ pick: { kind: 'account', id: 'b1' }, kind: 'codex', name: 'Cx', disabled: false, missing: false, usage: null })
  })

  it('names a row as asked (the original account’s suffix), and a registration whose program is not there cannot be picked', () => {
    const groups = continuePickGroups({ same: [t('antigravity', { kind: 'agent', id: 'r2' }, 'Gone', true)], other: [same[0]] }, (x) => (x.pick.id === 'a1' ? `${x.name} (원 계정)` : x.name))
    expect(groups.map((g) => g.kind)).toEqual(['antigravity', 'claude'])
    expect(groups[0].items[0]).toMatchObject({ disabled: true, missing: true })
    expect(groups[1].items[0].name).toBe('Work (원 계정)')
  })

  it('keeps the other accounts of the entry’s own kind in its group', () => {
    const own = t('antigravity', { kind: 'agent', id: 'r1' }, 'Mine')
    const work = t('antigravity', { kind: 'agent', id: 'w' }, 'Work')
    expect(continuePickGroups({ same: [own], other: [work, same[0]] }).map((g) => [g.kind, g.items.map((i) => i.pick.id)])).toEqual([['antigravity', ['r1', 'w']], ['claude', ['a1']]])
  })

  it('has no group for an own kind with nothing to offer', () => {
    expect(continuePickGroups({ same: [], other: [other[1]] }).map((g) => g.kind)).toEqual(['codex'])
  })
})

describe('continueTargetLabel and continueTargetChat', () => {
  it('names each kind as the hint says it', () => {
    expect((['claude', 'codex', 'antigravity', 'copilot', 'opencode'] as const).map(continueTargetLabel)).toEqual(['Claude', 'Codex', 'Antigravity', 'Copilot', 'OpenCode'])
  })
  // 대화 only where the target can start one: an account while the Host runs chat, an agent while it holds agent sessions
  it('offers 대화 for an account while the Host runs chat, for an agent while the Host holds agent sessions', () => {
    const account: ContinueTarget = { pick: { kind: 'account', id: 'b1' }, kind: 'codex', name: 'Cx', missing: false }
    const agent: ContinueTarget = { pick: { kind: 'agent', id: 'r1' }, kind: 'antigravity', name: 'Agy', missing: false }
    expect(continueTargetChat(account, { chatEnabled: true, agentSessions: false })).toBe(true)
    expect(continueTargetChat(account, { chatEnabled: false, agentSessions: true })).toBe(false)
    expect(continueTargetChat(agent, { chatEnabled: false, agentSessions: true })).toBe(true)
    expect(continueTargetChat(agent, { chatEnabled: true, agentSessions: false })).toBe(false)
  })
})

describe('continueMemoTerminalArgs and continueMemoChatArgs', () => {
  // Ruling 8: a terminal agent gets the memo's one-line pointer as its first prompt, a chat the memo's text; both are new
  // conversations in the folder, on no past conversation
  it('starts a new terminal whose first prompt is the memo’s pointer', () => {
    expect(continueMemoTerminalArgs({ agentId: 'r1', cwd: 'D:/work/app', pointer: 'Read D:/memo.md', bypassPermissions: false })).toEqual({
      agent: 'r1', kind: 'terminal', cwd: 'D:/work/app', bypassPermissions: false, firstPrompt: 'Read D:/memo.md'
    })
    expect(continueMemoTerminalArgs({ agentId: 'r1', cwd: 'D:/w', pointer: 'p', bypassPermissions: true, slack: true })).toMatchObject({ slack: true, bypassPermissions: true })
  })
  it('starts a new chat whose first prompt is the memo’s text', () => {
    expect(continueMemoChatArgs({ agentId: 'o1', cwd: 'D:/work/app', text: 'SMART RESUME\n…', bypassPermissions: false })).toEqual({
      agent: 'o1', cwd: 'D:/work/app', prompt: 'SMART RESUME\n…', bypassPermissions: false
    })
    const args = continueMemoChatArgs({ agentId: 'o1', cwd: 'D:/w', text: 't', bypassPermissions: false, slack: true })
    expect(args).toMatchObject({ slack: true })
    for (const gone of ['conversation', 'conversationStore', 'firstPrompt', 'kind']) expect(args).not.toHaveProperty(gone)
  })
})

describe('continueInAgent', () => {
  const claudeEntry: HistoryEntry = { ...claudeRow, id: 'a1:s1' }
  const f = { agentId: 'r1', agentName: 'Agy', cwd: 'D:/work/app', bypassPermissions: false }
  const agt = { id: 'agt_0123456789ab', kind: 'terminal', title: null, cwd: 'D:/work/app', alive: true, state: 'unknown', agent: { id: 'google-antigravity', instanceId: 'r1', name: 'Agy', adapter: 'pty' } }
  const acp = { id: 'acp_0123456789ab', kind: 'chat', title: null, cwd: 'D:/work/app', alive: true, state: 'running', agent: { id: 'opencode', instanceId: 'o1', name: 'OC', adapter: 'acp' }, lifecycle: 'ready' }

  it('asks for the memo of the entry in the folder, then starts the terminal with its pointer', async () => {
    const brief = vi.fn(async () => ({ pointer: 'PTR', text: 'MEMO' }))
    const call = vi.fn(async () => ({ status: 200, body: agt }))
    const r = await continueInAgent({ brief, call }, claudeEntry, 'terminal', f)
    expect(brief).toHaveBeenCalledWith('a1:s1', 'D:/work/app')
    expect(call).toHaveBeenCalledWith('sessions-create', continueMemoTerminalArgs({ ...f, pointer: 'PTR' }))
    expect(r).toMatchObject({ terminal: { sessionId: 'agt_0123456789ab', route: 'D:/work/app', preset: 'antigravity' } })
  })

  it('starts the chat with the memo’s text', async () => {
    const call = vi.fn(async () => ({ status: 200, body: acp }))
    const r = await continueInAgent({ brief: async () => ({ pointer: 'PTR', text: 'MEMO' }), call }, base, 'chat', { ...f, agentId: 'o1', agentName: 'OC' })
    expect(call).toHaveBeenCalledWith('sessions-create', continueMemoChatArgs({ ...f, agentId: 'o1', text: 'MEMO' }))
    expect(r).toEqual({ chat: { id: 'acp_0123456789ab', route: 'D:/work/app', cwd: 'D:/work/app', title: null, agentName: 'OC', agentId: 'opencode', registration: 'o1', alive: true, lifecycle: 'ready' } })
  })

  // Ruling 7: nothing readable, nothing started
  it('starts nothing when there is no memo, and says why', async () => {
    for (const [error, key] of [['NO_CONVERSATION', 'session.resume.nothingToCarry'], ['NOT_FOUND', 'session.resume.entryGone'], ['PROVIDER_UNKNOWN', 'session.resume.providerUnknown']] as const) {
      const call = vi.fn()
      for (const kind of ['terminal', 'chat'] as const) expect(await continueInAgent({ brief: async () => ({ error }), call }, claudeEntry, kind, f), `${error} ${kind}`).toEqual({ refusal: { key } })
      expect(call).not.toHaveBeenCalled()
    }
  })

  it('says a refused start as New Session’s agent start says it', async () => {
    const refusedTerminal = await continueInAgent({ brief: async () => ({ pointer: 'P', text: 'T' }), call: async () => ({ status: 424, body: { error: 'x', code: 'AUTH_REQUIRED', agent: 'Google Antigravity' } }) }, claudeEntry, 'terminal', f)
    expect(refusedTerminal).toEqual({ refusal: { key: 'session.spawn.signIn', params: { agent: 'Google Antigravity' } } })
    const refusedChat = await continueInAgent({ brief: async () => ({ pointer: 'P', text: 'T' }), call: async () => ({ status: 503, body: { code: 'HOST_NOT_RUNNING' } }) }, claudeEntry, 'chat', f)
    expect(refusedChat).toEqual({ refusal: { key: 'acp.session.hostDown' } })
  })
})

describe('continueBriefRefusal', () => {
  it('says no memo in the window’s words, and holds the confirm: a retry reads the same conversation again', () => {
    expect(continueBriefRefusal('NO_CONVERSATION')).toEqual({ key: 'session.resume.nothingToCarry' })
    expect(continueBriefRefusal('NOT_FOUND')).toEqual({ key: 'session.resume.entryGone' })
    expect(refusalIsFinal(continueBriefRefusal('NO_CONVERSATION'))).toBe(true)
    expect(refusalIsFinal(continueBriefRefusal('NOT_FOUND'))).toBe(true)
    // Task 5 fix round 2: a row whose kind (Claude's or Codex's) is not known is not one the history lost
    expect(continueBriefRefusal('PROVIDER_UNKNOWN')).toEqual({ key: 'session.resume.providerUnknown' })
    expect(refusalIsFinal(continueBriefRefusal('PROVIDER_UNKNOWN'))).toBe(true)
  })
})

describe('continueOtherCanOpen', () => {
  const target: ContinueTarget = { pick: { kind: 'agent', id: 'r1' }, kind: 'antigravity', name: 'Agy', missing: false }
  const ok = { target, folderExists: true as boolean | null, starting: false, refusal: null as { text: string; final: boolean } | null }
  it('continues on another kind’s row while its folder is there and nothing is starting', () => {
    expect(continueOtherCanOpen(ok)).toBe(true)
    expect(continueOtherCanOpen({ ...ok, refusal: { text: 'x', final: false } })).toBe(true)
  })
  it('holds while the folder is gone or not known, a start is in flight, after a final refusal, or on a missing program', () => {
    expect(continueOtherCanOpen({ ...ok, folderExists: false })).toBe(false)
    expect(continueOtherCanOpen({ ...ok, folderExists: null })).toBe(false)
    expect(continueOtherCanOpen({ ...ok, starting: true })).toBe(false)
    expect(continueOtherCanOpen({ ...ok, refusal: { text: 'x', final: true } })).toBe(false)
    expect(continueOtherCanOpen({ ...ok, target: { ...target, missing: true } })).toBe(false)
  })
})

describe('resumeScheduleHintKey for another kind', () => {
  const agent: ContinueTarget = { pick: { kind: 'agent', id: 'r1' }, kind: 'antigravity', name: 'Agy', missing: false }
  const account: ContinueTarget = { pick: { kind: 'account', id: 'a1' }, kind: 'claude', name: 'Work', missing: false }
  // The schedule rows' hint is the target's: New Session's agent one for an agent, the window's own for an account
  it('follows the kind picked, not the entry’s', () => {
    expect(resumeScheduleHintKey(claudeRow, 'terminal', agent)).toBe('session.new.schedHintAgent')
    expect(resumeScheduleHintKey(claudeRow, 'chat', agent)).toBe('session.new.schedHintAgentChat')
    expect(resumeScheduleHintKey(base, 'terminal', account)).toBeUndefined()
    expect(resumeScheduleHintKey(base, 'terminal', null)).toBe('session.new.schedHintAgent')
  })
})
