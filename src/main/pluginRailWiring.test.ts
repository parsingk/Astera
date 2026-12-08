// How the left rail's plugins are arranged, wired in main and preload, read from the source like the other *Wiring tests:
// the narrowing is tested in core/settings/pluginRail.test.ts and the store in appSettingsStore.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const ipc = readFileSync(path.resolve(__dirname, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(__dirname, '../preload/index.ts'), 'utf8')
const types = readFileSync(path.resolve(__dirname, '../core/types.ts'), 'utf8')

describe('left rail plugin arrangement wiring', () => {
  it('answers the arrangement from the settings store', () => {
    expect(ipc).toContain("ipcMain.handle('settings.getPluginRail', () => core.appSettings.getPluginRail())")
  })

  it('refuses anything but a record of two lists, and hands it to the store to narrow', () => {
    expect(ipc).toMatch(/ipcMain\.handle\('settings\.setPluginRail', async \(_e, next: unknown\) => \{\s*if \(next === null \|\| typeof next !== 'object' \|\| Array\.isArray\(next\)\)\s*throw new Error\(`INVALID_PLUGIN_RAIL: /)
    expect(ipc).toMatch(/for \(const k of \['order', 'hidden'\]\)\s*if \(!Array\.isArray\(o\[k\]\)\) throw new Error\(`INVALID_PLUGIN_RAIL: /)
    expect(ipc).toContain('await core.appSettings.setPluginRail(next)')
    expect(ipc).not.toContain('PluginRailHidden')
  })

  it('is on window.api.settings', () => {
    expect(preload).toContain("getPluginRail: invoke('settings.getPluginRail'),")
    expect(preload).toContain("setPluginRail: invoke('settings.setPluginRail'),")
    expect(types).toContain('getPluginRail(): Promise<PluginRail>')
    expect(types).toContain('setPluginRail(rail: PluginRail): Promise<void>')
    expect(preload + types).not.toContain('PluginRailHidden')
  })
})
