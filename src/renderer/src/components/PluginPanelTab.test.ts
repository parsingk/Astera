import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PluginPanelView, PluginRemoteBand, bandShown, focusIsFree } from './PluginPanelTab'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, 'PluginPanelTab.tsx'), 'utf8')
const view = (state: Parameters<typeof PluginPanelView>[0]['state']): string =>
  renderToStaticMarkup(createElement(PluginPanelView, { state, title: 'Hello', onReopen: () => {}, onGone: () => {}, onFocus: () => {} }))

// Phase 2 step 3 (ADR-008): a plugin's panel is a <webview> guest whose src and partition are exactly what main
// answered, or a note saying why it is not shown, with a way to ask again.
describe('PluginPanelView', () => {
  it('shows the guest with exactly the page and partition main answered', () => {
    const html = view({ phase: 'shown', url: 'astera-plugin://hello-panel/ui/index.html?panel=hello&t=abc', partition: 'plugin-hello-panel' })
    expect(html).toContain('<webview')
    expect(html).toContain('src="astera-plugin://hello-panel/ui/index.html?panel=hello&amp;t=abc"')
    expect(html).toContain('partition="plugin-hello-panel"')
    // A name for the guest, so a screen reader says which panel it is (final review)
    expect(html).toContain('aria-label="Hello"')
    expect(html).not.toContain('plugin.panel.reopen')
  })

  it('says it is opening while main is asked', () => {
    const html = view({ phase: 'preparing' })
    expect(html).toContain('plugin.panel.preparing')
    expect(html).not.toContain('<webview')
  })

  it('says why a panel was refused, by its code, and offers to ask again', () => {
    for (const code of ['host', 'missing', 'disabled', 'notReady', 'noUi', 'noPanel', 'address', 'invalid', 'safeMode'] as const) {
      const html = view({ phase: 'refused', code })
      expect(html).toContain(`plugin.panel.refused.${code}`)
      expect(html).toContain('plugin.panel.reopen')
      expect(html).not.toContain('<webview')
    }
  })

  it('says the page stopped when its guest is gone, and offers to open it again', () => {
    const html = view({ phase: 'gone' })
    expect(html).toContain('plugin.panel.gone')
    expect(html).toContain('plugin.panel.reopen')
  })
})

describe('PluginPanelTab wiring', () => {
  // React.StrictMode runs the effect twice: the first answer must not mount a guest (review focus 5)
  it('prepares on mount and on each reopen, dropping an answer it no longer waits for', () => {
    expect(src).toMatch(/window\.api\.plugins\s*\.preparePanel\(pluginId, panelId, projectRoot \|\| null, placeRef\.current\)/)
    expect(src).toMatch(/if \(!current\) return/)
    expect(src).toMatch(/setState\(\{ phase: 'refused', code: r\.code \}\)/)
    expect(src).toMatch(/setState\(\{ phase: 'shown', url: r\.url, partition: r\.partition \}\)/)
    expect(src).toMatch(/return \(\) => \{\s*current = false\s*\}/)
    expect(src).toMatch(/\}, \[pluginId, panelId, projectRoot, attempt\]\)/)
  })

  // A token admits one guest once: a new answer needs a new element, never the old one pointed elsewhere
  it('gives each answered page an element of its own', () => {
    expect(src).toMatch(/<PluginGuest key=\{state\.url\}/)
  })

  // Main ends a guest's renderer when its plugin is turned off, removed or replaced (main/plugins/panelGuests.ts forget)
  // Screen check, measured: main's forget (renderer ended, then the guest closed) reaches the element as `close` and
  // `destroyed`, never as `render-process-gone`, which a page crash with its guest still there gives
  it('notices its guest is gone, and that the person moved into it', () => {
    expect(src).toMatch(/view\.addEventListener\('destroyed', ended\)/)
    expect(src).toMatch(/view\.addEventListener\('render-process-gone', gone\)/)
    expect(src).toMatch(/view\.addEventListener\('focus', focus\)/)
  })
})

// Every note a panel tab shows is worded in each language the app speaks, not left to fall back to Korean
describe('the panel tab’s words', () => {
  it('has each in ko, en, ja and es', async () => {
    const { CATALOGS, LANGS } = await import('../../../core/i18n')
    const keys = ['preparing', 'gone', 'reopen', ...['host', 'missing', 'disabled', 'notReady', 'noUi', 'noPanel', 'address', 'invalid', 'safeMode'].map((c) => `refused.${c}`)]
    for (const lang of LANGS) for (const k of keys) expect((CATALOGS[lang].messages as Record<string, string>)[`plugin.panel.${k}`], `${lang}:${k}`).toBeTruthy()
  })
})

// Final review I1: running the plugin's command again is the person asking for the panel. A tab that says why it is not
// shown asks main again; a page already showing is not reloaded.
describe('running the command again', () => {
  it('asks again only when the tab is refused or its guest is gone', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(nonce === 0\) return\s*noteAsk\(\)\s*const phase = stateRef\.current\.phase\s*if \(phase === 'refused' \|\| phase === 'gone'\) \{\s*auto\.current = false\s*setAttempt\(\(n\) => n \+ 1\)\s*\}\s*\}, \[nonce\]\)/)
  })
})

// Phase 2 step 4b: main ends a guest when its plugin is installed again, turned off or removed; the tab asks main again by
// itself, so it shows the new page or says why not. A page that crashes is not asked again, and three asks in a row
// without a page loading stop, so nothing loops.
describe('a guest main ended', () => {
  it('asks main again on destroyed, at most three times without a page loading, and not after the tab closed', () => {
    expect(src).toMatch(/const AUTO_REOPEN_MAX = 3/)
    expect(src).toMatch(/onEnded=\{\(\) => \{\s*if \(!mounted\.current\) return\s*askedFrom\.current = null\s*if \(autoReopens\.current < AUTO_REOPEN_MAX\) \{\s*autoReopens\.current \+= 1\s*auto\.current = true\s*setAttempt\(\(n\) => n \+ 1\)\s*\} else setState\(\{ phase: 'gone' \}\)/)
    expect(src).toMatch(/onLoaded=\{\(\) => \{\s*autoReopens\.current = 0\s*auto\.current = false\s*\}\}/)
    expect(src).toMatch(/view\.addEventListener\('destroyed', ended\)/)
    expect(src).toMatch(/view\.addEventListener\('render-process-gone', gone\)/)
    expect(src).toMatch(/view\.addEventListener\('dom-ready', loaded\)/)
  })
})

// Safe Mode hides a plugin's panel (main/plugins/panelGuests.ts): a tab refused for it asks main again by itself when the
// plugin list changes, as when Safe Mode is turned off, and takes no focus for that ask; any other refusal waits for the
// person, as before
describe('a panel Safe Mode hid', () => {
  it('asks again on each plugin list change while refused for Safe Mode, and listens to nothing otherwise', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(state\.phase !== 'refused' \|\| state\.code !== 'safeMode'\) return\s*return window\.api\.on\('plugins:changed', \(\) => \{\s*if \(!mounted\.current\) return\s*askedFrom\.current = null\s*auto\.current = true\s*setAttempt\(\(n\) => n \+ 1\)\s*\}\)\s*\}, \[state\]\)/)
  })
})

describe('a guest main ended, final review', () => {
  // I4: React.StrictMode unmounts and mounts once in development; mounted is set again, or no ask would ever be made
  it('sets mounted again on each mount', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*mounted\.current = true\s*return \(\) => \{\s*mounted\.current = false\s*\}\s*\}, \[\]\)/)
  })

  // M5: an ask it made by itself that finds the plugin not ready yet (just installed again) asks once more a moment later
  it('asks again a moment later when its own ask found the plugin not ready', () => {
    expect(src).toMatch(/if \(auto\.current && r\.code === 'notReady' && autoReopens\.current < AUTO_REOPEN_MAX\)/)
    expect(src).toMatch(/setTimeout\(\(\) => \{\s*if \(!mounted\.current\) return\s*autoReopens\.current \+= 1\s*setAttempt\(\(n\) => n \+ 1\)\s*\}, NOT_READY_RETRY_MS\)/)
  })
})

// Test matrix T17, finding A1: opening a panel left the focus on the page body, so keys went nowhere until a click. A
// panel tab now takes the focus as a terminal and the editor do: when it becomes its pane's active tab, when its command
// runs again for it, and once its page is first ready if it is active then; not while a closing tab holds activation focus.
describe('the focus', () => {
  it('moves into the guest when the tab is active and its page is ready, or the command asks for it again', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(active && ready\.current && !activationFocusHeld\(\)\) viewRef\.current\?\.focus\(\)\s*\}, \[active, nonce\]\)/)
    expect(src).toMatch(/const loaded = \(\): void => \{\s*if \(!ready\.current\) \{\s*ready\.current = true\s*const free = focusIsFree\(document\.activeElement, document\.body, view, latest\.current\.askedFrom\.current\)\s*if \(latest\.current\.active && free && !activationFocusHeld\(\)\) view\.focus\(\)\s*\}\s*latest\.current\.onLoaded\(\)\s*\}/)
    expect(src).toMatch(/<PluginGuest key=\{state\.url\}[^>]*active=\{active\}[^>]*nonce=\{nonce\}/)
  })

  it('is active only as its pane’s shown tab in the active pane; the sidebar’s view takes no focus by itself', () => {
    const grid = readFileSync(path.join(here, 'PaneGrid.tsx'), 'utf8')
    expect(grid).toMatch(/<PluginPanelTab[^>]*nonce=\{pluginNonces\[tabId\] \?\? 0\}\s*active=\{visible && pane\.id === activePaneId\}/)
    const app = readFileSync(path.join(here, '..', 'App.tsx'), 'utf8')
    const sidebar = app.slice(app.indexOf("sidebarPane === 'plugin' && shownPluginView ?"))
    expect(sidebar.slice(0, sidebar.indexOf('/>'))).not.toContain('active=')
  })
})

// Review of the A1 fix, finding 1: a page that came back by itself (its plugin installed again from Settings) took the
// focus out of the Settings dialog. A page that is ready takes the focus only from where nobody put it since the ask.
describe('the focus a page takes once ready', () => {
  const body = { n: 'body' } as unknown as Element
  const view = { n: 'view' } as unknown as Element
  const terminal = { n: 'terminal' } as unknown as Element
  const settings = { n: 'settings' } as unknown as Element

  it('takes it when it is nowhere, already the panel, or still where it was when the person asked', () => {
    expect(focusIsFree(null, body, view, null)).toBe(true)
    expect(focusIsFree(body, body, view, null)).toBe(true)
    expect(focusIsFree(view, body, view, null)).toBe(true)
    expect(focusIsFree(terminal, body, view, terminal)).toBe(true)
  })

  it('leaves it where the person moved it since, and where it is after an ask the tab made by itself', () => {
    expect(focusIsFree(settings, body, view, terminal)).toBe(false)
    expect(focusIsFree(settings, body, view, null)).toBe(false)
  })

  it('notes where the focus was at each ask of the person’s, and forgets it at an ask of its own', () => {
    // A microtask after the ask, as the palette gives the focus back a microtask after it closes: what it gives back is
    // where the person was, not a move since
    expect(src).toMatch(/const noteAsk = \(\): void => queueMicrotask\(\(\) => \{\s*askedFrom\.current = document\.activeElement\s*\}\)/)
    expect(src).toMatch(/useEffect\(\(\) => \{\s*noteAsk\(\)\s*\}, \[\]\)/)
    expect(src).toMatch(/if \(nonce === 0\) return\s*noteAsk\(\)/)
    expect(src).toMatch(/onEnded=\{\(\) => \{\s*if \(!mounted\.current\) return\s*askedFrom\.current = null/)
  })

  // Finding 2: focus the palette gives back as it closes is not the person moving into the panel
  it('switches the pane on the guest’s focus only when the app did not give it', () => {
    expect(src).toMatch(/const focus = \(\): void => \{\s*if \(!focusGivenByApp\(view\)\) latest\.current\.onFocus\(\)\s*\}/)
  })
})

// Plugin "remote unsupported" marks (design 2026-12-23): the app's own band above a plugin's page, never part of the page
describe('the remote band', () => {
  const read = (rel: string): string => readFileSync(path.join(here, rel), 'utf8')

  it('says the plugin does not work with remote projects, as a note', () => {
    const html = renderToStaticMarkup(createElement(PluginRemoteBand))
    expect(html).toBe('<div class="plugin-remote-band" role="note">plugin.panel.remoteBand</div>')
  })

  // The band is a sibling before the view, so the view keeps its place and its page is not loaded again when the band
  // comes or goes (a no-project tab seen in a remote view, then in a local one)
  it('sits before the view in one fragment, so the page stays loaded when it comes and goes', () => {
    expect(src).toMatch(/<>\s*\{bandShown\(remoteBand, state\.phase\) && <PluginRemoteBand \/>\}\s*<PluginPanelView/)
    expect(src).toMatch(/remoteBand\?: boolean/)
  })

  // A panel that is not shown says why in a note of its own (turned off, Safe Mode, its page gone): two notes, one of
  // them about remote projects, would bury the reason (final review M8)
  it('gives way to the note of a panel that is not shown', () => {
    expect(bandShown(true, 'shown')).toBe(true)
    expect(bandShown(true, 'preparing')).toBe(true)
    expect(bandShown(true, 'refused')).toBe(false)
    expect(bandShown(true, 'gone')).toBe(false)
    for (const phase of ['shown', 'preparing', 'refused', 'gone'] as const) {
      expect(bandShown(false, phase)).toBe(false)
      expect(bandShown(undefined, phase)).toBe(false)
    }
  })

  it('a plugin tab’s slot stacks the band over the page and is told whether to show it', () => {
    const grid = read('PaneGrid.tsx')
    expect(grid).toMatch(/className="terminal-slot plugin-slot"/)
    expect(grid).toMatch(/remoteBand=\{info\.remoteBand === true\}/)
    expect(read('WorkbenchTabs.tsx')).toMatch(/remoteBand\?: boolean/)
  })

  // Every pane's slot is a column already (.panes.pane-grid .terminal-slot), so the plugin slot adds no direction of its
  // own (final review M6): what it adds is that the page gives the band its height
  it('the slot is the pane’s column, whose page takes what the band leaves', () => {
    const css = read('../styles.css')
    expect(css).toMatch(/\.panes\.pane-grid \.terminal-slot \{[^}]*flex-direction: column;/)
    expect(read('PaneGrid.tsx')).toContain('className="panes pane-grid"')
    expect(css).not.toContain('.plugin-slot { flex-direction: column; }')
    expect(css).toContain('.plugin-slot > .plugin-view, .plugin-slot > .plugin-panel-note { flex: 1; min-height: 0; height: auto; }')
    expect(css).toMatch(/\.plugin-remote-band \{ flex: none;/)
  })
})
