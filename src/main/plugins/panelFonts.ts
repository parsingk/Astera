// Where main serves the app's typefaces to plugin panels from (plugin panel theme design): the built renderer's fonts
// (out/renderer/fonts, copied there from src/renderer/public/fonts), or under `electron-vite dev`, which writes no
// renderer build and serves the page from its dev server, the source's public folder itself.
import path from 'node:path'

/** `rendererUrl` is ELECTRON_RENDERER_URL (set only under the dev server); `mainDir` is main's own folder (out/main). */
export function panelFontsDir(rendererUrl: string | undefined, mainDir: string): string {
  return rendererUrl ? path.resolve(mainDir, '../../src/renderer/public/fonts') : path.resolve(mainDir, '../renderer/fonts')
}
