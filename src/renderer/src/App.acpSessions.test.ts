import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring of the ACP agent sessions (S5 Task 11, fix
// round 1) is pinned by its text, as the other App.*.test.ts files pin theirs. The logic itself is lib/acpSessions.ts's
// and lib/restoreLayout.ts's, tested there. Mutation: watch only while a tab is open, open nothing for a notification on
// a session with no tab, drop saved ACP tabs at a restart, or end a Runtime's disconnected session from nowhere, and
// this fails.
const dir = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(dir, 'App.tsx'), 'utf8')
const card = readFileSync(path.join(dir, 'components/conversation/ChatRequestCard.tsx'), 'utf8')
const remotePane = readFileSync(path.join(dir, 'components/conversation/RemoteConversationPane.tsx'), 'utf8')
const conversationPane = readFileSync(path.join(dir, 'components/conversation/ConversationPane.tsx'), 'utf8')
const grid = readFileSync(path.join(dir, 'components/PaneGrid.tsx'), 'utf8')
const css = readFileSync(path.join(dir, 'styles.css'), 'utf8')
const ruleOf = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`)
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
}

describe('App.tsx and the Host’s ACP agent sessions', () => {
  it('watches every ACP session while the Host holds them, a tab open or not, through each tab’s folder and the project', () => {
    expect(src).toContain('const acpWatchOn = acpHostOn || acpTabs.length > 0')
    expect(src).toMatch(/const acpHostOn = hostStatus\?\.connected === true && hostStatus\.features\.includes\(HOST_FEATURE_ACP_SESSIONS\)/)
    const watch = src.slice(src.indexOf('watchAcpSessions({'), src.indexOf('ACP_WATCH_MS', src.indexOf('watchAcpSessions({')))
    expect(watch).toContain('routes: [acpRouteRef.current ?? \'\']')
    expect(watch).toContain('acpKnownRef.current = known')
    expect(watch).toMatch(/onWaiting: \(row, route\) => window\.api\.notify\.remoteWaiting\(\{ key: row\.id, title: acpTabTitle\(acpTabOf\(row, route\)\) \}\)/)
  })

  it('opens a tab for a notification on a session that has none', () => {
    const activate = src.slice(src.indexOf("window.api.on('notify:activate'"), src.indexOf('// The looks the exit handler below has pending'))
    expect(activate).toContain('const acp = acpTabToOpen(sessionId, new Set(acpTabsRef.current.map((a) => a.id)), acpKnownRef.current)')
    expect(activate).toContain('if (acp) return openAcpSessionRef.current(acp)')
  })

  it('records each open ACP tab with the layout and brings back the ones the Host still lists', () => {
    expect(src).toContain('acp: savedAcpTabs(acpTabs)')
    expect(src).toContain('const acp = restoredAcpTabs(saved, kept)')
    expect(src).toContain('if (acp.length > 0) setAcpTabs((prev) => [...prev, ...acp.filter((a) => !prev.some((x) => x.id === a.id))])')
  })

  it('ends a session from its tab’s menu by its lifecycle, this computer’s and a Runtime’s alike', () => {
    expect(src).toContain('disabled: !canEndAcp(acpTab.lifecycle)')
    expect(src).toContain('disabled: !canEndAcp(remoteAcp.lifecycle) || remoteReadOnly(remoteAcp.runtimeId)')
  })

  it('calls a tab’s session through the folder its row was reached through, never the session’s own', () => {
    expect(src).toContain('localAcpCall(acpTab.route)')
    expect(src).not.toContain('localAcpCall(acpTab.cwd)')
    expect(grid).toContain('call={localAcpCall(a.route)}')
    expect(grid).not.toContain('localAcpCall(a.cwd)')
  })

  // Fix round 1, minor 6: a card's answer that was not taken is not a failed turn
  it('words a card’s refused answer as such', () => {
    // A Claude or Codex card words it as before c102087c6; an agent session's card (agentSession) words it as an answer
    expect(card).toContain('t("chat.notice.error", { message: errorMessageOf(err) })')
    expect(card).toContain('const errorMessageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));')
    expect(card.match(/agentSession \? \(tm\(answerFailedMessage\(err\)\) \?\? ""\)/g)).toHaveLength(2)
    expect(card).not.toMatch(/agentName \?/)
    expect(remotePane).toContain('agentSession={acp}')
    expect(conversationPane).not.toContain('agentSession')
  })
})

// The app check (task 11): an ACP tab struck through while it starts (D3), and a head row that spilled out of a narrow
// pane over the next one (D2)
// G1 (fix round 2): an ACP session's tab closes as a Claude/Codex tab closes at c102087c (closeSession): the tab goes at once
// and the session ends in the background. A refusal, or a Host that cannot be reached, is logged and costs the tab nothing,
// and nothing new is said on screen. One ending or ended already is not stopped again.
describe('closing an ACP session’s tab', () => {
  it('drops the tab at once and ends the session in the background, logging what failed', () => {
    const close = src.slice(src.indexOf('if (isAcpSessionId(ref.id)) {'), src.indexOf('if (isAgentTerminalId(ref.id)) {'))
    expect(close).toContain('acpTabbedRef.current.add(ref.id)')
    const drop = close.indexOf('dropAcpTab(ref.id, tabId)')
    const stop = close.indexOf('if (acp && canEndAcp(acp.lifecycle))')
    expect(drop).toBeGreaterThan(0)
    expect(stop).toBeGreaterThan(drop)
    expect(close).toContain("void closeAcpSession(localAcpCall(acp.route), acp.id).then((failed) => failed !== null && console.warn('ACP session close: the session was not ended', failed))")
    expect(close).not.toContain('toast')
    expect(src).not.toContain('const endAcpTab')
    const dropFn = src.slice(src.indexOf('const dropAcpTab = '), src.indexOf('\n  }\n', src.indexOf('const dropAcpTab = ')))
    expect(dropFn).toContain('setAcpTabs((prev) => prev.filter((a) => a.id !== id))')
    expect(dropFn).toContain('setAcpStatus(({ [id]: _s, ...rest }) => rest)')
    expect(dropFn).toContain('dropTabFromTree(tabId)')
  })

  // At c102087c a Claude tab had no End session; a Runtime's session had 세션 종료 (confirm, stop, the tab stays). An ACP
  // tab's End session keeps that shape: it is not the close.
  it('keeps End session as it was: asked first, the tab stays', () => {
    const end = src.slice(src.indexOf('const endAcpSession = async'), src.indexOf('const stopRemoteSession = async'))
    expect(end).toContain('await confirmModal(')
    expect(end).toContain("const r = await call('sessions-stop', { id })")
    expect(end).not.toContain('dropAcpTab')
  })
})

// G2 (fix round 2): an ACP session started from a shell or by an agent gets a tab in the background from the 3 s look, as a
// Claude/Codex session gets one through session:created; each at most once, never one this window had a tab for (closed
// ones included), never an ended one, and only once the restore has said which tabs come back.
describe('an ACP session started elsewhere', () => {
  it('gets a background tab from the look, once, and never one the window had', () => {
    expect(src).toContain('const acpTabbedRef = useRef(new Set<string>())')
    const watch = src.slice(src.indexOf('watchAcpSessions({'), src.indexOf('}, [acpWatchOn])'))
    expect(watch).toContain('if (!stopped && layoutRestoredRef.current) for (const tab of acpTabsToAdopt(known, acpTabbedRef.current)) openAcpSessionRef.current(tab, null, true)')
    const open = src.slice(src.indexOf('const openAcpSession = '), src.indexOf('const openAcpSessionRef'))
    expect(open).toContain('acpTabbedRef.current.add(tab.id)')
    expect(open).toContain('place(layoutRef.current, tab.id, splitDir, null, background)')
    // The restored tabs are the window's too
    expect(src).toContain('for (const a of acp) acpTabbedRef.current.add(a.id)')
  })
})

describe('an ACP session’s tab and head row', () => {
  it('strikes a tab through only once its session ended, a Runtime’s ACP tab too', () => {
    expect(grid).toContain('exited: acpTabEnded(a.lifecycle, a.alive)')
    expect(grid).toContain('exited: isAcpSessionId(r.sessionId) ? acpTabEnded(r.lifecycle, r.alive) : !r.alive')
    expect(grid).not.toContain('exited: !a.alive')
  })

  it('keeps the head row inside its pane at a narrow width, as the other pane bars do', () => {
    // A Claude or Codex head and button are the rules of c102087c6, untouched
    expect(ruleOf('.remote-chat-head')).toBe(
      '\n.remote-chat-head { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-bottom: 1px solid var(--line-soft); font-size: 12px; color: var(--text-dim); '
    )
    expect(ruleOf('.remote-chat-button')).toBe('\n.remote-chat-button { font-size: 12px; padding: 2px 8px; ')
    expect(css).not.toContain('\n.remote-chat-head > * {')
    // The wrap sits on the two agent heads only
    // and the comment that says it wraps sits above the rule that wraps, not above the Claude and Codex rule
    const wrapNote = css.indexOf("/* An ACP or agent terminal session's head row: in a narrow pane it wraps")
    expect(wrapNote).toBeGreaterThan(-1)
    expect(css.indexOf('\n.remote-chat-head.acp-chat-head, .remote-chat-head.agent-terminal-head {')).toBeGreaterThan(wrapNote)
    expect(css.indexOf('\n.remote-chat-head {')).toBeLessThan(wrapNote)
    expect(css).not.toContain("/* A session's head row: in a narrow pane")
    const agentHead = ruleOf('.remote-chat-head.acp-chat-head, .remote-chat-head.agent-terminal-head')
    expect(agentHead).toContain('flex-wrap: wrap')
    expect(agentHead).toContain('gap: 6px 8px')
    expect(agentHead).toContain('min-width: 0')
    // Its name, label, model and notes shrink and break inside the row rather than push it wider
    const kids = ruleOf('.remote-chat-head.acp-chat-head > *, .remote-chat-head.agent-terminal-head > *')
    expect(kids).toContain('min-width: 0')
    expect(kids).toContain('overflow-wrap: anywhere')
    expect(ruleOf('.remote-chat-head.acp-chat-head .remote-chat-button, .remote-chat-head.agent-terminal-head .remote-chat-button')).toContain('max-width: 100%')
    expect(remotePane).toContain('className={acp ? "remote-chat-head acp-chat-head" : "remote-chat-head"}')
  })
})

// Release step 7, Task 2: an Antigravity or OpenCode tab, terminal or chat, is renamed as a Claude tab is: the menu's
// 이름 변경 sits where a Claude tab has it and opens the same editor; its end is the Host's `agent-rename` through the folder
// the tab's calls go through, and a refusal is a toast. A Claude tab's menu item and its rename through main are as before.
// A chat tab on screen holds its desktop notification back, as an agent terminal's does.
describe('renaming an agent session’s tab', () => {
  const menu = src.slice(src.indexOf('const tabRef = parseTab(tid)'), src.indexOf("label: t('session.pane.splitRight')"))

  it('offers 이름 변경 first on a local session’s tab and an agent session’s, never a Runtime’s', () => {
    expect(menu).toContain('const isSession = tabRef?.kind === \'session\' && !remote && !acpTab && !agentTerm')
    expect(menu).toContain("...(isSession || acpTab || agentTerm\n                ? ([\n                    {\n                      label: t('session.tab.rename'),\n                      onSelect: () => setRenamingTabId(tid)\n                    },\n                    'separator'")
    // Before the end items, where a Claude tab has it
    const rename = menu.indexOf("label: t('session.tab.rename')")
    expect(rename).toBeGreaterThan(0)
    expect(menu.indexOf("label: t('acp.session.end')")).toBeGreaterThan(rename)
    expect(menu.indexOf("label: t('agentTerminal.end')")).toBeGreaterThan(rename)
  })

  it('ends an agent tab’s rename at the Host, and a Claude tab’s through main as before', () => {
    const end = src.slice(src.indexOf('const endTabRename = '), src.indexOf('const activeTabId = '))
    const agent = end.indexOf('if (renameAgentTab(ref.id, title)) return')
    expect(agent).toBeGreaterThan(0)
    expect(end.indexOf('void window.api.sessions.rename(ref.id, title).then((next) => {')).toBeGreaterThan(agent)
    expect(end).toContain('setSessions((prev) => prev.map((s) => (s.id === ref.id ? { ...s, title: next } : s)))')
    const fn = src.slice(src.indexOf('const renameAgentTab = '), src.indexOf('\n  }\n', src.indexOf('const renameAgentTab = ')))
    expect(fn).toContain('const term = agentTabsRef.current.find((a) => a.sessionId === id)')
    expect(fn).toContain('const chat = term ? undefined : acpTabs.find((a) => a.id === id)')
    // Text left as the editor started is no rename
    expect(fn).toContain('if (title.trim() === agentRenameValue(tab).trim()) return true')
    expect(fn).toContain('const call = localAcpCall(tab.route)')
    expect(fn).toContain('renameAgentSession(call, id, title, ')
    expect(fn).toContain("toast.error(t('session.tab.renameFailed', { error: r.error }))")
    // Fix round 1: a tab opened from a named row holds the name as its title, so a clear reads the session's own once
    expect(fn).toContain('const own = customTitle === null ? await agentTitleAfterClear(call, id, tab) : undefined')
    expect(fn).toContain('mapAgentTabs((a) => (a.sessionId === id ? withAgentName(a, customTitle, own) : a))')
    expect(fn).toContain('setAcpTabs((prev) => prev.map((a) => (a.id === id ? withAgentName(a, customTitle, own) : a)))')
  })

  it('keeps the name main last pushed for an agent terminal through a push without it', () => {
    const state = src.slice(src.indexOf("window.api.on('agentTerminal:state'"), src.indexOf('applyAgentState(s)', src.indexOf("window.api.on('agentTerminal:state'")))
    expect(state).toContain('customTitle: held.customTitle')
  })

  // Fix round 1: the name is kept with the layout (lib/restoreLayout.ts), and a chat tab's rename writes the layout as an
  // agent terminal tab's does
  it('writes the layout when a chat tab’s record changes, its name included', () => {
    expect(src).toContain('const savedAgentKey = JSON.stringify(savedAgentTerminalTabs(agentTabs)) + JSON.stringify(savedAcpTabs(acpTabs))')
    expect(src).toContain('browserTabs, pluginTabs, savedAgentKey])')
  })

  it('tells main the chat tab on screen, so its notification is held back', () => {
    expect(src).toContain('const activeAcpId = activeSessionId && isAcpSessionId(activeSessionId) ? activeSessionId : null')
    expect(src).toContain('window.api.notify.activeSession({ sessionId: activeRemoteKey ?? activeAgentId ?? activeAcpId ?? usageSessionId ?? null })')
    expect(src).toContain('}, [usageSessionId, activeRemoteKey, activeAgentId, activeAcpId])')
  })
})
