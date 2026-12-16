import { afterEach, describe, it, expect, vi } from 'vitest'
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

// The Host poll's answer, as the window reads it (useChatAvailability): by default its first frame's, not answered yet. A
// test sets what the Host said.
const availability = vi.hoisted(() => ({ current: { hostOk: false, reason: null as 'host' | null, enabled: false, checking: true } }))
vi.mock('../hooks/useChatAvailability', () => ({ useChatAvailability: () => availability.current }))
afterEach(() => {
  availability.current = { hostOk: false, reason: null, enabled: false, checking: true }
})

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
const render = (entry: HistoryEntry, kind: 'terminal' | 'chat' = 'terminal', agentSessions = true): string =>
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
      onOpenAgentTerminal: () => {},
      agentSessions,
      onOpenAgentSession: () => {}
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
// Release step 9 (the person, D9.1): an Antigravity conversation's terminal window gains Claude's auto-resume row, marked a preview
const LIMIT_ROW = '<label class="row check-small"><input type="checkbox"/>session.new.rollLabel<span class="check-note">session.new.previewMark</span></label>'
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
  const agentAccount = '<div class="field"><label>session.field.account</label></div>'

  // Round 3, R10: 터미널 and 대화 as for a Claude entry, on the kind the Settings default opens a Claude entry's on, with the
  // agent's registrations in the account row in place of the accounts (and no original account, no rolling)
  it('is the Claude entry’s window with the agent’s items in place, for both kinds', () => {
    for (const kind of ['terminal', 'chat'] as const) {
      const claude = render(claudeEntry, kind)
      expect(claude).toContain(ACCOUNT + ROLL)
      const want = claude.replace(ACCOUNT + ROLL, agentAccount)
      expect(render(agentEntry, kind), kind).toBe(kind === 'terminal' ? want.replace(agentAccount, agentAccount + LIMIT_ROW) : want)
      expect(render({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } }, kind), kind).toBe(want)
    }
    expect(render(agentEntry)).toBe(HEAD + KINDS + ROWS + agentAccount + LIMIT_ROW + TAIL)
    // 대화 picked: its scheduler row is New Session's agent chat one
    expect(render(agentEntry, 'chat')).toBe(
      HEAD +
        '<button type="button" class="segmented">session.kind.terminal</button><button type="button" class="segmented active" disabled="">session.kind.chat</button></div></div>' +
        ROWS + agentAccount + TAIL.replace('session.new.schedLabel<', 'session.new.schedLabelChat<')
    )
  })

  // Round 3 fix round, H5 (the controller's ruling on review Minor 3): a Host that holds no agent sessions is the state a
  // Claude entry's window says with session.new.kindHostOld (c102087c), so the agent's says it too; a Host that holds them
  // says nothing, whatever Claude's chat can do
  it('says a Host that holds no agent sessions as a Claude entry’s window says a Host that runs no chat', () => {
    const NOTE = '<span class="kind-note">session.new.kindHostOld</span>'
    availability.current = { hostOk: false, reason: 'host', enabled: false, checking: false }
    const claude = render(claudeEntry)
    expect(claude).toContain(NOTE)
    for (const kind of ['terminal', 'chat'] as const) {
      const account = '<div class="field"><label>session.field.account</label></div>'
      expect(render(agentEntry, kind, false), kind).toBe(render(claudeEntry, kind).replace(ACCOUNT + ROLL, account + (kind === 'terminal' ? LIMIT_ROW : '')))
    }
    expect(render(agentEntry, 'terminal', true)).not.toContain(NOTE)
    // Claude's chat runs, the agent sessions do not: each says its own
    availability.current = { hostOk: true, reason: null, enabled: true, checking: false }
    expect(render(claudeEntry)).not.toContain(NOTE)
    expect(render(agentEntry, 'terminal', false)).toContain(NOTE)
    expect(render(agentEntry, 'terminal', true)).not.toContain(NOTE)
    // Nothing is said while the Host has not answered
    availability.current = { hostOk: false, reason: null, enabled: false, checking: true }
    expect(render(agentEntry, 'terminal', false)).not.toContain(NOTE)
  })

  it('ResumeDialog shows the limit row for an Antigravity terminal target and not for a chat target', () => {
    const row = '<label class="row check-small"><input type="checkbox"/>session.new.rollLabel<span class="check-note">session.new.previewMark</span></label>'
    expect(render(agentEntry, 'terminal')).toContain(row)
    expect(render(agentEntry, 'chat')).not.toContain('session.new.previewMark')
    expect(render(agentEntry, 'chat')).not.toContain('session.new.rollLabel')
    // an OpenCode conversation and a Claude one keep their windows: no preview mark
    const opencodeEntry: HistoryEntry = { ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2', steps: 1 } }
    expect(render(opencodeEntry, 'terminal')).not.toContain('session.new.previewMark')
    expect(render(claudeEntry, 'terminal')).not.toContain('session.new.previewMark')
  })

  it('shows no explanatory text for what it hides, and never the word CLI', () => {
    for (const kind of ['terminal', 'chat'] as const) {
      const html = render(agentEntry, kind)
      for (const gone of ['session.new.kindHostOld', 'session.resume.originAccount', 'agentProfiles', 'history.agent']) expect(html).not.toContain(gone)
      if (kind === 'chat') expect(html).not.toContain('session.new.rollLabel')
      expect(html).not.toMatch(/\bCLI\b/)
    }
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
    // Model profiles, Task 7: a profile that changed since the conversation was last open is put to the person
    expect(start).toContain('continueConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}), ...limitFields }, (d) => confirmModelChange(d, t))')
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

  // Round 3, R10: and when the other kind is picked, since what 대화 was refused for is not 터미널's
  // Round 3 fix round, H3 (review Minor 1): only when the kind changes; the active segment pressed again keeps a refusal
  // that holds the confirm (F7)
  it('drops a refusal when the other kind is picked, and only then', () => {
    expect(dialog).toContain('const pickKind = (k: SessionKind): void => {\n    if (k === kind) return\n    setKind(k)\n    setRefusal(null)\n  }')
    expect(dialog).toContain("pickKind('terminal')")
    expect(dialog).toContain("pickKind('chat')")
    expect(dialog).not.toContain("setKind('chat')")
  })

  // Review M1: the registrations are read once the start-up search under way ended, as New Session reads them, with
  // whether each one's program is there; one whose program is not there is never preselected
  it('reads which registrations’ programs are there and never preselects one that is not', () => {
    const read = dialog.slice(dialog.indexOf('void window.api.agentAccounts'), dialog.indexOf('return () => {', dialog.indexOf('void window.api.agentAccounts')))
    expect(read).toContain('.state()')
    expect(read.indexOf('.state()')).toBeLessThan(read.indexOf('getReviewerSettings()'))
    expect(read).toContain('const regs = registrationsOf(det, s.reviewers)')
    const listed = dialog.slice(dialog.indexOf('function registrationsOf('), dialog.indexOf('\n}\n', dialog.indexOf('function registrationsOf(')))
    expect(listed).toContain('.filter((r) => r.hidden !== true)')
    expect(listed).toContain('missing: det?.commandExists[r.id] === false')
    expect(read).toContain('setAgentId((cur) => agentPickAfterLoad(cur, own))')
  })

  // Review M3: the agent's schedule hint is New Session's agent one (round 3: its chat one under 대화). Release step 7,
  // Task 6: another kind picked gives that kind's (resumeScheduleHintKey's third argument, null for the entry's own)
  it('gives the schedule rows New Session’s agent hint for an agent conversation', () => {
    expect(dialog).toContain('<ScheduleFields initial={schedule ?? savedSchedule} onChange={setSchedule} chat={kind === \'chat\'} hintKey={resumeScheduleHintKey(entry, kind, otherPick)} />')
  })

  // Round 3, R10: 대화 opens the conversation in a chat session as New Session's agent chat start opens one, with the same
  // lock, refusal lines and confirm rules as 터미널 (F1, F7, F8)
  it('starts 대화 on the conversation as New Session’s agent chat start does, and its refusal as 터미널’s', () => {
    const chat = start.slice(start.indexOf("if (kind === 'chat') {"), start.indexOf('const r = await continueConversation('))
    expect(chat).toContain('continueChatConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}) }, (d) => confirmModelChange(d, t))')
    expect(chat).toContain("registerAgentScheduleAfterStart({ id: r.tab.id, kind: 'chat', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })")
    expect(chat).toContain('onOpenAgentSession?.(r.tab)')
    expect(chat).toContain("setRefusal({ text: tm(r.refusal) ?? '', final: refusalIsFinal(r.refusal) })")
    expect(chat).not.toContain('pickFolder')
    // After the lock and the folder's check, which both kinds share
    expect(start.indexOf('if (!entry.agent || !chosen || startingRef.current) return')).toBeLessThan(start.indexOf("if (kind === 'chat') {"))
    expect(start.indexOf('window.api.system.pathExists(entry.projectPath)')).toBeLessThan(start.indexOf("if (kind === 'chat') {"))
  })

  // Round 3, R10: 대화 for an agent is offered as New Session offers its 대화 kind for one (the Host's agent sessions and the
  // agent's registrations); without them it is disabled as a Claude entry's is when chat cannot start, and a 대화 seeded from
  // the default falls back to 터미널 once that is known, with no words
  it('offers 대화 for an agent while it can start, else disables it and falls back to 터미널', () => {
    expect(dialog).toContain('const agentChatAllowed = agentSessions && onOpenAgentSession !== undefined && agentRegs !== null && agentRegs.length > 0')
    // Release step 7, Task 6: another kind picked offers its own 대화 (otherChat); the entry's own kind as before
    expect(dialog).toContain('disabled={starting || !(otherPick !== null ? otherChat : entry.agent ? agentChatAllowed : chatAllowed)}')
    // Round 3 fix round, H4 (review Minor 2): not while the Host has not answered, as Claude's rule (the `!chatChecking` fallback) waits
    expect(dialog).toContain("if (entry.agent && kind === 'chat' && !agentChatAllowed && !chatChecking && agentRegs !== null) setKind('terminal')")
    expect(dialog).toContain("if (kind === 'chat' && !chatAllowed && !chatChecking && options !== null) setKind('terminal')")
    // H5: the note for a Host without them, as Claude's for a Host without chat (Task 6: the kind that starts, toAgent, is
    // the entry's own while no other kind is picked)
    expect(dialog).toContain("const toAgent = otherPick !== null ? otherPick.pick.kind === 'agent' : entry.agent !== undefined")
    expect(dialog).toContain('{(toAgent ? !agentSessions : !chatEnabled) && !chatChecking && (')
    // The entry's own rules stand aside only while another kind is picked
    expect(dialog.match(/if \(otherPick !== null\) return\n {4}if \((?:entry\.agent && )?kind === 'chat'/g)).toHaveLength(2)
  })

  it('opens an agent’s chat tab through HistoryBrowser as New Session opens one', () => {
    const history = source('./HistoryBrowser.tsx')
    expect(history).toContain('agentSessions={agentSessions}')
    expect(history).toContain('onOpenAgentSession={(tab) => {\n            setPendingResume(null)\n            onOpenAgentSession(tab)\n          }}')
    const app = source('../App.tsx')
    const browser = app.slice(app.indexOf('<HistoryBrowser'), app.indexOf('/>', app.indexOf('<HistoryBrowser')))
    expect(browser).toContain('agentSessions={acpHostOn}')
    expect(browser).toContain('onOpenAgentSession={(tab) => openAcpSession(tab, null)}')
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
