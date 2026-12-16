// The Host's agent terminal sessions (S5b Task 9) open as session tabs, never in the bottom panel. App.tsx cannot run
// without a full React and Electron harness, so the flow is run here through the very functions App and the New Session
// dialog call, with a fake `window.api`, and their wiring is pinned by the text, as the other App.*.test.ts files pin
// theirs. The tab and its head draw with renderToStaticMarkup.
import { afterEach, describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { t as translate } from '../../core/i18n'
import { placeTab } from '../../core/panes/place'
import { leaves } from '../../core/panes/tree'
import { sessionTab } from '../../core/panes/tabId'

vi.mock('./i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: { key: string }) => translate('en', m.key as never, (m as { params?: never }).params) })
}))
// The terminal each draw asked for, by its props
const bodies = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('./components/TerminalBody', () => ({
  TerminalBody: (p: Record<string, unknown>) => {
    bodies.push(p)
    return null
  }
}))

const { localAcpCall } = await import('./lib/acpSessions')
const { agentEndErrorsOf, agentTabDraw, agentTerminalRowsOf, agentTerminalTabOf, agentTerminalTabOfHeld, endAgentTerminal, openAgentTab, resumeAgentTerminal, startAgentTerminal } =
  await import('./lib/agentTerminals')
const { WorkbenchTabs } = await import('./components/WorkbenchTabs')
const { AgentTerminalHead, AgentTerminalPane } = await import('./components/AgentTerminalPane')
const { holdActivationFocus } = await import('./lib/focusHold')

const dir = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(dir, 'App.tsx'), 'utf8')
const grid = readFileSync(path.join(dir, 'components/PaneGrid.tsx'), 'utf8')
const dialog = readFileSync(path.join(dir, 'components/NewSessionDialog.tsx'), 'utf8')
const pane = readFileSync(path.join(dir, 'components/AgentTerminalPane.tsx'), 'utf8')

const AGT = 'agt_0123456789ab'
const ROW = {
  id: AGT,
  kind: 'terminal' as const,
  title: null,
  cwd: 'D:/work/app',
  alive: true,
  state: 'unknown',
  agent: { id: 'google-antigravity', instanceId: 'ext_0000000a', name: 'Antigravity (work)', adapter: 'pty' as const }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('New Session › Terminal › an agent', () => {
  it('choosing an agent starts it through the Host and opens one tab', async () => {
    const command = vi.fn(async () => ({ status: 200, body: ROW }))
    vi.stubGlobal('window', { api: { orch: { command } } })
    // The dialog's start, as AgentTerminalStart calls it: through the folder picked, which main allows
    const r = await startAgentTerminal(localAcpCall('D:/work/app'), { agentId: 'ext_0000000a', cwd: 'D:/work/app', title: '', agentName: 'Antigravity (work)' })
    expect(command.mock.calls).toEqual([['D:/work/app', 'sessions-create', { agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/work/app' }]])
    if (!('tab' in r)) throw new Error('the start was refused')
    // main may have taken the pty back first (agentTerminal:created, a tab in the background); the reply then opens the
    // same tab: one tab, in one group
    const created = agentTerminalTabOfHeld({ id: AGT, agentId: 'ext_0000000a', cwd: 'D:/work/app', title: null }, [{ id: 'ext_0000000a', name: 'Antigravity (work)', command: 'agy', args: ['acp'], preset: 'antigravity' }], 'D:/project')!
    let tabs = openAgentTab([], created)
    let tree = placeTab(null, sessionTab(AGT), { background: true }).root
    tabs = openAgentTab(tabs, r.tab)
    tree = placeTab(tree, sessionTab(AGT), { activePaneId: leaves(tree)[0].id }).root
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({ sessionId: AGT, termId: AGT, name: 'Antigravity (work)', route: 'D:/project' })
    expect(leaves(tree).flatMap((l) => l.tabIds)).toEqual([sessionTab(AGT)])
  })

  it('is wired: the dialog starts through the Host and hands the tab to App, which places it as a session tab', () => {
    expect(dialog).toContain("startAgentTerminal(localAcpCall(folder.cwd), { agentId: agent.id, cwd: folder.cwd, title: '', agentName: agent.name, bypassPermissions: bypass, ...(slackReady && slack ? { slack: true } : {}), ...limitResumeFields(preset === 'antigravity', limitOn, limitPrompt), ...modelProfileFields(preset, modelProfile.value), ...(modelProfile.modelId !== undefined ? { modelId: modelProfile.modelId } : {}) })")
    expect(dialog).toContain("if ('tab' in r) return onOpen(r.tab)")
    expect(dialog).toContain('sessionPickGroups(')
    // S5c: the agent is an item of the one account list, and S5b's agent list, its hints and the Agent kind are gone
    for (const gone of ['terminalAgentAskHint', 'session.new.terminalAgents.chosen', 'bypass={appWideYolo}', "t('session.kind.agent')", 'setAgentKind', 'TerminalAgentList', 'AgentSessionFields']) expect(dialog).not.toContain(gone)
    // Release step 5 Task 7a, on purpose: the agent forms take the session's own "권한 확인 없이 실행" box, as the Claude form
    // does, never the app-wide mode as a hint (S5b's bypass={appWideYolo}, gone above)
    expect(dialog.match(/bypass=\{bypassPermissions\} onBypass=\{setBypassPermissions\}/g)).toHaveLength(2)
    // A picked agent takes the place of every field an account's session has (account, profile, roll, schedule)
    expect(dialog).toMatch(/\) : agentChosen && kind === 'terminal' && onAgentTerminal \? \(\s*<AgentTerminalStart/)
    // F5: no agent terminal session is listed to open again (see the test below for why none is lost)
    expect(dialog).not.toContain('reopenableAgentRows')
    // Chat is held while an agent starts, and offered when the Host has proc or agent sessions (R14)
    expect(dialog).toContain('disabled={!chatOffered || agentStarting}')
    expect(app).toMatch(/onAgentTerminal=\{\(tab\) => \{[\s\S]*?openAgentTerminal\(tab, pending\)/)
    expect(app).toContain('updateAgentTabs((prev) => openAgentTerminalTab(prev, next))')
    expect(app).toContain('place(layoutRef.current, next.sessionId, splitDir, null, background)')
    // A tab is named as a Claude tab is (2026-12-16), an agent terminal's and an ACP chat's alike, with the agent's logo
    expect(grid).toContain('...agentTabDraw(g),')
    expect(grid).toContain('title: agentTabTitle(a),')
    expect(grid).toContain('logo: agentBadgeKindOf(a.agentId),')
    // Its colour is its registration's, as a Claude tab's is its account's; a session with none left keeps the grey
    expect(grid).toContain('color: agentColorOf(agentRegistrations, g.registration) ?? REMOTE_TAB_COLOR,')
    expect(grid).toContain('color: agentColorOf(agentRegistrations, a.registration) ?? REMOTE_TAB_COLOR,')
    expect(app).toContain('agentRegistrations={agentRegs}')
    expect(grid).not.toContain('session.pick.agentAccount')
  })

  it('takes agent terminals back on mount and follows main’s two events, by id', () => {
    expect(app).toContain('window.api.agentTerminal.list()')
    expect(app).toContain("window.api.on('agentTerminal:created'")
    expect(app).toContain("window.api.on('agentTerminal:state'")
    // A state can come before its session's tab: it is kept by id, with the name an earlier push carried
    expect(app).toContain('...(s.customTitle === undefined && held?.customTitle !== undefined ? { customTitle: held.customTitle } : {})')
    // A tab open for the session mounts its terminal again on the new pty; one with none gets a tab in the background
    expect(app).toMatch(/if \(open\) \{[\s\S]*?void readAgentBody\(info\.id, true\)[\s\S]*?\} else void openHeldAgentTerminalRef\.current\(info\.id, true\)/)
  })

  // Final review, Important 1: a tab adopted after startup, or one whose session a pty came back for, reads its row
  it('reads the row of a tab adopted after startup, and of an open tab whose pty came back, through the tab\u2019s route', () => {
    expect(app).toContain('const readAgentTabRow = async (id: string, route: string): Promise<void> => {')
    const read = app.slice(app.indexOf('const readAgentTabRow = async'), app.indexOf('const readAgentTabRow = async') + 700)
    expect(read).toContain('await readAgentRow(localAcpCall(route), id)')
    // A tab closed meanwhile takes nothing, and a failed read leaves the tab and says nothing
    expect(read).toMatch(/if \(!agentTabsRef\.current\.some\(\(a\) => a\.sessionId === id\)\) return/)
    expect(read).toContain('if (row) takeAgentRow(row)')
    expect(read).not.toContain('toast')
    const held = app.slice(app.indexOf('const openHeldAgentTerminal = async'), app.indexOf('const openHeldAgentTerminalRef'))
    expect(held).toMatch(/openAgentTerminal\(tab, null, background\)\s*void readAgentTabRow\(id, tab\.route\)/)
    const created = app.slice(app.indexOf("window.api.on('agentTerminal:created'"), app.indexOf("window.api.on('agentTerminal:state'"))
    expect(created).toContain('const open = agentTabsRef.current.find((a) => a.sessionId === info.id)')
    expect(created).toContain('void readAgentTabRow(info.id, open.route)')
  })

  it('never ends an agent through terminal.close: a tab’s close stops it through sessions-stop, as a Claude tab’s close ends its session', () => {
    const close = app.slice(app.indexOf('if (isAgentTerminalId(ref.id)) {'), app.indexOf('closeSession(ref.id)\n  }'))
    expect(close).toContain('void closeAgentTerminal(localAcpCall(agent.route), agent)')
    const end = app.slice(app.indexOf('const endAgentTab = async'), app.indexOf('/** A file tab closes through its existing path'))
    expect(end).toContain('await endAgentTerminal(localAcpCall(agent.route), agent, (m) => tm(m) ?? \'\')')
    for (const text of [close, end]) {
      expect(text).not.toContain('terminal.close')
      expect(text).not.toContain('sessions.kill')
    }
    expect(pane).not.toContain('terminal.close')
  })

  // Final review, Important 1: End session's refused stop (main not knowing the folder the tab's calls go through, a failed
  // call) keeps the tab, with the refusal in its head row and End beside it. A tab's close no longer waits for the stop
  // (round 3, G5: as a Claude/Codex terminal tab's close), so this is End's alone.
  it('an End whose stop is refused keeps the tab, says why in its head row, and End there tries again', async () => {
    const live = agentTerminalTabOf(ROW, AGT, 'D:/project')
    let tabs = openAgentTab([], live)
    let tree = placeTab(null, sessionTab(AGT)).root
    // main refuses the folder (FOLDER_UNKNOWN), as it did with no project open
    vi.stubGlobal('window', { api: { orch: { command: vi.fn(async () => Promise.reject(new Error(translate('en', 'files.error.pathNotAllowed')))) } } })
    const said = await endAgentTerminal(localAcpCall(live.route), live, (m) => translate('en', m.key, m.params))
    expect(said).toBe(translate('en', 'acp.session.folderUnknown'))
    // As endAgentTab does: the tab is dropped only on null
    if (said === null) tabs = []
    expect(tabs).toEqual([live])
    expect(leaves(tree).flatMap((l) => l.tabIds)).toEqual([sessionTab(AGT)])
    let errors: Record<string, string> = agentEndErrorsOf({ [AGT]: said! }, tabs)
    bodies.length = 0
    const html = renderToStaticMarkup(
      React.createElement(AgentTerminalPane, { tab: live, body: { buffer: '', gen: 0 }, active: true, onOpenUrl: () => {}, onOpenFile: () => {}, endError: errors[AGT], onEnd: () => {} })
    )
    expect(html).toContain(translate('en', 'acp.session.folderUnknown'))
    expect(html).toContain('>agentTerminal.end</button>')
    expect(html).not.toContain('agentTerminal.resume')
    // Its terminal stays: the agent still runs
    expect(bodies).toHaveLength(1)
    // End pressed again, and the Host stops it this time: the tab goes
    vi.stubGlobal('window', { api: { orch: { command: vi.fn(async () => ({ status: 200, body: { stopped: true, via: 'killed' } })) } } })
    if ((await endAgentTerminal(localAcpCall(live.route), live, (m) => translate('en', m.key, m.params))) === null) {
      tabs = tabs.filter((a) => a.sessionId !== AGT)
      tree = placeTab(tree, 'session:other').root
    }
    expect(tabs).toEqual([])
    errors = agentEndErrorsOf(errors, tabs)
    expect(errors).toEqual({})
    // Once the session ended, what its end was refused for is no longer said, and Resume is offered
    const ended = renderToStaticMarkup(
      React.createElement(AgentTerminalPane, { tab: { ...live, alive: false }, body: undefined, active: true, onOpenUrl: () => {}, onOpenFile: () => {}, endError: 'old words', onEnd: () => {} })
    )
    expect(ended).not.toContain('old words')
    expect(ended).not.toContain('>agentTerminal.end</button>')
    expect(ended).toContain('>agentTerminal.resume</button>')
  })

  // Round 3 fix round, H7 (review Minor 5): an End under way when its tab was closed puts nothing on screen once refused:
  // the close has gone on to end it in the background (G5), so the refusal is logged as the close's would be
  it('an End refused after its tab closed says nothing on screen and is logged', () => {
    const end = app.slice(app.indexOf('const endAgentTab = async'), app.indexOf('/** A file tab closes through its existing path'))
    const gone = end.indexOf('if (!agentTabsRef.current.some((a) => a.sessionId === id))')
    expect(gone).toBeGreaterThan(end.indexOf('if (said !== null) {'))
    expect(gone).toBeLessThan(end.indexOf('toast.error(said)'))
    expect(end).toContain("console.warn('agent terminal end: the session was not ended', said)")
  })

  it('is wired: one end for the tab menu and the head row, kept apart per session, the tab kept', () => {
    const end = app.slice(app.indexOf('const endAgentTab = async'), app.indexOf('/** A file tab closes through its existing path'))
    expect(end).toContain('const endAgentTab = async (agent: AgentTerminalTab): Promise<void> => {')
    expect(end).toContain('if (agentEnding.current.has(id)) return')
    expect(end).toContain('setAgentEndErrors((prev) => ({ ...prev, [id]: said }))')
    // Round 3, G5: the close is no longer one of its callers, so it never drops the tab
    expect(end).not.toContain('dropAgentTab')
    expect(app).toContain('onSelect: () => void endAgentTab(agentTerm)')
    expect(app).toContain('useEffect(() => setAgentEndErrors((prev) => agentEndErrorsOf(prev, agentTabs)), [agentTabs])')
    expect(app).toContain('agentEndErrors={agentEndErrors}')
    expect(app).toContain('onAgentEnd={(a) => void endAgentTab(a)}')
    expect(grid).toContain('endError={agentEndErrors[a.sessionId] ?? null}')
    expect(grid).toContain('onEnd={onAgentEnd ? () => onAgentEnd(a) : undefined}')
    // F5: New Session lists none to open again, so it is told none of the open tabs
    expect(app).not.toContain('openAgentIds')
  })

  // F5 (the person's answer "둘 다 빼기"): with New Session's two lists gone, no agent terminal session is lost, as no Claude
  // session is. A running one always has a tab: main takes the pty of every session the Host starts or keeps (a start, a
  // resume, a reconnect's sweep) and a session with no tab gets one; a restart's sync does the same. A tab's close ends the
  // session in the background, as a Claude/Codex terminal tab's close kills its session (round 3, G5): one whose end failed
  // comes back as a background tab at the next start. An ended session is continued from its conversation's history row
  // (세션 이어하기).
  it('leaves no running agent terminal session without a tab, and one whose close did not end it comes back in the background', () => {
    expect(app).toMatch(/window\.api\.on\('agentTerminal:created', \(info\) => \{[\s\S]*?\} else void openHeldAgentTerminalRef\.current\(info\.id, true\)/)
    expect(app).toContain('} else await openHeldAgentTerminal(h.id, true, h)')
  })

  // Round 3, G5 (as G1 for a chat tab, App.acpSessions.test.ts): an agent terminal tab's close is a Claude terminal tab's
  // close at c102087c (closeSession): the tab goes at once and the session ends in the background. A refusal, or a Host
  // that cannot be reached, is logged and costs the tab nothing, and nothing new is said on screen. One ending already
  // (its End session pressed) is not stopped again; an ended one's tab is only dropped.
  it('drops the tab at once and ends the session in the background, logging what failed', () => {
    const close = app.slice(app.indexOf('if (isAgentTerminalId(ref.id)) {'), app.indexOf('closeSession(ref.id)', app.indexOf('if (isAgentTerminalId(ref.id)) {')))
    const drop = close.indexOf('dropAgentTab(ref.id, tabId)')
    // Round 3 fix round, H8 (review Minor 6): whatever the tab last heard of it, as c102087c's closeSession always kills, so
    // a session the Host still holds is not brought back as a background tab by its next pty (agentTerminal:created)
    const stop = close.indexOf('if (agent && !agentEnding.current.has(ref.id))')
    expect(drop).toBeGreaterThan(0)
    expect(stop).toBeGreaterThan(drop)
    expect(close).not.toContain('alive')
    expect(close).toContain("void closeAgentTerminal(localAcpCall(agent.route), agent).then((failed) => failed !== null && console.warn('agent terminal close: the session was not ended', failed))")
    expect(close).not.toContain('endAgentTab')
    expect(close).not.toContain('toast')
    expect(close).not.toContain('setAgentEndErrors')
  })

  it('records each open agent tab with the layout and brings back the ones the Host still lists', () => {
    expect(app).toContain('agentTerminals: savedAgentTerminalTabs(agentTabs)')
    // Saved again when what is recorded of them changes, not at each state push
    expect(app).toContain('const savedAgentKey = JSON.stringify(savedAgentTerminalTabs(agentTabs))')
    expect(app).toContain('browserTabs, pluginTabs, savedAgentKey])')
    expect(app).toContain('const agents = restoredAgentTerminalTabs(saved, kept)')
    // Task 9 review, minor 2: a restored tab neither main holds nor the Host could list shows as ended, with Resume, and
    // is live again once main takes its pty back
    expect(app).toContain('agentTabAfterSync(a, heldIds.has(a.sessionId), listed.get(a.route) ?? null)')
    expect(app).toContain('withAgentHeld(a, info.id)')
  })

  // Release step 9: a Host restart re-arms an Antigravity terminal's limit wait without telling this app, so a restored tab
  // asks for its banner; and a limit resume that stalled is told by the tab's name, not its id
  it('asks for a restored agent tab’s limit banner, and names an agent tab in a stalled toast', () => {
    expect(app).toMatch(/for \(const a of agents\) \{\s*seedSchedState\(a\.sessionId\)\s*seedRollState\(a\.sessionId\)\s*\}/)
    const stalled = app.slice(app.indexOf("if (ev.state === 'stalled') {"), app.indexOf("toast.error(t('session.toast.stalled', { title }))"))
    expect(stalled).toContain('const agentTab = agentTabsRef.current.find((a) => a.sessionId === ev.sessionId)')
    expect(stalled).toContain('(agentTab ? agentTabTitle(agentTab) : ev.sessionId)')
  })

  it('tells main the agent tab on screen, so a notification for it is held back, and opens its tab from a notification', () => {
    expect(app).toContain('window.api.notify.activeSession({ sessionId: activeRemoteKey ?? activeAgentId ?? activeAcpId ?? usageSessionId ?? null })')
    const activate = app.slice(app.indexOf("window.api.on('notify:activate'"), app.indexOf('// The looks the exit handler below has pending'))
    expect(activate).toContain('if (isAgentTerminalId(sessionId) && !agentTabsRef.current.some((a) => a.sessionId === sessionId)) return void openHeldAgentTerminalRef.current(sessionId, false)')
  })
})

describe('an agent terminal tab', () => {
  const tab = (over: Record<string, unknown> = {}) => ({ ...agentTerminalTabOf(ROW, AGT, 'D:/work'), ...over })
  const render = (t: ReturnType<typeof tab>): string => {
    const draw = agentTabDraw(t)
    return renderToStaticMarkup(
      React.createElement(WorkbenchTabs, {
        tabs: [{ tabId: t.key, kind: 'session', sessionId: t.sessionId, color: '#8a8f98', profileTooltip: null, rollTooltip: null, remote: true, ...draw }],
        activeTabId: null,
        focused: false,
        onSelect: () => {},
        onClose: () => {},
        onNew: () => {},
        onContextMenu: () => {},
        onDragTabChange: () => {},
        draggingTabId: null,
        onDropTabInBar: () => {},
        renamingTabId: null,
        onRenameStart: () => {},
        onRenameEnd: () => {},
        activeSession: null
      })
    )
  }

  it('a working state shows the spinner and a permission prompt shows the needs-you mark', () => {
    const working = render(tab({ state: 'working', title: null }))
    expect(working).toContain('class="tab-dot busy"')
    expect(working).not.toContain('needs-you')
    expect(working).toContain(`<span class="tab-title">${ROW.cwd!.split('/').pop()}</span>`)
    expect(working).not.toContain('tab-hint')
    const asking = render(tab({ state: 'waiting', prompt: 'permission' }))
    expect(asking).not.toContain('class="tab-dot busy"')
    expect(asking).toMatch(/<span class="tab-dot needs-you" title="agentTerminal\.needs\.permission" role="img" aria-label="agentTerminal\.needs\.permission"><\/span>/)
    expect(render(tab({ state: 'waiting', prompt: 'question' }))).toContain('title="agentTerminal.needs.question"')
    // A turn's end, with no prompt, is no mark
    expect(render(tab({ state: 'waiting', prompt: null }))).not.toContain('needs-you')
  })

  it('resume refused with NO_CONVERSATION shows its message', async () => {
    vi.stubGlobal('window', { api: { orch: { command: vi.fn(async () => ({ status: 409, body: { error: 'reported no conversation', code: 'NO_CONVERSATION' } })) } } })
    const ended = tab({ alive: false, state: 'unknown' })
    const r = await resumeAgentTerminal(localAcpCall(ended.route), ended)
    if (!('refusal' in r)) throw new Error('the resume was not refused')
    const words = translate('en', r.refusal.key, r.refusal.params)
    const html = renderToStaticMarkup(React.createElement(AgentTerminalHead, { tab: ended, resuming: false, error: words, onResume: () => {} }))
    expect(html).toContain('Antigravity (work) reported no conversation for this session, so there is none to resume. Start a new session.')
    expect(html).toContain('>agentTerminal.resume</button>')
    // The pane words a refusal through the same function, and shows it in its head. Since model profiles (d150115a1) it
    // also hands the function the dialog that asks about a changed profile, and a canceled dialog says nothing; a refusal
    // is shown as before
    expect(pane).toContain('const r = await resumeAgentTerminal(localAcpCall(tab.route), tab, (d) => confirmModelChange(d, t))')
    expect(pane).toContain('onRow?.(r.row)')
    expect(pane).toContain("else if ('refusal' in r) setError(tm(r.refusal))")
  })

  it('offers Resume only once the session ended', () => {
    const html = renderToStaticMarkup(React.createElement(AgentTerminalHead, { tab: tab({ alive: true }), resuming: false, error: null, onResume: () => {} }))
    expect(html).not.toContain('agentTerminal.resume')
  })

  // Task 9 review, Important 1: a reconnect's sweep mounts an agent tab's terminal again; in a pane the person is not in,
  // or while they type elsewhere, it must not take the keyboard (a waiting permission prompt would take their keys)
  it('a terminal mounted again in a pane that is not active does not take the keyboard; the first one in the active pane does', () => {
    const draw = (active: boolean, gen: number): Record<string, unknown> => {
      bodies.length = 0
      renderToStaticMarkup(
        React.createElement(AgentTerminalPane, { tab: tab(), body: { buffer: '', gen }, active, onOpenUrl: () => {}, onOpenFile: () => {} })
      )
      return bodies[bodies.length - 1]
    }
    expect(draw(false, 1)).toMatchObject({ id: AGT, focusOnMount: false })
    expect(draw(false, 0)).toMatchObject({ focusOnMount: false })
    expect(draw(true, 0)).toMatchObject({ focusOnMount: true })
    // A reconnect while the person looks at it, typing elsewhere: no
    expect(draw(true, 1)).toMatchObject({ focusOnMount: false })
    // The app holding focus back (a tab it closed beside this one)
    holdActivationFocus()
    expect(draw(true, 0)).toMatchObject({ focusOnMount: false })
    holdActivationFocus(0)
    // Only a Resume pressed in this pane brings the keyboard to the terminal it starts
    expect(pane).toContain('if (\'row\' in r) {')
    expect(pane).toContain('setResumedHere(true)')
  })

  it('draws its own terminal by the session id, mounted for the tab’s life once its replay was read', () => {
    expect(pane).toMatch(/<TerminalBody\s+key=\{`\$\{tab\.termId\}:\$\{body\.gen\}`\}\s+id=\{tab\.termId\}\s+initialBuffer=\{body\.buffer\}/)
    expect(grid).toContain('<AgentTerminalPane')
    expect(grid).toContain('body={agentBodies[a.sessionId]}')
  })
})

describe('the words an agent terminal tab gives a send that cannot land and a held Enter', () => {
  const afterOf = (marker: string, len: number): string => {
    const i = app.indexOf(marker)
    expect(i, marker).toBeGreaterThan(-1)
    return app.slice(i, i + len)
  }

  it('deliverAgentSend refuses a statusless session at once with its own words, never held', () => {
    const deliver = afterOf('const deliverAgentSend = async', 700)
    expect(deliver).toMatch(/if \(target\.now === 'none'\) \{\s*agentSendSaidRef\.current\.set\(id, t\('context\.preview\.agentNoStatus'\)\)\s*return 'gone'\s*\}\s*if \(target\.now !== 'free'\) return target\.now/)
    // Both ways in hand a statusless target to the hold as free, so it is refused by the delivery and not shown as held
    expect(app).toContain("agentSendHold.send(sessionId, { text, submit: true }, target.now === 'free' || target.now === 'none')")
    expect(app).toContain("agentSendHold.send(sessionId, { text: p.text, submit: false }, target.now === 'free' || target.now === 'none')")
  })

  it('the held-Enter toast is shown only for an agent terminal tab, and the banner state is kept as before', () => {
    const on = afterOf("window.api.on('session:schedState'", 1100)
    expect(on).toContain('const held = ev.typedHeld === true && isAgentTerminalId(ev.sessionId) ? agentTabsRef.current.find((a) => a.sessionId === ev.sessionId) : undefined')
    // It names the tab, as the tab bar does, so two agent tabs tell which input holds the text
    expect(on).toContain("toast.info(tRef.current('context.preview.agentTypedHeld', { name: agentTabTitle(held) }))")
    expect(on).toContain('setSchedStates((prev) => {')
  })

  it('both strings are in all four languages', () => {
    for (const lang of ['en', 'ko', 'ja', 'es'] as const) {
      for (const key of ['context.preview.agentNoStatus', 'context.preview.agentTypedHeld'] as const) {
        expect(translate(lang, key), `${lang} ${key}`).not.toBe(key)
        expect(translate(lang, key)).not.toMatch(/CLI/)
      }
    }
    for (const lang of ['en', 'ko', 'ja', 'es'] as const) expect(translate(lang, 'context.preview.agentTypedHeld', { name: 'Zed' }), lang).toContain('Zed')
    expect(translate('ko', 'context.preview.agentNoStatus')).toBe('이 세션은 상태를 알려 주지 않아 앱에서 보낼 수 없습니다. 터미널에 직접 입력하세요.')
  })
})
