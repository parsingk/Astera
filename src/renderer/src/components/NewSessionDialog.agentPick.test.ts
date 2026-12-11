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

const { AcpReopenList, AcpReopenRows, AgentChatStart, AgentTerminalStart } = await import('./NewSessionDialog')

const dialog = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'NewSessionDialog.tsx'), 'utf8')

const picker = React.createElement('span', { id: 'picker' })
const agent = { id: 'ext_0000000a', name: 'Antigravity' }
const NOT_FOR_AGENTS = ['session.new.rollLabel', 'session.new.schedLabel', 'session.new.schedLabelChat', 'session.new.bypassPermissions', 'session.new.addAccountSlot', 'session.new.slackNotify', 'chat.unattended.heading', 'session.new.useWorktree', 'agentProfiles.pick.permission', 'session.new.terminalAgents.chosen']

describe('New Session › a picked agent', () => {
  it('a picked terminal agent shows the picker and Start, with no title, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentTerminalStart, { picker, agent, cwd: 'D:/work/app', listPath: null, onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, openAgentIds: new Set<string>(), remember: false, onRemember: () => {}, rememberAt: 'D:/work/app' }))
    expect(html).toContain('<span id="picker"></span>')
    expect(html).not.toContain('remote.sessions.sessionTitle')
    for (const k of NOT_FOR_AGENTS) expect(html).not.toContain(k)
    expect(html).not.toContain('class="modal-hint"')
  })

  it('a picked chat agent shows the picker and Start, with no title or first message, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentChatStart, { picker, agent, cwd: 'D:/work/app', listPath: null, onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app' }))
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

// Task 7a fix round 1: the Host's ACP sessions not closed stay reachable from New Session › Chat whatever the account
// list shows. A tab closed does not end one, and with every chat agent hidden, missing or removed no agent's form is
// there to list them (R9: the reopen lists ignore hidden).
describe('New Session › the agent sessions to open again', () => {
  const row = {
    id: 'acp_0123456789ab',
    kind: 'chat' as const,
    title: 'Fix the login',
    cwd: 'D:/work/app',
    alive: true,
    state: 'waiting',
    lifecycle: 'ready' as const,
    agent: { id: 'github-copilot', instanceId: 'ext_0000000b', name: 'Copilot', adapter: 'acp' as const }
  }

  it('draws nothing, not even its heading, when no session can be opened again', () => {
    expect(renderToStaticMarkup(React.createElement(AcpReopenRows, { rows: [], route: 'D:/work/app', disabled: false, onOpen: () => {} }))).toBe('')
    // Before the Host answered, and with its words not to be said, the list draws nothing either
    expect(renderToStaticMarkup(React.createElement(AcpReopenList, { route: 'D:/work/app', disabled: false, onOpen: () => {}, showError: false }))).toBe('')
  })

  it('lists a session not closed under its heading, by its title and its agent', () => {
    const html = renderToStaticMarkup(React.createElement(AcpReopenRows, { rows: [row], route: 'D:/work/app', disabled: false, onOpen: () => {} }))
    expect(html).toContain('<label>session.new.agent.reopen</label>')
    expect(html).toContain('Fix the login · Copilot')
  })

  it('is wired: under the Chat account form while the Host holds agent sessions, with no error words; a picked chat agent keeps its own', () => {
    expect(dialog).toMatch(/\{kind === 'chat' && agentSessions && onAgentSession && \(\s*<AcpReopenList route=\{cwd \?\? listPath\} disabled=\{starting\} onOpen=\{onAgentSession\} showError=\{false\} \/>/)
    expect(dialog).toContain('<AcpReopenList route={cwd ?? listPath} disabled={starting} onOpen={onOpen} showError />')
    expect(dialog).toContain('setRows(reopenableOf(acpRowsOf(r.body)))')
    expect(dialog).toContain('{showError && listError !== null && <p className="modal-hint">{listError}</p>}')
  })
})

describe('New Session › the kind switch and the folder default', () => {
  const noRemember = { picker, agent, cwd: 'D:/work/app', listPath: null, onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app' }
  it('a picked agent keeps "remember this account for this project", unticked by default', () => {
    for (const html of [
      renderToStaticMarkup(React.createElement(AgentTerminalStart, { ...noRemember, openAgentIds: new Set<string>() })),
      renderToStaticMarkup(React.createElement(AgentChatStart, noRemember))
    ]) {
      expect(html).toContain('session.new.saveDefaultAccount')
      expect(html).not.toMatch(/type="checkbox" checked=""/)
    }
    const on = renderToStaticMarkup(React.createElement(AgentChatStart, { ...noRemember, remember: true }))
    expect(on).toMatch(/type="checkbox" checked=""/)
  })
  it('remembers the agent for the folder after a start, by kind, and reads it when the folder is known', () => {
    expect(dialog).toContain("void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'terminal' })")
    expect(dialog).toContain("void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'chat' })")
    const read = dialog.indexOf('void window.api.projects.getDefaultAgent(root ?? cwd)')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(dialog.indexOf('const id = await window.api.projects.getDefaultAccount(root ?? cwd)'))
    expect(dialog).toContain('const p = defaultAgentPick(folderAgent, kind, groups)')
    expect(dialog).toMatch(/if \(folderAgent === null \|\| touched\.current\) return/)
    expect(dialog).toContain('remember={saveDefault} onRemember={setSaveDefault} rememberAt={cwd ? (repoRoot ?? cwd) : null}')
  })
  it('the kind switch moves only an agent pick, or an account pick no account group offers', () => {
    expect(dialog).toContain('if (agentPick === null && hasAccountGroup(groups)) return')
    expect(dialog).toContain('const next = pickAfterKindSwitch(current, groups)')
    // Chat offered only through agent sessions: no account group, so the account pick moves to the first enabled agent
    expect(dialog).toContain('[kind, groupsKey]')
    expect(dialog).toContain("else { setAgentPick(null); setAccountIds([next.id]) }")
  })
})
