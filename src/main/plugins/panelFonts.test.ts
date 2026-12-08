// Where main serves the app's typefaces to plugin panels from (plugin panel theme design, final review m3): the built
// renderer's fonts, or under `electron-vite dev`, which writes no renderer build, the source's public folder.
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { panelFontsDir } from './panelFonts'

describe('the panel fonts folder', () => {
  const mainDir = path.resolve('/app/out/main')
  it('is the built renderer’s fonts in a build', () => {
    expect(panelFontsDir(undefined, mainDir)).toBe(path.resolve('/app/out/renderer/fonts'))
    expect(panelFontsDir('', mainDir)).toBe(path.resolve('/app/out/renderer/fonts'))
  })
  it('is the source’s public fonts under the dev server', () => {
    expect(panelFontsDir('http://localhost:5173/', mainDir)).toBe(path.resolve('/app/src/renderer/public/fonts'))
  })
})
