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
    expect(card).toContain('toast.error(tm(answerFailedMessage(err)) ?? "")')
    expect(card).not.toContain('chat.notice.error')
  })
})

// The app check (task 11): an ACP tab struck through while it starts (D3), and a head row that spilled out of a narrow
// pane over the next one (D2)
// F5: New Session lists no ACP session to open again, so a tab's close ends its session as a Claude/Codex chat tab's
// close does, and the tab goes only once the Host says it ended; a closed one's tab is only dropped
describe('closing an ACP session’s tab', () => {
  it('ends the session first, as a Claude/Codex tab’s close does, and drops the tab only once it ended', () => {
    const close = src.slice(src.indexOf('if (isAcpSessionId(ref.id)) {'), src.indexOf('if (isAgentTerminalId(ref.id)) {'))
    // One ending or ended already (canEndAcp false) has nothing left to end: its tab is only dropped
    expect(close).toContain('if (acp && canEndAcp(acp.lifecycle)) void endAcpTab(acp, tabId)')
    expect(close).toContain('else dropAcpTab(ref.id, tabId)')
    expect(close).not.toContain('setAcpTabs(')
    const end = src.slice(src.indexOf('const endAcpTab = async'), src.indexOf('\n  }\n', src.indexOf('const endAcpTab = async')))
    expect(end).toContain('if (acpEnding.current.has(acp.id)) return')
    expect(end).toContain('const said = await closeAcpSession(localAcpCall(acp.route), acp, (m) => tm(m) ?? \'\')')
    expect(end).toContain('if (said !== null) toast.error(said)')
    expect(end).toContain('else dropAcpTab(acp.id, tabId)')
    const drop = src.slice(src.indexOf('const dropAcpTab = '), src.indexOf('\n  }\n', src.indexOf('const dropAcpTab = ')))
    expect(drop).toContain('setAcpTabs((prev) => prev.filter((a) => a.id !== id))')
    expect(drop).toContain('setAcpStatus(({ [id]: _s, ...rest }) => rest)')
    expect(drop).toContain('dropTabFromTree(tabId)')
  })
})

describe('an ACP session’s tab and head row', () => {
  it('strikes a tab through only once its session ended, a Runtime’s ACP tab too', () => {
    expect(grid).toContain('exited: acpTabEnded(a.lifecycle, a.alive)')
    expect(grid).toContain('exited: isAcpSessionId(r.sessionId) ? acpTabEnded(r.lifecycle, r.alive) : !r.alive')
    expect(grid).not.toContain('exited: !a.alive')
  })

  it('keeps the head row inside its pane at a narrow width, as the other pane bars do', () => {
    const head = ruleOf('.remote-chat-head')
    expect(head).toContain('flex-wrap: wrap')
    expect(head).toContain('min-width: 0')
    expect(ruleOf('.remote-chat-button')).toContain('max-width: 100%')
    // Its name, label, model and notes shrink and break inside the row rather than push it wider
    expect(ruleOf('.remote-chat-head > *')).toContain('min-width: 0')
    expect(ruleOf('.remote-chat-head > *')).toContain('overflow-wrap: anywhere')
  })
})
