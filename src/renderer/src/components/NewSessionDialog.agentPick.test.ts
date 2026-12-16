// S5c Task 7a: New Session has two kinds, Terminal and Chat, and one account list in which Antigravity and OpenCode sit
// beside the Claude and Codex accounts. A picked agent shows the picker, Cancel and Start, as a Claude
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

const dialogModule = await import('./NewSessionDialog')
const { AgentChatStart, AgentTerminalStart } = dialogModule

const dialog = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'NewSessionDialog.tsx'), 'utf8')

const wt = React.createElement('i', { 'data-wt': '1' })
const wtProps = { worktree: wt, prepareFolder: async () => ({ kind: 'ready' as const, cwd: 'D:/work/app', worktreeName: null }), checking: false }
/** The form's "권한 확인 없이 실행", unticked here: the dialog seeds it from the app-wide mode (release step 5, Task 7a). */
const perm = { bypass: false, onBypass: () => {} }
const picker = React.createElement('span', { id: 'picker' })
const agent = { id: 'ext_0000000a', name: 'Antigravity' }
// Release step 5 Task 7 (the person, 2026-12-12: "claude랑 동일하게"): the agent forms now carry the scheduler and Slack rows, so
// session.new.schedLabel, session.new.schedLabelChat and session.new.slackNotify left this list on purpose. Task 7a (the person,
// 2026-12-12: "그래"): they carry the Claude form's "권한 확인 없이 실행" too, so session.new.bypassPermissions left it on purpose.
// Round 3, U1: chat.unattended.heading left it with the field itself (unattendedOffScreen.test.ts)
const NOT_FOR_AGENTS = ['session.new.rollLabel', 'session.new.addAccountSlot', 'agentProfiles.pick.permission', 'session.new.terminalAgents.chosen']

describe('New Session › a picked agent', () => {
  // The approved mockup (AgyStart, OpencodeStart): the agent forms use the Claude form's account-slot row, 계정 1 then the picker
  it('both agent forms put the 계정 1 slot label before the picker in an account-slot row', () => {
    const row = '<div class="account-slot single"><span class="slot-label">session.new.accountSlotPrimary</span><span id="picker"></span></div>'
    const term = renderToStaticMarkup(React.createElement(AgentTerminalStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }))
    const chat = renderToStaticMarkup(React.createElement(AgentChatStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }))
    expect(term).toContain(row)
    expect(chat).toContain(row)
    // the Claude/Codex form's row is not a single one: it keeps main's 130px label column for the rolling slots
    expect(dialog).toContain('<div className="account-slot" key={slot}>')
    expect(dialog.match(/account-slot single/g)).toHaveLength(2)
  })

  it('a picked terminal agent shows the picker and Start, with no title, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentTerminalStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }))
    expect(html).toContain('<span id="picker"></span>')
    expect(html).not.toContain('remote.sessions.sessionTitle')
    for (const k of NOT_FOR_AGENTS) expect(html).not.toContain(k)
    expect(html).not.toContain('class="modal-hint"')
  })

  it('a picked chat agent shows the picker and Start, with no title or first message, none of an account’s options and no hint', () => {
    const html = renderToStaticMarkup(React.createElement(AgentChatStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }))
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
    expect(fields).toEqual(['accountIds,', 'cwd,', 'saveDefault,', 'kind,', 'roll: rollChecked,', 'rollPrompt: rollChecked ? rollPrompt.trim() || undefined : undefined,', 'slackNotify: slackReady && slackNotify,', '...permissionFields(profileId, bypassPermissions),', "...(kind === 'chat' ? { unattendedPermission: 'hold' as const } : {}),", 'useWorktree: withWorktree,', "worktreeName: wtName.trim() || undefined,", 'worktreeBaseRef: wtBaseRef || undefined,', '...(track ? { worktreeOpId: track.opId } : {}),', 'repoRoot,', 'schedule: schedOn ? (schedule ?? undefined) : undefined'])
    expect(dialog).toContain('setAccountIds((prev) => (prev.includes(id) ? prev : [id, ...prev.slice(1)]))')
  })

  it('is wired: one picker in slot 0 and in the agent forms; chat is open with proc or agent sessions', () => {
    expect(dialog).toMatch(/slot === 0 \? \(?\s*picker\s*\)? : \(?\s*<AccountSelect/)
    expect(dialog).toContain('const chatOffered = chatEnabled || chatAgentsOn')
    expect(dialog).toContain("if (kind === 'chat' && !chatOffered && !chatChecking) setKind('terminal')")
    expect(dialog).toContain("localAcpCall(folder.cwd)('sessions-create', createAgentSessionArgs({ agentId: agent.id, cwd: folder.cwd, title: '', prompt: '', bypassPermissions: bypass, ...(slackReady && slack ? { slack: true } : {}), ...modelProfileFields(preset, modelProfile.value) }))")
    expect(dialog).toContain("const blocked = kind === 'chat' && !chatEnabled && !chatChecking ? 'no-account' : startBlockedBy({")
  })
})

// F5 (the person's answers, 2026-12-12: "둘 다 빼기", then "빼기" for the chat one): New Session lists no agent session to
// open again, under the Claude/Codex forms or an agent's, Terminal or Chat, so its Terminal and Chat kinds end as they did
// at c102087c. A running agent terminal has its tab (main's take of its pty opens one), a tab's close ends its session as a
// Claude/Codex tab's does, and an ended one is continued from its history row.
describe('New Session › no agent session to open again', () => {
  it('has neither terminal list nor the chat list, nor what only they read', () => {
    for (const gone of ['AgentTerminalReopenList', 'AcpReopenList', 'AcpReopenRows', 'reopenableAgentRows', 'reopenableOf', 'openAgentIds', 'listPath', 'terminalAgentsOffered',
      'session.new.terminalAgents.running', 'session.new.terminalAgents.reopen', 'session.new.agent.reopen', 'remote-session-list'])
      expect(dialog, gone).not.toContain(gone)
    expect(Object.keys(dialogModule)).not.toContain('AcpReopenList')
    expect(Object.keys(dialogModule)).not.toContain('AcpReopenRows')
  })

  it('ends the Claude/Codex form where c102087c ended it: the folder check’s line last', () => {
    const at = dialog.indexOf("{t('session.new.checkingCli')}")
    expect(dialog.slice(at, dialog.indexOf('\n}\n', at))).toBe("{t('session.new.checkingCli')}\n              </p>\n            )}\n          </>\n        )}\n      </div>\n    </div>\n  )")
  })

  it('ends each agent form at its Start row and its blocked line', () => {
    for (const form of ['export function AgentChatStart(', 'export function AgentTerminalStart(']) {
      const body = dialog.slice(dialog.indexOf(form))
      const tail = body.slice(body.indexOf('{blocked !== null && <p className="modal-hint start-blocked">{blocked}</p>}'))
      expect(tail.slice(0, tail.indexOf('\n}\n')), form).toBe('{blocked !== null && <p className="modal-hint start-blocked">{blocked}</p>}\n    </>\n  )')
    }
  })
})

describe('New Session › the kind switch and the folder default', () => {
  const noRemember = { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }
  it('a picked agent keeps "remember this account for this project", unticked by default', () => {
    for (const html of [
      renderToStaticMarkup(React.createElement(AgentTerminalStart, noRemember)),
      renderToStaticMarkup(React.createElement(AgentChatStart, noRemember))
    ]) {
      expect(html).toContain('session.new.saveDefaultAccount')
      expect(html).not.toMatch(/type="checkbox" checked=""/)
    }
    const on = renderToStaticMarkup(React.createElement(AgentChatStart, { ...noRemember, remember: true }))
    expect(on).toMatch(/type="checkbox" checked=""/)
  })
  it('remembers the agent for the folder after a start, by kind, and reads it when the folder is known', () => {
    // A failed remember needs no words (the tab has opened) and leaves no unhandled rejection (final review I3)
    expect(dialog).toContain("void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'terminal' }).catch(() => {})")
    expect(dialog).toContain("void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'chat' }).catch(() => {})")
    const read = dialog.indexOf('void window.api.projects.getDefaultAgent(root ?? cwd)')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(dialog.indexOf('const id = await window.api.projects.getDefaultAccount(root ?? cwd)'))
    expect(dialog).toContain('const p = defaultAgentPick(folderAgent, kind, groups)')
    expect(dialog).toMatch(/if \(folderAgent === null \|\| touched\.current \|\| folderAgentSettled\.current\) return/)
    expect(dialog).toContain('remember={saveDefault} onRemember={setSaveDefault} rememberAt={cwd ? (repoRoot ?? cwd) : null}')
  })
  // Final review I2: folder B with no agent default kept folder A's agent picked. The mac check of 1.5.9+: the person's own
  // agent pick is not the folder's, and stays (its behaviour: NewSessionDialog.initialPick.test.ts)
  it("a new folder drops the old folder's agent pick and its remembered agent before the new one is read, not the person's pick", () => {
    const from = dialog.indexOf('const pick = async (): Promise<void> => {')
    const body = dialog.slice(from, dialog.indexOf('\n  }\n', from))
    expect(body).toContain('if (!agentPickedByPerson.current) setAgentPick(null)')
    expect(body).toContain('setFolderAgent(null)')
    expect(body).toContain('folderAgentSettled.current = agentPickedByPerson.current')
  })
  // Final review M2: the remembered agent is the first pick for its folder (design §8.6, when the window opens), not a pick
  // made again on every list change
  it("the folder's remembered agent is applied once per folder, and not after the person changed the kind or the pick", () => {
    const from = dialog.indexOf('const p = defaultAgentPick(folderAgent, kind, groups)')
    const effect = dialog.slice(from, dialog.indexOf('}, [folderAgent, groupsKey, kind])', from))
    expect(effect.indexOf('folderAgentSettled.current = true')).toBeGreaterThan(-1)
    expect(effect.indexOf('folderAgentSettled.current = true')).toBeLessThan(effect.indexOf('setAgentPick(p.id)'))
    expect(dialog).toMatch(/const chooseKind = \(k: SessionKind\): void => \{\s*if \(k !== kind\) folderAgentSettled\.current = true\s*setKind\(k\)/)
    expect(dialog).toContain("onClick={() => chooseKind('terminal')}")
    expect(dialog).toContain("onClick={() => chooseKind('chat')}")
  })
  it('the kind switch moves only an agent pick, or an account pick no account group offers', () => {
    expect(dialog).toContain('if (agentPick === null && hasAccountGroup(groups)) return')
    expect(dialog).toContain('const next = pickAfterKindSwitch(current, groups)')
    // Chat offered only through agent sessions: no account group, so the account pick moves to the first enabled agent
    expect(dialog).toContain('[kind, groupsKey, chatChecking, cwd]')
    expect(dialog).toContain("else { setAgentPick(null); setAccountIds([next.id]) }")
  })
  // Final review M1: an unanswered Host status reads as no proc, so Chat listed no account and the first agent was picked
  it('while Chat is still being checked no agent is picked for it and no account start is blocked', () => {
    const from = dialog.indexOf('// The kind switch (R15)')
    const effect = dialog.slice(from, dialog.indexOf('}, [kind, groupsKey, chatChecking, cwd])', from))
    expect(effect).toContain("if (kind === 'chat' && chatChecking) return")
    expect(effect.indexOf("if (kind === 'chat' && chatChecking) return")).toBeLessThan(effect.indexOf('pickAfterKindSwitch'))
    expect(dialog).toContain("const blocked = kind === 'chat' && !chatEnabled && !chatChecking ? 'no-account' : startBlockedBy({")
  })
  // Final review M7: the terminal form cleared an earlier agent's refusal; the chat form kept it
  it("a chat agent's form drops what another agent's start was refused for", () => {
    const from = dialog.indexOf('export function AgentChatStart(')
    const body = dialog.slice(from, dialog.indexOf('const start = async', from))
    expect(body).toContain('useEffect(() => setError(null), [agent.id])')
  })
})

describe('New Session › an agent starts in a new worktree', () => {
  const forms = (over: object = {}) => [
    renderToStaticMarkup(React.createElement(AgentTerminalStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm, ...over })),
    renderToStaticMarkup(React.createElement(AgentChatStart, { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm, ...over }))
  ]
  it('the worktree fields sit after the account field and before the remember box', () => {
    for (const html of forms()) {
      const at = html.indexOf('data-wt="1"')
      expect(at).toBeGreaterThan(html.indexOf('<span id="picker"></span>'))
      expect(at).toBeLessThan(html.indexOf('session.new.saveDefaultAccount'))
    }
  })
  it('while the folder is being checked Start is disabled and says so', () => {
    for (const html of forms({ checking: true })) {
      expect(html).toContain('session.new.blocked.checkingFolder')
      expect(html).toMatch(/<button class="primary" disabled=""/)
    }
  })
  it('is wired: the arms pass the fields, the folder step and the check; the overlay shows for a worktree start', () => {
    expect(dialog.match(/worktree=\{worktreeFields\}/g)).toHaveLength(2)
    expect(dialog.match(/prepareFolder=\{prepareAgentFolderHere\}/g)).toHaveLength(2)
    expect(dialog.match(/checking=\{resolvingRepo\}/g)).toHaveLength(2)
    expect(dialog).toContain('(starting || (agentStarting && agentWorktree)) && (')
    expect(dialog).toContain('withWorktree={starting ? withWorktree : agentWorktree}')
    expect(dialog.match(/<WorktreeFields/g)).toHaveLength(1)
    expect(dialog).toContain('{worktreeFields}')
  })
  it("an agent start's overlay follows the choice recorded when its folder step ran, not the live box", () => {
    const prep = dialog.slice(dialog.indexOf('const prepareAgentFolderHere'), dialog.indexOf('const onAgentStarting'))
    expect(prep).toContain('setAgentWorktree(withWorktree && !!repoRoot)')
    expect(prep.indexOf('setAgentWorktree(')).toBeLessThan(prep.indexOf('trackWorktreeCreate('))
    const done = dialog.slice(dialog.indexOf('const onAgentStarting'), dialog.indexOf('const start = async'))
    expect(done).toContain('setAgentWorktree(false)')
    const overlay = dialog.slice(dialog.indexOf('(starting || (agentStarting'), dialog.indexOf('onCancel={cancelWorktree}'))
    expect(overlay).not.toContain('withWorktree={withWorktree}')
  })
  it('both agent forms say a cancelled creation, and word a failed start with the kept worktree', () => {
    for (const name of ['AgentChatStart', 'AgentTerminalStart']) {
      const from = dialog.indexOf('export function ' + name + '(')
      const body = dialog.slice(from, dialog.indexOf('\n}\n', from))
      expect(body).toContain("if (folder.kind === 'cancelled') return setError(t('worktree.error.cancelled'))")
      expect(body).toContain('agentStartFailureText(callErrorText(err), kept, t)')
      expect(body).toContain('kept = folder.worktreeName')
    }
    expect(dialog).toContain("setError(agentStartFailureText(tm(acpRefusalMessage(r, { agent: agent.name, model: modelProfile.modelId })) ?? '', kept, t))")
    expect(dialog).toContain("setError(agentStartFailureText(tm(r.refusal) ?? '', kept, t))")
  })
  it('each agent form prepares the folder before it calls the Host, and starts with that folder', () => {
    for (const name of ['AgentChatStart', 'AgentTerminalStart']) {
      const from = dialog.indexOf('export function ' + name + '(')
      const body = dialog.slice(from, dialog.indexOf('\n}\n', from))
      expect(body.indexOf('await prepareFolder()')).toBeGreaterThan(-1)
      expect(body.indexOf('await prepareFolder()')).toBeLessThan(body.indexOf('localAcpCall('))
      expect(body).toContain('localAcpCall(folder.cwd)')
      expect(body).toContain('cwd: folder.cwd')
    }
  })
})

// Release step 5 Task 7: the scheduler and Slack rows of the Antigravity and OpenCode start forms (mockup AgyStart, step 5)
describe('New Session › a picked agent › the scheduler and Slack rows', () => {
  const base = { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }
  const term = (extra: object = {}): string => renderToStaticMarkup(React.createElement(AgentTerminalStart, { ...base, ...extra }))
  const chat = (extra: object = {}): string => renderToStaticMarkup(React.createElement(AgentChatStart, { ...base, ...extra }))

  it('draws the scheduler box and the Slack box between the worktree block and the remember row, the label by kind', () => {
    for (const [html, label, other] of [[term(), 'session.new.schedLabel<', 'session.new.schedLabelChat'], [chat(), 'session.new.schedLabelChat<', null]] as const) {
      const at = [html.indexOf('data-wt'), html.indexOf(label), html.indexOf('session.new.slackNotify'), html.indexOf('session.new.slackAgentHint'), html.indexOf('session.new.saveDefaultAccount')]
      expect(at.every((i) => i >= 0)).toBe(true)
      expect([...at].sort((a, b) => a - b)).toEqual(at)
      if (other) expect(html).not.toContain(other)
      // unticked: no schedule fields yet
      expect(html).not.toContain('sched-field')
    }
  })

  it('the Slack box is disabled with its words until a webhook is set, and enabled once it is', () => {
    for (const draw of [term, chat]) {
      const off = draw()
      expect(off).toContain('session.new.slackNeedsWebhook')
      expect(off).toMatch(/<input type="checkbox" disabled=""[^>]*\/>session\.new\.slackNotify/)
      const on = draw({ slackReady: true })
      expect(on).not.toContain('session.new.slackNeedsWebhook')
      expect(on).not.toMatch(/disabled=""[^>]*\/>session\.new\.slackNotify/)
    }
  })

  it('ScheduleFields takes a hintKey for its hint line and leaves the Claude form’s hints as they were', async () => {
    const { ScheduleFields } = await import('./ScheduleFields')
    const draw = (p: object): string => renderToStaticMarkup(React.createElement(ScheduleFields, { onChange: () => {}, ...p }))
    expect(draw({ hintKey: 'session.new.schedHintAgent' })).toContain('session.new.schedHintAgent<')
    expect(draw({ chat: true, hintKey: 'session.new.schedHintAgentChat' })).toContain('session.new.schedHintAgentChat<')
    expect(draw({})).toContain('session.new.schedHint<')
    expect(draw({ chat: true })).toContain('session.new.schedHintChat<')
  })

  it('is wired: the same ScheduleFields, the agent hints, Start blocked without a schedule, slack and registerAgent only when ticked', () => {
    const forms = dialog.slice(dialog.indexOf('export function AgentChatStart'))
    expect(forms.match(/<AgentSchedSlackRows/g)).toHaveLength(2)
    expect(dialog).toContain("hintKey={chat ? 'session.new.schedHintAgentChat' : 'session.new.schedHintAgent'}")
    expect(dialog).toContain('<ScheduleFields initial={schedule} onChange={onSchedule} chat={chat}')
    expect(dialog.match(/startBlockedBy\(\{ cwd: cwd \?\? '', starting: false/g)).toHaveLength(2)
    expect(dialog).toContain("noSchedule")
    expect(forms).toContain('...(slackReady && slack ? { slack: true } : {})')
    expect(forms).toContain("registerAgentScheduleAfterStart({ id: row.id, kind: 'chat', schedOn, schedule,")
    expect(forms).toContain("registerAgentScheduleAfterStart({ id: r.tab.sessionId, kind: 'terminal', schedOn, schedule,")
    expect(dialog).toContain('slackReady={slackReady}')
  })
})

// Release step 5 Task 7a (the person, 2026-12-12: "그래"): the Claude form's "권한 확인 없이 실행" on the Antigravity and OpenCode
// start forms, kept with the session. Mockup AgyStart: the box right after the remember row
describe('New Session › a picked agent › "권한 확인 없이 실행"', () => {
  const base = { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps }
  const term = (bypass: boolean): string => renderToStaticMarkup(React.createElement(AgentTerminalStart, { ...base, bypass, onBypass: () => {} }))
  const chat = (bypass: boolean): string => renderToStaticMarkup(React.createElement(AgentChatStart, { ...base, bypass, onBypass: () => {} }))

  it('both agent forms draw the box right after the remember row and before Start, ticked as the dialog says', () => {
    for (const draw of [term, chat]) {
      const on = draw(true)
      expect(on).toMatch(/<label class="row check-small"><input type="checkbox" checked=""\/>session\.new\.bypassPermissions<\/label>/)
      const at = [on.indexOf('session.new.saveDefaultAccount'), on.indexOf('session.new.bypassPermissions'), on.indexOf('session.new.start')]
      expect(at.every((i) => i >= 0)).toBe(true)
      expect([...at].sort((a, b) => a - b)).toEqual(at)
      // Nothing between the two rows: the remember row's label closes, the box's opens
      expect(on.slice(at[0], at[1])).toMatch(/^session\.new\.saveDefaultAccount<\/label><label class="row check-small"><input type="checkbox" checked=""\/>$/)
      expect(draw(false)).toMatch(/<label class="row check-small"><input type="checkbox"\/>session\.new\.bypassPermissions<\/label>/)
    }
  })

  it('is wired: the dialog hands both forms the box it seeds from the app-wide mode; each start sends it; remember does not keep it', () => {
    // One state for every form, seeded from the app-wide mode, as the Claude form's is
    expect(dialog).toContain("setBypassPermissions(m === 'yolo')")
    expect(dialog.match(/bypass=\{bypassPermissions\} onBypass=\{setBypassPermissions\}/g)).toHaveLength(2)
    const forms = dialog.slice(dialog.indexOf('export function AgentChatStart'))
    expect(forms.match(/<input type="checkbox" checked=\{bypass\} onChange=\{\(e\) => onBypass\(e\.target\.checked\)\} \/>\{t\('session\.new\.bypassPermissions'\)\}/g)).toHaveLength(2)
    // Sent either way: unticked asks even under the app-wide bypass
    expect(forms).toContain("createAgentSessionArgs({ agentId: agent.id, cwd: folder.cwd, title: '', prompt: '', bypassPermissions: bypass,")
    expect(forms).toContain("startAgentTerminal(localAcpCall(folder.cwd), { agentId: agent.id, cwd: folder.cwd, title: '', agentName: agent.name, bypassPermissions: bypass,")
    // Remember keeps the agent alone, as the Claude form keeps the account alone
    expect(forms).toContain("setDefaultAgent(rememberAt, { id: agent.id, kind: 'chat' })")
    expect(forms).toContain("setDefaultAgent(rememberAt, { id: agent.id, kind: 'terminal' })")
  })
})

// Release step 9 Task 4 (the person, D9.1): an Antigravity terminal start offers Claude's auto-resume row, marked as a preview
describe('New Session › a picked Antigravity terminal › the limit-resume row', () => {
  const base = { picker, agent, cwd: 'D:/work/app', onOpen: () => {}, onCancel: () => {}, onStarting: () => {}, remember: false, onRemember: () => {}, rememberAt: 'D:/work/app', ...wtProps, ...perm }
  const term = (extra: object = {}): string => renderToStaticMarkup(React.createElement(AgentTerminalStart, { ...base, ...extra }))

  it('AgentTerminalStart shows the limit row for Antigravity only', () => {
    const agy = term({ preset: 'antigravity' })
    expect(agy).toContain('<label class="row check-small"><input type="checkbox"/>session.new.rollLabel<span class="check-note">session.new.previewMark</span></label>')
    // unticked: no text input yet, and it is not a saved default
    expect(agy).not.toContain('roll-prompt-input')
    expect(term({ preset: 'opencode' })).not.toContain('session.new.rollLabel')
    expect(term()).not.toContain('session.new.rollLabel')
    expect(term({ preset: 'opencode' })).not.toContain('session.new.previewMark')
  })

  it('is absent in the chat kind', () => {
    const chat = renderToStaticMarkup(React.createElement(AgentChatStart, { ...base, preset: 'antigravity' } as never))
    expect(chat).not.toContain('session.new.rollLabel')
    expect(chat).not.toContain('session.new.previewMark')
  })

  it('sends limitResume with the typed text when ticked, and none when unticked', () => {
    const form = dialog.slice(dialog.indexOf('export function AgentTerminalStart('))
    expect(form).toContain("const [limitOn, setLimitOn] = useState(false)")
    expect(form).toContain("...limitResumeFields(preset === 'antigravity', limitOn, limitPrompt)")
    // it is not one of the remembered choices
    expect(form).not.toMatch(/setDefaultAgent\([^)]*limit/)
  })
})
