import { describe, it, expect } from 'vitest'
import { inSafeMode, movedOrder, orderedViews, panelCommands, panelIconOf, panelInfo, panelsForFile, pluginRowsOf, pluginThemesOf, railViews, sidebarViewsOf, statusItemsOf, unusablePlugin, type PluginRow } from './pluginRows'
import type { ContributionKey } from './manifest'

const row = (over: Partial<PluginRow> = {}): PluginRow => ({
  id: 'hello-panel',
  enabled: true,
  status: 'ready',
  ui: 'ui/index.html',
  dir: '/p/hello',
  permissions: ['commands.register', 'panels.register'],
  displayName: 'Hello',
  contributes: { commands: [{ id: 'open', title: 'Open Hello panel', panel: 'hello' }], panels: [{ id: 'hello', title: 'Hello' }] },
  ...over
})

describe('pluginRowsOf', () => {
  it('reads the rows a panel needs from the Host’s list, leaving out a malformed one', () => {
    expect(
      pluginRowsOf({
        plugins: [
          { id: 'hello-panel', enabled: true, status: 'ready', dir: '/p/hello', ui: 'dist/ui/index.html', displayName: 'Hello', installedAt: 12, installId: 'a1b2c3d4e5f6', permissions: ['panels.register', 7], contributes: { commands: [], panels: [{ id: 'main', title: 'Hello' }] } },
          { id: 'old', enabled: true, status: 'running', dir: '/p/old', permissions: [], displayName: 3 },
          { id: 'broken', status: 'ready' },
          'junk'
        ]
      })
    ).toEqual([
      { id: 'hello-panel', enabled: true, status: 'ready', dir: '/p/hello', ui: 'dist/ui/index.html', displayName: 'Hello', installedAt: 12, installId: 'a1b2c3d4e5f6', permissions: ['panels.register'], contributes: { commands: [], panels: [{ id: 'main', title: 'Hello' }] } },
      { id: 'old', enabled: true, status: 'running', dir: '/p/old', permissions: [] }
    ])
    expect(pluginRowsOf(null)).toEqual([])
  })

  // Provider plugin SDK: a row keeps the agents its plugin declares, each checked again
  it('keeps the agents a row declares, leaving out one that does not hold to its rules', () => {
    const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }
    const [r] = pluginRowsOf({
      plugins: [{ id: 'agents', enabled: true, status: 'ready', dir: '/p/agents', permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [mock, { ...mock, id: 'bad', command: 'x|y' }] } }]
    })
    expect(r.contributes?.agents).toEqual([mock])
  })
})

// PE-D part 2a: what the catalog says about a plugin, as keys the Settings dot remembers having shown
describe('a row carries its notices', () => {
  it('names an update, a revocation and a revocation elsewhere by id and version, and nothing for a plain row', () => {
    const row = (o: Record<string, unknown>) => ({ id: 'a', dir: '/a', status: 'running', enabled: true, version: '1.0.0', ...o })
    const rows = pluginRowsOf({
      plugins: [row({ update: { version: '1.3.0' } }), row({ id: 'b', revoked: 'bad', enabled: false }), row({ id: 'c', catalogRevoked: 'bad' }), row({ id: 'd' })]
    })
    expect(rows.map((r) => r.notices)).toEqual([['update:a@1.3.0'], ['revoked:b@1.0.0'], ['catalogRevoked:c@1.0.0'], undefined])
  })

  // PE-J final review I1: a deprecation lights the Settings dot as an update does
  it('a deprecated row carries its notice', () => {
    const rows = pluginRowsOf({ plugins: [{ id: 'a', dir: '/a', status: 'running', enabled: true, version: '1.0.0', deprecated: { reason: 'Moved' } }] })
    expect(rows[0].notices).toEqual(['deprecated:a'])
  })

  // PE-D part 2b: what auto-update installed shows the dot too, once per version it installed
  it('a row auto-updated carries its notice', () => {
    const rows = pluginRowsOf({ plugins: [{ id: 'a', dir: '/a', status: 'running', enabled: true, version: '1.3.0', autoUpdated: { from: '1.2.0', to: '1.3.0', at: 1 } }] })
    expect(rows[0].notices).toEqual(['autoUpdated:a@1.3.0'])
  })
})

// Safe Mode hides plugins, it does not remove them: main's panels tell the two apart by this, where the rows alone are
// the same empty list for both
describe('inSafeMode', () => {
  it('reads the Host’s list as in Safe Mode only when it says so', () => {
    expect(inSafeMode({ plugins: [], safeMode: true })).toBe(true)
    expect(inSafeMode({ plugins: [] })).toBe(false)
    expect(inSafeMode({ plugins: [], safeMode: 'yes' })).toBe(false)
    expect(inSafeMode(null)).toBe(false)
  })
})

describe('unusablePlugin', () => {
  it('names why a plugin cannot show a panel by code, with main’s reason beside it', () => {
    expect(unusablePlugin('hello-panel', undefined)).toEqual({ code: 'missing', reason: 'no plugin hello-panel is installed' })
    expect(unusablePlugin('hello-panel', row({ enabled: false }))).toEqual({ code: 'disabled', reason: 'hello-panel is disabled' })
    expect(unusablePlugin('hello-panel', row({ status: 'incompatible' }))).toEqual({ code: 'notReady', reason: 'hello-panel is incompatible' })
    expect(unusablePlugin('hello-panel', row({ ui: undefined }))).toEqual({ code: 'noUi', reason: 'hello-panel has no ui page' })
    expect(unusablePlugin('hello-panel', row())).toBeNull()
    expect(unusablePlugin('hello-panel', row({ status: 'running' }))).toBeNull()
  })
})

describe('panelCommands', () => {
  it('lists the commands of usable plugins only, keyed by contribution, named by the plugin', () => {
    const rows = [
      row(),
      row({ id: 'off', enabled: false }),
      row({ id: 'stopped', status: 'crashed' }),
      row({ id: 'nameless', displayName: undefined, contributes: { commands: [{ id: 'go', title: 'Go', panel: 'p' }], panels: [{ id: 'p', title: 'P' }] } }),
      row({ id: 'old', ui: undefined, contributes: undefined })
    ]
    expect(panelCommands(rows)).toEqual([
      { key: 'hello-panel:open', pluginId: 'hello-panel', panelId: 'hello', title: 'Open Hello panel', panelTitle: 'Hello', pluginName: 'Hello' },
      { key: 'nameless:go', pluginId: 'nameless', panelId: 'p', title: 'Go', panelTitle: 'P', pluginName: 'nameless' }
    ])
  })

  it('leaves out a command whose panel the plugin does not contribute', () => {
    expect(panelCommands([row({ contributes: { commands: [{ id: 'open', title: 'Open', panel: 'gone' }], panels: [] } })])).toEqual([])
  })
})

describe('panelInfo', () => {
  it('finds an installed plugin’s panel whether or not the plugin can show it now', () => {
    expect(panelInfo([row()], 'hello-panel', 'hello')).toEqual({ title: 'Hello', pluginName: 'Hello' })
    expect(panelInfo([row({ enabled: false })], 'hello-panel', 'hello')).toEqual({ title: 'Hello', pluginName: 'Hello' })
    expect(panelInfo([row()], 'hello-panel', 'other')).toBeNull()
    expect(panelInfo([], 'hello-panel', 'hello')).toBeNull()
  })
})

// Final review (declined to judge, ruled a fix): a display name is now shown in the palette and on a tab, where an
// invisible or direction-changing character could make one plugin read as another
describe('a plugin’s name where it is shown', () => {
  it('is its id when its display name holds an invisible or direction-changing character', () => {
    const spoof = row({ displayName: 'Hello\u202epanel' })
    expect(panelCommands([spoof])[0].pluginName).toBe('hello-panel')
    expect(panelInfo([spoof], 'hello-panel', 'hello')?.pluginName).toBe('hello-panel')
  })
})

// Phase 2 remaining: the themes plugins offer
describe('pluginThemesOf', () => {
  const dusk = { id: 'dusk', title: 'Dusk', base: 'vega' as const, colors: { accent: '#3fa7d6' } }
  const themes = (over: Partial<PluginRow> = {}): PluginRow =>
    row({ id: 'dusk-theme', displayName: 'Dusk pack', ui: undefined, permissions: ['themes.register'], contributes: { commands: [], panels: [], themes: [dusk] }, ...over })

  it('lists each theme of an enabled, ready plugin, merged over its base and named by plugin', () => {
    const [t] = pluginThemesOf([themes()])
    expect(t).toMatchObject({ id: 'plugin:dusk-theme:dusk', name: 'Dusk', pluginId: 'dusk-theme', pluginName: 'Dusk pack', base: 'vega' })
    expect(t.theme.colors.accent).toBe('#3fa7d6')
  })

  it('needs no page: a themes-only plugin has none', () => {
    expect(pluginThemesOf([themes({ ui: undefined })])).toHaveLength(1)
  })

  it('leaves out a plugin turned off or not ready, and a theme the rules refuse though a Host listed it', () => {
    expect(pluginThemesOf([themes({ enabled: false })])).toEqual([])
    expect(pluginThemesOf([themes({ status: 'incompatible' })])).toEqual([])
    expect(pluginThemesOf([themes({ contributes: { commands: [], panels: [], themes: [{ ...dusk, colors: { accent: 'url(x)' } }] } })])).toEqual([])
  })

  it('leaves out a plugin the person did not grant themes.register', () => {
    expect(pluginThemesOf([themes({ permissions: [] })])).toEqual([])
  })
})

// Phase 2 remaining: the rail's plugin buttons
describe('sidebarViewsOf', () => {
  const withSide = (over: Partial<PluginRow> = {}): PluginRow =>
    row({ contributes: { commands: [], panels: [{ id: 'hello', title: 'Hello' }], sidebar: [{ id: 'side', title: 'Hello side', panel: 'hello' }] }, ...over })

  it('lists each sidebar view of a plugin that can show panels, keyed by plugin and view', () => {
    expect(sidebarViewsOf([withSide()])).toEqual([
      { key: 'hello-panel:side', pluginId: 'hello-panel', viewId: 'side', panelId: 'hello', title: 'Hello side', pluginName: 'Hello' }
    ])
  })

  it('leaves out a plugin that cannot show a panel now, and a view whose panel is not contributed', () => {
    expect(sidebarViewsOf([withSide({ enabled: false })])).toEqual([])
    expect(sidebarViewsOf([withSide({ status: 'failed' })])).toEqual([])
    expect(sidebarViewsOf([withSide({ ui: undefined })])).toEqual([])
    expect(sidebarViewsOf([withSide({ contributes: { commands: [], panels: [], sidebar: [{ id: 'side', title: 'S', panel: 'hello' }] } })])).toEqual([])
  })

  // Plugin rail icons (2026-12-08): the icon a view names reaches the rail when it is one Astera draws
  it('carries a view’s icon from the Host’s list when Astera draws it, and none otherwise', () => {
    const listed = (icon: unknown) =>
      pluginRowsOf({
        plugins: [{ id: 'hello-panel', dir: '/p/hello', displayName: 'Hello', enabled: true, status: 'ready', ui: 'ui/index.html', permissions: ['panels.register'], contributes: { commands: [], panels: [{ id: 'hello', title: 'Hello' }], sidebar: [{ id: 'side', title: 'Hello side', panel: 'hello', icon }] } }]
      })
    expect(sidebarViewsOf(listed('database'))[0]).toMatchObject({ key: 'hello-panel:side', icon: 'database' })
    expect(sidebarViewsOf(listed('rocket-ship'))[0]).not.toHaveProperty('icon')
    expect(sidebarViewsOf(listed(undefined))[0]).not.toHaveProperty('icon')
  })

  // The person, 2026-12-08: the rail shows the plugins chosen for it, as many as fit, and the More menu the rest
  describe('railViews', () => {
    const v = (n: number) => ({ key: `p${n}:side` as ContributionKey, pluginId: `p${n}`, viewId: 'side', panelId: 'main', title: `P${n}`, pluginName: `Plugin ${n}` })
    const five = [1, 2, 3, 4, 5].map(v)
    const keys = (xs: { key: string }[]) => xs.map((x) => x.key)

    it('puts every view on the rail while it fits and none is hidden', () => {
      expect(railViews(five, [], 5)).toEqual({ rail: five, more: [] })
      expect(railViews(five, [], Infinity)).toEqual({ rail: five, more: [] })
    })

    it('leaves a hidden view to the More menu, which then takes a place of its own', () => {
      const r = railViews(five, ['p2:side'], 5)
      expect(keys(r.rail)).toEqual(['p1:side', 'p3:side', 'p4:side', 'p5:side'])
      expect(keys(r.more)).toEqual(['p2:side'])
      // Four shown and the More button need five places
      expect(keys(railViews(five, ['p2:side'], 4).rail)).toEqual(['p1:side', 'p3:side', 'p4:side'])
    })

    it('moves what does not fit to the More menu, before the hidden ones, keeping one place for its button', () => {
      const r = railViews(five, ['p1:side'], 3)
      expect(keys(r.rail)).toEqual(['p2:side', 'p3:side'])
      expect(keys(r.more)).toEqual(['p4:side', 'p5:side', 'p1:side'])
      expect(railViews(five, [], 1)).toEqual({ rail: [], more: five })
      expect(railViews(five, [], 0)).toEqual({ rail: [], more: five })
    })
  })

  // The person, 2026-12-08: the rail's plugin buttons in the order they dragged them to
  describe('orderedViews', () => {
    const v = (n: number) => ({ key: `p${n}:side` as ContributionKey, pluginId: `p${n}`, viewId: 'side', panelId: 'main', title: `P${n}`, pluginName: `Plugin ${n}` })
    const four = [1, 2, 3, 4].map(v)
    const keys = (xs: { key: string }[]) => xs.map((x) => x.key)

    it('puts the ordered views first in their order, and the others after them as given', () => {
      expect(keys(orderedViews(four, ['p3:side', 'p1:side']))).toEqual(['p3:side', 'p1:side', 'p2:side', 'p4:side'])
      expect(orderedViews(four, [])).toEqual(four)
    })

    it('passes over an ordered key whose view is gone', () => {
      expect(keys(orderedViews(four, ['gone:side', 'p4:side']))).toEqual(['p4:side', 'p1:side', 'p2:side', 'p3:side'])
    })
  })

  describe('movedOrder', () => {
    const v = (n: number) => ({ key: `p${n}:side` as ContributionKey, pluginId: `p${n}`, viewId: 'side', panelId: 'main', title: `P${n}`, pluginName: `Plugin ${n}` })
    const four = [1, 2, 3, 4].map(v)

    it('moves a view in front of a place in the shown order, and names every view from then on', () => {
      // p4 in front of p1, from no order yet
      expect(movedOrder(four, [], 3, 0)).toEqual(['p4:side', 'p1:side', 'p2:side', 'p3:side'])
      // p1 to the very end
      expect(movedOrder(four, [], 0, 4)).toEqual(['p2:side', 'p3:side', 'p4:side', 'p1:side'])
      // In the shown order p3, p1, p2, p4: p2 (2) in front of p3 (0)
      expect(movedOrder(four, ['p3:side', 'p1:side'], 2, 0)).toEqual(['p2:side', 'p3:side', 'p1:side', 'p4:side'])
    })

    it('keeps a stored key whose view is gone, after the shown ones, so a plugin installed again keeps a place', () => {
      expect(movedOrder(four, ['gone:side', 'p2:side'], 0, 2)).toEqual(['p1:side', 'p2:side', 'p3:side', 'p4:side', 'gone:side'])
    })

    it('changes nothing for a drop on its own place or out of range', () => {
      expect(movedOrder(four, [], 1, 1)).toEqual(['p1:side', 'p2:side', 'p3:side', 'p4:side'])
      expect(movedOrder(four, [], 1, 2)).toEqual(['p1:side', 'p2:side', 'p3:side', 'p4:side'])
      expect(movedOrder(four, [], 9, 0)).toEqual(['p1:side', 'p2:side', 'p3:side', 'p4:side'])
    })
  })

  // Plugin rail icons: a panel tab wears the icon of the sidebar view that shows it, else its plugin's first one
  it('names the icon a panel tab wears', () => {
    const p = withSide({
      contributes: {
        commands: [],
        panels: [{ id: 'hello', title: 'Hello' }, { id: 'other', title: 'Other' }],
        sidebar: [{ id: 'side', title: 'Hello side', panel: 'hello', icon: 'database' }]
      }
    })
    expect(panelIconOf([p], 'hello-panel', 'hello')).toBe('database')
    expect(panelIconOf([p], 'hello-panel', 'other')).toBe('database')
    expect(panelIconOf([withSide()], 'hello-panel', 'hello')).toBeUndefined()
    expect(panelIconOf([p], 'gone', 'hello')).toBeUndefined()
  })

  it('leaves out a plugin not granted panels.register', () => {
    expect(sidebarViewsOf([withSide({ permissions: [] })])).toEqual([])
  })
})

// Phase 2 remaining: the status bar's plugin items
describe('statusItemsOf', () => {
  const withItem = (over: Partial<PluginRow> = {}, items = [{ id: 'hi', text: 'Hello', command: 'open' }]): PluginRow =>
    row({ contributes: { commands: [{ id: 'open', title: 'Open Hello panel', panel: 'hello' }], panels: [{ id: 'hello', title: 'Hello' }], statusBar: items }, ...over })

  it('gives each item its text and the command it runs, keyed by plugin and item', () => {
    const [item] = statusItemsOf([withItem()])
    expect(item).toMatchObject({ key: 'hello-panel:hi', text: 'Hello', pluginName: 'Hello' })
    expect(item.command).toMatchObject({ key: 'hello-panel:open', pluginId: 'hello-panel', panelId: 'hello', title: 'Open Hello panel', panelTitle: 'Hello' })
  })

  it('leaves out a plugin that cannot show its panel now, one not granted commands.register, and an item whose command is not contributed', () => {
    expect(statusItemsOf([withItem({ enabled: false })])).toEqual([])
    expect(statusItemsOf([withItem({ status: 'incompatible' })])).toEqual([])
    expect(statusItemsOf([withItem({ permissions: ['panels.register'] })])).toEqual([])
    expect(statusItemsOf([withItem({}, [{ id: 'hi', text: 'Hello', command: 'gone' }])])).toEqual([])
  })

  it('shows at most 6 in all, in plugin id order', () => {
    const rows = ['f', 'e', 'd', 'c', 'b', 'a'].map((id) => withItem({ id, displayName: id }, [{ id: 'one', text: `${id}1`, command: 'open' }, { id: 'two', text: `${id}2`, command: 'open' }]))
    expect(statusItemsOf(rows).map((i) => i.text)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1', 'c2'])
  })

  // Batch C design §1a: what the plugin's Host code set
  it("shows the row's status text over the manifest text", () => {
    const rows = pluginRowsOf({
      plugins: [{ id: 'hello-panel', dir: '/x', status: 'running', enabled: true, displayName: 'Hello', permissions: ['commands.register', 'panels.register'], ui: 'ui/index.html', contributes: withItem().contributes, statusText: { hi: 'Hello 3' } }]
    })
    expect(rows[0].statusText).toEqual({ hi: 'Hello 3' })
    expect(statusItemsOf(rows).map((i) => i.text)).toEqual(['Hello 3'])
  })

  it('a live text wins over the row, and a live empty text shows the manifest text', () => {
    const r = withItem({ statusText: { hi: 'Hello 3' } })
    expect(statusItemsOf([r], new Map([['hello-panel:hi', 'Hello 4']])).map((i) => i.text)).toEqual(['Hello 4'])
    expect(statusItemsOf([r], new Map([['hello-panel:hi', '']])).map((i) => i.text)).toEqual(['Hello'])
  })

  it('keeps the capabilities a row lists', () => {
    const [p] = pluginRowsOf({ plugins: [{ id: 'x', dir: '/x', status: 'ready', enabled: true, capabilities: ['job-source', 7, 'agent-tool'] }] })
    expect(p.capabilities).toEqual(['job-source', 'agent-tool'])
  })

  it('drops a status text the manifest rules refuse, from a row or live', () => {
    const rows = pluginRowsOf({
      plugins: [{ id: 'hello-panel', dir: '/x', status: 'running', enabled: true, displayName: 'Hello', permissions: ['commands.register', 'panels.register'], ui: 'ui/index.html', contributes: withItem().contributes, statusText: { hi: 'x'.repeat(25), other: 7 } }]
    })
    expect(rows[0].statusText).toBeUndefined()
    expect(statusItemsOf([withItem()], new Map([['hello-panel:hi', 'a\nb']])).map((i) => i.text)).toEqual(['Hello'])
    expect(statusItemsOf([withItem()], new Map([['hello-panel:hi', '   ']])).map((i) => i.text)).toEqual(['Hello'])
  })
})

// Phase 2 remaining, final review M6: a theme is data the app applies, so a trusted plugin's process starting, stopped or
// failed does not take it away; turned off or incompatible does
describe('pluginThemesOf while a trusted plugin is not running', () => {
  const dusk = { id: 'dusk', title: 'Dusk', base: 'vega' as const, colors: { accent: '#3fa7d6' } }
  const trusted = (status: string): PluginRow =>
    row({ id: 'both', status, permissions: ['themes.register'], contributes: { commands: [], panels: [], themes: [dusk] } })
  it('keeps the themes of a plugin starting, stopped or failed, and drops an incompatible one', () => {
    for (const s of ['starting', 'stopped', 'failed', 'running']) expect(pluginThemesOf([trusted(s)]), s).toHaveLength(1)
    expect(pluginThemesOf([trusted('incompatible')])).toEqual([])
    expect(pluginThemesOf([trusted('disabled')])).toEqual([])
  })
})

// Final review M7: the renderer re-checks the shape of what the Host listed, not only a theme's colours
describe('pluginRowsOf with a malformed contribution', () => {
  const listed = (contributes: unknown): PluginRow[] => pluginRowsOf({ plugins: [{ id: 'x', dir: '/x', status: 'ready', enabled: true, contributes }] })
  it('drops a list that is not one, and an item whose fields are not text', () => {
    const [p] = listed({
      commands: [{ id: 'open', title: 'Open', panel: 'main' }, { id: 7, title: 'x', panel: 'main' }],
      panels: [{ id: 'main', title: { evil: true } }, { id: 'side', title: 'Side' }],
      sidebar: 'nope',
      statusBar: [null, { id: 'hi', text: 'Hi', command: 'open' }],
      themes: [{ id: 'd', title: 'D', base: 'vega', colors: { accent: '#3fa7d6' } }, 5]
    })
    expect(p.contributes).toEqual({
      commands: [{ id: 'open', title: 'Open', panel: 'main' }],
      panels: [{ id: 'side', title: 'Side' }],
      statusBar: [{ id: 'hi', text: 'Hi', command: 'open' }],
      themes: [{ id: 'd', title: 'D', base: 'vega', colors: { accent: '#3fa7d6' } }]
    })
  })
  it('keeps no contributions when panels or commands are not lists', () => {
    expect(listed({ commands: 'x', panels: [] })[0].contributes).toBeUndefined()
  })
})

// Phase 4: in Safe Mode nothing of a plugin draws: no panel, sidebar view, status item or theme
describe('pluginRowsOf in Safe Mode', () => {
  it('lists no row when the Host says Safe Mode is on', () => {
    expect(pluginRowsOf({ safeMode: true, plugins: [{ id: 'x', dir: '/x', status: 'stopped', enabled: true }] })).toEqual([])
  })
})

// PE-B part 1: a panel's file types and the plugin's trust reach main and the renderer
describe('the broker fields of a row', () => {
  it("keeps a panel's fileTypes and the trust", () => {
    expect(
      pluginRowsOf({
        plugins: [
          {
            id: 'mermaid',
            enabled: true,
            status: 'ready',
            dir: '/p/m',
            trust: 'restricted-ui',
            permissions: ['panels.register', 'files.read'],
            contributes: { commands: [], panels: [{ id: 'editor', title: 'Mermaid', fileTypes: ['mmd', 3, 'md'] }, { id: 'plain', title: 'Plain' }] }
          }
        ]
      })
    ).toEqual([
      {
        id: 'mermaid',
        enabled: true,
        status: 'ready',
        dir: '/p/m',
        trust: 'restricted-ui',
        permissions: ['panels.register', 'files.read'],
        contributes: { commands: [], panels: [{ id: 'editor', title: 'Mermaid', fileTypes: ['mmd', 'md'] }, { id: 'plain', title: 'Plain' }] }
      }
    ])
  })
})

// PE-B part 1: "Open in <panel>" for a file, offered by the panels that list its type
describe('panelsForFile', () => {
  const mermaid = row({
    id: 'mermaid',
    displayName: 'Mermaid',
    permissions: ['panels.register', 'files.read'],
    contributes: { commands: [], panels: [{ id: 'editor', title: 'Mermaid Editor', fileTypes: ['mmd', 'md'] }, { id: 'help', title: 'Help' }] }
  })
  it('offers the panels that list the file’s type, of plugins with files.read that can show a panel', () => {
    expect(panelsForFile([mermaid], '/p/docs/Flow.MMD')).toEqual([{ pluginId: 'mermaid', panelId: 'editor', panelTitle: 'Mermaid Editor', pluginName: 'Mermaid' }])
    expect(panelsForFile([mermaid], 'C:\p\README.md')).toHaveLength(1)
    expect(panelsForFile([mermaid], '/p/x.ts')).toEqual([])
    expect(panelsForFile([mermaid], '/p/Makefile')).toEqual([])
    expect(panelsForFile([{ ...mermaid, permissions: ['panels.register'] }], '/p/a.mmd')).toEqual([])
    expect(panelsForFile([{ ...mermaid, enabled: false }], '/p/a.mmd')).toEqual([])
  })
})
