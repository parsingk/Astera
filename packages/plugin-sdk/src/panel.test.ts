// @astera-app/plugin-sdk/panel: a panel page's `window.astera`, typed as the app answers it (PE-B part 2). The SDK's own
// tsconfig has no DOM, so `window` is declared here; the type checks sit in a function that is never called, and the
// app's side (src/main/plugins/panelSdk.test.ts) checks the two lists against the bridge it runs.
import { describe, it, expect } from 'vitest'
import { PANEL_ERROR_CODES, PANEL_METHODS, PANEL_THEME_VARIABLES, type AsteraPanelBridge, type PanelErrorCode } from './panel.js'

declare const window: Window

const typed = async (): Promise<void> => {
  const a: AsteraPanelBridge = window.astera
  const r = await a.net.request({ method: 'GET', url: 'https://api.example.com/x' })
  const enc: 'text' | 'base64' = r.bodyEncoding
  const { secrets } = await a.secrets.list()
  const first: string[] = secrets[0].origins
  const f = await a.files.pick({ extensions: ['mmd'] })
  if (f) await a.files.save(f.handle, 'x', { revision: (await a.files.read(f.handle)).revision })
  const made = await a.files.create({ suggestedName: 'diagram.mmd' })
  if (made) await a.files.save(made.handle, 'graph TD', { revision: null })
  const off: () => void = a.host.onMessage((m: unknown) => void m)
  const opened: () => void = a.files.onOpen((file) => void file.handle)
  const keys: string[] = await a.storage.keys()
  const ctx = await a.context()
  const root: string | undefined = ctx.project?.root
  const where: 'sidebar' | 'tab' | undefined = ctx.view
  const what: unknown = ctx.tab?.data
  const shown: { opened: true } = await a.panels.open({ key: 'table:orders', title: 'orders', hint: 'shop', data: { table: 'orders' } })
  await a.panels.open()
  if (f) await a.panels.open({ file: f.handle })
  const renamed: null = await a.panels.update({ title: 'orders *' })
  const again: () => void = a.panels.onOpen((tab) => void [tab.key, tab.data])
  // @ts-expect-error a tab under a key needs a title
  await a.panels.open({ key: 'a' })
  // @ts-expect-error a file or a key, not both
  await a.panels.open({ key: 'a', title: 'a', file: 'h' })
  void [enc, first, off, opened, keys, root, where, what, shown, renamed, again]
  // @ts-expect-error a request names its url
  await a.net.request({ method: 'GET' })
  // @ts-expect-error files.save needs the revision it last read or saved
  await a.files.save('h', 'x')
  // @ts-expect-error files.create needs a suggested name
  await a.files.create({})
  const copied: null = await a.clipboard.writeText('text')
  void copied
  const themeChange: WindowEventMap['astera:themechange'] | null = null
  void themeChange
  // @ts-expect-error not a refusal code
  const c: PanelErrorCode = 'NOPE'
  void c
}

describe('@astera-app/plugin-sdk/panel', () => {
  it('lists the bridge’s methods and the refusal codes it rejects with', () => {
    void typed
    expect(PANEL_METHODS).toHaveLength(23)
    expect(PANEL_METHODS).toContain('clipboard.writeText')
    // Batch C design §1b: a source plugin's panel opens Astera's window for making a Job from one of its items
    expect(PANEL_METHODS).toContain('jobs.fromSource')
    expect(PANEL_ERROR_CODES).toContain('NOT_A_SOURCE')
    // Plugin results in tabs: what a person picked in a panel opens as a tab of it
    for (const m of ['panels.open', 'panels.update', 'panels.onOpen']) expect(PANEL_METHODS).toContain(m)
    expect(PANEL_ERROR_CODES).toContain('NOT_A_TAB')
    // The theme variables a page draws from (plugin panel theme design)
    expect(PANEL_THEME_VARIABLES).toContain('--astera-bg')
    expect(PANEL_THEME_VARIABLES).toContain('--astera-danger')
    for (const c of ['NO_GESTURE', 'NOT_GRANTED', 'NOT_ANSWERED', 'BUSY', 'REFUSED', 'CONFLICT', 'UNSAVED_IN_EDITOR', 'SAVE_FAILED']) expect(PANEL_ERROR_CODES).toContain(c)
  })
})
