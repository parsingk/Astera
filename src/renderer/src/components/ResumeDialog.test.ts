import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import type { Account, HistoryEntry } from '../../../core/types'
import { AgentRegistrationSelect, ResumeDialog, agentRegistrationItems } from './ResumeDialog'
import { AgentBadge } from './ProviderBadge'

// As in HistoryBrowser.test.ts: the hook is swapped so a render to a string needs no I18nProvider, and a key reads as itself.
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const source = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

const claudeEntry: HistoryEntry = {
  id: 'a1:s1',
  accountId: 'a1',
  sessionId: 's1',
  projectPath: 'D:/work/astera',
  title: '쿠폰 오류',
  updatedAt: '2026-12-12T01:00:00.000Z',
  filePath: 'D:/x.jsonl',
  awaitingReply: false,
  rootUuid: null
}
const agentEntry: HistoryEntry = { ...claudeEntry, id: 'agent:antigravity:c1', accountId: 'agent:antigravity', sessionId: 'c1', filePath: '', agent: { kind: 'antigravity', store: 'agy', steps: 14 } }
const accounts: Account[] = [{ id: 'a1', label: 'Work', configDir: 'C:/c', color: '#fff', createdAt: '2026-01-01T00:00:00Z' }]

/** The dialog's first frame (effects do not run in a render to a string): the login check and the agent reads not back yet. */
const render = (entry: HistoryEntry, kind: 'terminal' | 'chat' = 'terminal'): string =>
  renderToStaticMarkup(
    React.createElement(ResumeDialog, {
      entry,
      cwd: entry.projectPath,
      accounts,
      ghostAccounts: [],
      defaultSessionKind: kind,
      tabProfileId: undefined,
      onConfirm: () => {},
      onCancel: () => {},
      onOpenAgentTerminal: () => {}
    })
  )

// The window as c102087c drew it for a Claude/Codex entry (rendered from `git show c102087c:…/ResumeDialog.tsx`)
const HEAD = '<div class="modal-backdrop"><div class="modal resume"><h2>session.resume.title</h2><div class="field kind-field"><label>session.new.kindLabel</label><div class="kind-segmented">'
const ROWS =
  '<div class="field"><label>session.resume.conversationLabel</label><span class="path">쿠폰 오류</span></div>' +
  '<div class="field"><label>session.field.projectFolder</label><span class="path">D:/work/astera</span></div>'
const TAIL =
  '<label class="row check-small"><input type="checkbox"/>session.new.schedLabel</label>' +
  '<label class="row check-small"><input type="checkbox" disabled=""/>session.new.slackNotify<span class="check-note">session.new.slackNeedsWebhook</span></label>' +
  '<label class="row check-small"><input type="checkbox"/>session.new.bypassPermissions</label>' +
  '<div class="row right"><button>common.cancel</button><button class="primary" disabled="">session.resume.confirm</button></div></div></div>'
const KINDS = '<button type="button" class="segmented active">session.kind.terminal</button><button type="button" class="segmented" disabled="">session.kind.chat</button></div></div>'
const ACCOUNT = '<div class="field"><label>session.field.account</label><span class="check-note">session.resume.checkingLogin</span></div>'
const ROLL = '<label class="row check-small"><input type="checkbox"/>session.new.rollLabel</label>'
const C102087C_CLAUDE = HEAD + KINDS + ROWS + ACCOUNT + ROLL + TAIL
const C102087C_OWNER_GONE =
  HEAD + KINDS + ROWS + '<div class="field"><label>session.resume.originAccount</label><span class="path">gone<em class="origin-deleted">session.resume.originDeleted</em></span></div>' + ACCOUNT + ROLL + TAIL

describe('ResumeDialog for a Claude/Codex entry', () => {
  it('draws the window as at c102087c, field for field', () => {
    expect(render(claudeEntry)).toBe(C102087C_CLAUDE)
    expect(render({ ...claudeEntry, accountId: 'gone' })).toBe(C102087C_OWNER_GONE)
  })
})

describe('ResumeDialog for an Antigravity or OpenCode entry', () => {
  it('is the same window: 터미널 only, no original account, no rolling, the rest as for Claude/Codex', () => {
    const agentAccount = '<div class="field"><label>session.field.account</label></div>'
    const want = HEAD + '<button type="button" class="segmented active">session.kind.terminal</button></div></div>' + ROWS + agentAccount + TAIL
    expect(render(agentEntry)).toBe(want)
    // An agent conversation continues in a terminal whatever the Settings default kind is
    expect(render(agentEntry, 'chat')).toBe(want)
    expect(render({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } })).toBe(want)
  })

  it('shows no explanatory text for what it hides, and never the word CLI', () => {
    const html = render(agentEntry)
    for (const gone of ['session.kind.chat', 'session.new.kindHostOld', 'session.resume.originAccount', 'session.new.rollLabel', 'agentProfiles', 'history.agent']) expect(html).not.toContain(gone)
    expect(html).not.toMatch(/\bCLI\b/)
  })
})

describe('AgentRegistrationSelect', () => {
  const choices = [
    { id: 'r1', name: 'Antigravity' },
    { id: 'r2', name: 'Antigravity (work)' }
  ]
  const pick = (o: Partial<Parameters<typeof AgentRegistrationSelect>[0]>): string =>
    renderToStaticMarkup(React.createElement(AgentRegistrationSelect, { kind: 'antigravity', choices, value: 'r1', onChange: () => {}, notice: null, ...o }))

  it('lists the agent’s registrations as New Session does: its logo and "<name> 계정"', () => {
    const html = pick({})
    expect(html).toContain(renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'antigravity' })))
    expect(html).toContain('<span class="sel-value">session.pick.agentAccount {&quot;name&quot;:&quot;Antigravity&quot;}</span>')
    expect(pick({ kind: 'opencode', choices: [{ id: 'o1', name: 'OpenCode' }], value: 'o1' })).toContain('provider-badge opencode')
  })

  it('says none registered, or a failed read, in the dialog’s warn style in place of the list', () => {
    expect(pick({ choices: [], value: '', notice: 'none' })).toBe('<span class="warn">none</span>')
    expect(pick({ choices: null, value: '', notice: 'failed' })).toBe('<span class="warn">failed</span>')
  })

  it('draws nothing while the registrations are read', () => {
    expect(pick({ choices: null, value: '' })).toBe('')
  })

  // Review M1: as New Session's item (sessionPick.ts, SessionAccountSelect.tsx): 못 찾음 beside it, and it cannot be picked
  it('marks a registration whose program is not there as New Session does, and it cannot be picked', () => {
    const t = (k: string, p?: Record<string, unknown>): string => (p ? `${k} ${JSON.stringify(p)}` : k)
    const items = agentRegistrationItems('antigravity', [{ id: 'r1', name: 'Antigravity', missing: true }, { id: 'r2', name: 'Antigravity (work)' }], t)
    expect(items.map(({ value, label, meta, disabled }) => ({ value, label, meta, disabled }))).toEqual([
      { value: 'r1', label: 'session.pick.agentAccount {"name":"Antigravity"}', meta: 'session.pick.missing', disabled: true },
      { value: 'r2', label: 'session.pick.agentAccount {"name":"Antigravity (work)"}', meta: undefined, disabled: false }
    ])
  })
})

describe('ResumeDialog wiring for an agent entry', () => {
  const dialog = source('./ResumeDialog.tsx')
  const start = dialog.slice(dialog.indexOf('const startAgent = async'), dialog.indexOf('\n  }\n', dialog.indexOf('const startAgent = async')))

  it('starts the agent terminal on the conversation with 권한, Slack and the schedule as New Session’s agent terminal start does', () => {
    expect(start).toContain('continueConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}) })')
    expect(start).toContain("registerAgentScheduleAfterStart({ id: r.tab.sessionId, kind: 'terminal', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })")
    // The folder may have gone while the dialog was open: said, and nothing starts
    expect(start.indexOf('window.api.system.pathExists(entry.projectPath)')).toBeLessThan(start.indexOf('continueConversation('))
    // A refusal is the app's words, in the dialog, and whether a retry could change it (review I1)
    expect(start).toContain("setRefusal({ text: tm(r.refusal) ?? '', final: refusalIsFinal(r.refusal) })")
    expect(start).toContain('setRefusal({ text: callErrorText(err), final: false })')
  })

  // Review M2: as New Session's agent form drops what another agent's start was refused for (NewSessionDialog.tsx)
  it('drops a refusal when another registration is picked', () => {
    expect(dialog).toContain('const pickAgent = (id: string): void => {\n    setAgentId(id)\n    setRefusal(null)\n  }')
    expect(dialog).toContain('onChange={pickAgent}')
  })

  // Review M1: the registrations are read once the start-up search under way ended, as New Session reads them, with
  // whether each one's program is there; one whose program is not there is never preselected
  it('reads which registrations’ programs are there and never preselects one that is not', () => {
    const read = dialog.slice(dialog.indexOf('void window.api.agentAccounts'), dialog.indexOf('return () => {', dialog.indexOf('void window.api.agentAccounts')))
    expect(read).toContain('.state()')
    expect(read.indexOf('.state()')).toBeLessThan(read.indexOf('getReviewerSettings()'))
    expect(read).toContain('missing: det?.commandExists[r.id] === false')
    expect(read).toContain('setAgentId((cur) => agentPickAfterLoad(cur, own))')
  })

  // Review M3: the agent's schedule hint is New Session's agent one
  it('gives the schedule rows New Session’s agent hint for an agent conversation', () => {
    expect(dialog).toContain('<ScheduleFields initial={schedule ?? savedSchedule} onChange={setSchedule} chat={kind === \'chat\'} hintKey={resumeScheduleHintKey(entry)} />')
  })

  it('holds 취소, the confirm button and the backdrop while a start is in flight', () => {
    expect(start).toContain('if (!entry.agent || !chosen || startingRef.current) return')
    expect(dialog).toContain('const close = (): void => {\n    if (!startingRef.current) onCancel()\n  }')
    expect(dialog).toContain('{...backdropProps(close)}')
    expect(dialog).toContain('<button onClick={onCancel} disabled={starting}>')
  })

  it('never goes through the Claude/Codex folder check or its folder picker', () => {
    const history = source('./HistoryBrowser.tsx')
    const resume = history.slice(history.indexOf('const resume = async'), history.indexOf('const menuItemsFor'))
    const agentBranch = resume.slice(0, resume.indexOf('if (resumingId) return'))
    expect(agentBranch).toContain('if (entry.agent) {')
    expect(agentBranch).toContain('setPendingResume({ entry, cwd: entry.projectPath })')
    expect(agentBranch).not.toContain('pickFolder')
    expect(agentBranch).toContain('return')
    expect(history).not.toContain('AgentResumeDialog')
  })
})
