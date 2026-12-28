import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring is pinned by its text, as
// App.pluginAttention.test.ts does. The person, 2026-12-08: the left rail shows the plugins chosen for it in Settings,
// in the order they dragged them to, as many as fit, and a More plugins button opens the rest and the hidden ones;
// orderedViews and railViews (core/plugins/pluginRows.ts) decide the order and which go where. Mutation: draw every view
// again, forget the order, drop the More button or its dot, count with another button size, or stop the buttons being
// dragged, and this fails.
const dir = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(dir, 'App.tsx'), 'utf8')
const css = readFileSync(path.join(dir, 'styles.css'), 'utf8')
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('App.tsx keeps the left rail to the plugins chosen for it, in their order, and to the room it has', () => {
  const area = src.slice(src.indexOf('className="rail-plugins"'), src.indexOf('<span className="rail-bottom">'))

  it('draws the views railViews leaves on the rail, in the stored order, from the hidden list and the measured room', () => {
    expect(src).toContain('const railOrdered = useMemo(() => orderedViews(sidebarViews, pluginRail.order), [sidebarViews, pluginRail.order])')
    expect(src).toContain('railViews(railOrdered, pluginRail.hidden, railCapacity)')
    expect(area).toContain('{railLayout.rail.map((v) => {')
    expect(area).not.toContain('sidebarViews.map(')
    expect(src).not.toContain('{sidebarViews.map((v) => (')
  })

  it('shows More plugins when any view is left off, on while one of them is open and dotted while one waits', () => {
    expect(area).toContain('{railLayout.more.length > 0 && (')
    expect(area).toContain("aria-label={t('plugin.rail.more')}")
    expect(area).toContain("railLayout.more.some((v) => v.key === pluginSidebar) ? 'rail-btn on' : 'rail-btn'")
    expect(area).toMatch(/railLayout\.more\.some\(\(v\) => waitingPlugins\.has\(v\.pluginId\)\) && <span className="rail-dot" aria-hidden="true" \/>/)
  })

  it('opens a menu of the views left off, and a way to Settings › Plugins to choose them', () => {
    const menu = src.slice(src.indexOf('{railMenu && ('), src.indexOf('{tabMenu && ('))
    expect(menu).toContain('...railLayout.more.map(')
    expect(menu).toContain('onSelect: () => toggleSidebar(pluginSidebarView(v.key))')
    expect(menu).toContain("label: t('plugin.rail.choose')")
    expect(menu).toMatch(/setRailFocus\(true\)\s*setSettingsTab\('plugins'\)\s*setShowSettings\(true\)/)
  })

  it('opens Settings › Plugins on its left rail tab, until the tab changes or Settings closes', () => {
    expect(src).toMatch(/const \[railFocus, setRailFocus\] = useState\(false\)\s*useEffect\(\(\) => \{\s*if \(!showSettings \|\| settingsTab !== 'plugins'\) setRailFocus\(false\)\s*\}, \[showSettings, settingsTab\]\)/)
    expect(src).toContain('focus: railFocus }} />')
  })

  it('starts the keyboard on the Left rail tab’s first checkbox when the rail’s More plugins menu opened Settings', () => {
    // Settings decides where the focus starts as it opens. The tab focusing its own checkbox lost: Settings' effect runs
    // after its children's and moved the focus to the section list (2026-12-08 screen check)
    expect(src).toMatch(
      /useDialogFocus\(settingsRef, showSettings, \{[^}]*first: \(dialog\) =>\s*\(railFocus \? dialog\.querySelector<HTMLElement>\('\.plugin-rail-list input'\) : null\) \?\? dialog\.querySelector<HTMLElement>\('\.settings-nav-item\.active'\),/
    )
  })

  it('saves a change from Settings or the rail and puts the old arrangement back, with a toast, when main cannot save it', () => {
    expect(src).toContain('<PluginsSettings hasRemote={pairedRuntimes.length > 0} rail={{ views: railOrdered, hidden: pluginRail.hidden, onToggle: togglePluginRailView, onMove: movePluginRailView, focus: railFocus }} />')
    const save = src.slice(src.indexOf('const savePluginRail = '), src.indexOf('\n  }\n', src.indexOf('const savePluginRail = ')))
    expect(save).toContain('window.api.settings.setPluginRail(next).catch(')
    expect(save).toContain('setPluginRail(before)')
    expect(save).toContain("toast.error(t('settings.plugins.rail.saveFailed'")
    expect(src).toMatch(/const togglePluginRailView = [\s\S]{0,300}savePluginRail\(\{ order, hidden: /)
    expect(src).toMatch(/const movePluginRailView = [\s\S]{0,300}savePluginRail\(\{ order: movedOrder\(sidebarViews, order, from, insertBefore\), hidden \}\)/)
    expect(src).toMatch(/getPluginRail\(\)\s*\.then\(\(v: unknown\) => setPluginRail\(readPluginRail\(v\)\)\)/)
  })

  it('lets a rail button be dragged to another place, the half under the pointer saying before or after it', () => {
    const button = area.slice(area.indexOf('{railLayout.rail.map((v) => {'), area.indexOf('{railLayout.more.length > 0 && ('))
    expect(button).toContain('draggable')
    expect(button).toMatch(/onDragStart=\{\(e\) => \{[\s\S]{0,200}setRailDrag\(v\.key\)[\s\S]{0,200}e\.dataTransfer\.setData\('text\/plain', v\.key\)/)
    expect(button).toContain('setRailDropAt(e.clientY > r.top + r.height / 2 ? at + 1 : at)')
    expect(button).toContain("(railDrag === v.key ? ' dragging' : '')")
    expect(button).toContain("(railDropAt === at ? ' drop-before' : '')")
    expect(button).toContain("(railDropAt === at + 1 ? ' drop-after' : '')")
    // A drop is handled once, by the area a drop on a button bubbles up to. With the button handling it too, the view
    // moved twice, the second time counted in the arrangement the first had just saved (2026-12-08 screen check)
    expect(button).not.toContain('onDrop=')
    expect(area.match(/onDrop=\{dropOnRail\}/g)).toHaveLength(1)
    expect(button).toContain('onDragEnd={endRailDrag}')
    // Below the last button is after it
    expect(area).toMatch(/onDragOver=\{\(e\) => \{[\s\S]{0,200}if \(e\.target === e\.currentTarget && railLayout\.rail\.length > 0\)/)
    const drop = src.slice(src.indexOf('const dropOnRail = '), src.indexOf('\n  }\n', src.indexOf('const dropOnRail = ')))
    expect(drop).toContain('const from = railOrdered.findIndex((v) => v.key === railDrag)')
    expect(drop).toContain('if (from >= 0 && at !== null) movePluginRailView(from, at)')
    expect(rule('.rail-btn.dragging')).toContain('opacity: 0.4;')
    expect(css).toMatch(/\.rail-btn\.drop-before::before,\s*\.rail-btn\.drop-after::after \{[^}]*height: 2px;[^}]*background: var\(--accent\);/)
  })

  it('counts the buttons with the size styles.css draws them at, and clips what does not fit', () => {
    // A 30px button, a 4px gap and 2px above and below: n buttons need 34n pixels
    expect(rule('.rail-btn')).toMatch(/height: 30px;/)
    const box = rule('.rail-plugins')
    expect(box).toContain('gap: 4px;')
    expect(box).toContain('padding: 2px 0;')
    expect(box).toContain('overflow: hidden;')
    expect(box).toContain('min-height: 0;')
    expect(src).toContain('setRailCapacity(Math.floor(el.clientHeight / 34))')
    expect(src).toMatch(/new ResizeObserver\(measure\)[\s\S]{0,80}railObserver\.observe\(el\)[\s\S]{0,80}railObserver\.disconnect\(\)/)
  })
})
