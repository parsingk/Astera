import { describe, it, expect } from 'vitest'
import type { HistoryEntry } from '../../../core/types'
import { agentChoices, agentPickAfterLoad, assistantLabel, continueArgs, continueDialogState, refusalIsFinal, resumeScheduleHintKey } from './agentHistory'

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
const claudeRow: HistoryEntry = { ...base, accountId: 'a1', agent: undefined }

describe('assistantLabel', () => {
  it('names the agent of an agent row, Codex for a Codex account and Claude otherwise', () => {
    expect(assistantLabel(base, undefined)).toBe('Antigravity')
    expect(assistantLabel(opencode, undefined)).toBe('OpenCode')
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
})

describe('continueArgs', () => {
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
    expect(resumeScheduleHintKey(base)).toBe('session.new.schedHintAgent')
    expect(resumeScheduleHintKey(opencode)).toBe('session.new.schedHintAgent')
    expect(resumeScheduleHintKey(claudeRow)).toBeUndefined()
  })
})
