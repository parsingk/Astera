// Sandbox design §6: the tab of a session that runs in its CLI's sandbox (SessionInfo.sandboxed) shows a small marker,
// titled so a hover says what it means; every other tab draws as before.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { t as translate, LANGS } from '../../../core/i18n'
import { WorkbenchTabs, type WorkbenchTab } from './WorkbenchTabs'
import { renamesOnDoubleClick } from './tabStrip'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const here = path.dirname(fileURLToPath(import.meta.url))

const session = (over: Partial<Extract<WorkbenchTab, { kind: 'session' }>> = {}): WorkbenchTab => ({
  tabId: 'session:s1',
  kind: 'session',
  sessionId: 's1',
  title: 'Worker',
  color: '#888',
  busy: false,
  exited: false,
  rollTooltip: null,
  profileTooltip: null,
  ...over
})

const render = (tabs: WorkbenchTab[]): string =>
  renderToStaticMarkup(
    React.createElement(WorkbenchTabs, {
      tabs,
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

describe('the sandbox marker on a session tab', () => {
  it('marks a sandboxed session’s tab, titled by session.tab.sandboxed', () => {
    const html = render([session({ sandboxKind: 'sandbox' })])
    // Drawn like the rolling marker: a small icon, titled
    expect(html).toMatch(/<span class="tab-sandbox" title="session\.tab\.sandboxed"><svg/)
  })

  // Task 8 fix round 1: Claude Code on Windows has deny rules only, and its tab says that, not "in the sandbox"
  it('titles a deny-rules-only session’s marker by session.tab.denyOnly', () => {
    const html = render([session({ sandboxKind: 'deny-only' })])
    expect(html).toMatch(/<span class="tab-sandbox is-deny-only" title="session\.tab\.denyOnly"><svg/)
    expect(html).not.toContain('session.tab.sandboxed')
  })

  it('draws no marker on any other tab', () => {
    expect(render([session()])).not.toContain('tab-sandbox')
    expect(render([session({ sandboxKind: undefined })])).not.toContain('tab-sandbox')
  })

  it('says what it means in every language', () => {
    const words = { ko: 'Sandbox 안에서 실행 중', en: 'Running in the sandbox', ja: 'サンドボックスで実行中', es: 'Ejecutándose en el sandbox' }
    for (const lang of LANGS) expect(translate(lang, 'session.tab.sandboxed'), lang).toBe(words[lang])
    const denyOnly = {
      ko: 'Sandbox 없음: 파일 도구만 로그인 정보 폴더를 읽지 못합니다 (셸은 제한 없음)',
      en: 'No sandbox: only the file tools cannot read the login folders (the shell is not restricted)',
      ja: 'サンドボックスなし: ファイルツールだけがログイン情報のフォルダーを読めません（シェルは制限なし）',
      es: 'Sin sandbox: solo las herramientas de archivos no pueden leer las carpetas de inicio de sesión (el shell no tiene límites)'
    }
    for (const lang of LANGS) expect(translate(lang, 'session.tab.denyOnly'), lang).toBe(denyOnly[lang])
  })

  // Sandbox follow-ups, round 2: a remote session's tab is marked the same way, from what its Runtime says of it
  it('marks a remote session’s tab as a local one', () => {
    expect(render([session({ sandboxKind: 'sandbox', remote: true })])).toMatch(/<span class="tab-sandbox" title="session\.tab\.sandboxed"><svg/)
    expect(render([session({ sandboxKind: 'deny-only', remote: true })])).toMatch(/<span class="tab-sandbox is-deny-only" title="session\.tab\.denyOnly"><svg/)
  })

  // The kind comes from the session (its manager knows the OS and the CLI), never from the renderer's own platform
  it('the pane grid hands the session’s own kind to its tab', () => {
    const grid = readFileSync(path.join(here, 'PaneGrid.tsx'), 'utf8')
    expect(grid).toContain("sandboxKind: s.sandboxed === true ? s.sandboxKind : undefined")
    // and a remote session's, from its ref (its Runtime's row, refOf)
    expect(grid).toContain("sandboxKind: r.sandboxed === true ? r.sandboxKind : undefined")
    const tabs = readFileSync(path.join(here, 'WorkbenchTabs.tsx'), 'utf8')
    expect(tabs).not.toContain('window.api.platform')
  })
})

// Task J: an agent browser tab in a sandboxed session's own partition carries a shield beside its agent tag
describe('the shield on a sandboxed agent browser tab', () => {
  const browser = (over: Partial<Extract<WorkbenchTab, { kind: 'browser' }>> = {}): WorkbenchTab => ({
    tabId: 'browser:b1',
    kind: 'browser',
    url: 'http://localhost:5173/',
    title: 'App',
    loading: false,
    agentRunning: false,
    agentSessionId: 's1',
    ...over
  })

  it('shows for a sandboxed page, titled with its own words', () => {
    expect(render([browser({ agentSandboxed: true })])).toMatch(/<span class="tab-sandbox" title="preview\.agent\.sandboxed"><svg/)
  })
  it('does not show for an unsandboxed one', () => {
    expect(render([browser({ agentSandboxed: false })])).not.toContain('tab-sandbox')
    expect(render([browser()])).not.toContain('tab-sandbox')
  })
  it('its label is in every language file', () => {
    for (const lang of LANGS) expect(translate(lang, 'preview.agent.sandboxed'), lang).not.toBe('preview.agent.sandboxed')
  })
})

// Phase 2 step 3: a plugin's panel tab shows its title, its plugin's name dimmed after it and in its tooltip
describe('a plugin panel tab', () => {
  it('draws its title and plugin, with the plugin icon', () => {
    const html = render([{ tabId: 'plugin:hello-panel:hello', kind: 'plugin', title: 'Hello', pluginName: 'Hello panel' }])
    expect(html).toContain('Hello')
    expect(html).toContain('<span class="tab-hint">Hello panel</span>')
    expect(html).toContain('title="Hello\nHello panel"')
    expect(html).toMatch(/lucide-puzzle/)
  })

  // Plugin results in tabs: a table's tab says which database it is of, its plugin in the tooltip
  it('draws what a panel said of the tab it opened in the plugin name’s place', () => {
    const html = render([{ tabId: 'plugin:db:explorer:a', kind: 'plugin', title: 'orders', hint: 'shop', pluginName: 'Database Explorer' }])
    expect(html).toContain('<span class="tab-hint">shop</span>')
    expect(html).toContain('title="orders\nshop\nDatabase Explorer"')
  })

  // Layout is not checkable without a DOM, so the rule is read from styles.css, as shrinkCss.test.ts does
  it('gives up the hint before the name when many tabs are open', () => {
    const css = readFileSync(path.join(here, '../styles.css'), 'utf8')
    expect(css).toMatch(/\.tab-hint \{ flex: 0 1000 auto;/)
  })

  // Plugin rail icons (2026-12-08): the tab wears the icon its plugin's sidebar view names, as the rail button does
  it('draws the icon its plugin names, and the puzzle for none or one Astera does not draw', () => {
    expect(render([{ tabId: 'plugin:db:explorer', kind: 'plugin', title: 'Database', pluginName: 'Database Explorer', icon: 'database' }])).toMatch(/lucide-database/)
    expect(render([{ tabId: 'plugin:db:explorer', kind: 'plugin', title: 'Database', pluginName: 'Database Explorer', icon: 'rocket' }])).toMatch(/lucide-puzzle/)
  })
})

// Release step 7, Task 2: an Antigravity or OpenCode tab, terminal (`agt_`) or chat (`acp_`), is renamed as a Claude tab
// is: a double-click or the menu opens the same editor, with the same keys. Its editor starts from the session's own name,
// never the agent's label the tab may show. A Claude tab's editor starts from its label, as before, and a Runtime's
// session is not renamed here.
describe('renaming a session tab', () => {
  const renderRenaming = (tabs: WorkbenchTab[], renamingTabId: string): string =>
    renderToStaticMarkup(
      React.createElement(WorkbenchTabs, {
        tabs,
        activeTabId: null,
        focused: false,
        onSelect: () => {},
        onClose: () => {},
        onNew: () => {},
        onContextMenu: () => {},
        onDragTabChange: () => {},
        draggingTabId: null,
        onDropTabInBar: () => {},
        renamingTabId,
        onRenameStart: () => {},
        onRenameEnd: () => {},
        activeSession: null
      })
    )
  const agent = (over: Partial<Extract<WorkbenchTab, { kind: 'session' }>> = {}): WorkbenchTab =>
    session({ tabId: 'session:agt_0123456789ab', sessionId: 'agt_0123456789ab', title: 'astera', logo: 'opencode', renamable: true, ...over })

  it('a double-click renames a local session’s tab and an agent session’s, never a Runtime’s or another kind', () => {
    expect(renamesOnDoubleClick(session({ renamable: true }))).toBe(true)
    expect(renamesOnDoubleClick(agent())).toBe(true)
    expect(renamesOnDoubleClick(agent({ tabId: 'session:acp_0123456789ab', sessionId: 'acp_0123456789ab' }))).toBe(true)
    expect(renamesOnDoubleClick(session({ remote: true }))).toBe(false)
    expect(renamesOnDoubleClick(session())).toBe(false)
    expect(renamesOnDoubleClick({ tabId: 'file:a', kind: 'file', path: 'a', title: 'a', hint: null, dirty: false })).toBe(false)
    const tabs = readFileSync(path.join(here, 'WorkbenchTabs.tsx'), 'utf8')
    expect(tabs).toContain('onDoubleClick={renamesOnDoubleClick(tab) ? () => onRenameStart(tab.tabId) : undefined}')
  })

  it('a tab’s editor starts from its label, a Claude tab’s and an agent’s alike', () => {
    expect(renderRenaming([session({ renamable: true })], 'session:s1')).toMatch(/<input class="tab-title-edit"[^>]* value="Worker"/)
    expect(renderRenaming([agent()], 'session:agt_0123456789ab')).toMatch(/<input class="tab-title-edit"[^>]* value="astera"/)
  })

  // The person's decision for the agents' screens (2026-12-11 design, "아이콘은 실제 로고를 쓴다"), which the tab had missed:
  // its logo stands after the account's colour, which a Claude tab shows alone and which gives way to the same two marks
  it('an agent’s tab shows its colour, the spinner or the needs-you mark as a Claude tab does, with its logo after it', () => {
    const dot = '<span class="tab-dot" style="background:#888"></span>'
    expect(render([session()])).toContain(dot)
    const agy = render([agent({ logo: 'antigravity' })])
    expect(agy).toContain(`${dot}<span class="provider-badge antigravity"`)
    expect(render([agent()])).toContain(`${dot}<span class="provider-badge opencode"`)
    expect(render([agent({ exited: true })])).toContain(`${dot}<span class="provider-badge opencode"`)
    expect(render([agent({ busy: true })])).toMatch(/<span class="tab-dot busy"[^>]*><\/span><span class="provider-badge opencode"/)
    expect(render([agent({ needsYou: 'permission' })])).toMatch(/<span class="tab-dot needs-you"[^>]*><\/span><span class="provider-badge opencode"/)
    // A Claude tab has no logo, and neither has a chat whose agent is not known yet
    expect(render([session()])).not.toContain('provider-badge')
    expect(render([agent({ logo: null })])).not.toContain('provider-badge')
  })

  it('the pane grid makes a local session’s, an agent terminal’s and a chat session’s tab renamable, and not a Runtime’s', () => {
    const grid = readFileSync(path.join(here, 'PaneGrid.tsx'), 'utf8')
    const draw = grid.slice(grid.indexOf('const tabs = l.tabIds'), grid.indexOf("if (ref?.kind === 'record')", grid.indexOf('const tabs = l.tabIds')))
    const branch = (from: string, to: string): string => draw.slice(draw.indexOf(from), draw.indexOf(to, draw.indexOf(from)))
    const term = branch('if (g)', 'const a = ')
    expect(term).toContain('...agentTabDraw(g)')
    expect(term).toContain('renamable: true')
    expect(term).not.toContain('remote: true')
    const chat = branch('if (a)', 'const r = ')
    expect(chat).toContain('renamable: true')
    expect(chat).toContain('needsYou: acpTabNeedsYou(a, acpStatus[a.id])')
    expect(chat).not.toContain('remote: true')
    const runtime = branch('if (r)', 'if (!s) return null')
    expect(runtime).toContain('remote: true')
    expect(runtime).not.toContain('renamable')
    const local = draw.slice(draw.indexOf('if (!s) return null'))
    expect(local).toContain('renamable: true')
  })

  it('says a refused rename in every language', () => {
    expect(translate('ko', 'session.tab.renameFailed', { error: 'x' })).toBe('탭 이름을 바꾸지 못했습니다: x')
    for (const lang of LANGS) {
      const words = translate(lang, 'session.tab.renameFailed', { error: 'E' })
      expect(words, lang).not.toBe('session.tab.renameFailed')
      expect(words, lang).toContain('E')
      expect(words, lang).not.toMatch(/CLI/)
    }
  })
})
