// S5c Task 7a: New Session has two kinds, Terminal and Chat, and one account list in which Antigravity and OpenCode sit
// beside the Claude and Codex accounts. A picked agent shows the picker, Cancel, Start and its reopen list, as a Claude
// account does, and none of an account's options; the account start hands onSpawn what it did before S5c. The agent forms
// draw with renderToStaticMarkup, and the dialog's wiring is pinned by its text, as the App.*.test.ts files pin theirs.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { t as translate } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: { key: string }) => translate('en', m.key as never, (m as { params?: never }).params) })
}))

const { AgentChatStart, AgentTerminalStart } = await import('./NewSessionDialog')

const dialog = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'NewSessionDialog.tsx'), 'utf8')

const picker = React.createElement('span', { id: 'picker' })
const agent = { id: 'ext_0000000a', name: 'Antigravity' }
const NOT_FOR_AGENTS = ['session.new.rollLabel', 'session.new.schedLabel', 'session.new.schedLabelChat', 'session.new.bypassPermissions', 'session.new.addAccountSlot', 'session.new.slackNotify', 'chat.unattended.heading', 'session.new.useWorktree', 'agentProfiles.pick.permission', 'session.new.terminalAgents.chosen']

describe('New Session › a picked agent', () => {
  it('a picked terminal agent shows the picker and Start, with no title, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentTerminalStart, { picker, agent, cwd: 'D:/work/app', listPath: null, onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, openAgentIds: new Set<string>() }))
    expect(html).toContain('<span id="picker"></span>')
    expect(html).not.toContain('remote.sessions.sessionTitle')
    for (const k of NOT_FOR_AGENTS) expect(html).not.toContain(k)
    expect(html).not.toContain('class="modal-hint"')
  })

  it('a picked chat agent shows the picker and Start, with no title or first message, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentChatStart, { picker, agent, cwd: 'D:/work/app', listPath: null, onOpen: () => {}, onCancel: () => {}, onStarting: () => {} }))
    expect(html).toContain('<span id="picker"></span>')
    expect(html).not.toContain('remote.sessions.sessionTitle')
    expect(html).not.toContain('remote.sessions.prompt')
    for (const k of NOT_FOR_AGENTS) expect(html).not.toContain(k)
    expect(html).not.toContain('class="modal-hint"')
  })
})

describe('New Session › the account start', () => {
  it('the account start hands onSpawn the same fields as before S5c', () => {
    const at = dialog.indexOf('await onSpawn({')
    const fields = dialog
      .slice(at, dialog.indexOf('    } finally {', at))
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('//') && l !== 'await onSpawn({' && l !== '})')
    expect(fields).toEqual(['accountIds,', 'cwd,', 'saveDefault,', 'kind,', 'roll: rollChecked,', 'rollPrompt: rollChecked ? rollPrompt.trim() || undefined : undefined,', 'slackNotify: slackReady && slackNotify,', '...permissionFields(profileId, bypassPermissions),', "...(kind === 'chat' ? { unattendedPermission: unattended } : {}),", 'useWorktree: withWorktree,', "worktreeName: wtName.trim() || undefined,", 'worktreeBaseRef: wtBaseRef || undefined,', '...(track ? { worktreeOpId: track.opId } : {}),', 'repoRoot,', 'schedule: schedOn ? (schedule ?? undefined) : undefined'])
    expect(dialog).toContain('setAccountIds((prev) => (prev.includes(id) ? prev : [id, ...prev.slice(1)]))')
  })

  it('is wired: one picker in slot 0 and in the agent forms; chat is open with proc or agent sessions', () => {
    expect(dialog).toMatch(/slot === 0 \? \(?\s*picker\s*\)? : \(?\s*<AccountSelect/)
    expect(dialog).toContain('const chatOffered = chatEnabled || chatAgentsOn')
    expect(dialog).toContain("if (kind === 'chat' && !chatOffered && !chatChecking) setKind('terminal')")
    expect(dialog).toContain("localAcpCall(cwd)('sessions-create', createAgentSessionArgs({ agentId: agent.id, cwd, title: '', prompt: '' }))")
    expect(dialog).toContain("const blocked = kind === 'chat' && !chatEnabled ? 'no-account' : startBlockedBy({")
  })
})
