// The plugin SDK's panel entry (@astera-app/plugin-sdk/panel, PE-B part 2) against the bridge the app runs: the same
// methods, every refusal code a call can reject with and no other, and the app's own answer types assignable to the
// SDK's. Here in main because it reads the core, main and Host halves of the broker.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PANEL_ERROR_CODES, PANEL_METHODS, PANEL_THEME_VARIABLES, type PanelFileHandle, type PanelFileText, type PanelNetResponse } from '../../../packages/plugin-sdk/src/panel'
import { BRIDGE_METHODS } from '../../core/plugins/panelGuest'
import { PANEL_THEME_VARIABLES as APP_THEME_VARIABLES } from '../../core/theme/panelTheme'
import type { PanelNetResult } from '../../host/plugins/panelNet'
import type { PanelFiles } from './panelFiles'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const source = (f: string): string =>
  readFileSync(path.join(root, f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/[^\n]*/gm, '')

/** The files a panel's refusal is worded in: main's checks and calls, its files, its way to the Host, and the Host's
 *  broker and network. */
const BROKER_FILES = [
  'src/core/plugins/panelGuest.ts',
  'src/core/plugins/panelTabs.ts',
  'src/main/plugins/panelGuests.ts',
  'src/main/plugins/panelFiles.ts',
  'src/main/host/pluginsRoute.ts',
  'src/host/plugins/panelBroker.ts',
  'src/host/plugins/panelNet.ts'
]
/** Capitals in those files that no panel is refused with, and why. */
const NOT_CODES: Record<string, string> = {
  GET: 'an HTTP method',
  HEAD: 'an HTTP method',
  ERR_BUFFER_TOO_LARGE: 'a Node error code',
  HOST_NOT_RUNNING: 'said to the panel as HOST',
  HOST_LOST: 'said to the panel as HOST',
  PANEL_GONE: 'the page it would reach is gone',
  ORIGIN_NOT_LISTED: 'Host code only: a panel names no origins to keep its request to',
  PLUGIN_AGENT_IN_USE: 'a refusal of updating, turning off or removing a plugin, which Settings \u203a Plugins asks and no panel can',
  PLUGIN_AGENT_TAKEN: 'a refusal of installing a plugin whose agent runs a program another plugin\u2019s agent runs, which Settings \u203a Plugins asks and no panel can'
}

describe('the plugin SDK’s panel entry, against the app’s bridge', () => {
  it('lists the bridge’s methods, in its order', () => {
    expect([...PANEL_METHODS]).toEqual([...BRIDGE_METHODS])
  })

  it('lists the theme variables Astera hands a panel, in its order', () => {
    expect([...PANEL_THEME_VARIABLES]).toEqual([...APP_THEME_VARIABLES])
  })

  it('lists every code a panel’s call can be refused with, and no other', () => {
    const found = new Set<string>()
    // A code is a literal of its own (`no('BAD_KEY', …)`, `code: 'NOT_GRANTED'`) or a refusal's first word (`BUSY: …`)
    for (const f of BROKER_FILES) for (const m of source(f).matchAll(/['`]([A-Z][A-Z0-9_]{2,})(?::\s|['`])/g)) found.add(m[1])
    // The panel storage's refusals name theirs in the error's type
    const storage = /class PluginStorageRefused[\s\S]*?code: ((?:'[A-Z_]+'\s*\|?\s*)+)/.exec(source('src/host/plugins/pluginData.ts'))
    expect(storage).not.toBeNull()
    for (const m of storage![1].matchAll(/'([A-Z_]+)'/g)) found.add(m[1])
    for (const c of Object.keys(NOT_CODES)) found.delete(c)
    expect([...PANEL_ERROR_CODES].sort()).toEqual([...found].sort())
  })

  it('types the answers as the app makes them', () => {
    // Compile-time: each app answer is assignable to the SDK's type (npm run typecheck)
    const net = (r: PanelNetResult): PanelNetResponse => r
    const pick = (r: Awaited<ReturnType<PanelFiles['pick']>>): PanelFileHandle | null => r
    const create = (r: Awaited<ReturnType<PanelFiles['create']>>): PanelFileHandle | null => r
    const read = (r: Awaited<ReturnType<PanelFiles['read']>>): PanelFileText => r
    const save = (r: Awaited<ReturnType<PanelFiles['save']>>): { revision: string } => r
    expect([net, pick, create, read, save].every((f) => typeof f === 'function')).toBe(true)
  })
})
